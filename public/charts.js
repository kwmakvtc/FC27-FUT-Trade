// Lightweight Stock-Market SVG Charts (Sparklines, Multi-Index Lines & Interactive Detail Chart)

window.FCCharts = {
  renderSparkline(values, width = 92, height = 28) {
    if (!values || values.length < 2) {
      return `<svg width="${width}" height="${height}"><line x1="0" y1="${height / 2}" x2="${width}" y2="${height / 2}" stroke="#334155" stroke-width="1.5"/></svg>`;
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const isUp = values[values.length - 1] >= values[0];
    const color = isUp ? '#10b981' : '#ef4444';

    const pts = values.map((v, i) => {
      const x = (i / (values.length - 1)) * (width - 2) + 1;
      const y = height - 3 - ((v - min) / span) * (height - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');

    return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <polyline fill="none" stroke="${color}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" points="${pts}" />
    </svg>`;
  },

  renderIndexChart(container, series) {
    if (!container) return;
    if (!series || series.length < 2) {
      container.innerHTML = '<div class="muted" style="padding:40px;text-align:center;">正在累積市場指數數據...</div>';
      return;
    }

    const w = container.clientWidth || 720;
    const h = container.clientHeight || 250;
    const pad = { top: 14, right: 16, bottom: 26, left: 48 };
    const cw = w - pad.left - pad.right;
    const ch = h - pad.top - pad.bottom;

    const allVals = series.flatMap((d) => [d.overall_index, d.fodder_index, d.meta_index]);
    const min = Math.min(...allVals) * 0.985;
    const max = Math.max(...allVals) * 1.015;
    const span = max - min || 1;

    const toXY = (val, i) => {
      const x = pad.left + (i / (series.length - 1)) * cw;
      const y = pad.top + ch - ((val - min) / span) * ch;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    };

    const lineOverall = series.map((d, i) => toXY(d.overall_index, i)).join(' ');
    const lineFodder = series.map((d, i) => toXY(d.fodder_index, i)).join(' ');
    const lineMeta = series.map((d, i) => toXY(d.meta_index, i)).join(' ');

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((r) => {
      const y = pad.top + ch * (1 - r);
      const val = (min + span * r).toFixed(1);
      return `<line x1="${pad.left}" y1="${y}" x2="${w - pad.right}" y2="${y}" stroke="#1e2a3e" stroke-dasharray="3,3" />
              <text x="${pad.left - 6}" y="${y + 4}" text-anchor="end" fill="#8a9bb5" font-size="10" font-family="JetBrains Mono">${val}</text>`;
    }).join('');

    const timeLabels = [0, Math.floor(series.length / 2), series.length - 1].map((idx) => {
      const d = series[idx];
      const x = pad.left + (idx / (series.length - 1)) * cw;
      const dt = new Date(d.ts);
      const lbl = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
      return `<text x="${x}" y="${h - 6}" text-anchor="middle" fill="#8a9bb5" font-size="10" font-family="JetBrains Mono">${lbl}</text>`;
    }).join('');

    container.innerHTML = `
      <svg width="100%" height="100%" viewBox="0 0 ${w} ${h}">
        ${gridLines}
        ${timeLabels}
        <polyline fill="none" stroke="#10b981" stroke-width="1.6" stroke-opacity="0.85" points="${lineFodder}" />
        <polyline fill="none" stroke="#f59e0b" stroke-width="1.6" stroke-opacity="0.85" points="${lineMeta}" />
        <polyline fill="none" stroke="#38bdf8" stroke-width="2.4" points="${lineOverall}" />
      </svg>
    `;
  },

  renderPlayerChart(container, snapshots, platform = 'console') {
    if (!container) return;
    const field = platform === 'pc' ? 'pc_bin' : 'console_bin';
    const pts = (snapshots || []).filter((s) => Number(s[field]) > 0);
    if (pts.length < 2) {
      container.innerHTML = '<div class="muted" style="padding:40px;text-align:center;">呢個時段暫時未有足夠走勢點，請等候實時數據更新</div>';
      return;
    }

    const w = container.clientWidth || 760;
    const h = container.clientHeight || 250;
    const pad = { top: 16, right: 16, bottom: 26, left: 64 };
    const cw = w - pad.left - pad.right;
    const ch = h - pad.top - pad.bottom;

    const vals = pts.map((p) => Number(p[field]));
    const min = Math.min(...vals) * 0.98;
    const max = Math.max(...vals) * 1.02;
    const span = max - min || 1;
    const isUp = vals[vals.length - 1] >= vals[0];
    const stroke = isUp ? '#10b981' : '#ef4444';
    const fillGrad = isUp ? 'rgba(16,185,129,0.22)' : 'rgba(239,68,68,0.22)';

    const coords = pts.map((p, i) => ({
      x: pad.left + (i / (pts.length - 1)) * cw,
      y: pad.top + ch - ((Number(p[field]) - min) / span) * ch,
      val: Number(p[field]),
      ts: p.ts
    }));

    const linePts = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const areaPts = `${coords[0].x.toFixed(1)},${pad.top + ch} ${linePts} ${coords[coords.length - 1].x.toFixed(1)},${pad.top + ch}`;

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((r) => {
      const y = pad.top + ch * (1 - r);
      const val = Math.round(min + span * r).toLocaleString();
      return `<line x1="${pad.left}" y1="${y}" x2="${w - pad.right}" y2="${y}" stroke="#1e2a3e" stroke-dasharray="3,3" />
              <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#8a9bb5" font-size="10" font-family="JetBrains Mono">${val}</text>`;
    }).join('');

    const timeLabels = [0, Math.floor(coords.length / 2), coords.length - 1].map((idx) => {
      const c = coords[idx];
      const dt = new Date(c.ts);
      const lbl = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
      return `<text x="${c.x}" y="${h - 6}" text-anchor="middle" fill="#8a9bb5" font-size="10" font-family="JetBrains Mono">${lbl}</text>`;
    }).join('');

    const dots = coords.map((c, idx) =>
      `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.5" fill="${stroke}" opacity="0" data-idx="${idx}" class="chart-dot"/>`
    ).join('');

    container.innerHTML = `
      <svg width="100%" height="100%" viewBox="0 0 ${w} ${h}" id="player-detail-svg">
        ${gridLines}
        ${timeLabels}
        <polygon points="${areaPts}" fill="${fillGrad}" />
        <polyline fill="none" stroke="${stroke}" stroke-width="2.2" points="${linePts}" />
        <line id="crosshair-x" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + ch}" stroke="#475569" stroke-dasharray="3,3" visibility="hidden"/>
        ${dots}
      </svg>
      <div id="chart-tooltip" style="display:none;position:absolute;background:#0e1420;border:1px solid #2b3a55;padding:5px 8px;border-radius:6px;font-size:11px;font-family:JetBrains Mono;pointer-events:none;"></div>
    `;

    const svg = container.querySelector('#player-detail-svg');
    const tip = container.querySelector('#chart-tooltip');
    const cross = container.querySelector('#crosshair-x');
    svg.addEventListener('mousemove', (e) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * w;
      let nearest = coords[0];
      let bestDist = Infinity;
      for (const c of coords) {
        const d = Math.abs(c.x - relX);
        if (d < bestDist) { bestDist = d; nearest = c; }
      }
      cross.setAttribute('x1', nearest.x);
      cross.setAttribute('x2', nearest.x);
      cross.setAttribute('visibility', 'visible');
      const dt = new Date(nearest.ts);
      const tStr = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}:${String(dt.getSeconds()).padStart(2, '0')}`;
      tip.style.display = 'block';
      tip.style.left = `${Math.min(rect.width - 140, Math.max(10, (nearest.x / w) * rect.width + 10))}px`;
      tip.style.top = '10px';
      tip.innerHTML = `<div>${tStr}</div><div><strong>${nearest.val.toLocaleString()}</strong> coins</div>`;
    });
    svg.addEventListener('mouseleave', () => {
      cross.setAttribute('visibility', 'hidden');
      tip.style.display = 'none';
    });
  },

  renderCheapestBarChart(container, tiers) {
    if (!container) return;
    if (!tiers || !tiers.length) {
      container.innerHTML = '';
      return;
    }
    const w = container.clientWidth || 900;
    const h = container.clientHeight || 175;
    const pad = { top: 18, right: 16, bottom: 26, left: 48 };
    const cw = w - pad.left - pad.right;
    const ch = h - pad.top - pad.bottom;

    const maxCpp = Math.max(...tiers.map((t) => t.coinsPerPoint || 0), 1);
    const minCpp = Math.min(...tiers.filter((t) => t.coinsPerPoint > 0).map((t) => t.coinsPerPoint), maxCpp);
    const barW = Math.max(18, (cw / tiers.length) * 0.6);

    const bars = tiers.map((t, i) => {
      const x = pad.left + (i + 0.5) * (cw / tiers.length) - barW / 2;
      const barH = ((t.coinsPerPoint || 0) / maxCpp) * ch;
      const y = pad.top + ch - barH;
      const isBest = t.coinsPerPoint === minCpp && t.coinsPerPoint > 0;
      const fill = isBest ? '#10b981' : '#38bdf8';
      return `
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, barH).toFixed(1)}" rx="4" fill="${fill}" opacity="0.88" />
        <text x="${(x + barW / 2).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle" fill="#e6edf7" font-size="10" font-family="JetBrains Mono">${t.coinsPerPoint}</text>
        <text x="${(x + barW / 2).toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="#8a9bb5" font-size="11" font-weight="700">${t.rating}</text>
      `;
    }).join('');

    container.innerHTML = `
      <svg width="100%" height="100%" viewBox="0 0 ${w} ${h}">
        <text x="${pad.left}" y="12" fill="#8a9bb5" font-size="11">各 Rating 每點 FC27 Item Score 成本（Coins / Point — 越低越抵買）</text>
        ${bars}
      </svg>
    `;
  }
};
