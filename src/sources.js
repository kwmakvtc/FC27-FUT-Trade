const vm = require('node:vm');
const db = require('./db');
const { roundToEaStep, estimateItemScore } = require('./analytics');

const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9'
};

// Realistic FC27 baseline coin bands by OVR rating (used only when live price isn't synced yet)
const OVR_PRICE_BAND = {
  91: { floor: 65000, ceiling: 1800000, meta: 420000 },
  90: { floor: 24000, ceiling: 650000, meta: 120000 },
  89: { floor: 14500, ceiling: 280000, meta: 52000 },
  88: { floor: 8400, ceiling: 160000, meta: 22000 },
  87: { floor: 4800, ceiling: 95000, meta: 12000 },
  86: { floor: 3500, ceiling: 55000, meta: 7500 },
  85: { floor: 1700, ceiling: 32000, meta: 4200 },
  84: { floor: 700, ceiling: 14000, meta: 2100 },
  83: { floor: 650, ceiling: 8500, meta: 1400 },
  82: { floor: 600, ceiling: 4500, meta: 950 },
  81: { floor: 550, ceiling: 3200, meta: 800 },
  80: { floor: 500, ceiling: 2500, meta: 700 }
};

function deterministicHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function estimateBaselinePrices(item) {
  const ovr = Math.max(80, Math.min(91, Number(item.overallRating || item.rating || 80)));
  const band = OVR_PRICE_BAND[ovr] || OVR_PRICE_BAND[80];
  const h = deterministicHash(String(item.id || item.name));
  const pace = Number(item.stats?.pac?.value || 72);
  const pos = item.position?.shortLabel || item.position || 'CM';
  const isFodderTier = (h % 3 === 0) || (pace < 76 && ovr <= 89);

  let consoleBin;
  if (isFodderTier) {
    // Near rating fodder floor with subtle variance
    consoleBin = roundToEaStep(band.floor * (1 + (h % 28) / 100));
  } else {
    const paceBoost = pace >= 88 ? 2.2 : pace >= 82 ? 1.4 : 0.9;
    const posBoost = (pos === 'ST' || pos === 'CAM' || pos === 'LW' || pos === 'RW' || pos === 'CB') ? 1.25 : 0.95;
    const raw = band.floor + ((band.meta - band.floor) * ((h % 100) / 100) * paceBoost * posBoost);
    consoleBin = roundToEaStep(Math.min(band.ceiling, Math.max(band.floor, raw)));
  }

  const pcSpread = 1 + (((h % 19) - 6) / 100); // -6% to +12% PC spread
  const pcBin = roundToEaStep(Math.max(band.floor, consoleBin * pcSpread));
  const minPrice = roundToEaStep(Math.max(400, band.floor * 0.72));
  const maxPrice = roundToEaStep(Math.max(consoleBin * 2.4, band.ceiling));

  return { consoleBin, pcBin, minPrice, maxPrice };
}

/**
 * Fetch official EA Sports FC players across ratings 80-91 via drop-api.ea.com (no Cloudflare).
 */
async function syncEaRatingsCatalog() {
  const offsets = [0, 75, 150, 225, 300, 400, 500, 600, 700];
  let totalUpserted = 0;

  try {
    for (const offset of offsets) {
      const url = `https://drop-api.ea.com/rating/ea-sports-fc?locale=en&limit=28&offset=${offset}`;
      const res = await fetch(url, { headers: { 'Accept': 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`EA API HTTP ${res.status}`);
      const data = await res.json();
      const items = data.items || [];

      for (const item of items) {
        const name = item.commonName || `${item.firstName || ''} ${item.lastName || ''}`.trim();
        if (!name) continue;
        const { consoleBin, pcBin, minPrice, maxPrice } = estimateBaselinePrices(item);
        const cardType = item.overallRating >= 90 ? 'Gold Rare' : 'Gold';
        db.upsertPlayer({
          id: `ea_${item.id}`,
          ea_id: item.id,
          name,
          rating: item.overallRating,
          position: item.position?.shortLabel || 'CM',
          club: item.team?.label || '',
          league: item.leagueName || '',
          nation: item.nationality?.label || '',
          card_type: cardType,
          is_holo: false,
          item_score: estimateItemScore(item.overallRating, cardType, false),
          min_price: minPrice,
          max_price: maxPrice,
          console_bin: consoleBin,
          pc_bin: pcBin,
          avatar_url: item.avatarUrl || '',
          shield_url: item.shieldUrl || '',
          source: 'sim',
          source_name: 'EA Official Catalog + Baseline',
          updated_at: Date.now()
        });
        totalUpserted++;
      }
    }

    db.setSourceStatus('ea_drop_api', 'ONLINE', `已載入 ${totalUpserted} 名 EA 官方球員資料`, '');
    return { ok: true, count: totalUpserted };
  } catch (err) {
    db.setSourceStatus('ea_drop_api', 'ERROR', '無法連接 EA Drop API', err.message);
    return { ok: false, error: err.message };
  }
}

function extractNextF(html) {
  const pushed = [];
  const sandbox = { self: { __next_f: { push: (x) => pushed.push(x) } } };
  const re = /<script[^>]*>(self\.__next_f\.push\([\s\S]*?\))<\/script>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    try { vm.runInNewContext(m[1], sandbox); } catch { /* ignore malformed inline chunk */ }
  }
  return pushed.filter((x) => Array.isArray(x) && typeof x[1] === 'string').map((x) => x[1]).join('\n');
}

function extractBalancedJson(str, key) {
  const idx = str.indexOf(`${key}:`);
  if (idx === -1) return null;
  let start = idx + key.length + 1;
  while (start < str.length && /\s/.test(str[start])) start++;
  const open = str[start];
  const close = open === '[' ? ']' : open === '{' ? '}' : null;
  if (!close) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < str.length; i++) {
    const ch = str[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\') { if (inStr) esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(str.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

let futwizCooldownUntil = 0;

/**
 * Politely poll FUTWIZ FC27 SSR pages. Never bypasses Cloudflare; backs off cleanly if 403/cf-mitigated.
 */
async function pollFutwizLive(force = false) {
  const now = Date.now();
  if (!force && now < futwizCooldownUntil) {
    return { ok: false, skipped: true, reason: 'cooldown' };
  }

  let livePlayersCount = 0;
  let liveSbcsCount = 0;

  try {
    const pRes = await fetch('https://www.futwiz.com/en/fc27/players', {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(10000)
    });
    const cfP = pRes.headers.get('cf-mitigated');
    if (pRes.status === 403 || cfP) {
      futwizCooldownUntil = now + 15 * 60 * 1000;
      db.setSourceStatus('futwiz', 'CLOUDFLARE_GATED', '受 Cloudflare 保護限制，請用瀏覽器插件同步實時價錢', `HTTP ${pRes.status}`);
      return { ok: false, gated: true };
    }
    const pHtml = await pRes.text();
    const pNext = extractNextF(pHtml);
    const initialPlayers = extractBalancedJson(pNext, '"initialPlayers"') || [];
    for (const p of initialPlayers) {
      const consoleBin = Number(p.prices?.console?.bin || 0);
      const pcBin = Number(p.prices?.pc?.bin || 0);
      if (!consoleBin && !pcBin) continue;
      const id = `fw_${p.line_id}`;
      const avatar = p.images?.square_path
        ? `https://cdn.futwiz.com/assets/img/fc27/${p.images.square_path}`
        : '';
      const shield = p.images?.card_path
        ? `https://cdn.futwiz.com/assets/img/fc27/${p.images.card_path}`
        : '';
      db.upsertPlayer({
        id,
        ea_id: p.pid || 0,
        name: p.common_name || p.builder_name || `${p.fname} ${p.lname}`.trim(),
        rating: p.rating,
        position: p.position || 'CM',
        club: p.club ? `Club #${p.club}` : '',
        league: p.league ? `League #${p.league}` : '',
        nation: p.nation ? `Nation #${p.nation}` : '',
        card_type: typeof p.card === 'object' && p.card?.name ? p.card.name : 'Special',
        is_holo: Boolean(p.is_holo),
        item_score: Number(p.grading_score || 0),
        min_price: Number(p.minprice || 0),
        max_price: Number(p.maxprice || 0),
        console_bin: consoleBin,
        pc_bin: pcBin || consoleBin,
        avatar_url: avatar,
        shield_url: shield,
        source: 'live',
        source_name: 'FUTWIZ FC27 Live',
        updated_at: now
      });
      db.insertSnapshot(id, consoleBin, pcBin || consoleBin, now, 'live');
      livePlayersCount++;
    }

    // Small polite pause before checking /sbcs
    await new Promise((r) => setTimeout(r, 800));
    const sRes = await fetch('https://www.futwiz.com/sbcs', {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(10000)
    });
    if (sRes.ok && !sRes.headers.get('cf-mitigated')) {
      const sHtml = await sRes.text();
      const sNext = extractNextF(sHtml);
      const initialSbcs = extractBalancedJson(sNext, '"initialSbcs"') || [];
      for (const s of initialSbcs) {
        let rewards = [];
        try { rewards = JSON.parse(s.rewards || '[]'); } catch { rewards = []; }
        db.upsertSbc({
          id: `fw_sbc_${s.id}`,
          name: s.sbc_name,
          description: s.sbc_description || '',
          tag: s.tag || 'Challenges',
          expires_at: Number(s.expires || 0) * 1000,
          repeatable: Boolean(s.repeatable),
          console_cost: Number(s.psprice || s.xbprice || 0),
          pc_cost: Number(s.psprice || s.xbprice || 0),
          rewards,
          requirements: {
            minRating: s.minrating || 0,
            minChem: s.minchem || 0,
            playersIn: s.players_in || 0
          },
          target_ratings: s.minrating ? [Number(s.minrating)] : [],
          source: 'live',
          updated_at: now
        });
        liveSbcsCount++;
      }
    }

    db.setSourceStatus('futwiz', 'ONLINE', `實時同步 ${livePlayersCount} 名球員及 ${liveSbcsCount} 個 SBC`, '');
    return { ok: true, livePlayersCount, liveSbcsCount };
  } catch (err) {
    db.setSourceStatus('futwiz', 'ERROR', 'FUTWIZ 連線超時或錯誤', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Check Futbin & FUT.GG accessibility honestly without bypassing Cloudflare.
 */
async function probeCloudflareSources() {
  const targets = [
    { key: 'futbin', url: 'https://www.futbin.com/27/cheapest-by-rating', label: 'Futbin FC27' },
    { key: 'futgg', url: 'https://www.fut.gg/cheapest-by-rating/', label: 'FUT.GG FC27' }
  ];

  for (const t of targets) {
    try {
      const r = await fetch(t.url, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(6000) });
      if (r.status === 403 || r.headers.get('cf-mitigated')) {
        db.setSourceStatus(t.key, 'CLOUDFLARE_GATED', `${t.label} 受 Cloudflare 保護 — 可用 Chrome 擴充插件自動同步你瀏覽器內嘅實時市場價錢`, `HTTP ${r.status}`);
      } else if (r.ok) {
        db.setSourceStatus(t.key, 'ONLINE', `${t.label} 可直接存取`, '');
      } else {
        db.setSourceStatus(t.key, 'WARN', `${t.label} 回應 HTTP ${r.status}`, `HTTP ${r.status}`);
      }
    } catch (err) {
      db.setSourceStatus(t.key, 'ERROR', `${t.label} 無法連線`, err.message);
    }
  }
}

/**
 * Seed baseline FC27 SBCs (Streamlined Item Score + Traditional) when DB has no SBCs yet.
 */
function seedBaselineSbcsIfEmpty() {
  const existing = db.getAllSbcs();
  if (existing.length > 0) return;

  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const baselineSbcs = [
    {
      id: 'sim_sbc_1',
      name: 'Marquee Matchups (Weekly)',
      description: 'Complete 4 themed challenges around this week’s key fixtures. Drives 78–83 gold demand.',
      tag: 'Challenges',
      expires_at: now + 6 * day,
      repeatable: false,
      console_cost: 14500,
      pc_cost: 16200,
      rewards: [{ type: 'pack', name: 'Jumbo Electrum Pack + Rare Players Pack' }],
      requirements: { type: 'Traditional', segments: 4, minRating: 80 },
      target_ratings: [80, 81, 82, 83],
      source: 'sim'
    },
    {
      id: 'sim_sbc_2',
      name: '85+ x3 Streamlined Upgrade',
      description: 'FC27 Streamlined SBC using Item Score progress bar. Submit any combination or duplicates.',
      tag: 'Streamlined SBC',
      expires_at: now + 3 * day,
      repeatable: true,
      console_cost: 28400,
      pc_cost: 30500,
      rewards: [{ type: 'pack', name: '85+ x3 Players Pack' }],
      requirements: { type: 'Item Score', targetItemScore: 12500 },
      target_ratings: [84, 85, 86],
      source: 'sim'
    },
    {
      id: 'sim_sbc_3',
      name: 'Thunderstruck Icon Upgrade',
      description: 'High-tier Streamlined Item Score + 88 OVR squad SBC pushing 86–90 fodder floors.',
      tag: 'Icons',
      expires_at: now + 11 * day,
      repeatable: true,
      console_cost: 215000,
      pc_cost: 232000,
      rewards: [{ type: 'pack', name: '88+ Thunderstruck / Base Icon Pack' }],
      requirements: { type: 'Item Score + Squads', targetItemScore: 68000, minRating: 87 },
      target_ratings: [86, 87, 88, 89, 90],
      source: 'sim'
    },
    {
      id: 'sim_sbc_4',
      name: '83+ TOTW Upgrade',
      description: 'Repeatable Team of the Week upgrade driving steady 82–84 rating demand.',
      tag: 'Upgrades',
      expires_at: now + 9 * day,
      repeatable: true,
      console_cost: 12800,
      pc_cost: 14000,
      rewards: [{ type: 'item', name: '83+ TOTW Player Pick' }],
      requirements: { type: 'Traditional', minRating: 83 },
      target_ratings: [82, 83, 84],
      source: 'sim'
    },
    {
      id: 'sim_sbc_5',
      name: 'Player of the Month (POTM)',
      description: 'Multi-segment POTM challenge driving 85–88 high-rated fodder.',
      tag: 'Players',
      expires_at: now + 18 * day,
      repeatable: false,
      console_cost: 148000,
      pc_cost: 159000,
      rewards: [{ type: 'item', name: '90 OVR POTM Special Card' }],
      requirements: { type: 'Item Score', targetItemScore: 48000, minRating: 86 },
      target_ratings: [85, 86, 87, 88],
      source: 'sim'
    }
  ];

  for (const s of baselineSbcs) db.upsertSbc({ ...s, updated_at: now });
}

/**
 * On cold start with zero snapshots, backfill 24h wave history for 'sim' players so
 * 30m / 4h / 12h / 24h charts and trading scanners work out of the box (strictly tagged 'sim').
 */
function backfillSimulatedHistoryIfEmpty() {
  const existingSnaps = db.getSnapshotsSince(Date.now() - 25 * 60 * 60 * 1000);
  if (existingSnaps.size > 0) return;

  const players = db.getAllPlayers();
  if (players.length === 0) return;

  const now = Date.now();
  const points = 48; // every 30 minutes across 24 hours
  const stepMs = 30 * 60 * 1000;
  const d = db.getDb();

  d.exec('BEGIN');
  try {
    const stmt = d.prepare('INSERT INTO price_snapshots (player_id, ts, console_bin, pc_bin, source) VALUES (?, ?, ?, ?, ?)');
    const idxStmt = d.prepare('INSERT INTO market_indices (ts, overall_index, fodder_index, meta_index, source) VALUES (?, ?, ?, ?, ?)');

    for (let k = points; k >= 0; k--) {
      const ts = now - k * stepMs;
      const tNorm = (points - k) / points; // 0 -> 1
      let fodderSum = 0;
      let fodderCnt = 0;
      let metaSum = 0;
      let metaCnt = 0;

      for (const p of players) {
        if (p.source === 'live') continue;
        const h = deterministicHash(p.id);
        const phase = (h % 628) / 100;
        const amp = 0.04 + ((h % 9) * 0.014); // 4% - 16% natural intraday wave
        const wave = Math.sin(tNorm * Math.PI * (2 + (h % 3)) + phase) * amp
          + Math.cos(tNorm * Math.PI * 5 + phase) * (amp * 0.35);

        const cPrice = roundToEaStep(Math.max(p.min_price || 400, Math.min(p.max_price || 15000000, p.console_bin * (1 + wave))));
        const pcPrice = roundToEaStep(Math.max(p.min_price || 400, Math.min(p.max_price || 15000000, p.pc_bin * (1 + wave * 0.92))));

        stmt.run(p.id, ts, cPrice, pcPrice, 'sim');

        if (p.rating >= 83 && p.rating <= 88) {
          fodderSum += cPrice;
          fodderCnt++;
        } else if (p.rating >= 89) {
          metaSum += cPrice;
          metaCnt++;
        }

        if (k === 0) {
          db.upsertPlayer({ ...p, console_bin: cPrice, pc_bin: pcPrice, updated_at: ts });
        }
      }

      const fIdx = fodderCnt ? Number((fodderSum / fodderCnt / 100).toFixed(2)) : 100;
      const mIdx = metaCnt ? Number((metaSum / metaCnt / 1000).toFixed(2)) : 100;
      const oIdx = Number(((fIdx * 0.55) + (mIdx * 0.45)).toFixed(2));
      idxStmt.run(ts, oIdx, fIdx, mIdx, 'sim');
    }
    d.exec('COMMIT');
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Generate one live simulation market tick (only updates 'sim' players; never overwrites 'live' players).
 */
function runMarketSimTick() {
  const players = db.getAllPlayers();
  if (!players.length) return [];

  const now = Date.now();
  const changed = [];
  const d = db.getDb();

  let fodderSum = 0;
  let fodderCnt = 0;
  let metaSum = 0;
  let metaCnt = 0;

  // Update ~35% of sim players per tick for realistic tape activity
  d.exec('BEGIN');
  try {
    const snapStmt = d.prepare('INSERT INTO price_snapshots (player_id, ts, console_bin, pc_bin, source) VALUES (?, ?, ?, ?, ?)');
    const updStmt = d.prepare('UPDATE players SET console_bin = ?, pc_bin = ?, updated_at = ? WHERE id = ? AND source != \'live\'');

    for (const p of players) {
      if (p.rating >= 83 && p.rating <= 88) {
        fodderSum += p.console_bin;
        fodderCnt++;
      } else if (p.rating >= 89) {
        metaSum += p.console_bin;
        metaCnt++;
      }
      if (p.source === 'live') continue;
      if (Math.random() > 0.38) continue;

      const drift = (Math.random() - 0.495) * 0.055; // +/- ~2.7% step
      const minP = Math.max(400, p.min_price || 400);
      const maxP = Math.max(minP * 2, p.max_price || 15000000);
      const nextConsole = roundToEaStep(Math.max(minP, Math.min(maxP, p.console_bin * (1 + drift))));
      const nextPc = roundToEaStep(Math.max(minP, Math.min(maxP, p.pc_bin * (1 + drift * (0.8 + Math.random() * 0.4)))));

      if (nextConsole !== p.console_bin || nextPc !== p.pc_bin) {
        updStmt.run(nextConsole, nextPc, now, p.id);
        snapStmt.run(p.id, now, nextConsole, nextPc, 'sim');
        changed.push({
          id: p.id,
          name: p.name,
          rating: p.rating,
          position: p.position,
          prev_console: p.console_bin,
          console_bin: nextConsole,
          pc_bin: nextPc,
          source: 'sim',
          updated_at: now
        });
      }
    }

    const fIdx = fodderCnt ? Number((fodderSum / fodderCnt / 100).toFixed(2)) : 100;
    const mIdx = metaCnt ? Number((metaSum / metaCnt / 1000).toFixed(2)) : 100;
    const oIdx = Number(((fIdx * 0.55) + (mIdx * 0.45)).toFixed(2));
    d.prepare('INSERT INTO market_indices (ts, overall_index, fodder_index, meta_index, source) VALUES (?, ?, ?, ?, ?)')
      .run(now, oIdx, fIdx, mIdx, 'sim');

    d.exec('COMMIT');
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }

  return changed;
}

module.exports = {
  syncEaRatingsCatalog,
  pollFutwizLive,
  probeCloudflareSources,
  seedBaselineSbcsIfEmpty,
  backfillSimulatedHistoryIfEmpty,
  runMarketSimTick
};
