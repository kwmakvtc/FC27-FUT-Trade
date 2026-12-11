// Runs inside Futbin / FUT.GG / Futwiz tab via chrome.scripting.executeScript
function extractAndSyncFromPage() {
  const host = location.hostname;
  const parseCoins = (txt) => {
    if (!txt) return 0;
    const clean = txt.trim().toUpperCase().replace(/,/g, '');
    const m = clean.match(/^(\d+(?:\.\d+)?)\s*([KM])?$/);
    if (!m) {
      const num = parseInt(clean.replace(/[^\d]/g, ''), 10);
      return Number.isFinite(num) ? num : 0;
    }
    const val = parseFloat(m[1]);
    if (m[2] === 'M') return Math.round(val * 1000000);
    if (m[2] === 'K') return Math.round(val * 1000);
    return Math.round(val);
  };

  const players = [];
  const sbcs = [];

  // Generic table/card parser for Futbin, FUT.GG & Futwiz player rows
  const rows = document.querySelectorAll('tr, [data-player-id], .player_tr_1, .player_tr_2, .futbin-row');
  rows.forEach((row) => {
    const nameEl = row.querySelector('.player_name_players_table, [class*="player-name"], a[href*="/player/"]');
    const ratingEl = row.querySelector('.rating, [class*="rating"], .ut-item-rating');
    const posEl = row.querySelector('[class*="position"], .ut-item-position');
    const priceEls = row.querySelectorAll('[class*="price"], .ps4_color, .xb1_color, .pc_color');

    const name = nameEl?.textContent?.trim();
    const rating = parseInt(ratingEl?.textContent?.trim() || '', 10);
    if (!name || !rating || rating < 50 || rating > 99) return;

    let consoleBin = 0;
    let pcBin = 0;
    priceEls.forEach((pe) => {
      const val = parseCoins(pe.textContent);
      if (val >= 200) {
        if (pe.className.includes('pc')) pcBin = val;
        else if (!consoleBin) consoleBin = val;
      }
    });

    if (consoleBin > 0 || pcBin > 0) {
      players.push({
        name,
        rating,
        position: posEl?.textContent?.trim()?.slice(0, 4) || 'CM',
        console_bin: consoleBin || pcBin,
        pc_bin: pcBin || consoleBin,
        source_name: `${host} DOM Sync`
      });
    }
  });

  // Cheapest-by-rating card blocks (e.g. FUTBIN / FUT.GG fodder tiles)
  if (players.length === 0) {
    document.querySelectorAll('a[href*="/player/"]').forEach((a) => {
      const container = a.closest('div, li, td') || a.parentElement;
      const text = container?.innerText || '';
      const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
      if (lines.length >= 2) {
        const ratingLine = lines.find((l) => /^(?:7\d|8\d|9\d)$/.test(l));
        const priceLine = lines.find((l) => /^\d[\d,.]*[KM]?$/i.test(l) && parseCoins(l) >= 200);
        const name = a.textContent.trim() || lines.find((l) => l.length > 2 && !/^\d/.test(l));
        if (name && ratingLine && priceLine) {
          const bin = parseCoins(priceLine);
          players.push({
            name,
            rating: parseInt(ratingLine, 10),
            console_bin: bin,
            pc_bin: bin,
            source_name: `${host} Rating Sync`
          });
        }
      }
    });
  }

  // SBC cards
  if (location.pathname.includes('sbc')) {
    document.querySelectorAll('[class*="sbc"], .sbc_set_box, article').forEach((card) => {
      const title = card.querySelector('h2, h3, h4, [class*="title"], [class*="name"]')?.textContent?.trim();
      const text = card.innerText || '';
      const priceMatch = text.match(/(\d[\d,.]*[KM]?)\s*(?:coins|ps|xb)?/i);
      const cost = priceMatch ? parseCoins(priceMatch[1]) : 0;
      if (title && title.length > 2 && title.length < 80) {
        sbcs.push({
          name: title,
          description: text.slice(0, 140).replace(/\s+/g, ' '),
          console_cost: cost,
          pc_cost: cost,
          tag: host
        });
      }
    });
  }

  return { host, players, sbcs };
}

document.getElementById('sync-btn').addEventListener('click', async () => {
  const btn = document.getElementById('sync-btn');
  const status = document.getElementById('status');
  status.className = '';
  status.textContent = '正在讀取頁面資料...';
  btn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('找不到目前分頁');

    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractAndSyncFromPage
    });

    const summary = [];
    if (result.players.length > 0) {
      const r1 = await fetch('http://localhost:3727/api/ingest/players', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceName: result.host, players: result.players })
      });
      const j1 = await r1.json();
      summary.push(`已同步 ${j1.ingested || 0} 名球員價錢`);
    }

    if (result.sbcs.length > 0) {
      const r2 = await fetch('http://localhost:3727/api/ingest/sbcs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceName: result.host, sbcs: result.sbcs })
      });
      const j2 = await r2.json();
      summary.push(`已同步 ${j2.ingested || 0} 個 SBC`);
    }

    if (summary.length === 0) {
      status.className = 'err';
      status.textContent = `未喺 ${result.host} 偵測到標準球員/SBC表格，請確認已捲動載入名單。`;
    } else {
      status.textContent = `成功！\n${summary.join('\n')}`;
    }
  } catch (err) {
    status.className = 'err';
    status.textContent = `同步失敗: ${err.message}\n請確定 FC27 Terminal 已喺 localhost:3727 啟動。`;
  } finally {
    btn.disabled = false;
  }
});
