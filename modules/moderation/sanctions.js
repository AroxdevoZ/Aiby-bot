// Infractions et sanctions (muet, expulsion, ban), utilisées par les commandes ET l'auto-modération.
//
// « Muet » = l'exclusion temporaire de Discord : pas besoin d'un rôle « Muted » à régler salon par salon.
// Discord la limite à 28 jours : un mute plus long (ou sans fin) est renouvelé tout seul par le minuteur.
const { db } = require('../../database');
const { loadConfig, handles, isImmune, formatDuration, AUTO_ACTIONS } = require('./config');
const logs = require('./logs');
const journal = require('./journal');

const MAX_TIMEOUT_S = 27 * 86400;  // un jour de marge sous la limite de Discord
const RENEW_BEFORE_S = 86400;
const now = () => Math.floor(Date.now() / 1000);

db.exec(`
  CREATE TABLE IF NOT EXISTS mod_infractions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id     TEXT NOT NULL,
    user_id      TEXT NOT NULL,
    moderator_id TEXT NOT NULL,
    rule         TEXT,
    reason       TEXT,
    created_at   INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS mod_infractions_member ON mod_infractions (guild_id, user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS mod_sanctions (
    guild_id      TEXT NOT NULL,
    user_id       TEXT NOT NULL,
    kind          TEXT NOT NULL,
    until         INTEGER,
    applied_until INTEGER,
    PRIMARY KEY (guild_id, user_id, kind)
  );
`);

const stmts = {
  add: db.prepare('INSERT INTO mod_infractions (guild_id, user_id, moderator_id, rule, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  list: db.prepare('SELECT * FROM mod_infractions WHERE guild_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'),
  count: db.prepare('SELECT COUNT(*) AS n FROM mod_infractions WHERE guild_id = ? AND user_id = ? AND created_at >= ?'),
  remove: db.prepare('DELETE FROM mod_infractions WHERE id = ? AND guild_id = ? AND user_id = ? RETURNING *'),
  clearAll: db.prepare('DELETE FROM mod_infractions WHERE guild_id = ?'),
  total: db.prepare('SELECT COUNT(*) AS n FROM mod_infractions WHERE guild_id = ?'),
  set: db.prepare('INSERT OR REPLACE INTO mod_sanctions (guild_id, user_id, kind, until, applied_until) VALUES (?, ?, ?, ?, ?)'),
  get: db.prepare('SELECT * FROM mod_sanctions WHERE guild_id = ? AND user_id = ? AND kind = ?'),
  forget: db.prepare('DELETE FROM mod_sanctions WHERE guild_id = ? AND user_id = ? AND kind = ?'),
  due: db.prepare(`SELECT * FROM mod_sanctions WHERE until <= @now
    OR (kind = 'mute' AND applied_until <= @now + ${RENEW_BEFORE_S} AND (until IS NULL OR until > applied_until))`),
};

const countSince = (guildId, userId, since = 0) => stmts.count.get(guildId, userId, since).n;
const listInfractions = (guildId, userId, limit = 10, offset = 0) => stmts.list.all(guildId, userId, limit, offset);
const clearAllInfractions = (guildId) => stmts.clearAll.run(guildId).changes;
const totalInfractions = (guildId) => stmts.total.get(guildId).n;
const forget = (guildId, userId, kind) => stmts.forget.run(guildId, userId, kind);

// ---------- Outils ----------
const auditReason = (moderator, reason) => `${reason || 'Aucune raison indiquée'} — par ${moderator.username}`.slice(0, 512);
const explain = (err) => (err.code === 50013 ? 'il me manque la permission, ou mon rôle est trop bas.' : err.message);

async function dm(guild, cfg, user, text, reason) {
  if (!cfg.dmSanctions || user.bot) return;
  await user.send({ content: `${text}${reason ? `\n**Raison :** ${reason}` : ''}`.slice(0, 2000), allowedMentions: { parse: [] } }).catch(() => {}); // messages privés fermés
}

// Peut-on sanctionner ce membre ? Retourne un message d'erreur, ou null. moderator : GuildMember (null = auto-modération)
function checkTarget(guild, member, moderator, cfg = loadConfig(guild.id)) {
  if (!member) return null; // pas sur le serveur : seul un ban par identifiant est possible
  if (moderator && member.id === moderator.id) return 'Tu ne peux pas te sanctionner toi-même.';
  if (member.id === guild.client.user.id) return 'Je ne peux pas me sanctionner moi-même.';
  if (isImmune(member, cfg)) return 'Ce membre est immunisé (propriétaire, administrateur ou rôle immunisé).';
  if (moderator && guild.ownerId !== moderator.id && member.roles.highest.comparePositionTo(moderator.roles.highest) >= 0) {
    return 'Ce membre a un rôle égal ou supérieur au tien.';
  }
  return null;
}

const fields = (userId, moderator, reason, extra = []) => [['Membre', logs.who(userId), true], ['Par', logs.who(moderator.id), true], ...extra, ['Raison', reason]];

// ---------- Sanctions ----------
// Toutes : (guild, user, { moderator: User, reason, duration }) -> { ok, reason? }
async function ban(guild, user, { moderator, reason = null, duration = null, deleteSeconds = 0 }) {
  const cfg = loadConfig(guild.id);
  const member = await guild.members.fetch(user.id).catch(() => null);
  if (member && !member.bannable) return { ok: false, reason: 'je ne peux pas bannir ce membre (permission manquante, ou rôle au-dessus du mien).' };
  const time = duration ? ` pendant ${formatDuration(duration)}` : '';
  // Le message privé part avant : après le ban, on ne partage plus de serveur avec le membre
  if (member) await dm(guild, cfg, user, `🔨 Tu as été banni de **${guild.name}**${time}.`, reason);
  try {
    await guild.bans.create(user.id, { reason: auditReason(moderator, reason), deleteMessageSeconds: deleteSeconds });
  } catch (err) {
    return { ok: false, reason: explain(err) };
  }
  if (duration) stmts.set.run(guild.id, user.id, 'ban', now() + duration, null);
  else forget(guild.id, user.id, 'ban');
  forget(guild.id, user.id, 'mute');
  journal.record(guild, 'ban', { userId: user.id, moderatorId: moderator.id, reason, duration });
  await logs.mod(guild, 'mod_ban', { color: 'danger', title: duration ? 'Ban temporaire' : 'Ban', user, fields: fields(user.id, moderator, reason, [['Durée', duration && formatDuration(duration), true]]) });
  return { ok: true };
}

async function unban(guild, user, { moderator, reason = null }) {
  try {
    await guild.bans.remove(user.id, auditReason(moderator, reason));
  } catch (err) {
    if (err.code === 10026) { forget(guild.id, user.id, 'ban'); return { ok: false, reason: 'ce membre n’est pas banni.' }; }
    return { ok: false, reason: explain(err) };
  }
  forget(guild.id, user.id, 'ban');
  journal.record(guild, 'unban', { userId: user.id, moderatorId: moderator.id, reason });
  await logs.mod(guild, 'mod_unban', { color: 'ok', title: 'Débannissement', user, fields: fields(user.id, moderator, reason) });
  return { ok: true };
}

async function kick(guild, member, { moderator, reason = null }) {
  if (!member.kickable) return { ok: false, reason: 'je ne peux pas expulser ce membre (permission manquante, ou rôle au-dessus du mien).' };
  await dm(guild, loadConfig(guild.id), member.user, `👢 Tu as été expulsé de **${guild.name}**.`, reason);
  try {
    await member.kick(auditReason(moderator, reason));
  } catch (err) {
    return { ok: false, reason: explain(err) };
  }
  journal.record(guild, 'kick', { userId: member.id, moderatorId: moderator.id, reason });
  await logs.mod(guild, 'mod_kick', { color: 'danger', title: 'Membre expulsé', user: member.user, fields: fields(member.id, moderator, reason) });
  return { ok: true };
}

// Pose (ou prolonge) l'exclusion Discord et note jusqu'à quand elle court
async function applyTimeout(member, until, reason) {
  const end = Math.min(until ?? Infinity, now() + MAX_TIMEOUT_S);
  await member.disableCommunicationUntil(end * 1000, reason);
  stmts.set.run(member.guild.id, member.id, 'mute', until, end);
}

async function mute(guild, member, { moderator, reason = null, duration = null }) {
  if (!member.moderatable) return { ok: false, reason: 'je ne peux pas rendre ce membre muet (permission manquante, ou rôle au-dessus du mien).' };
  try {
    await applyTimeout(member, duration ? now() + duration : null, auditReason(moderator, reason));
  } catch (err) {
    return { ok: false, reason: explain(err) };
  }
  await dm(guild, loadConfig(guild.id), member.user, `🔇 Tu as été rendu muet sur **${guild.name}**${duration ? ` pendant ${formatDuration(duration)}` : ''}.`, reason);
  journal.record(guild, 'mute', { userId: member.id, moderatorId: moderator.id, reason, duration });
  await logs.mod(guild, 'mod_mute', {
    color: 'warn', title: 'Membre rendu muet', user: member.user,
    fields: fields(member.id, moderator, reason, [['Durée', duration ? formatDuration(duration) : 'Jusqu’au /unmute', true]]),
  });
  return { ok: true };
}

async function unmute(guild, member, { moderator, reason = null }) {
  if (!member.isCommunicationDisabled()) {
    forget(guild.id, member.id, 'mute');
    return { ok: false, reason: 'ce membre n’est pas muet.' };
  }
  try {
    await member.timeout(null, auditReason(moderator, reason));
  } catch (err) {
    return { ok: false, reason: explain(err) };
  }
  forget(guild.id, member.id, 'mute');
  journal.record(guild, 'unmute', { userId: member.id, moderatorId: moderator.id, reason });
  await logs.mod(guild, 'mod_unmute', { color: 'ok', title: 'Parole rendue au membre', user: member.user, fields: fields(member.id, moderator, reason) });
  return { ok: true };
}

// ---------- Infractions ----------
const busy = new Set(); // une seule action automatique à la fois par membre

// Ajoute une infraction, puis lance l'action automatique si un seuil est atteint.
// Retourne { total, auto } (auto : texte de la sanction appliquée, ou null)
async function warn(guild, member, { moderator, reason = null, rule = null }) {
  const cfg = loadConfig(guild.id);
  const currentId = Number(stmts.add.run(guild.id, member.id, moderator.id, rule, reason, now()).lastInsertRowid);
  journal.record(guild, 'warn', { userId: member.id, moderatorId: moderator.id, reason, infractionId: currentId });
  const total = countSince(guild.id, member.id);
  await dm(guild, cfg, member.user, `⚠️ Tu as reçu un avertissement sur **${guild.name}**.`, reason);
  await logs.mod(guild, 'mod_warn', { color: 'warn', title: rule ? 'Avertissement automatique' : 'Avertissement', user: member.user, currentId, fields: fields(member.id, moderator, reason, [['Infractions', total, true]]) });
  return { total, auto: await runAutoActions(guild, member, cfg) };
}

// Retire une infraction. Retourne la ligne supprimée, ou null si elle n'existe plus.
// Une sanction déjà appliquée (muet, ban…) reste en place : c'est au modérateur de la lever.
async function unwarn(guild, userId, id, { moderator }) {
  const row = stmts.remove.get(id, guild.id, userId);
  if (!row) return null;
  journal.record(guild, 'unwarn', { userId, moderatorId: moderator.id, reason: row.reason });
  const user = await guild.client.users.fetch(userId).catch(() => null);
  if (user && guild.members.cache.has(userId)) await dm(guild, loadConfig(guild.id), user, `✅ Un de tes avertissements a été retiré sur **${guild.name}**.`, row.reason);
  await logs.mod(guild, 'mod_unwarn', {
    color: 'ok', title: 'Avertissement retiré', user,
    fields: [['Membre', logs.who(userId), true], ['Retiré par', logs.who(moderator.id), true], ['Restants', String(countSince(guild.id, userId)), true],
      ['Avertissement', `${row.reason || 'Aucune raison'}\nDonné par <@${row.moderator_id}> le <t:${row.created_at}:f>`]],
  });
  return row;
}

async function runAutoActions(guild, member, cfg) {
  const t = now();
  const rule = cfg.autoActions
    .filter((a) => countSince(guild.id, member.id, t - a.window) >= a.count)
    .sort((a, b) => AUTO_ACTIONS[b.action].level - AUTO_ACTIONS[a.action].level || (b.duration || 0) - (a.duration || 0))[0];
  const key = `${guild.id}:${member.id}`;
  if (!rule || busy.has(key)) return null;
  busy.add(key);
  try {
    const opts = { moderator: guild.client.user, reason: `${rule.count} infraction${rule.count > 1 ? 's' : ''} ou plus en ${formatDuration(rule.window)}`, duration: rule.duration };
    let res;
    if (rule.action === 'ban' || rule.action === 'tempban') res = await ban(guild, member.user, opts);
    else if (rule.action === 'kick') res = await kick(guild, member, opts);
    else {
      // Ne raccourcit jamais un mute déjà en cours
      const cur = member.isCommunicationDisabled() ? stmts.get.get(guild.id, member.id, 'mute') : null;
      if (cur && (cur.until === null || (rule.duration && cur.until >= t + rule.duration))) return null;
      res = await mute(guild, member, opts);
    }
    if (!res.ok) { console.warn(`[modération] action automatique impossible (${guild.id}) :`, res.reason); return null; }
    const time = rule.duration ? ` pendant ${formatDuration(rule.duration)}` : '';
    return { tempmute: `rendu muet${time}`, mute: 'rendu muet', kick: 'expulsé', tempban: `banni${time}`, ban: 'banni' }[rule.action];
  } finally {
    busy.delete(key);
  }
}

// ---------- Minuteur ----------
const retryAt = new Map(); // après un échec (permission retirée…), nouvel essai 10 min plus tard
async function tick(client) {
  if (!client.isReady()) return;
  const t = now();
  for (const row of stmts.due.all({ now: t })) {
    const key = `${row.guild_id}:${row.user_id}:${row.kind}`;
    if ((retryAt.get(key) || 0) > t) continue;
    retryAt.delete(key);
    const guild = client.guilds.cache.get(row.guild_id);
    if (!guild || !handles(client, guild.id)) continue;
    const bot = client.user;
    try {
      if (row.kind === 'ban') {
        const user = await client.users.fetch(row.user_id).catch(() => ({ id: row.user_id }));
        const res = await unban(guild, user, { moderator: bot, reason: 'Fin du ban temporaire' });
        if (!res.ok) retryAt.set(key, t + 600);
        continue;
      }
      const member = await guild.members.fetch(row.user_id).catch(() => null);
      if (row.until && row.until <= t) {
        // Discord lève l'exclusion tout seul : il reste à l'oublier et à le signaler
        forget(guild.id, row.user_id, 'mute');
        journal.record(guild, 'unmute', { userId: row.user_id, moderatorId: bot.id, reason: 'Fin du mute temporaire' });
        if (member) await logs.mod(guild, 'mod_unmute', { color: 'ok', title: 'Parole rendue au membre', user: member.user, fields: fields(member.id, bot, 'Fin du mute temporaire') });
      } else if (member) {
        // Exclusion retirée à la main entre-temps : on ne la remet pas
        if (row.applied_until > t && !member.isCommunicationDisabled()) forget(guild.id, member.id, 'mute');
        else await applyTimeout(member, row.until, 'Prolongation du mute');
      }
    } catch (err) {
      retryAt.set(key, t + 600);
      console.error(`[modération] minuteur ${row.guild_id} :`, err.message);
    }
  }
}

function start(client) {
  journal.importExisting(client.user.id);
  journal.prune();
  let running = false;
  const run = () => {
    if (client.token === null) return clearInterval(timer); // bot perso arrêté
    if (running) return undefined;
    running = true;
    return tick(client).catch((err) => console.error('[modération]', err)).finally(() => { running = false; });
  };
  const timer = setInterval(run, 20_000);
  timer.unref?.();
  run();
}

// Sanction faite dans Discord, sans passer par Aiby : elle va aussi dans l'historique
function recordManual(guild, row) {
  let action = { member_ban: 'ban', member_unban: 'unban', member_kick: 'kick' }[row.kind];
  let duration = null;
  if (row.kind === 'member_timeout') {
    let until = null;
    try { until = JSON.parse(row.changes).find((c) => c.key === 'communication_disabled_until')?.new; } catch { /* détail illisible */ }
    action = until ? 'mute' : 'unmute';
    // Arrondi à la minute : l'événement arrive une ou deux secondes après
    if (until) duration = Math.max(60, Math.round((new Date(until).getTime() / 1000 - row.created_at) / 60) * 60) || null;
  }
  if (action) journal.record(guild, action, { userId: row.target_id, moderatorId: row.executor_id, reason: row.reason, duration });
}

// Quelqu'un (pas Aiby) a levé ou changé la sanction à la main dans Discord : elle n'est plus à nous
function onAuditEntry(guild, row) {
  if (!row || row.executor_id === guild.client.user.id) return;
  if (loadConfig(guild.id).enabled) recordManual(guild, row);
  if (row.kind === 'member_timeout') forget(guild.id, row.target_id, 'mute');
  if (row.kind === 'member_unban' || row.kind === 'member_ban') forget(guild.id, row.target_id, 'ban');
}

// Un membre muet qui revient après l'expiration côté Discord reste muet
async function onJoin(member) {
  const row = stmts.get.get(member.guild.id, member.id, 'mute');
  if (!row || (row.until && row.until <= now()) || member.isCommunicationDisabled()) return;
  await applyTimeout(member, row.until, 'Mute toujours en cours');
}

module.exports = {
  checkTarget, ban, unban, kick, mute, unmute, warn, unwarn, tick, start, onAuditEntry, onJoin,
  countSince, listInfractions, clearAllInfractions, totalInfractions,
};
