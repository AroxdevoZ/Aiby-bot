const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, 'data');
fs.mkdirSync(dir, { recursive: true });

const db = new Database(path.join(dir, 'bot.db'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS module_settings (
    guild_id   TEXT NOT NULL,
    module     TEXT NOT NULL,
    config     TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (guild_id, module)
  )
`);

// Requêtes paramétrées : protège contre les injections SQL
const getStmt = db.prepare(
  'SELECT config FROM module_settings WHERE guild_id = ? AND module = ?'
);
const setStmt = db.prepare(`
  INSERT INTO module_settings (guild_id, module, config) VALUES (?, ?, ?)
  ON CONFLICT(guild_id, module)
  DO UPDATE SET config = excluded.config, updated_at = unixepoch()
`);

function getModuleConfig(guildId, module, defaults = {}) {
  const row = getStmt.get(guildId, module);
  return { ...defaults, ...(row ? JSON.parse(row.config) : {}) };
}

function setModuleConfig(guildId, module, config) {
  setStmt.run(guildId, module, JSON.stringify(config));
}

module.exports = { db, getModuleConfig, setModuleConfig };