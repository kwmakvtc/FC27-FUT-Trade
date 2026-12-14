// Client-side fallback engine for GitHub Pages static hosting (when no Node.js backend is running)
window.FCStaticEngine = (function () {
  const EA_TAX_RATE = 0.05;
  const TIMEFRAMES = {
    '30m': 30 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '12h': 12 * 60 * 60 * 1000,
    '24h': 24 * 60 * 60 * 1000
  };
  const WATCHLIST_KEY = 'fc27_fut_watchlist_v1';

  let snapshot = null;
  let simEnabled = true;

  function roundToEaStep(price) {
    const p = Math.max(200, Math.round(Number(price) || 0));
    if (p < 1000) return Math.round(p / 50) * 50;
    if (p < 10000) return Math.round(p / 100) * 100;
    if (p < 50000) return Math.round(p / 250) * 250;
    if (p < 100000) return Math.round(p / 500) * 500;
    if (p < 1000000) return Math.round(p / 1000) * 1000;
    return Math.round(p / 5000) * 5000;
  }

  function calcNetFlip(buyPrice, sellPrice) {
    const buy = Math.max(0, Number(buyPrice) || 0);
    const sell = Math.max(0, Number(sellPrice) || 0);
    const tax = Math.round(sell * EA_TAX_RATE);
    const netRevenue = sell - tax;
    const netProfit = netRevenue - buy;
    const roiPct = buy > 0 ? Number(((netProfit / buy) * 100).toFixed(2)) : 0;
    const breakEven = buy > 0 ? roundToEaStep(Math.ceil(buy / (1 - EA_TAX_RATE))) : 0;
    return { buy, sell, tax, netRevenue, netProfit, roiPct, breakEven };
  }

  function computeMetrics(p, tfKey, platform, now) {
    const windowMs = TIMEFRAMES[tfKey] || TIMEFRAMES['24h'];
    const cutoff = now - windowMs;
    const field = platform === 'pc' ? 'pc_bin' : 'console_bin';
    const currentPrice = Number(p[field] || p.console_bin || 0);
    const otherPrice = Number(p[platform === 'pc' ? 'console_bin' : 'pc_bin'] || currentPrice);
    const allSnaps = (p.snapshots || []).filter((s) => Number(s[field]) > 0).sort((a, b) => a.ts - b.ts);
    const windowSnaps = allSnaps.filter((s) => s.ts >= cutoff);
    const usable = windowSnaps.length >= 2 ? windowSnaps : allSnaps;
    const prices = usable.map((s) => Number(s[field]));
    if (currentPrice > 0 && (prices.length === 0 || prices[prices.length - 1] !== currentPrice)) {
      prices.push(currentPrice);
    }

    const openPrice = prices[0] || currentPrice;
    const highPrice = prices.length ? Math.max(...prices) : currentPrice;
    const lowPrice = prices.length ? Math.min(...prices) : currentPrice;
    const avgPrice = prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : currentPrice;
    const changeCoins = currentPrice - openPrice;
    const changePct = openPrice > 0 ? Number(((changeCoins / openPrice) * 100).toFixed(2)) : 0;
    const volatilityPct = avgPrice > 0 ? Number((((highPrice - lowPrice) / avgPrice) * 100).toFixed(2)) : 0;

    const minP = Number(p.min_price || 0);
    const maxP = Number(p.max_price || 0);
    const rangePct = maxP > minP ? Number(Math.max(0, Math.min(100, ((currentPrice - minP) / (maxP - minP)) * 100)).toFixed(1)) : 50;
    const crossSpreadPct = currentPrice > 0 && otherPrice > 0
      ? Number(((Math.abs(currentPrice - otherPrice) / Math.min(currentPrice, otherPrice)) * 100).toFixed(2))
      : 0;

    const meanTarget = roundToEaStep(Math.max(avgPrice, lowPrice + (highPrice - lowPrice) * 0.78, currentPrice));
    const suggestedBuy = currentPrice <= avgPrice ? currentPrice : roundToEaStep(Math.min(currentPrice, avgPrice * 0.96));
    const suggestedSell = Math.max(meanTarget, roundToEaStep(suggestedBuy * 1.09));
    const flip = calcNetFlip(suggestedBuy, suggestedSell);
    const instantFlip = calcNetFlip(currentPrice, highPrice);

    let score = 0;
    score += Math.min(35, Math.max(0, instantFlip.roiPct * 2.2));
    const belowAvgPct = avgPrice > 0 ? ((avgPrice - currentPrice) / avgPrice) * 100 : 0;
    score += Math.min(25, Math.max(0, belowAvgPct * 2.5));
    score += Math.min(20, Math.max(0, (volatilityPct - 5) * 1.2));
    if (rangePct < 20) score += 10;
    if (p.rating >= 83 && p.rating <= 89) score += 10;
    if (currentPrice <= 350 || rangePct > 95) score -= 25;
    const tradeScore = Math.max(0, Math.min(100, Math.round(score)));

    let signal = 'HOLD';
    if (belowAvgPct >= 3 && instantFlip.roiPct >= 4 && tradeScore >= 55) signal = 'STRONG_BUY';
    else if (volatilityPct >= 10 && instantFlip.roiPct >= 3) signal = 'SWING';
    else if (crossSpreadPct >= 14) signal = 'ARB_SPREAD';
    else if (changePct >= 5 && belowAvgPct < 0) signal = 'BREAKOUT';

    const spanMs = usable.length >= 2 ? (usable[usable.length - 1].ts - usable[0].ts) : 0;
    return {
      timeframe: tfKey,
      platform,
      currentPrice,
      otherPrice,
      openPrice,
      highPrice,
      lowPrice,
      avgPrice,
      changeCoins,
      changePct,
      volatilityPct,
      rangePct,
      crossSpreadPct,
      suggestedBuy,
      suggestedSell,
      netProfit: instantFlip.netProfit > 0 ? instantFlip.netProfit : flip.netProfit,
      netRoiPct: instantFlip.netProfit > 0 ? instantFlip.roiPct : flip.roiPct,
      breakEven: calcNetFlip(currentPrice, currentPrice).breakEven,
      tradeScore,
      signal,
      snapshotCount: windowSnaps.length,
      spanMinutes: Math.round(spanMs / 60000),
      hasFullWindow: windowSnaps.length >= 2 && spanMs >= windowMs * 0.5,
      sparkline: prices.slice(-28)
    };
  }

  async function init(onTick) {
    if (window.FCLiveFeed) {
      try {
        snapshot = await window.FCLiveFeed.fetchMarket();
        simEnabled = false;
        window.FCLiveFeed.hydrateNames(snapshot, () => { if (onTick) onTick(Date.now()); });
        setInterval(async () => {
          try {
            const next = await window.FCLiveFeed.fetchMarket();
            const prev = new Map((snapshot.players || []).map((p) => [p.id, p]));
            const now = Date.now();
            for (const player of next.players) {
              const old = prev.get(player.id);
              if (!old) continue;
              player.name = old.name && !/^\d{2}\s/.test(old.name) ? old.name : player.name;
              player.position = old.position || player.position;
              player.snapshots = old.snapshots || [];
              if (old.console_bin !== player.console_bin || old.pc_bin !== player.pc_bin) {
                player.snapshots.push({ ts: now, console_bin: player.console_bin, pc_bin: player.pc_bin, source: 'live' });
              }
            }
            snapshot.players = next.players;
            snapshot.sbcs = next.sbcs;
            snapshot.generatedAt = now;
            if (onTick) onTick(now);
          } catch { /* keep the last live board */ }
        }, 3 * 60 * 1000);
        return;
      } catch (err) {
        console.warn('Live feed unavailable, using snapshot', err);
      }
    }

    const res = await fetch('./data/snapshot.json');
    if (!res.ok) throw new Error('Missing ./data/snapshot.json');
    snapshot = await res.json();

    // Shift snapshot timestamps cleanly if static build is older so 30m/4h/12h/24h tabs stay responsive
    const age = Date.now() - (snapshot.generatedAt || Date.now());
    if (age > 60000) {
      snapshot.players.forEach((p) => {
        (p.snapshots || []).forEach((s) => { s.ts += age; });
      });
      (snapshot.indices || []).forEach((idx) => { idx.ts += age; });
      snapshot.generatedAt = Date.now();
    }

    setInterval(() => {
      if (!simEnabled || !snapshot) return;
      const now = Date.now();
      let fSum = 0, fCnt = 0, mSum = 0, mCnt = 0;
      for (const p of snapshot.players) {
        if (p.rating >= 83 && p.rating <= 88) { fSum += p.console_bin; fCnt++; }
        else if (p.rating >= 89) { mSum += p.console_bin; mCnt++; }
        if (p.source === 'live' || Math.random() > 0.35) continue;
        const drift = (Math.random() - 0.495) * 0.05;
        const minP = Math.max(400, p.min_price || 400);
        const maxP = Math.max(minP * 2, p.max_price || 15000000);
        p.console_bin = roundToEaStep(Math.max(minP, Math.min(maxP, p.console_bin * (1 + drift))));
        p.pc_bin = roundToEaStep(Math.max(minP, Math.min(maxP, p.pc_bin * (1 + drift))));
        p.snapshots = [...(p.snapshots || []).slice(-47), { ts: now, console_bin: p.console_bin, pc_bin: p.pc_bin, source: 'sim' }];
      }
      const fIdx = fCnt ? Number((fSum / fCnt / 100).toFixed(2)) : 100;
      const mIdx = mCnt ? Number((mSum / mCnt / 1000).toFixed(2)) : 100;
      snapshot.indices = [...(snapshot.indices || []).slice(-95), {
        ts: now,
        overall_index: Number(((fIdx * 0.55) + (mIdx * 0.45)).toFixed(2)),
        fodder_index: fIdx,
        meta_index: mIdx
      }];
      if (onTick) onTick(now);
    }, 10000);
  }

  function getWatchlist() {
    try {
      const ids = JSON.parse(localStorage.getItem(WATCHLIST_KEY) || '[]');
      return ids.map((w) => {
        const p = snapshot.players.find((x) => x.id === w.player_id);
        if (!p) return null;
        return { ...w, ...p, player_id: p.id };
      }).filter(Boolean);
    } catch { return []; }
  }

  function saveWatchlist(list) {
    localStorage.setItem(WATCHLIST_KEY, JSON.stringify(list));
  }

  function handleRequest(urlStr, opts = {}) {
    const u = new URL(urlStr, location.href);
    const pName = u.pathname.replace(/.*\/api/, '/api');
    const q = u.searchParams;
    const platform = q.get('platform') === 'pc' ? 'pc' : 'console';
    const liveOnly = q.get('liveOnly') === '1';
    const now = Date.now();

    const pool = (snapshot?.players || []).filter((p) => !liveOnly || p.source === 'live');
    const enrich = (tf) => pool.map((p) => {
      const metrics = computeMetrics(p, tf, platform, now);
      return {
        ...p,
        coins_per_point: p.item_score > 0 && metrics.currentPrice > 0 ? Number((metrics.currentPrice / p.item_score).toFixed(2)) : 0,
        metrics
      };
    });

    if (pName === '/api/health') {
      return {
        ok: true,
        simMode: simEnabled,
        totalPlayers: snapshot.players.length,
        livePlayers: snapshot.players.filter((p) => p.source === 'live').length,
        totalSbcs: snapshot.sbcs.length,
        sources: [
          ...(snapshot.sources || []),
          { source_key: 'github_pages', status: 'ONLINE', detail: '靜態網頁模式 (由 GitHub Actions 定時更新快照 + 瀏覽器實時模擬)' }
        ]
      };
    }

    if (pName === '/api/overview') {
      const items = enrich('24h');
      const gain = [...items].sort((a, b) => b.metrics.changePct - a.metrics.changePct);
      const loss = [...items].sort((a, b) => a.metrics.changePct - b.metrics.changePct);
      const indices = snapshot.indices || [];
      const latest = indices[indices.length - 1] || { overall_index: 100, fodder_index: 100, meta_index: 100 };
      const first = indices[0] || latest;
      const cheapestFloor = {};
      for (let ovr = 83; ovr <= 90; ovr++) {
        const list = items.filter((x) => x.rating === ovr && x.metrics.currentPrice > 0)
          .sort((a, b) => a.metrics.currentPrice - b.metrics.currentPrice);
        if (list.length) cheapestFloor[ovr] = [{ ...list[0], price: list[0].metrics.currentPrice }];
      }
      return {
        platform,
        totalPlayers: items.length,
        livePlayers: items.filter((x) => x.source === 'live').length,
        indices: {
          latest,
          changePct: first.overall_index > 0 ? Number((((latest.overall_index - first.overall_index) / first.overall_index) * 100).toFixed(2)) : 0,
          series: indices
        },
        topGainers: gain.slice(0, 8),
        topLosers: loss.slice(0, 8),
        cheapestFloor,
        sbcCount: snapshot.sbcs.length,
        sources: snapshot.sources || [],
        tickerTape: [...items].filter((p) => p.metrics.currentPrice > 0).sort((a, b) => b.rating - a.rating || b.metrics.currentPrice - a.metrics.currentPrice).slice(0, 24).map((p) => ({
          id: p.id, name: p.name, rating: p.rating, position: p.position,
          price: p.metrics.currentPrice, changePct: p.metrics.changePct, source: p.source
        }))
      };
    }

    function sortItems(list, sortKey = 'rating', dirStr = 'desc') {
      const dir = dirStr === 'asc' ? 1 : -1;
      const keyMap = {
        rank: (x) => Number(x.tradeRank || 0),
        name: (x) => String(x.name || ''),
        rating: (x) => Number(x.rating || 0) * 1e7 + Number(x.metrics?.currentPrice || 0),
        price: (x) => Number(x.metrics?.currentPrice || 0),
        rangeAvg: (x) => Number(x.metrics?.avgPrice || 0),
        rangePct: (x) => Number(x.metrics?.rangePct || 0),
        change: (x) => Number(x.metrics?.changePct || 0),
        changePct: (x) => Number(x.metrics?.changePct || 0),
        trend: (x) => Number(x.metrics?.changePct || 0),
        volatility: (x) => Number(x.metrics?.volatilityPct || 0),
        volatilityPct: (x) => Number(x.metrics?.volatilityPct || 0),
        suggestedBuy: (x) => Number(x.metrics?.suggestedBuy || 0),
        tradeScore: (x) => Number(x.metrics?.tradeScore || 0) * 1000 + Number(x.metrics?.netRoiPct || 0),
        profit: (x) => Number(x.metrics?.netProfit || 0),
        netProfit: (x) => Number(x.metrics?.netProfit || 0),
        roi: (x) => Number(x.metrics?.netRoiPct || 0),
        itemScore: (x) => Number(x.coins_per_point || 999999)
      };
      const getter = keyMap[sortKey] || keyMap.rating;
      return [...list].sort((a, b) => {
        const va = getter(a);
        const vb = getter(b);
        if (typeof va === 'string') return va.localeCompare(vb) * dir;
        return (va - vb) * dir;
      });
    }

    if (pName === '/api/market') {
      let items = enrich('24h');
      const search = (q.get('search') || '').trim().toLowerCase();
      const minRating = Number(q.get('minRating') || 0);
      const pos = (q.get('position') || '').toUpperCase();
      const sort = q.get('sort') || 'rating';
      const dir = q.get('dir') === 'asc' ? 'asc' : 'desc';
      if (search) items = items.filter((p) => p.name.toLowerCase().includes(search) || (p.club || '').toLowerCase().includes(search) || (p.league || '').toLowerCase().includes(search));
      if (minRating > 0) items = items.filter((p) => p.rating >= minRating);
      if (pos) items = items.filter((p) => p.position.toUpperCase() === pos);
      items = sortItems(items, sort, dir);
      return { total: items.length, items: items.slice(0, 100) };
    }

    if (pName === '/api/trading') {
      const tf = q.get('timeframe') || '30m';
      const signal = (q.get('signal') || '').toUpperCase();
      const minRating = Number(q.get('minRating') || 80);
      const sort = q.get('sort') || 'tradeScore';
      const dir = q.get('dir') === 'asc' ? 'asc' : 'desc';
      let items = enrich(tf).filter((p) => p.rating >= minRating);
      if (signal) items = items.filter((p) => p.metrics.signal === signal);
      items = sortItems(items, 'tradeScore', 'desc').map((item, idx) => ({ ...item, tradeRank: idx + 1 }));
      if (sort !== 'tradeScore' || dir !== 'desc') {
        items = sortItems(items, sort, dir);
      }
      const maxSpanMinutes = items.reduce((m, x) => Math.max(m, x.metrics.spanMinutes || 0), 0);
      return {
        timeframe: tf,
        totalCandidates: items.length,
        coverage: { maxSpanMinutes, hasLiveData: items.some((x) => x.source === 'live') },
        opportunities: items.slice(0, 60)
      };
    }

    if (pName === '/api/cheapest') {
      const items = enrich('24h');
      const tiers = [];
      const minOvr = Number(q.get('minOvr') || 81);
      const maxOvr = Number(q.get('maxOvr') || 93);
      for (let ovr = minOvr; ovr <= maxOvr; ovr++) {
        const list = items.filter((x) => x.rating === ovr && x.metrics.currentPrice > 0)
          .sort((a, b) => a.metrics.currentPrice - b.metrics.currentPrice)
          .slice(0, 5)
          .map((x) => ({ ...x, price: x.metrics.currentPrice }));
        if (list.length) {
          tiers.push({
            rating: ovr,
            cheapestPrice: list[0].price,
            itemScore: list[0].item_score,
            coinsPerPoint: list[0].coins_per_point,
            players: list
          });
        }
      }
      const best = [...tiers].filter((t) => t.coinsPerPoint > 0).sort((a, b) => a.coinsPerPoint - b.coinsPerPoint)[0];
      return {
        bestItemScoreRating: best?.rating || null,
        bestCoinsPerPoint: best?.coinsPerPoint || null,
        tiers
      };
    }

    if (pName === '/api/sbcs') return { sbcs: snapshot.sbcs || [] };

    if (pName.startsWith('/api/players/') && pName.endsWith('/history')) {
      const id = decodeURIComponent(pName.split('/')[3]);
      const p = snapshot.players.find((x) => x.id === id);
      const tf = q.get('timeframe') || '24h';
      const metrics = computeMetrics(p, tf, platform, now);
      const since = now - (TIMEFRAMES[tf] || TIMEFRAMES['24h']);
      const snaps = (p.snapshots || []).filter((s) => s.ts >= since);
      return { player: p, metrics, snapshots: snaps.length >= 2 ? snaps : (p.snapshots || []) };
    }

    if (pName === '/api/tax') return calcNetFlip(q.get('buy'), q.get('sell'));

    if (pName === '/api/watchlist') {
      if (opts.method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        const list = JSON.parse(localStorage.getItem(WATCHLIST_KEY) || '[]').filter((x) => x.player_id !== body.playerId);
        list.unshift({ player_id: body.playerId, target_buy: body.targetBuy || 0, target_sell: body.targetSell || 0 });
        saveWatchlist(list);
      }
      return { items: getWatchlist() };
    }

    if (pName.startsWith('/api/watchlist/') && opts.method === 'DELETE') {
      const id = decodeURIComponent(pName.split('/')[3]);
      const list = JSON.parse(localStorage.getItem(WATCHLIST_KEY) || '[]').filter((x) => x.player_id !== id);
      saveWatchlist(list);
      return { ok: true };
    }

    if (pName === '/api/settings/sim' && opts.method === 'POST') {
      simEnabled = Boolean(JSON.parse(opts.body || '{}').enabled);
      return { ok: true, simMode: simEnabled };
    }

    if (pName === '/api/sync/refresh') return { ok: true };

    return { ok: true };
  }

  return { init, handleRequest };
})();
