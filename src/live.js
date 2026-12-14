let chain = Promise.resolve();

function exclusive(task) {
  const run = chain.then(() => task(), () => task());
  chain = run.then(() => undefined, () => undefined);
  return run;
}

const db = require('./db');
const { estimateItemScore } = require('./analytics');

const CDN = 'https://s3.eu-west-2.amazonaws.com/game-assets.fut.gg/27/cdn-data';
const EASYSBC = 'https://api-fc27.easysbc.io';

const POSITIONS = {
  0: 'GK',
  2: 'RWB',
  3: 'RB',
  5: 'CB',
  7: 'LB',
  8: 'LWB',
  10: 'CDM',
  12: 'RM',
  14: 'CM',
  16: 'LM',
  18: 'CAM',
  20: 'CF',
  23: 'RW',
  25: 'ST',
  27: 'LW'
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, timeoutMs = 60000) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return res.json();
    } catch (err) {
      lastError = err;
      await sleep(800 * (attempt + 1));
    }
  }
  throw lastError;
}

function decodeIds(id0, deltas) {
  const ids = new Array(deltas.length + 1);
  let current = Number(id0);
  ids[0] = current;
  for (let i = 0; i < deltas.length; i++) {
    current += Number(deltas[i]);
    ids[i + 1] = current;
  }
  return ids;
}

function decodePriceMap(doc) {
  const ids = decodeIds(doc.id0, doc.d);
  const map = new Map();
  for (let i = 0; i < ids.length; i++) map.set(ids[i], Number(doc.p[i] || 0));
  return map;
}

function byEaId(list) {
  const map = new Map();
  for (const item of list || []) {
    if (item?.eaId != null) map.set(Number(item.eaId), item.name || '');
    if (item?.id != null && !map.has(Number(item.id))) map.set(Number(item.id), item.name || '');
  }
  return map;
}

function recordLiveIndex(players, now) {
  let fodderSum = 0;
  let fodderCnt = 0;
  let metaSum = 0;
  let metaCnt = 0;
  for (const player of players) {
    const price = Number(player.console_bin || 0);
    if (price <= 0) continue;
    if (player.rating >= 83 && player.rating <= 88) {
      fodderSum += price;
      fodderCnt++;
    } else if (player.rating >= 89) {
      metaSum += price;
      metaCnt++;
    }
  }
  const fodderIndex = fodderCnt ? Number((fodderSum / fodderCnt / 100).toFixed(2)) : 100;
  const metaIndex = metaCnt ? Number((metaSum / metaCnt / 1000).toFixed(2)) : 100;
  const overallIndex = Number(((fodderIndex * 0.55) + (metaIndex * 0.45)).toFixed(2));
  db.insertMarketIndex(overallIndex, fodderIndex, metaIndex, now, 'live');
}

async function syncLivePrices() {
  const [ps, pc, pool, core] = await Promise.all([
    fetchJson(`${CDN}/player-prices-ps5.json`),
    fetchJson(`${CDN}/player-prices-pc.json`),
    fetchJson(`${CDN}/streamlined-pool.json`),
    fetchJson(`${CDN}/fc-core-data.json`)
  ]);

  if (!Array.isArray(ps.p) || !Array.isArray(ps.d) || ps.p.length !== pool.o.length) {
    throw new Error('FUT.GG 價格檔同球員池長度唔一致');
  }

  const ids = decodeIds(ps.id0, ps.d);
  const pcMap = decodePriceMap(pc);
  const clubs = byEaId(core.clubs);
  const leagues = byEaId(core.leagues);
  const nations = byEaId(core.nations);
  const rarities = byEaId(core.rarities);
  const directory = db.getDirectoryMap();
  const now = Date.now();
  const players = [];

  for (let i = 0; i < ids.length; i++) {
    const consoleBin = Number(ps.p[i] || 0);
    const pcBin = Number(pcMap.get(ids[i]) || 0);
    if (consoleBin <= 0 && pcBin <= 0) continue;

    const eaId = ids[i];
    const known = directory.get(eaId);
    const rating = Number(pool.o[i] || 0);
    const position = known?.position || POSITIONS[pool.pos[i]] || 'CM';
    const cardType = rarities.get(Number(pool.r[i])) || 'Gold';
    const itemScore = Number(pool.g[i] || 0) || estimateItemScore(rating, cardType, false);

    players.push({
      id: `gg_${eaId}`,
      ea_id: eaId,
      name: known?.name || `${rating} ${cardType || position}`,
      rating,
      position,
      club: clubs.get(Number(pool.cl[i])) || '',
      league: leagues.get(Number(pool.lg[i])) || '',
      nation: nations.get(Number(pool.nat[i])) || '',
      card_type: cardType,
      item_score: itemScore,
      console_bin: consoleBin,
      pc_bin: pcBin || consoleBin,
      avatar_url: known?.avatar_url || `https://assets.easysbc.io/fc27/players/${eaId}.png`
    });
  }

  if (players.length < 5000) {
    throw new Error(`只解析到 ${players.length} 張有價卡，保留原本數據`);
  }

  const applied = db.applyLiveMarket(players, now);
  db.purgeSimulatedPlayers();
  recordLiveIndex(players, now);
  db.setSourceStatus(
    'futgg_prices',
    'ONLINE',
    `FUT.GG 實時市價 ${applied.upserted.toLocaleString()} 張（今次變價 ${applied.changed.toLocaleString()}）`,
    ''
  );
  return { ok: true, ...applied };
}

function toMillis(value) {
  const n = Number(value || 0);
  if (!n) return 0;
  return n < 1e12 ? n * 1000 : n;
}

async function syncLiveSbcs() {
  const list = await fetchJson(`${EASYSBC}/sbc-sets?page=1&limit=100`);
  if (!Array.isArray(list)) throw new Error('EasySBC SBC 清單格式不符');

  const now = Date.now();
  const seen = new Set();
  let count = 0;

  for (const sbc of list) {
    if (!sbc?.name || sbc.isHidden || seen.has(sbc.id)) continue;
    seen.add(sbc.id);
    const ratingHits = String(sbc.name).match(/\d{2}(?=\+)/g) || [];
    db.upsertSbc({
      id: `esbc_${sbc.id}`,
      name: sbc.name,
      description: sbc.description || '',
      tag: sbc.categoryName || 'SBC',
      expires_at: toMillis(sbc.endTime),
      repeatable: Boolean(sbc.repeatable) || sbc.repeatabilityMode === 'UNLIMITED' || sbc.repeatabilityMode === 'REFRESH',
      console_cost: Number(sbc.psPrice || 0),
      pc_cost: Number(sbc.pcPrice || sbc.psPrice || 0),
      rewards: (sbc.rewards || []).map((reward) => ({
        type: reward.type || 'reward',
        name: reward.name || reward.shortName || 'Reward',
        untradeable: Boolean(reward.untradeable)
      })),
      requirements: {
        kind: sbc.kind || '',
        challenges: Number(sbc.sbcsCount || 0),
        repeatabilityMode: sbc.repeatabilityMode || '',
        image: sbc.imageURL || ''
      },
      target_ratings: ratingHits.map(Number),
      source: 'live',
      updated_at: now
    });
    count++;
  }

  if (count > 0) db.purgeSimulatedSbcs();
  db.setSourceStatus('easysbc', 'ONLINE', `EasySBC 現時 ${count} 個 SBC（含 Console / PC 最平解法）`, '');
  return { ok: true, count };
}

async function fetchPlayerPage(page) {
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await fetchJson(`${EASYSBC}/players?page=${page}&limit=24`, 20000);
    } catch (err) {
      lastError = err;
      await sleep(500 * (attempt + 1));
    }
  }
  throw lastError;
}

async function syncPlayerDirectory(onProgress) {
  const age = Date.now() - Number(db.getSetting('directory_synced_at') || 0);
  const cached = db.directoryCount();
  if (cached > 15000 && age < 12 * 60 * 60 * 1000) {
    db.setSourceStatus('easysbc_players', 'ONLINE', `已快取 ${cached.toLocaleString()} 個球員名稱`, '');
    return { ok: true, skipped: true, count: cached };
  }

  const first = await fetchPlayerPage(1);
  const totalPages = Number(first.totalPages || 1);
  let finished = 0;

  const consume = (payload) => {
    const rows = (payload.players || [])
      .filter((player) => player?.resourceId && player.name)
      .map((player) => ({
        ea_id: Number(player.resourceId),
        name: player.name,
        position: player.preferredPosition || (player.positions && player.positions[0]) || '',
        avatar_url: player.playerUrl || `https://assets.easysbc.io/fc27/players/${player.resourceId}.png`
      }));
    if (rows.length) db.saveDirectory(rows);
    finished++;
    if (onProgress && (finished === 1 || finished % 40 === 0 || finished === totalPages)) {
      onProgress(finished, totalPages);
    }
  };

  consume(first);
  let cursor = 2;
  const workers = Array.from({ length: 4 }, async () => {
    while (cursor <= totalPages) {
      const page = cursor++;
      const payload = await fetchPlayerPage(page);
      consume(payload);
    }
  });
  await Promise.all(workers);

  db.setSetting('directory_synced_at', String(Date.now()));
  const count = db.directoryCount();
  db.setSourceStatus('easysbc_players', 'ONLINE', `已同步 ${count.toLocaleString()} 個球員名稱`, '');
  return { ok: true, count, pages: totalPages };
}

module.exports = {
  syncLivePrices: () => exclusive(syncLivePrices),
  syncLiveSbcs: () => exclusive(syncLiveSbcs),
  syncPlayerDirectory: (onProgress) => exclusive(() => syncPlayerDirectory(onProgress))
};
