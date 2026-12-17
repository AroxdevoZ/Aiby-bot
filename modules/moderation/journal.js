// Historique de modération (page Logs > Modération du dashboard).
// Écrit même sans salon de logs : sanctions d'Aiby, auto-modération, /clear et sanctions faites à la main dans Discord.
const { db } = require('../../database');

const KEEP_S = 365 * 86400; // 1 an, comme les logs du serveur
const now = () => Math.floor(Date.now() / 1000);

const ACTIONS = {
  warn: { label: 'Avertissement', icon: 'alert', tone: 'warn' },
  unwarn: { label: 'Avertissement retiré', icon: 'undo', tone: 'ok' },
  mute: { label: 'Muet', icon: 'mic', tone: 'warn' },
  unmute: { label: 'Parole rendue', icon: 'mic', tone: 'ok' },
  kick: { label: 'Expulsion', icon: 'log-out', tone: 'danger' },
  ban: { label: 'Ban', icon: 'gavel', tone: 'danger' },
  unban: { label: 'Débannissement', icon: 'undo', tone: 'ok' },
  automod: { label: 'Message supprimé', icon: 'trash', tone: 'danger' },
  clear: { label: '/clear', icon: 'trash', tone: null },
  reset: { label: 'Infractions effacées', icon: 'reset', tone: null },
};
const SANCTIONS = ['warn', 'mute', 'kick', 'ban'];

const isNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mod_log'").get();
db.exec(`
  CREATE TABLE IF NOT EXISTS mod_log (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id      TEXT NOT NULL,
    action        TEXT NOT NULL,
    user_id       TEXT,
    moderator_id  TEXT,
    auto          INTEGER NOT NULL DEFAULT 0,
    reason        TEXT,
    duration      INTEGER,
    channel_id    TEXT,
    amount        INTEGER,
    content       TEXT,
    infraction_id INTEGER,
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS mod_log_guild ON mod_log (guild_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS mod_log_user ON mod_log (guild_id, user_id);
`);

// Première utilisation : reprend les avertissements déjà donnés (la table mod_infractions vient de sanctions.js)
function importExisting(botId) {
  if (!isNew || importExisting.done) return;
  importExisting.done = true;
  db.prepare(`INSERT INTO mod_log (guild_id, action, user_id, moderator_id, auto, reason, infraction_id, created_at)
    SELECT i.guild_id, 'warn', i.user_id, i.moderator_id, i.rule IS NOT NULL OR i.moderator_id = ?, i.reason, i.id, i.created_at FROM mod_infractions i
    WHERE NOT EXISTS (SELECT 1 FROM mod_log l WHERE l.infraction_id = i.id) ORDER BY i.id`).run(botId);
}

const insert = db.prepare(`INSERT INTO mod_log (guild_id, action, user_id, moderator_id, auto, reason, duration, channel_id, amount, content, infraction_id, created_at)
  VALUES (@guild_id, @action, @user_id, @moderator_id, @auto, @reason, @duration, @channel_id, @amount, @content, @infraction_id, @created_at)`);

// Une erreur d'écriture ne doit jamais empêcher une sanction
function record(guild, action, { userId = null, moderatorId = null, reason = null, duration = null, channelId = null, amount = null, content = null, infractionId = null }) {
  try {
    insert.run({
      guild_id: guild.id, action, user_id: userId, moderator_id: moderatorId, auto: moderatorId === guild.client.user.id ? 1 : 0,
      reason: reason ? String(reason).slice(0, 512) : null, duration, channel_id: channelId, amount,
      content: content ? String(content).slice(0, 1000) : null, infraction_id: infractionId, created_at: now(),
    });
  } catch (err) {
    console.error('[modération] historique :', err.message);
  }
}

// f : { userIds, moderatorIds, actions, origin, text, from, to, sort }
function search(guildId, f, { limit = 50, offset = 0 } = {}) {
  const where = ['l.guild_id = ?'];
  const args = [guildId];
  const oneOf = (col, values) => {
    if (!values) return;
    where.push(values.length ? `${col} IN (${values.map(() => '?').join(',')})` : '0');
    args.push(...values);
  };
  oneOf('l.user_id', f.userIds);
  oneOf('l.moderator_id', f.moderatorIds);
  if (f.actions?.length) oneOf('l.action', f.actions);
  if (f.origin) { where.push('l.auto = ?'); args.push(f.origin === 'auto' ? 1 : 0); }
  if (f.text) {
    const like = `%${f.text.replace(/[\\%_]/g, '\\$&')}%`;
    where.push("(l.reason LIKE ? ESCAPE '\\' OR l.content LIKE ? ESCAPE '\\')");
    args.push(like, like);
  }
  if (f.from) { where.push('l.created_at >= ?'); args.push(f.from); }
  if (f.to) { where.push('l.created_at < ?'); args.push(f.to); }
  const from = `FROM mod_log l LEFT JOIN mod_infractions i ON l.action = 'warn' AND i.id = l.infraction_id AND i.guild_id = l.guild_id WHERE ${where.join(' AND ')}`;
  const dir = f.sort === 'old' ? 'ASC' : 'DESC';
  return {
    // active : l'avertissement compte toujours
    rows: db.prepare(`SELECT l.*, i.id IS NOT NULL AS active ${from} ORDER BY l.created_at ${dir}, l.id ${dir} LIMIT ? OFFSET ?`).all(...args, limit, offset),
    stats: db.prepare(`SELECT COUNT(*) AS total, COUNT(DISTINCT l.user_id) AS members, COUNT(i.id) AS active,
      COALESCE(SUM(l.action IN (${SANCTIONS.map((s) => `'${s}'`).join(',')})), 0) AS sanctions ${from}`).get(...args),
  };
}

// Les avertissements encore actifs sont gardés, même après un an
function prune() {
  db.prepare(`DELETE FROM mod_log WHERE created_at < ? AND NOT (action = 'warn' AND infraction_id IN (SELECT id FROM mod_infractions))`).run(now() - KEEP_S);
}

setInterval(prune, 86400_000).unref();

module.exports = { ACTIONS, record, search, importExisting, prune };
