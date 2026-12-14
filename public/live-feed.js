// Browser-side live feed for GitHub Pages. Reads the same public price files as the Node server.
window.FCLiveFeed = (function () {
  const CDN = 'https://s3.eu-west-2.amazonaws.com/game-assets.fut.gg/27/cdn-data';
  const EASYSBC = 'https://api-fc27.easysbc.io';
  const NAME_KEY = 'fc27_card_directory_v1';
  const POSITIONS = {
    0: 'GK', 2: 'RWB', 3: 'RB', 5: 'CB', 7: 'LB', 8: 'LWB',
    10: 'CDM', 12: 'RM', 14: 'CM', 16: 'LM', 18: 'CAM', 20: 'CF',
    23: 'RW', 25: 'ST', 27: 'LW'
  };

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

  function byEaId(list) {
    const map = new Map();
    for (const item of list || []) {
      if (item && item.eaId != null) map.set(Number(item.eaId), item.name || '');
    }
    return map;
  }

  function readNames() {
    try {
      const saved = JSON.parse(localStorage.getItem(NAME_KEY) || 'null');
      return saved && saved.names ? saved.names : {};
    } catch {
      return {};
    }
  }

  function writeNames(names) {
    try {
      localStorage.setItem(NAME_KEY, JSON.stringify({ syncedAt: Date.now(), names }));
    } catch { /* quota */ }
  }

  async function fetchMarket() {
    const [ps, pc, pool, core] = await Promise.all([
      fetch(`${CDN}/player-prices-ps5.json`).then((r) => r.json()),
      fetch(`${CDN}/player-prices-pc.json`).then((r) => r.json()),
      fetch(`${CDN}/streamlined-pool.json`).then((r) => r.json()),
      fetch(`${CDN}/fc-core-data.json`).then((r) => r.json())
    ]);
    const ids = decodeIds(ps.id0, ps.d);
    const pcIds = decodeIds(pc.id0, pc.d);
    const pcMap = new Map();
    pcIds.forEach((id, i) => pcMap.set(id, Number(pc.p[i] || 0)));
    const clubs = byEaId(core.clubs);
    const leagues = byEaId(core.leagues);
    const nations = byEaId(core.nations);
    const rarities = byEaId(core.rarities);
    const names = readNames();
    const now = Date.now();
    const players = [];

    for (let i = 0; i < ids.length; i++) {
      const consoleBin = Number(ps.p[i] || 0);
      const pcBin = Number(pcMap.get(ids[i]) || 0);
      if (consoleBin <= 0 && pcBin <= 0) continue;
      const eaId = ids[i];
      const known = names[String(eaId)];
      const rating = Number(pool.o[i] || 0);
      const position = (known && known[1]) || POSITIONS[pool.pos[i]] || 'CM';
      const cardType = rarities.get(Number(pool.r[i])) || 'Gold';
      players.push({
        id: `gg_${eaId}`,
        ea_id: eaId,
        name: (known && known[0]) || `${rating} ${cardType || position}`,
        rating,
        position,
        club: clubs.get(Number(pool.cl[i])) || '',
        league: leagues.get(Number(pool.lg[i])) || '',
        nation: nations.get(Number(pool.nat[i])) || '',
        card_type: cardType,
        item_score: Number(pool.g[i] || 0),
        console_bin: consoleBin,
        pc_bin: pcBin || consoleBin,
        avatar_url: `https://assets.easysbc.io/fc27/players/${eaId}.png`,
        source: 'live',
        snapshots: [{ ts: now, console_bin: consoleBin, pc_bin: pcBin || consoleBin, source: 'live' }]
      });
    }

    const sbcRes = await fetch(`${EASYSBC}/sbc-sets?page=1&limit=100`);
    const sbcList = sbcRes.ok ? await sbcRes.json() : [];
    const sbcs = (Array.isArray(sbcList) ? sbcList : []).filter((s) => s && s.name && !s.isHidden).map((s) => ({
      id: `esbc_${s.id}`,
      name: s.name,
      description: s.description || '',
      tag: s.categoryName || 'SBC',
      expires_at: Number(s.endTime || 0) < 1e12 ? Number(s.endTime || 0) * 1000 : Number(s.endTime || 0),
      repeatable: Boolean(s.repeatable) || s.repeatabilityMode === 'UNLIMITED' || s.repeatabilityMode === 'REFRESH',
      console_cost: Number(s.psPrice || 0),
      pc_cost: Number(s.pcPrice || 0),
      rewards: (s.rewards || []).map((reward) => ({ type: reward.type, name: reward.name, untradeable: Boolean(reward.untradeable) })),
      requirements: { repeatabilityMode: s.repeatabilityMode || '' },
      target_ratings: (String(s.name).match(/\d{2}(?=\+)/g) || []).map(Number),
      source: 'live'
    }));

    return {
      generatedAt: now,
      liveFeed: true,
      players,
      sbcs,
      indices: [],
      sources: [
        { source_key: 'futgg_prices', status: 'ONLINE', detail: `瀏覽器直讀 ${players.length.toLocaleString()} 張實時市價` },
        { source_key: 'easysbc', status: 'ONLINE', detail: `${sbcs.length} 個 SBC 最平解法` }
      ]
    };
  }

  async function hydrateNames(snapshot, onUpdate) {
    if (!snapshot?.players) return;
    const names = readNames();
    const totalPages = 882;
    let page = 1;
    const apply = () => {
      for (const player of snapshot.players) {
        const known = names[String(player.ea_id)];
        if (!known) continue;
        player.name = known[0];
        if (known[1]) player.position = known[1];
      }
      if (onUpdate) onUpdate();
    };
    if (Object.keys(names).length > 1000) apply();

    while (page <= totalPages) {
      try {
        const res = await fetch(`${EASYSBC}/players?page=${page}&limit=24`);
        if (!res.ok) break;
        const data = await res.json();
        const pages = Number(data.totalPages || totalPages);
        for (const player of data.players || []) {
          if (!player.resourceId || !player.name) continue;
          names[String(player.resourceId)] = [player.name, player.preferredPosition || ''];
        }
        if (page % 40 === 0) {
          writeNames(names);
          apply();
        }
        if (page >= pages) break;
        page++;
      } catch {
        break;
      }
    }
    writeNames(names);
    apply();

    const missing = snapshot.players.filter((player) => /^\d{2}\s/.test(player.name));
    let index = 0;
    async function fillOne() {
      while (index < missing.length) {
        const player = missing[index++];
        try {
          const res = await fetch(`${EASYSBC}/players/${player.ea_id}`);
          if (!res.ok) continue;
          const data = await res.json();
          if (!data?.name) continue;
          const ids = [player.ea_id, data.resourceId, ...(data.alternativeVersions || []).map((v) => v.resourceId)];
          for (const id of ids) {
            if (id) names[String(id)] = [data.name, id === player.ea_id ? (data.preferredPosition || '') : ''];
          }
        } catch { /* keep the card type label until the next pass */ }
      }
    }
    await Promise.all(Array.from({ length: 4 }, fillOne));
    writeNames(names);
    apply();
  }

  return { fetchMarket, hydrateNames };
})();
