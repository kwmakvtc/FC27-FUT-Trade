const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { WebSocketServer } = require('ws');
const db = require('./src/db');
const { TIMEFRAMES, computeTradeMetrics, estimateItemScore, calcNetFlip, sortEnrichedPlayers } = require('./src/analytics');
const sources = require('./src/sources');
const live = require('./src/live');

const PORT = Number(process.env.PORT || 3727);
const app = express();

app.use(express.json({ limit: '4mb' }));

// Allow Browser Companion Extension & Futbin/FUT.GG/Futwiz tabs to sync into localhost terminal
app.use('/api/ingest', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(type, payload) {
  const msg = JSON.stringify({ type, ts: Date.now(), payload });
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(msg);
    }
  }
}

function isSimEnabled() {
  return db.getSetting('sim_mode', '1') === '1';
}

function parseTraits(player) {
  let raw = {};
  try { raw = JSON.parse(player?.traits_json || '{}'); } catch { raw = {}; }
  return {
    attributes: Array.isArray(raw.attributes) ? raw.attributes.map(Number) : [],
    skillMoves: Number(raw.skillMoves || 0),
    weakFoot: Number(raw.weakFoot || 0),
    foot: raw.foot || '',
    playStyles: Array.isArray(raw.playStyles) ? raw.playStyles : [],
    playStylesPlus: Array.isArray(raw.playStylesPlus) ? raw.playStylesPlus : []
  };
}

function buildMarketAnalytics({ platform = 'console', timeframe = '24h', liveOnly = false } = {}) {
  const sourceFilter = liveOnly ? 'live' : '';
  const players = db.getAllPlayers({ sourceOnly: sourceFilter });
  const now = Date.now();
  const snapshotsMap = db.getSnapshotsSince(now - TIMEFRAMES['24h'] - 60000, sourceFilter);

  const enriched = players.map((p) => {
    const snaps = snapshotsMap.get(p.id) || [];
    const metrics = computeTradeMetrics(p, snaps, timeframe, platform, now);
    const itemScore = Number(p.item_score || estimateItemScore(p.rating, p.card_type, Boolean(p.is_holo)));
    const price = platform === 'pc' ? p.pc_bin : p.console_bin;
    return {
      ...p,
      is_holo: Boolean(p.is_holo),
      traits: parseTraits(p),
      item_score: itemScore,
      coins_per_point: itemScore > 0 && price > 0 ? Number((price / itemScore).toFixed(2)) : 0,
      metrics
    };
  });

  return enriched;
}

// --- API Routes ---

app.get('/api/health', (req, res) => {
  const allPlayers = db.getAllPlayers();
  const liveCount = allPlayers.filter((p) => p.source === 'live').length;
  const sbcs = db.getAllSbcs();
  const statuses = db.getSourceStatuses();
  res.json({
    ok: true,
    port: PORT,
    simMode: isSimEnabled(),
    totalPlayers: allPlayers.length,
    livePlayers: liveCount,
    totalSbcs: sbcs.length,
    liveSbcs: sbcs.filter((s) => s.source === 'live').length,
    sources: statuses,
    now: Date.now()
  });
});

app.get('/api/overview', (req, res) => {
  const platform = req.query.platform === 'pc' ? 'pc' : 'console';
  const liveOnly = req.query.liveOnly === '1';
  const timeframe = TIMEFRAMES[req.query.timeframe] ? req.query.timeframe : '24h';

  const items = buildMarketAnalytics({ platform, timeframe, liveOnly });
  const tradable = items.filter((p) => p.metrics.currentPrice > 0);
  const sortedByGain = [...tradable].filter((p) => p.metrics.changePct > 0).sort((a, b) => b.metrics.changePct - a.metrics.changePct);
  const sortedByLoss = [...tradable].filter((p) => p.metrics.changePct < 0).sort((a, b) => a.metrics.changePct - b.metrics.changePct);
  const sortedByTrade = [...items].sort((a, b) => b.metrics.tradeScore - a.metrics.tradeScore);

  const indices = db.getMarketIndices(Date.now() - TIMEFRAMES['24h']);
  const latestIdx = indices[indices.length - 1] || { overall_index: 100, fodder_index: 100, meta_index: 100 };
  const firstIdx = indices[0] || latestIdx;

  const cheapest = db.getCheapestByRating(platform, 81, 93, 1, liveOnly ? 'live' : '');
  const sbcs = db.getAllSbcs();

  res.json({
    platform,
    timeframe,
    liveOnly,
    simMode: isSimEnabled(),
    totalPlayers: items.length,
    livePlayers: items.filter((x) => x.source === 'live').length,
    indices: {
      latest: latestIdx,
      changePct: firstIdx.overall_index > 0
        ? Number((((latestIdx.overall_index - firstIdx.overall_index) / firstIdx.overall_index) * 100).toFixed(2))
        : 0,
      series: indices.slice(-96)
    },
    topGainers: sortedByGain.slice(0, 8),
    topLosers: sortedByLoss.slice(0, 8),
    topTrades: sortedByTrade.slice(0, 10),
    cheapestFloor: cheapest,
    sbcCount: sbcs.length,
    sources: db.getSourceStatuses(),
    tickerTape: items.filter((p) => p.metrics.currentPrice > 0).slice(0, 24).map((p) => ({
      id: p.id,
      name: p.name,
      rating: p.rating,
      position: p.position,
      price: p.metrics.currentPrice,
      changePct: p.metrics.changePct,
      source: p.source
    }))
  });
});

app.get('/api/market', (req, res) => {
  const platform = req.query.platform === 'pc' ? 'pc' : 'console';
  const timeframe = TIMEFRAMES[req.query.timeframe] ? req.query.timeframe : '24h';
  const liveOnly = req.query.liveOnly === '1';
  const search = String(req.query.search || '').trim().toLowerCase();
  const minRating = Number(req.query.minRating || 0);
  const maxRating = Number(req.query.maxRating || 99);
  const position = String(req.query.position || '').trim().toUpperCase();
  const cardType = String(req.query.cardType || '').trim().toLowerCase();
  const sort = String(req.query.sort || 'rating');
  const dirStr = req.query.dir === 'asc' ? 'asc' : 'desc';
  const limit = Math.min(250, Math.max(10, Number(req.query.limit || 100)));
  const offset = Math.max(0, Number(req.query.offset || 0));

  let items = buildMarketAnalytics({ platform, timeframe, liveOnly });

  if (search) {
    items = items.filter((p) =>
      p.name.toLowerCase().includes(search) ||
      p.club.toLowerCase().includes(search) ||
      p.league.toLowerCase().includes(search)
    );
  }
  if (minRating > 0) items = items.filter((p) => p.rating >= minRating);
  if (maxRating < 99) items = items.filter((p) => p.rating <= maxRating);
  if (position) items = items.filter((p) => p.position.toUpperCase() === position);
  if (cardType) items = items.filter((p) => p.card_type.toLowerCase().includes(cardType));

  items = sortEnrichedPlayers(items, sort, dirStr);

  res.json({
    total: items.length,
    platform,
    timeframe,
    items: items.slice(offset, offset + limit)
  });
});

app.get('/api/trading', (req, res) => {
  const platform = req.query.platform === 'pc' ? 'pc' : 'console';
  const timeframe = TIMEFRAMES[req.query.timeframe] ? req.query.timeframe : '30m';
  const liveOnly = req.query.liveOnly === '1';
  const signal = String(req.query.signal || '').trim().toUpperCase();
  const minRating = Number(req.query.minRating || 80);
  const maxRating = Number(req.query.maxRating || 95);
  const minPrice = Number(req.query.minPrice || 0);
  const maxPrice = Number(req.query.maxPrice || 15000000);
  const sort = String(req.query.sort || 'tradeScore');
  const dirStr = req.query.dir === 'asc' ? 'asc' : 'desc';

  let items = buildMarketAnalytics({ platform, timeframe, liveOnly })
    .filter((p) => p.rating >= minRating && p.rating <= maxRating)
    .filter((p) => p.metrics.currentPrice >= minPrice && p.metrics.currentPrice <= maxPrice);

  if (signal) {
    items = items.filter((p) => p.metrics.signal === signal);
  }

  // Assign canonical Trade Score rank (#1..N) before applying custom column sort
  items = sortEnrichedPlayers(items, 'tradeScore', 'desc').map((item, idx) => ({
    ...item,
    tradeRank: idx + 1
  }));

  if (sort !== 'tradeScore' || dirStr !== 'desc') {
    items = sortEnrichedPlayers(items, sort, dirStr);
  }

  const maxSpanMinutes = items.reduce((mx, x) => Math.max(mx, x.metrics.spanMinutes || 0), 0);
  const fullCoverageCount = items.filter((x) => x.metrics.hasFullWindow).length;

  res.json({
    timeframe,
    platform,
    liveOnly,
    totalCandidates: items.length,
    coverage: {
      maxSpanMinutes,
      fullCoverageCount,
      hasLiveData: items.some((x) => x.source === 'live')
    },
    opportunities: items.slice(0, 60)
  });
});

app.get('/api/cheapest', (req, res) => {
  const platform = req.query.platform === 'pc' ? 'pc' : 'console';
  const liveOnly = req.query.liveOnly === '1';
  const minOvr = Number(req.query.minOvr || 80);
  const maxOvr = Number(req.query.maxOvr || 91);

  const grouped = db.getCheapestByRating(platform, minOvr, maxOvr, 5, liveOnly ? 'live' : '');

  // Compute summary per rating tier + best value rating for FC27 Streamlined Item Score
  const tiers = Object.keys(grouped)
    .map((ovrStr) => {
      const ovr = Number(ovrStr);
      const list = grouped[ovr];
      const cheapest = list[0];
      return {
        rating: ovr,
        cheapestPrice: cheapest.price,
        itemScore: cheapest.item_score,
        coinsPerPoint: cheapest.coins_per_point,
        players: list
      };
    })
    .sort((a, b) => a.rating - b.rating);

  const bestEfficiency = [...tiers]
    .filter((t) => t.coinsPerPoint > 0)
    .sort((a, b) => a.coinsPerPoint - b.coinsPerPoint)[0] || null;

  res.json({
    platform,
    liveOnly,
    bestItemScoreRating: bestEfficiency?.rating || null,
    bestCoinsPerPoint: bestEfficiency?.coinsPerPoint || null,
    tiers
  });
});

app.get('/api/sbcs', (req, res) => {
  const sbcs = db.getAllSbcs();
  res.json({
    total: sbcs.length,
    liveCount: sbcs.filter((s) => s.source === 'live').length,
    sbcs
  });
});

app.get('/api/players/:id/history', (req, res) => {
  const player = db.getPlayerById(req.params.id);
  if (!player) return res.status(404).json({ error: 'Player not found' });

  const platform = req.query.platform === 'pc' ? 'pc' : 'console';
  const timeframe = TIMEFRAMES[req.query.timeframe] ? req.query.timeframe : '24h';
  const since = Date.now() - TIMEFRAMES[timeframe];
  const allSnaps = db.getPlayerSnapshots(player.id, Date.now() - TIMEFRAMES['24h'] - 60000);
  const windowSnaps = allSnaps.filter((s) => s.ts >= since);
  const metrics = computeTradeMetrics(player, allSnaps, timeframe, platform, Date.now());

  res.json({
    player: {
      ...player,
      is_holo: Boolean(player.is_holo),
      traits: parseTraits(player),
      item_score: Number(player.item_score || estimateItemScore(player.rating, player.card_type, Boolean(player.is_holo)))
    },
    platform,
    timeframe,
    metrics,
    snapshots: windowSnaps.length >= 2 ? windowSnaps : allSnaps
  });
});

app.get('/api/tax', (req, res) => {
  const buy = Number(req.query.buy || 0);
  const sell = Number(req.query.sell || 0);
  res.json(calcNetFlip(buy, sell));
});

app.get('/api/watchlist', (req, res) => {
  res.json({ items: db.getWatchlist() });
});

app.post('/api/watchlist', (req, res) => {
  const { playerId, targetBuy, targetSell, notes } = req.body || {};
  if (!playerId) return res.status(400).json({ error: 'playerId required' });
  db.upsertWatchlist(playerId, targetBuy, targetSell, notes);
  res.json({ ok: true, items: db.getWatchlist() });
});

app.delete('/api/watchlist/:id', (req, res) => {
  db.removeWatchlist(req.params.id);
  res.json({ ok: true, items: db.getWatchlist() });
});

app.post('/api/settings/sim', (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  db.setSetting('sim_mode', enabled ? '1' : '0');
  broadcast('sim_mode', { enabled });
  res.json({ ok: true, simMode: enabled });
});

let liveSyncing = false;

async function refreshLiveMarket() {
  if (liveSyncing) return { ok: false, skipped: true };
  liveSyncing = true;
  try {
    const prices = await live.syncLivePrices();
    const sbcs = await live.syncLiveSbcs();
    broadcast('live_ingest', { count: prices.changed, sourceName: 'FUT.GG Live' });
    broadcast('sbc_update', { count: sbcs.count, sourceName: 'EasySBC' });
    broadcast('source_status', { sources: db.getSourceStatuses() });
    return { ok: true, prices, sbcs };
  } finally {
    liveSyncing = false;
  }
}

app.post('/api/sync/refresh', async (req, res) => {
  try {
    const result = await refreshLiveMarket();
    res.json({ ...result, sources: db.getSourceStatuses() });
  } catch (err) {
    db.setSourceStatus('futgg_prices', 'ERROR', '實時市價刷新失敗', err.message);
    res.status(502).json({ ok: false, error: err.message, sources: db.getSourceStatuses() });
  }
});

// Companion Extension / User Live Ingest Endpoints (Futbin, FUT.GG, Futwiz DOM Sync)
app.post('/api/ingest/players', (req, res) => {
  const { sourceName = 'Browser Sync', players = [] } = req.body || {};
  if (!Array.isArray(players) || players.length === 0) {
    return res.status(400).json({ error: 'players array required' });
  }

  const now = Date.now();
  const updated = [];

  for (const item of players) {
    const name = String(item.name || '').trim();
    const rating = Number(item.rating || 0);
    const consoleBin = Number(item.console_bin || item.consolePrice || item.price || 0);
    const pcBin = Number(item.pc_bin || item.pcPrice || consoleBin || 0);
    if (!name || !rating || (!consoleBin && !pcBin)) continue;

    const cleanSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const id = item.id ? String(item.id) : `sync_${cleanSlug}_${rating}`;

    db.upsertPlayer({
      id,
      ea_id: Number(item.ea_id || 0),
      name,
      rating,
      position: item.position || 'CM',
      club: item.club || '',
      league: item.league || '',
      nation: item.nation || '',
      card_type: item.card_type || 'Gold',
      is_holo: Boolean(item.is_holo),
      item_score: Number(item.item_score || 0),
      min_price: Number(item.min_price || 0),
      max_price: Number(item.max_price || 0),
      console_bin: consoleBin || pcBin,
      pc_bin: pcBin || consoleBin,
      avatar_url: item.avatar_url || '',
      shield_url: item.shield_url || '',
      source: 'live',
      source_name: sourceName,
      updated_at: now
    });
    db.insertSnapshot(id, consoleBin || pcBin, pcBin || consoleBin, now, 'live');
    updated.push({ id, name, rating, console_bin: consoleBin || pcBin, pc_bin: pcBin || consoleBin, source: 'live' });
  }

  db.setSourceStatus('browser_sync', 'ONLINE', `最後同步 ${updated.length} 名實時球員 (${sourceName})`, '');
  broadcast('live_ingest', { count: updated.length, sourceName, updated: updated.slice(0, 20) });
  broadcast('source_status', { sources: db.getSourceStatuses() });

  res.json({ ok: true, ingested: updated.length });
});

app.post('/api/ingest/sbcs', (req, res) => {
  const { sourceName = 'Browser Sync', sbcs = [] } = req.body || {};
  if (!Array.isArray(sbcs) || sbcs.length === 0) {
    return res.status(400).json({ error: 'sbcs array required' });
  }

  const now = Date.now();
  let count = 0;
  for (const s of sbcs) {
    if (!s.name) continue;
    const id = s.id ? String(s.id) : `sync_sbc_${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    db.upsertSbc({
      id,
      name: s.name,
      description: s.description || '',
      tag: s.tag || 'SBC',
      expires_at: Number(s.expires_at || 0),
      repeatable: Boolean(s.repeatable),
      console_cost: Number(s.console_cost || 0),
      pc_cost: Number(s.pc_cost || s.console_cost || 0),
      rewards: s.rewards || [],
      requirements: s.requirements || {},
      target_ratings: s.target_ratings || [],
      source: 'live',
      updated_at: now
    });
    count++;
  }

  db.setSourceStatus('browser_sync', 'ONLINE', `最後同步 ${count} 個實時 SBC (${sourceName})`, '');
  broadcast('sbc_update', { count, sourceName });
  broadcast('source_status', { sources: db.getSourceStatuses() });

  res.json({ ok: true, ingested: count });
});

// WebSocket lifecycle
wss.on('connection', (ws) => {
  ws.send(JSON.stringify({
    type: 'connected',
    ts: Date.now(),
    payload: {
      simMode: isSimEnabled(),
      sources: db.getSourceStatuses()
    }
  }));
});

// Startup sequence
async function bootstrap() {
  db.getDb();
  if (db.getSetting('sim_mode') === null) {
    db.setSetting('sim_mode', '0');
  }
  db.setSourceStatus('browser_sync', 'READY', '待機中 — 瀏覽 Futbin / FUT.GG / Futwiz 時用擴充插件即可一鍵推送實時價錢', '');

  let liveOk = false;
  try {
    console.log('[Bootstrap] Syncing FUT.GG live prices and EasySBC challenges...');
    await live.syncLivePrices();
    await live.syncLiveSbcs();
    liveOk = true;
    if (db.getSetting('live_bootstrapped') !== '1') {
      db.setSetting('sim_mode', '0');
      db.setSetting('live_bootstrapped', '1');
    }
  } catch (err) {
    console.error('[Bootstrap] Live market sync failed:', err.message);
    db.setSourceStatus('futgg_prices', 'ERROR', '暫時攞唔到 FUT.GG 實時市價', err.message);
  }

  if (!liveOk) {
    const existingPlayers = db.getAllPlayers();
    if (existingPlayers.length < 50) {
      console.log('[Bootstrap] Falling back to EA FC official player catalog...');
      await sources.syncEaRatingsCatalog();
    }
    sources.seedBaselineSbcsIfEmpty();
    sources.backfillSimulatedHistoryIfEmpty();
  }

  sources.probeCloudflareSources().catch(() => {});

  // Real-time WebSocket market engine tick (every 10s when simMode is active)
  setInterval(() => {
    if (!isSimEnabled()) return;
    const changed = sources.runMarketSimTick();
    if (changed.length > 0) {
      broadcast('ticker_update', {
        updates: changed.slice(0, 35),
        indices: db.getMarketIndices(Date.now() - 60000).slice(-1)[0] || null
      });
    }
  }, 10000);

  if (liveOk) {
    live.syncPlayerDirectory((done, total) => {
      console.log(`[Names] ${done}/${total} pages`);
      broadcast('live_ingest', { count: done, sourceName: 'EasySBC names' });
      broadcast('source_status', { sources: db.getSourceStatuses() });
    }).catch((err) => {
      console.error('[Names] sync failed:', err.message);
      db.setSourceStatus('easysbc_players', 'ERROR', '球員名稱同步失敗', err.message);
    });
  }

  // Refresh published FUT.GG prices and EasySBC costs every 3 minutes
  setInterval(() => {
    refreshLiveMarket().catch((err) => {
      console.error('[Live] refresh failed:', err.message);
    });
  }, 3 * 60 * 1000);

  // Prune snapshots older than 48h once an hour
  setInterval(() => {
    db.pruneOldSnapshots(48 * 60 * 60 * 1000);
  }, 60 * 60 * 1000);

  server.listen(PORT, () => {
    console.log(`FC27 FUT Trade Terminal running at http://localhost:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Fatal bootstrap error:', err);
  process.exit(1);
});
