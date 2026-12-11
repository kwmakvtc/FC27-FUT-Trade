const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/db');
const sources = require('../src/sources');
const { TIMEFRAMES, computeTradeMetrics, estimateItemScore } = require('../src/analytics');

async function main() {
  db.getDb();
  console.log('[Export] Syncing EA FC official player catalog...');
  await sources.syncEaRatingsCatalog();
  sources.seedBaselineSbcsIfEmpty();
  sources.backfillSimulatedHistoryIfEmpty();
  await sources.pollFutwizLive(true).catch(() => {});
  await sources.probeCloudflareSources().catch(() => {});

  const now = Date.now();
  const players = db.getAllPlayers();
  const snapsMap = db.getSnapshotsSince(now - TIMEFRAMES['24h'] - 60000);
  const indices = db.getMarketIndices(now - TIMEFRAMES['24h']).slice(-96);
  const sbcs = db.getAllSbcs();
  const statuses = db.getSourceStatuses();

  const compactPlayers = players.map((p) => {
    const snaps = (snapsMap.get(p.id) || []).slice(-48).map((s) => ({
      ts: s.ts,
      console_bin: s.console_bin,
      pc_bin: s.pc_bin,
      source: s.source
    }));
    const itemScore = Number(p.item_score || estimateItemScore(p.rating, p.card_type, Boolean(p.is_holo)));
    return {
      id: p.id,
      name: p.name,
      rating: p.rating,
      position: p.position,
      club: p.club,
      league: p.league,
      card_type: p.card_type,
      is_holo: Boolean(p.is_holo),
      item_score: itemScore,
      min_price: p.min_price,
      max_price: p.max_price,
      console_bin: p.console_bin,
      pc_bin: p.pc_bin,
      avatar_url: p.avatar_url,
      source: p.source,
      source_name: p.source_name,
      updated_at: p.updated_at,
      snapshots: snaps,
      // Precompute quick summary metrics for validation
      score24h: computeTradeMetrics(p, snaps, '24h', 'console', now).tradeScore
    };
  });

  const outDir = path.join(__dirname, '..', 'public', 'data');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'snapshot.json');
  fs.writeFileSync(outPath, JSON.stringify({
    generatedAt: now,
    players: compactPlayers,
    indices,
    sbcs,
    sources: statuses
  }));

  console.log(`[Export] Wrote ${compactPlayers.length} players and ${sbcs.length} SBCs to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
