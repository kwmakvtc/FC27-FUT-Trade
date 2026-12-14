const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { estimateItemScore } = require('./analytics');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'fc27_market.db');

let db = null;

function getDb() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      ea_id INTEGER,
      name TEXT NOT NULL,
      rating INTEGER NOT NULL,
      position TEXT NOT NULL,
      club TEXT DEFAULT '',
      league TEXT DEFAULT '',
      nation TEXT DEFAULT '',
      card_type TEXT DEFAULT 'Gold',
      is_holo INTEGER DEFAULT 0,
      item_score INTEGER DEFAULT 0,
      min_price INTEGER DEFAULT 0,
      max_price INTEGER DEFAULT 0,
      console_bin INTEGER DEFAULT 0,
      pc_bin INTEGER DEFAULT 0,
      avatar_url TEXT DEFAULT '',
      shield_url TEXT DEFAULT '',
      source TEXT DEFAULT 'sim',
      source_name TEXT DEFAULT 'EA + Baseline',
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_players_rating ON players(rating);
    CREATE INDEX IF NOT EXISTS idx_players_console_bin ON players(console_bin);

    CREATE TABLE IF NOT EXISTS price_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      player_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      console_bin INTEGER NOT NULL,
      pc_bin INTEGER NOT NULL,
      source TEXT DEFAULT 'sim'
    );

    CREATE INDEX IF NOT EXISTS idx_snapshots_player_ts ON price_snapshots(player_id, ts);
    CREATE INDEX IF NOT EXISTS idx_snapshots_ts ON price_snapshots(ts);

    CREATE TABLE IF NOT EXISTS sbcs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      tag TEXT DEFAULT 'Challenges',
      expires_at INTEGER DEFAULT 0,
      repeatable INTEGER DEFAULT 0,
      console_cost INTEGER DEFAULT 0,
      pc_cost INTEGER DEFAULT 0,
      rewards_json TEXT DEFAULT '[]',
      requirements_json TEXT DEFAULT '{}',
      target_ratings_json TEXT DEFAULT '[]',
      source TEXT DEFAULT 'sim',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS market_indices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      overall_index REAL NOT NULL,
      fodder_index REAL NOT NULL,
      meta_index REAL NOT NULL,
      source TEXT DEFAULT 'sim'
    );

    CREATE INDEX IF NOT EXISTS idx_indices_ts ON market_indices(ts);

    CREATE TABLE IF NOT EXISTS source_status (
      source_key TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      last_ok INTEGER DEFAULT 0,
      last_error TEXT DEFAULT '',
      detail TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS watchlist (
      player_id TEXT PRIMARY KEY,
      target_buy INTEGER DEFAULT 0,
      target_sell INTEGER DEFAULT 0,
      notes TEXT DEFAULT '',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS card_directory (
      ea_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      position TEXT DEFAULT '',
      avatar_url TEXT DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_players_ea ON players(ea_id);
  `);
  const playerColumns = db.prepare('PRAGMA table_info(players)').all();
  if (!playerColumns.some((column) => column.name === 'traits_json')) {
    db.exec("ALTER TABLE players ADD COLUMN traits_json TEXT DEFAULT '{}'");
  }
  return db;
}

function getSetting(key, fallback = null) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  getDb().prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

function upsertPlayer(p) {
  const d = getDb();
  const itemScore = p.item_score || estimateItemScore(p.rating, p.card_type, Boolean(p.is_holo));
  const now = p.updated_at || Date.now();
  d.prepare(`
    INSERT INTO players (
      id, ea_id, name, rating, position, club, league, nation, card_type,
      is_holo, item_score, min_price, max_price, console_bin, pc_bin,
      avatar_url, shield_url, source, source_name, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      ea_id = COALESCE(NULLIF(excluded.ea_id, 0), players.ea_id),
      name = excluded.name,
      rating = excluded.rating,
      position = excluded.position,
      club = COALESCE(NULLIF(excluded.club, ''), players.club),
      league = COALESCE(NULLIF(excluded.league, ''), players.league),
      nation = COALESCE(NULLIF(excluded.nation, ''), players.nation),
      card_type = COALESCE(NULLIF(excluded.card_type, ''), players.card_type),
      is_holo = excluded.is_holo,
      item_score = CASE WHEN excluded.item_score > 0 THEN excluded.item_score ELSE players.item_score END,
      min_price = CASE WHEN excluded.min_price > 0 THEN excluded.min_price ELSE players.min_price END,
      max_price = CASE WHEN excluded.max_price > 0 THEN excluded.max_price ELSE players.max_price END,
      console_bin = CASE WHEN excluded.source = 'live' OR players.source != 'live' THEN excluded.console_bin ELSE players.console_bin END,
      pc_bin = CASE WHEN excluded.source = 'live' OR players.source != 'live' THEN excluded.pc_bin ELSE players.pc_bin END,
      avatar_url = COALESCE(NULLIF(excluded.avatar_url, ''), players.avatar_url),
      shield_url = COALESCE(NULLIF(excluded.shield_url, ''), players.shield_url),
      source = CASE WHEN excluded.source = 'live' THEN 'live' ELSE players.source END,
      source_name = CASE WHEN excluded.source = 'live' THEN excluded.source_name ELSE players.source_name END,
      updated_at = CASE WHEN excluded.source = 'live' OR players.source != 'live' THEN excluded.updated_at ELSE players.updated_at END
  `).run(
    String(p.id),
    Number(p.ea_id || 0),
    p.name,
    Number(p.rating),
    p.position || 'CM',
    p.club || '',
    p.league || '',
    p.nation || '',
    p.card_type || 'Gold',
    p.is_holo ? 1 : 0,
    Number(itemScore),
    Number(p.min_price || 0),
    Number(p.max_price || 0),
    Number(p.console_bin || 0),
    Number(p.pc_bin || 0),
    p.avatar_url || '',
    p.shield_url || '',
    p.source || 'sim',
    p.source_name || 'EA + Baseline',
    now
  );
}

function insertSnapshot(playerId, consoleBin, pcBin, ts = Date.now(), source = 'sim') {
  getDb().prepare(`
    INSERT INTO price_snapshots (player_id, ts, console_bin, pc_bin, source)
    VALUES (?, ?, ?, ?, ?)
  `).run(String(playerId), Number(ts), Number(consoleBin), Number(pcBin), source);
}

function insertMarketIndex(overallIndex, fodderIndex, metaIndex, ts = Date.now(), source = 'sim') {
  getDb().prepare(`
    INSERT INTO market_indices (ts, overall_index, fodder_index, meta_index, source)
    VALUES (?, ?, ?, ?, ?)
  `).run(Number(ts), Number(overallIndex), Number(fodderIndex), Number(metaIndex), source);
}

function getAllPlayers({ search = '', minRating = 0, maxRating = 99, position = '', cardType = '', sourceOnly = '' } = {}) {
  const clauses = ['rating >= ? AND rating <= ?'];
  const params = [Number(minRating) || 0, Number(maxRating) || 99];
  if (search) {
    clauses.push('(LOWER(name) LIKE ? OR LOWER(club) LIKE ? OR LOWER(league) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q, q);
  }
  if (position) {
    clauses.push('UPPER(position) = ?');
    params.push(position.toUpperCase());
  }
  if (cardType) {
    clauses.push('LOWER(card_type) LIKE ?');
    params.push(`%${cardType.toLowerCase()}%`);
  }
  if (sourceOnly === 'live') {
    clauses.push("source = 'live'");
  }
  return getDb().prepare(`SELECT * FROM players WHERE ${clauses.join(' AND ')} ORDER BY rating DESC, console_bin DESC`).all(...params);
}

function getPlayerById(id) {
  return getDb().prepare('SELECT * FROM players WHERE id = ?').get(String(id));
}

function getSnapshotsSince(sinceTs, sourceOnly = '') {
  const sql = sourceOnly === 'live'
    ? "SELECT player_id, ts, console_bin, pc_bin, source FROM price_snapshots WHERE ts >= ? AND source = 'live' ORDER BY ts ASC"
    : 'SELECT player_id, ts, console_bin, pc_bin, source FROM price_snapshots WHERE ts >= ? ORDER BY ts ASC';
  const rows = getDb().prepare(sql).all(Number(sinceTs));
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.player_id)) map.set(r.player_id, []);
    map.get(r.player_id).push(r);
  }
  return map;
}

function getPlayerSnapshots(playerId, sinceTs = 0) {
  return getDb().prepare(
    'SELECT ts, console_bin, pc_bin, source FROM price_snapshots WHERE player_id = ? AND ts >= ? ORDER BY ts ASC'
  ).all(String(playerId), Number(sinceTs));
}

function getCheapestByRating(platform = 'console', minOvr = 80, maxOvr = 92, limitPerRating = 5, sourceOnly = '') {
  const field = platform === 'pc' ? 'pc_bin' : 'console_bin';
  const srcFilter = sourceOnly === 'live' ? "AND source = 'live'" : '';
  const rows = getDb().prepare(`
    SELECT * FROM players
    WHERE rating >= ? AND rating <= ? AND ${field} > 0 ${srcFilter}
    ORDER BY rating ASC, ${field} ASC
  `).all(Number(minOvr), Number(maxOvr));

  const grouped = {};
  for (const r of rows) {
    if (!grouped[r.rating]) grouped[r.rating] = [];
    if (grouped[r.rating].length < limitPerRating) {
      const price = Number(r[field]);
      const itemScore = Number(r.item_score || estimateItemScore(r.rating, r.card_type, Boolean(r.is_holo)));
      grouped[r.rating].push({
        ...r,
        price,
        item_score: itemScore,
        coins_per_point: itemScore > 0 ? Number((price / itemScore).toFixed(2)) : 0
      });
    }
  }
  return grouped;
}

function upsertSbc(s) {
  getDb().prepare(`
    INSERT INTO sbcs (
      id, name, description, tag, expires_at, repeatable,
      console_cost, pc_cost, rewards_json, requirements_json, target_ratings_json, source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      tag = excluded.tag,
      expires_at = excluded.expires_at,
      repeatable = excluded.repeatable,
      console_cost = CASE WHEN excluded.source = 'live' OR sbcs.source != 'live' THEN excluded.console_cost ELSE sbcs.console_cost END,
      pc_cost = CASE WHEN excluded.source = 'live' OR sbcs.source != 'live' THEN excluded.pc_cost ELSE sbcs.pc_cost END,
      rewards_json = excluded.rewards_json,
      requirements_json = excluded.requirements_json,
      target_ratings_json = excluded.target_ratings_json,
      source = CASE WHEN excluded.source = 'live' THEN 'live' ELSE sbcs.source END,
      updated_at = excluded.updated_at
  `).run(
    String(s.id),
    s.name,
    s.description || '',
    s.tag || 'Challenges',
    Number(s.expires_at || 0),
    s.repeatable ? 1 : 0,
    Number(s.console_cost || 0),
    Number(s.pc_cost || 0),
    JSON.stringify(s.rewards || []),
    JSON.stringify(s.requirements || {}),
    JSON.stringify(s.target_ratings || []),
    s.source || 'sim',
    s.updated_at || Date.now()
  );
}

function getAllSbcs() {
  const rows = getDb().prepare('SELECT * FROM sbcs ORDER BY expires_at ASC, console_cost DESC').all();
  return rows.map((r) => ({
    ...r,
    repeatable: Boolean(r.repeatable),
    rewards: safeJson(r.rewards_json, []),
    requirements: safeJson(r.requirements_json, {}),
    target_ratings: safeJson(r.target_ratings_json, [])
  }));
}

function getMarketIndices(sinceTs = 0) {
  return getDb().prepare('SELECT ts, overall_index, fodder_index, meta_index, source FROM market_indices WHERE ts >= ? ORDER BY ts ASC').all(Number(sinceTs));
}

function setSourceStatus(sourceKey, status, detail = '', lastError = '') {
  const now = Date.now();
  const prev = getDb().prepare('SELECT last_ok FROM source_status WHERE source_key = ?').get(sourceKey);
  const lastOk = status === 'ONLINE' ? now : (prev?.last_ok || 0);
  getDb().prepare(`
    INSERT INTO source_status (source_key, status, last_ok, last_error, detail)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(source_key) DO UPDATE SET
      status = excluded.status,
      last_ok = excluded.last_ok,
      last_error = excluded.last_error,
      detail = excluded.detail
  `).run(sourceKey, status, lastOk, lastError, detail);
}

function getSourceStatuses() {
  return getDb().prepare('SELECT * FROM source_status').all();
}

function getWatchlist() {
  return getDb().prepare(`
    SELECT w.*, p.name, p.rating, p.position, p.card_type, p.console_bin, p.pc_bin, p.min_price, p.max_price, p.avatar_url, p.source
    FROM watchlist w
    JOIN players p ON p.id = w.player_id
    ORDER BY w.created_at DESC
  `).all();
}

function upsertWatchlist(playerId, targetBuy = 0, targetSell = 0, notes = '') {
  getDb().prepare(`
    INSERT INTO watchlist (player_id, target_buy, target_sell, notes, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(player_id) DO UPDATE SET
      target_buy = excluded.target_buy,
      target_sell = excluded.target_sell,
      notes = excluded.notes
  `).run(String(playerId), Number(targetBuy || 0), Number(targetSell || 0), notes, Date.now());
}

function removeWatchlist(playerId) {
  getDb().prepare('DELETE FROM watchlist WHERE player_id = ?').run(String(playerId));
}

function traitsCount() {
  return getDb().prepare(
    "SELECT COUNT(*) AS n FROM players WHERE traits_json IS NOT NULL AND traits_json NOT IN ('', '{}')"
  ).get().n;
}

function directoryCount() {
  return getDb().prepare('SELECT COUNT(*) AS n FROM card_directory').get().n;
}

function getDirectoryMap() {
  const map = new Map();
  for (const row of getDb().prepare('SELECT ea_id, name, position, avatar_url FROM card_directory').all()) {
    map.set(Number(row.ea_id), row);
  }
  return map;
}

function saveDirectory(rows) {
  const d = getDb();
  const ins = d.prepare(`
    INSERT INTO card_directory (ea_id, name, position, avatar_url, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(ea_id) DO UPDATE SET
      name = excluded.name,
      position = excluded.position,
      avatar_url = excluded.avatar_url,
      updated_at = excluded.updated_at
  `);
  const upd = d.prepare(`
    UPDATE players
    SET name = ?,
        position = CASE WHEN ? != '' THEN ? ELSE position END,
        avatar_url = CASE WHEN ? != '' THEN ? ELSE avatar_url END,
        traits_json = CASE WHEN ? != '' AND ? != '{}' THEN ? ELSE traits_json END
    WHERE ea_id = ? AND source = 'live'
  `);
  const now = Date.now();
  d.exec('BEGIN');
  try {
    for (const row of rows) {
      const traitsJson = row.traits ? JSON.stringify(row.traits) : '';
      ins.run(Number(row.ea_id), row.name, row.position || '', row.avatar_url || '', now);
      upd.run(
        row.name,
        row.position || '',
        row.position || '',
        row.avatar_url || '',
        row.avatar_url || '',
        traitsJson,
        traitsJson,
        traitsJson,
        Number(row.ea_id)
      );
    }
    d.exec('COMMIT');
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

function applyLiveMarket(players, now = Date.now()) {
  const d = getDb();
  const existing = new Map(
    d.prepare("SELECT id, console_bin, pc_bin FROM players WHERE source = 'live' AND id LIKE 'gg_%'").all()
      .map((row) => [row.id, row])
  );
  const upsert = d.prepare(`
    INSERT INTO players (
      id, ea_id, name, rating, position, club, league, nation, card_type,
      is_holo, item_score, min_price, max_price, console_bin, pc_bin,
      avatar_url, shield_url, source, source_name, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', 'FUT.GG Live Prices', ?)
    ON CONFLICT(id) DO UPDATE SET
      ea_id = excluded.ea_id,
      name = CASE
        WHEN excluded.name GLOB '[0-9][0-9] [A-Z]*' AND players.name NOT GLOB '[0-9][0-9] [A-Z]*' THEN players.name
        ELSE excluded.name
      END,
      rating = excluded.rating,
      position = excluded.position,
      club = COALESCE(NULLIF(excluded.club, ''), players.club),
      league = COALESCE(NULLIF(excluded.league, ''), players.league),
      nation = COALESCE(NULLIF(excluded.nation, ''), players.nation),
      card_type = excluded.card_type,
      is_holo = excluded.is_holo,
      item_score = CASE WHEN excluded.item_score > 0 THEN excluded.item_score ELSE players.item_score END,
      console_bin = excluded.console_bin,
      pc_bin = excluded.pc_bin,
      avatar_url = COALESCE(NULLIF(excluded.avatar_url, ''), players.avatar_url),
      source = 'live',
      source_name = 'FUT.GG Live Prices',
      updated_at = excluded.updated_at
  `);
  const snap = d.prepare('INSERT INTO price_snapshots (player_id, ts, console_bin, pc_bin, source) VALUES (?, ?, ?, ?, ?)');
  const del = d.prepare('DELETE FROM players WHERE id = ?');
  const seen = new Set();
  let changed = 0;

  d.exec('BEGIN');
  try {
    for (const p of players) {
      const itemScore = p.item_score || estimateItemScore(p.rating, p.card_type, false);
      upsert.run(
        p.id,
        Number(p.ea_id || 0),
        p.name,
        Number(p.rating),
        p.position || 'CM',
        p.club || '',
        p.league || '',
        p.nation || '',
        p.card_type || 'Gold',
        0,
        Number(itemScore),
        0,
        0,
        Number(p.console_bin || 0),
        Number(p.pc_bin || 0),
        p.avatar_url || '',
        '',
        now
      );
      seen.add(p.id);
      const prev = existing.get(p.id);
      if (!prev || prev.console_bin !== p.console_bin || prev.pc_bin !== p.pc_bin) {
        snap.run(p.id, now, Number(p.console_bin || 0), Number(p.pc_bin || 0), 'live');
        changed++;
      }
    }
    for (const id of existing.keys()) {
      if (!seen.has(id)) del.run(id);
    }
    d.exec('COMMIT');
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
  return { upserted: players.length, changed };
}

function purgeSimulatedPlayers() {
  const d = getDb();
  d.exec('BEGIN');
  try {
    d.prepare("DELETE FROM price_snapshots WHERE source = 'sim'").run();
    d.prepare("DELETE FROM market_indices WHERE source = 'sim'").run();
    d.prepare("DELETE FROM players WHERE source = 'sim'").run();
    d.exec('COMMIT');
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

function purgeSimulatedSbcs() {
  getDb().prepare("DELETE FROM sbcs WHERE source = 'sim'").run();
}

function pruneOldSnapshots(maxAgeMs = 48 * 60 * 60 * 1000) {
  const cutoff = Date.now() - maxAgeMs;
  getDb().prepare('DELETE FROM price_snapshots WHERE ts < ?').run(cutoff);
  getDb().prepare('DELETE FROM market_indices WHERE ts < ?').run(cutoff);
}

function safeJson(str, fallback) {
  try { return JSON.parse(str); } catch { return fallback; }
}

module.exports = {
  getDb,
  getSetting,
  setSetting,
  upsertPlayer,
  insertSnapshot,
  insertMarketIndex,
  getAllPlayers,
  getPlayerById,
  getSnapshotsSince,
  getPlayerSnapshots,
  getCheapestByRating,
  upsertSbc,
  getAllSbcs,
  getMarketIndices,
  setSourceStatus,
  getSourceStatuses,
  getWatchlist,
  upsertWatchlist,
  removeWatchlist,
  pruneOldSnapshots,
  directoryCount,
  traitsCount,
  getDirectoryMap,
  saveDirectory,
  applyLiveMarket,
  purgeSimulatedPlayers,
  purgeSimulatedSbcs
};
