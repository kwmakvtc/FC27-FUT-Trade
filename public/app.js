const state = {
  tab: 'overview',
  platform: 'console',
  tradingTf: '30m',
  modalTf: '24h',
  liveOnly: false,
  simMode: false,
  sbcCategory: '',
  activePlayerId: null,
  ws: null,
  staticMode: false,
  lastPriceMap: new Map()
};

const fmt = (n) => Number(n || 0).toLocaleString();
const fmtPct = (v) => {
  const n = Number(v || 0);
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;
};
const pctClass = (v) => (v > 0.05 ? 'pill-up' : v < -0.05 ? 'pill-down' : 'pill-flat');
const sourceTag = (src) => src === 'live'
  ? '<span class="tag tag-live">LIVE</span>'
  : '<span class="tag tag-sim">SIM</span>';

const OUTFIELD_FACE = ['PAC', 'SHO', 'PAS', 'DRI', 'DEF', 'PHY'];
const GK_FACE = ['DIV', 'HAN', 'KIC', 'REF', 'SPD', 'POS'];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function statTone(value) {
  const n = Number(value);
  if (n >= 85) return 'hi';
  if (n >= 70) return 'mid';
  return 'lo';
}

function starMarks(count) {
  const n = Math.max(0, Math.min(5, Number(count) || 0));
  return `${'★'.repeat(n)}${'☆'.repeat(5 - n)}`;
}

function renderFaceStats(player) {
  const attrs = player?.traits?.attributes;
  if (!Array.isArray(attrs) || !attrs.length) return '';
  const labels = String(player.position || '').toUpperCase() === 'GK' ? GK_FACE : OUTFIELD_FACE;
  return `<span class="face-row">${labels.map((label, index) => {
    const value = attrs[index];
    if (value == null || value === '') return '';
    return `<span class="face-stat"><span class="face-label">${label}</span><span class="face-val ${statTone(value)}">${value}</span></span>`;
  }).join('')}</span>`;
}

function renderPlaystyles(player, limit) {
  const plus = (player?.traits?.playStylesPlus || []).map((name) => ({ name, plus: true }));
  const base = (player?.traits?.playStyles || []).map((name) => ({ name, plus: false }));
  const styles = [...plus, ...base];
  if (!styles.length) return '';
  const shown = limit ? styles.slice(0, limit) : styles;
  const more = limit && styles.length > limit ? `<span class="ps-pill">+${styles.length - limit}</span>` : '';
  return `<span class="ps-row">${shown.map((style) => `<span class="ps-pill${style.plus ? ' ps-plus' : ''}">${esc(style.name)}${style.plus ? '+' : ''}</span>`).join('')}${more}</span>`;
}

function renderSkillLine(player) {
  const traits = player?.traits || {};
  if (!traits.skillMoves && !traits.weakFoot && !traits.foot) return '';
  return `<span class="skill-line">${starMarks(traits.skillMoves)} 技能 · ${starMarks(traits.weakFoot)} 逆足${traits.foot ? ` · ${esc(traits.foot)}` : ''}</span>`;
}

function renderTraitsCompact(player) {
  const face = renderFaceStats(player);
  const skills = renderSkillLine(player);
  const styles = renderPlaystyles(player, 3);
  if (!face && !skills && !styles) return '';
  return `<div class="traits-compact">${face}${skills}${styles}</div>`;
}

function renderTraitsPanel(player) {
  const face = renderFaceStats(player);
  const skills = renderSkillLine(player);
  const styles = renderPlaystyles(player);
  if (!face && !skills && !styles) return '';
  return `<div class="traits-panel">${face}${skills}${styles}</div>`;
}

const SIGNAL_LABELS = {
  STRONG_BUY: { text: '低位吸納 DIP', cls: 'pill-up' },
  SWING: { text: '波段炒賣 SWING', cls: 'pill-warn' },
  ARB_SPREAD: { text: '跨平台價差 ARB', cls: 'pill-up' },
  BREAKOUT: { text: '強勢突破 UP', cls: 'pill-up' },
  HOLD: { text: '觀望 HOLD', cls: 'pill-flat' }
};

function renderSignalPill(signal) {
  const s = SIGNAL_LABELS[signal] || SIGNAL_LABELS.HOLD;
  return `<span class="pill ${s.cls}">${s.text}</span>`;
}

async function api(url, opts) {
  if (state.staticMode && window.FCStaticEngine) {
    return window.FCStaticEngine.handleRequest(url, opts);
  }
  const relUrl = url.startsWith('/') ? `.${url}` : url;
  const res = await fetch(relUrl, opts);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// --- WebSocket Live Real-Time Stream ---
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  state.ws = ws;

  const dot = document.getElementById('ws-dot');
  const lbl = document.getElementById('ws-status-text');

  ws.onopen = () => {
    dot.classList.remove('offline');
    lbl.textContent = 'LIVE WS';
  };

  ws.onclose = () => {
    dot.classList.add('offline');
    lbl.textContent = 'RECONNECTING';
    setTimeout(connectWs, 3000);
  };

  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'connected') {
        state.simMode = Boolean(msg.payload?.simMode);
        document.getElementById('sim-toggle').checked = state.simMode;
        updateSourceBadge(msg.payload?.sources || []);
      } else if (msg.type === 'ticker_update' || msg.type === 'live_ingest') {
        document.getElementById('last-tick-time').textContent = `實時更新: ${new Date(msg.ts).toLocaleTimeString()}`;
        refreshCurrentTab(true);
        if (state.activePlayerId) loadPlayerModal(state.activePlayerId);
      } else if (msg.type === 'sbc_update') {
        if (state.tab === 'sbcs') loadSbcs();
      } else if (msg.type === 'source_status') {
        updateSourceBadge(msg.payload?.sources || []);
      }
    } catch { /* ignore malformed frame */ }
  };
}

function updateSourceBadge(sources) {
  const online = sources.filter((s) => s.status === 'ONLINE').length;
  document.getElementById('source-badge').textContent = `${online}/${sources.length}`;
}

// --- Tab 1: Overview & Market Screener ---
async function loadOverview(silent = false) {
  const [ov, mkt] = await Promise.all([
    api(`/api/overview?platform=${state.platform}&liveOnly=${state.liveOnly ? '1' : '0'}`),
    api(buildMarketQuery())
  ]);

  // Ticker Tape
  const tapeHtml = ov.tickerTape.map((t) => {
    const cls = t.changePct > 0 ? 'up-text' : t.changePct < 0 ? 'down-text' : 'muted';
    const arrow = t.changePct > 0 ? '▲' : t.changePct < 0 ? '▼' : '•';
    return `<span class="ticker-item" data-id="${t.id}">
      <strong>${t.name}</strong> <span class="muted">${t.rating}</span>
      <span>${fmt(t.price)}</span>
      <span class="${cls}">${arrow} ${fmtPct(t.changePct)}</span>
    </span>`;
  }).join('');
  document.getElementById('ticker-track').innerHTML = tapeHtml + tapeHtml;

  // KPIs
  document.getElementById('kpi-overall').textContent = ov.indices.latest.overall_index.toFixed(2);
  const chg = ov.indices.changePct;
  const chgEl = document.getElementById('kpi-overall-chg');
  chgEl.innerHTML = `<span class="${chg >= 0 ? 'up-text' : 'down-text'}">${fmtPct(chg)} (24H)</span>`;
  document.getElementById('kpi-fodder').textContent = ov.indices.latest.fodder_index.toFixed(2);
  document.getElementById('kpi-meta').textContent = ov.indices.latest.meta_index.toFixed(2);
  document.getElementById('kpi-player-counts').textContent = `追蹤 ${ov.totalPlayers} 球員 (實時 LIVE: ${ov.livePlayers})`;

  // Best fodder KPI
  const floors = Object.entries(ov.cheapestFloor || {});
  if (floors.length) {
    let best = null;
    for (const [ovr, list] of floors) {
      const p = list[0];
      if (p && (!best || p.coins_per_point < best.coins_per_point)) best = { ovr, ...p };
    }
    if (best) {
      document.getElementById('kpi-best-fodder').textContent = `${best.ovr} OVR (${best.coins_per_point} 幣/分)`;
    }
  }
  document.getElementById('kpi-sbc-count').textContent = `有效 SBC 數量: ${ov.sbcCount}`;
  updateSourceBadge(ov.sources || []);

  // Index Chart
  FCCharts.renderIndexChart(document.getElementById('index-chart-box'), ov.indices.series);

  // Gainers & Losers
  const renderMini = (arr) => arr.map((p) => `
    <div class="mini-row" data-id="${p.id}">
      <span><strong>${p.name}</strong> <span class="muted">${p.rating} ${p.position}</span></span>
      <span class="mono">${fmt(p.metrics.currentPrice)} <span class="pill ${pctClass(p.metrics.changePct)}">${fmtPct(p.metrics.changePct)}</span></span>
    </div>
  `).join('');
  const emptyMovers = '<div class="muted-sm">實時報價剛同步。升跌幅會喺下一次市價更新（約 3 分鐘）之後先出現，而家可以睇另一平台價差。</div>';
  document.getElementById('top-gainers-list').innerHTML = ov.topGainers.length ? renderMini(ov.topGainers) : emptyMovers;
  document.getElementById('top-losers-list').innerHTML = ov.topLosers.length ? renderMini(ov.topLosers) : emptyMovers;

  // Market Screener Table
  const tbody = document.getElementById('market-tbody');
  tbody.innerHTML = mkt.items.map((p) => {
    const prev = state.lastPriceMap.get(p.id);
    let flashCls = '';
    if (silent && prev && prev !== p.metrics.currentPrice) {
      flashCls = p.metrics.currentPrice > prev ? 'flash-up' : 'flash-down';
    }
    state.lastPriceMap.set(p.id, p.metrics.currentPrice);

    return `
      <tr data-id="${p.id}" class="${flashCls}">
        <td>
          <div class="player-cell">
            <img class="avatar" src="${p.avatar_url || ''}" onerror="this.style.visibility='hidden'" alt="" />
            <div>
              <div class="player-name">${p.name} ${sourceTag(p.source)}</div>
              <div class="player-meta">${p.club || p.card_type}${p.league ? ` · ${p.league}` : ''}</div>
              ${renderTraitsCompact(p)}
            </div>
          </div>
        </td>
        <td><span class="ovr-box">${p.rating}</span><span class="pos-pill">${p.position}</span></td>
        <td class="mono coin">${fmt(p.metrics.currentPrice)}</td>
        <td class="mono">
          ${fmt(p.metrics.otherPrice)}
          <div class="muted-sm">${state.platform === 'pc' ? 'Console' : 'PC'}${p.metrics.crossSpreadPct ? ` · 價差 ${p.metrics.crossSpreadPct.toFixed(1)}%` : ''}</div>
        </td>
        <td><span class="pill ${pctClass(p.metrics.changePct)}">${fmtPct(p.metrics.changePct)}</span></td>
        <td class="mono">${fmt(p.item_score)} <span class="muted-sm">(${p.coins_per_point}/分)</span></td>
        <td>${FCCharts.renderSparkline(p.metrics.sparkline)}</td>
        <td>
          <div class="score-bar-wrap">
            <div class="score-bar"><div class="score-fill" style="width:${p.metrics.tradeScore}%"></div></div>
            <span class="mono">${p.metrics.tradeScore}</span>
          </div>
        </td>
        <td><button class="btn btn-ghost btn-sm watch-btn" data-watch="${p.id}">+ 監察</button></td>
      </tr>
    `;
  }).join('');
}

function buildMarketQuery() {
  const search = encodeURIComponent(document.getElementById('mkt-search').value.trim());
  const minRating = document.getElementById('mkt-min-ovr').value;
  const pos = document.getElementById('mkt-pos').value;
  const sort = document.getElementById('mkt-sort').value;
  return `/api/market?platform=${state.platform}&timeframe=24h&search=${search}&minRating=${minRating}&position=${pos}&sort=${sort}&liveOnly=${state.liveOnly ? '1' : '0'}&limit=100`;
}

// --- Tab 2: Flipping / Trading Scanner (30m / 4h / 12h / 24h) ---
async function loadTrading() {
  const signal = document.getElementById('trd-signal').value;
  const minRating = document.getElementById('trd-min-ovr').value;
  const data = await api(`/api/trading?timeframe=${state.tradingTf}&platform=${state.platform}&signal=${signal}&minRating=${minRating}&liveOnly=${state.liveOnly ? '1' : '0'}`);

  const cov = data.coverage;
  document.getElementById('trd-coverage').textContent =
    `時段: ${state.tradingTf} ｜ 掃描候選: ${data.totalCandidates} 人 ｜ 歷史涵蓋: ${cov.maxSpanMinutes} 分鐘${cov.hasLiveData ? ' · 實時市價' : ''}`;

  const tbody = document.getElementById('trading-tbody');
  tbody.innerHTML = data.opportunities.map((p, idx) => {
    const m = p.metrics;
    const roiCls = m.netRoiPct >= 5 ? 'up-text' : m.netRoiPct > 0 ? 'accent' : 'down-text';
    return `
      <tr data-id="${p.id}">
        <td class="mono muted">${idx + 1}</td>
        <td>
          <div class="player-cell">
            <img class="avatar" src="${p.avatar_url || ''}" onerror="this.style.visibility='hidden'" alt="" />
            <div>
              <div class="player-name">${p.name} ${sourceTag(p.source)}</div>
              <div class="player-meta">${p.rating} ${p.position} · ${p.card_type}</div>
              ${renderTraitsCompact(p)}
            </div>
          </div>
        </td>
        <td>
          ${renderSignalPill(m.signal)}
          <div class="muted-sm mono" style="margin-top:3px;">評分 ${m.tradeScore}/100</div>
        </td>
        <td class="mono"><strong>${fmt(m.currentPrice)}</strong></td>
        <td class="mono muted-sm">高 ${fmt(m.highPrice)}<br/>低 ${fmt(m.lowPrice)} · 均 ${fmt(m.avgPrice)}</td>
        <td><span class="pill ${pctClass(m.changePct)}">${fmtPct(m.changePct)}</span></td>
        <td class="mono">${m.volatilityPct.toFixed(1)}%</td>
        <td class="mono">${fmt(m.suggestedBuy)} → <strong>${fmt(m.suggestedSell)}</strong></td>
        <td class="mono ${roiCls}"><strong>${m.netProfit >= 0 ? '+' : ''}${fmt(m.netProfit)}</strong><br/><span class="muted-sm">ROI ${fmtPct(m.netRoiPct)}</span></td>
        <td>${FCCharts.renderSparkline(m.sparkline)}</td>
      </tr>
    `;
  }).join('');
}

// --- Tab 3: Cheapest by Rating & Item Score ---
async function loadCheapest() {
  const data = await api(`/api/cheapest?platform=${state.platform}&minOvr=81&maxOvr=93&liveOnly=${state.liveOnly ? '1' : '0'}`);
  const banner = document.getElementById('best-fodder-banner');
  if (data.bestItemScoreRating) {
    banner.textContent = `最佳 SBC 狗糧性價比: ${data.bestItemScoreRating} OVR (${data.bestCoinsPerPoint} 幣/點 Item Score)`;
  } else {
    banner.textContent = '暫無數據';
  }

  FCCharts.renderCheapestBarChart(document.getElementById('cheapest-chart-box'), data.tiers);

  document.getElementById('cheapest-grid').innerHTML = data.tiers.map((t) => {
    const isBest = t.rating === data.bestItemScoreRating;
    return `
      <div class="rating-card ${isBest ? 'best' : ''}">
        <div class="rating-card-head">
          <div>
            <span class="ovr-badge">${t.rating} OVR</span>
            ${isBest ? '<span class="pill pill-up" style="margin-left:6px;">最抵買</span>' : ''}
          </div>
          <div class="mono muted-sm">Item Score: ${fmt(t.itemScore)} ｜ <strong>${t.coinsPerPoint} 幣/分</strong></div>
        </div>
        <div class="mini-list">
          ${t.players.map((pl) => `
            <div class="mini-row" data-id="${pl.id}">
              <span><strong>${pl.name}</strong> <span class="muted">${pl.position}</span> ${sourceTag(pl.source)}</span>
              <span class="mono"><strong>${fmt(pl.price)}</strong></span>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }).join('');
}

// --- Tab 4: SBC Market ---
function sbcRepeatLabel(sbc) {
  const mode = sbc.requirements?.repeatabilityMode;
  if (mode === 'UNLIMITED') return '可無限重複';
  if (mode === 'REFRESH') return '可刷新重複';
  return sbc.repeatable ? '可重複' : '一次性';
}

async function loadSbcs() {
  const data = await api('/api/sbcs');
  const all = data.sbcs || [];
  const catOrder = { Players: 0, Icons: 1, Upgrades: 2, Challenges: 3, Foundations: 4 };
  const visible = (state.sbcCategory ? all.filter((s) => s.tag === state.sbcCategory) : all)
    .slice()
    .sort((a, b) => (catOrder[a.tag] ?? 9) - (catOrder[b.tag] ?? 9) || (b.console_cost - a.console_cost));
  const priced = visible.filter((s) => (state.platform === 'pc' ? s.pc_cost : s.console_cost) > 0);
  const cheapest = [...priced].sort((a, b) => (state.platform === 'pc' ? a.pc_cost - b.pc_cost : a.console_cost - b.console_cost))[0];
  document.getElementById('sbc-summary').innerHTML = `
    <span>顯示 ${visible.length} 個</span>
    <span>實時 ${data.liveCount || all.filter((s) => s.source === 'live').length} 個</span>
    <span>${cheapest ? `最平：${cheapest.name} · ${fmt(state.platform === 'pc' ? cheapest.pc_cost : cheapest.console_cost)}` : '暫未有成本'}</span>
  `;
  document.getElementById('sbc-grid').innerHTML = visible.map((s) => {
    const remMs = s.expires_at ? Math.max(0, s.expires_at - Date.now()) : 0;
    const days = Math.floor(remMs / (24 * 3600 * 1000));
    const hrs = Math.floor((remMs % (24 * 3600 * 1000)) / (3600 * 1000));
    const expiryTxt = s.expires_at ? `${days}日 ${hrs}小時後到期` : '長期 / 無期限';
    const rewardsTxt = (s.rewards || []).map((r) => `${r.name || r.type || 'Reward'}${r.untradeable ? '（不可交易）' : ''}`).join('、') || '獎勵未列明';
    const activePlatform = state.platform === 'pc' ? 'pc' : 'console';

    return `
      <div class="sbc-card cat-${(s.tag || 'sbc').toLowerCase()}">
        <div class="sbc-head">
          <div>
            <span class="sbc-cat">${s.tag || 'SBC'}</span>
            <h3>${s.name}</h3>
            <span class="muted-sm">${sbcRepeatLabel(s)}</span>
          </div>
          ${sourceTag(s.source)}
        </div>
        <p class="muted-sm" style="margin:0;">${s.description || ''}</p>
        <div class="sbc-prices">
          <div class="${activePlatform === 'console' ? 'active' : ''}">
            <span>Console</span>
            <strong class="coin">${s.console_cost > 0 ? fmt(s.console_cost) : '--'}</strong>
          </div>
          <div class="${activePlatform === 'pc' ? 'active' : ''}">
            <span>PC</span>
            <strong class="coin">${s.pc_cost > 0 ? fmt(s.pc_cost) : '--'}</strong>
          </div>
        </div>
        <div class="muted-sm">獎勵: ${rewardsTxt}</div>
        <div class="muted-sm">帶動 Rating: ${(s.target_ratings || []).map((r) => `<span class="ovr-badge">${r}+</span>`).join(' ') || '視乎挑戰要求'}</div>
        <div class="muted-sm mono">⏳ ${expiryTxt}</div>
      </div>
    `;
  }).join('') || '<div class="muted" style="padding:12px;">呢個分類暫時冇 SBC。</div>';
}

// --- Tab 5: Watchlist & EA 5% Tax Calculator ---
async function updateTaxCalc() {
  const buy = Number(document.getElementById('calc-buy').value || 0);
  const sell = Number(document.getElementById('calc-sell').value || 0);
  const qty = Math.max(1, Number(document.getElementById('calc-qty').value || 1));
  const res = await api(`/api/tax?buy=${buy}&sell=${sell}`);
  const totalNet = res.netProfit * qty;
  const totalTax = res.tax * qty;

  document.getElementById('calc-results').innerHTML = `
    <div class="calc-stat"><div class="muted-sm">每張淨利 (扣 5% 稅)</div><div class="mono ${res.netProfit >= 0 ? 'up-text' : 'down-text'}" style="font-size:18px;font-weight:800;">${res.netProfit >= 0 ? '+' : ''}${fmt(res.netProfit)}</div></div>
    <div class="calc-stat"><div class="muted-sm">總計淨利 (${qty} 張)</div><div class="mono ${totalNet >= 0 ? 'up-text' : 'down-text'}" style="font-size:18px;font-weight:800;">${totalNet >= 0 ? '+' : ''}${fmt(totalNet)}</div></div>
    <div class="calc-stat"><div class="muted-sm">EA 轉會稅 (5% × ${qty})</div><div class="mono down-text">-${fmt(totalTax)}</div></div>
    <div class="calc-stat"><div class="muted-sm">投資回報率 ROI / 打和價</div><div class="mono">${fmtPct(res.roiPct)} ｜ 打和: ${fmt(res.breakEven)}</div></div>
  `;
}

async function loadWatchlist() {
  const data = await api('/api/watchlist');
  const box = document.getElementById('watchlist-container');
  if (!data.items.length) {
    box.innerHTML = '<div class="muted" style="padding:20px;">未有任何監察球員。喺市場列表點擊任何球員即可加入！</div>';
    return;
  }
  box.innerHTML = `<div class="mini-list">${data.items.map((w) => {
    const price = state.platform === 'pc' ? w.pc_bin : w.console_bin;
    const hitBuy = w.target_buy > 0 && price <= w.target_buy;
    const hitSell = w.target_sell > 0 && price >= w.target_sell;
    return `
      <div class="mini-row" data-id="${w.player_id}">
        <div>
          <strong>${w.name}</strong> <span class="muted">${w.rating} ${w.position}</span> ${sourceTag(w.source)}
          <div class="muted-sm mono">買入目標: ${fmt(w.target_buy)} ${hitBuy ? '<span class="up-text">✔ 到價買入!</span>' : ''} ｜ 賣出目標: ${fmt(w.target_sell)} ${hitSell ? '<span class="accent">✔ 到價止賺!</span>' : ''}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="mono"><strong>${fmt(price)}</strong></span>
          <button class="btn btn-ghost btn-sm" data-unwatch="${w.player_id}">移除</button>
        </div>
      </div>
    `;
  }).join('')}</div>`;
}

// --- Player Detail Modal ---
async function loadPlayerModal(playerId) {
  state.activePlayerId = playerId;
  const data = await api(`/api/players/${playerId}/history?platform=${state.platform}&timeframe=${state.modalTf}`);
  const p = data.player;
  const m = data.metrics;

  document.getElementById('m-avatar').src = p.avatar_url || '';
  document.getElementById('m-name').textContent = `${p.name} (${p.rating} ${p.position})`;
  document.getElementById('m-meta').textContent = `${p.club || ''} ${p.league ? '· ' + p.league : ''} · ${p.card_type} · Item Score: ${fmt(p.item_score)}`;
  document.getElementById('m-price').textContent = `${fmt(m.currentPrice)} coins`;

  const chgEl = document.getElementById('m-change');
  chgEl.textContent = fmtPct(m.changePct);
  chgEl.className = `pill ${pctClass(m.changePct)}`;

  const srcEl = document.getElementById('m-source');
  srcEl.textContent = p.source === 'live' ? `LIVE (${p.source_name})` : 'SIM BASELINE';
  srcEl.className = `tag ${p.source === 'live' ? 'tag-live' : 'tag-sim'}`;

  document.getElementById('m-target-buy').value = m.suggestedBuy;
  document.getElementById('m-target-sell').value = m.suggestedSell;

  document.getElementById('modal-traits').innerHTML = renderTraitsPanel(p);

  document.getElementById('modal-stats-grid').innerHTML = `
    <div class="calc-stat"><div class="muted-sm">時段最高 / 最低</div><div class="mono">${fmt(m.highPrice)} / ${fmt(m.lowPrice)}</div></div>
    <div class="calc-stat"><div class="muted-sm">時段均價 / 波幅</div><div class="mono">${fmt(m.avgPrice)} (${m.volatilityPct}%)</div></div>
    <div class="calc-stat"><div class="muted-sm">建議翻炒利潤 (扣5%稅)</div><div class="mono ${m.netProfit >= 0 ? 'up-text' : 'down-text'}">${m.netProfit >= 0 ? '+' : ''}${fmt(m.netProfit)} (${fmtPct(m.netRoiPct)})</div></div>
    <div class="calc-stat"><div class="muted-sm">EA 價格上下限 (Min-Max)</div><div class="mono">${fmt(p.min_price)} - ${fmt(p.max_price)}</div></div>
  `;

  document.getElementById('player-modal').classList.remove('hidden');
  FCCharts.renderPlayerChart(document.getElementById('modal-chart-box'), data.snapshots, state.platform);
}

async function openSourcesModal() {
  const health = await api('/api/health');
  document.getElementById('sources-list').innerHTML = health.sources.map((s) => `
    <div class="source-row">
      <div>
        <strong>${s.source_key.toUpperCase()}</strong>
        <div class="muted-sm">${s.detail || ''}</div>
      </div>
      <span class="pill ${s.status === 'ONLINE' ? 'pill-up' : s.status === 'READY' ? 'pill-flat' : 'pill-warn'}">${s.status}</span>
    </div>
  `).join('');
  document.getElementById('sources-modal').classList.remove('hidden');
}

function refreshCurrentTab(silent = false) {
  if (state.tab === 'overview') loadOverview(silent);
  else if (state.tab === 'trading') loadTrading();
  else if (state.tab === 'cheapest') loadCheapest();
  else if (state.tab === 'sbcs') loadSbcs();
  else if (state.tab === 'watchlist') { loadWatchlist(); updateTaxCalc(); }
}

// --- Event Listeners ---
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    state.tab = btn.dataset.tab;
    document.getElementById(`tab-${state.tab}`).classList.add('active');
    refreshCurrentTab();
  });
});

document.querySelectorAll('#sbc-filters .tf-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#sbc-filters .tf-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.sbcCategory = btn.dataset.sbcCat || '';
    loadSbcs();
  });
});

document.querySelectorAll('#platform-switch .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#platform-switch .seg-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.platform = btn.dataset.platform;
    refreshCurrentTab();
    if (state.activePlayerId) loadPlayerModal(state.activePlayerId);
  });
});

document.querySelectorAll('#tf-tabs .tf-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#tf-tabs .tf-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.tradingTf = btn.dataset.tf;
    loadTrading();
  });
});

document.querySelectorAll('#modal-tf-tabs .tf-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#modal-tf-tabs .tf-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.modalTf = btn.dataset.tf;
    if (state.activePlayerId) loadPlayerModal(state.activePlayerId);
  });
});

document.getElementById('sim-toggle').addEventListener('change', async (e) => {
  state.simMode = e.target.checked;
  await api('/api/settings/sim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: state.simMode })
  });
});

document.getElementById('live-only-toggle').addEventListener('change', (e) => {
  state.liveOnly = e.target.checked;
  refreshCurrentTab();
});

document.getElementById('btn-refresh').addEventListener('click', async () => {
  const btn = document.getElementById('btn-refresh');
  btn.textContent = '刷新中...';
  btn.disabled = true;
  try {
    await api('/api/sync/refresh', { method: 'POST' });
    refreshCurrentTab();
  } finally {
    btn.textContent = '立即刷新';
    btn.disabled = false;
  }
});

document.getElementById('btn-sources').addEventListener('click', openSourcesModal);
document.getElementById('s-close').addEventListener('click', () => document.getElementById('sources-modal').classList.add('hidden'));
document.getElementById('m-close').addEventListener('click', () => {
  state.activePlayerId = null;
  document.getElementById('player-modal').classList.add('hidden');
});

['mkt-search', 'mkt-min-ovr', 'mkt-pos', 'mkt-sort'].forEach((id) => {
  document.getElementById(id).addEventListener('input', () => loadOverview());
});
['trd-signal', 'trd-min-ovr'].forEach((id) => {
  document.getElementById(id).addEventListener('change', () => loadTrading());
});
['calc-buy', 'calc-sell', 'calc-qty'].forEach((id) => {
  document.getElementById(id).addEventListener('input', updateTaxCalc);
});

document.getElementById('m-add-watchlist').addEventListener('click', async () => {
  if (!state.activePlayerId) return;
  await api('/api/watchlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      playerId: state.activePlayerId,
      targetBuy: Number(document.getElementById('m-target-buy').value || 0),
      targetSell: Number(document.getElementById('m-target-sell').value || 0)
    })
  });
  alert('已加入自選監察清單！');
});

// Delegated clicks for player rows & watchlist buttons
document.body.addEventListener('click', async (e) => {
  const unwatchBtn = e.target.closest('[data-unwatch]');
  if (unwatchBtn) {
    e.stopPropagation();
    await api(`/api/watchlist/${unwatchBtn.dataset.unwatch}`, { method: 'DELETE' });
    loadWatchlist();
    return;
  }
  const watchBtn = e.target.closest('[data-watch]');
  if (watchBtn) {
    e.stopPropagation();
    await api('/api/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId: watchBtn.dataset.watch })
    });
    watchBtn.textContent = '✓ 已監察';
    return;
  }
  const row = e.target.closest('[data-id]');
  if (row) {
    loadPlayerModal(row.dataset.id);
  }
});

// Boot: auto-detect Node backend vs static GitHub Pages mode
async function boot() {
  try {
    const res = await fetch('./api/health', { signal: AbortSignal.timeout(2500) });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const h = await res.json();
      if (h && h.ok) {
        connectWs();
        loadOverview();
        updateTaxCalc();
        return;
      }
    }
  } catch { /* fallback to static mode */ }

  state.staticMode = true;
  document.getElementById('ws-dot').classList.remove('offline');
  document.getElementById('ws-status-text').textContent = 'GITHUB PAGES';
  await window.FCStaticEngine.init((ts) => {
    document.getElementById('last-tick-time').textContent = `實時模擬更新: ${new Date(ts).toLocaleTimeString()}`;
    refreshCurrentTab(true);
    if (state.activePlayerId) loadPlayerModal(state.activePlayerId);
  });
  loadOverview();
  updateTaxCalc();
}

boot();
