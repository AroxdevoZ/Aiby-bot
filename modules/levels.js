const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { db, getModuleConfig, setModuleConfig } = require('../database');
const { checkRoleAssignable } = require('./reactionRoles');

const MODULE = 'levels';
const RATES = [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3];
const ANNOUNCE_MODES = ['current', 'channel', 'dm', 'off'];
const MAX_REWARDS = 50;
const MAX_LEVEL = 500;
const VOICE_TICK_MS = 60 * 1000;

const DEFAULTS = {
  enabled: false,
  // current = salon où le membre a gagné l'XP, channel = salon fixe, dm = message privé, off = rien
  announce: {
    mode: 'current',
    channelId: null,
    message: 'GG {player}, tu viens de passer au niveau **{level}** ! 🎉',
  },
  // stack = cumule les rôles, sinon seul le plus haut est gardé
  rewards: { stack: true, removeOnLoss: true, list: [] }, // list : [{ level, roleId }]
  rate: 1,
  text: { enabled: true, min: 15, max: 25, cooldown: 60, forumBonus: 50 },
  // xp gagnés toutes les « every » minutes passées en vocal
  voice: { enabled: true, xp: 10, every: 1, needCompany: true, ignoreMuted: true },
  // except = tout le monde gagne de l'XP sauf la liste ; only = personne sauf la liste
  noXpRoles: { mode: 'except', ids: [] },
  noXpChannels: { mode: 'except', ids: [] },
  card: { font: 'system', colors: { bg1: '#1a1033', bg2: '#5b2a86', accent: '#3ecf8e', text: '#ffffff' } },
};

// ---------- Base de données ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS level_members (
    guild_id        TEXT    NOT NULL,
    user_id         TEXT    NOT NULL,
    xp              INTEGER NOT NULL DEFAULT 0,
    messages        INTEGER NOT NULL DEFAULT 0,
    voice_minutes   INTEGER NOT NULL DEFAULT 0,
    last_message_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS level_members_xp ON level_members (guild_id, xp DESC);
`);

const stmts = {
  get: db.prepare('SELECT * FROM level_members WHERE guild_id = ? AND user_id = ?'),
  upsert: db.prepare(`
    INSERT INTO level_members (guild_id, user_id, xp, messages, voice_minutes, last_message_at)
    VALUES (@guild_id, @user_id, @xp, @messages, @voice_minutes, @last_message_at)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET
      xp = excluded.xp, messages = excluded.messages,
      voice_minutes = excluded.voice_minutes, last_message_at = excluded.last_message_at
  `),
  top: db.prepare('SELECT * FROM level_members WHERE guild_id = ? AND xp > 0 ORDER BY xp DESC, user_id LIMIT ? OFFSET ?'),
  count: db.prepare('SELECT COUNT(*) AS n FROM level_members WHERE guild_id = ? AND xp > 0'),
  above: db.prepare('SELECT COUNT(*) AS n FROM level_members WHERE guild_id = ? AND (xp > ? OR (xp = ? AND user_id < ?))'),
  deleteOne: db.prepare('DELETE FROM level_members WHERE guild_id = ? AND user_id = ?'),
  deleteAll: db.prepare('DELETE FROM level_members WHERE guild_id = ?'),
};

const emptyRow = (guildId, userId) => ({
  guild_id: guildId, user_id: userId, xp: 0, messages: 0, voice_minutes: 0, last_message_at: 0,
});
const getRow = (guildId, userId) => stmts.get.get(guildId, userId) || emptyRow(guildId, userId);

// ---------- Calcul des niveaux (même courbe que MEE6) ----------
const xpToNext = (level) => 5 * level * level + 50 * level + 100;

function levelInfo(totalXp) {
  let level = 0;
  let rest = Math.max(0, Math.floor(totalXp));
  while (rest >= xpToNext(level) && level < MAX_LEVEL) {
    rest -= xpToNext(level);
    level += 1;
  }
  return { level, current: rest, needed: xpToNext(level) };
}

function totalXpForLevel(level) {
  let total = 0;
  for (let l = 0; l < level; l += 1) total += xpToNext(l);
  return total;
}

// ---------- Configuration (tout est revalidé, même ce qui vient de la base) ----------
const SNOWFLAKE = /^\d{17,20}$/;
const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const int = (v, def, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== '' && v !== null ? Math.min(max, Math.max(min, Math.round(n))) : def;
};
const bool = (v, def) => (typeof v === 'boolean' ? v : def);
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && SNOWFLAKE.test(x)))];

function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const D = DEFAULTS;
  const a = c.announce || {};
  const r = c.rewards || {};
  const t = c.text || {};
  const v = c.voice || {};
  const card = c.card || {};

  const min = int(t.min, D.text.min, 0, 500);
  const max = int(t.max, D.text.max, 0, 500);

  const seen = new Set();
  const list = (Array.isArray(r.list) ? r.list : [])
    .map((x) => ({ level: int(x?.level, 0, 0, MAX_LEVEL), roleId: String(x?.roleId ?? '') }))
    .filter((x) => x.level >= 1 && SNOWFLAKE.test(x.roleId))
    .filter((x) => {
      const key = `${x.level}:${x.roleId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((x, y) => x.level - y.level)
    .slice(0, MAX_REWARDS);

  const colors = {};
  for (const k of Object.keys(D.card.colors)) {
    colors[k] = isHex(card.colors?.[k]) ? card.colors[k].toLowerCase() : D.card.colors[k];
  }

  return {
    enabled: bool(c.enabled, D.enabled),
    announce: {
      mode: ANNOUNCE_MODES.includes(a.mode) ? a.mode : D.announce.mode,
      channelId: SNOWFLAKE.test(String(a.channelId)) ? String(a.channelId) : null,
      message: typeof a.message === 'string' && a.message.trim() ? a.message.trim().slice(0, 1000) : D.announce.message,
    },
    rewards: { stack: bool(r.stack, D.rewards.stack), removeOnLoss: bool(r.removeOnLoss, D.rewards.removeOnLoss), list },
    rate: RATES.includes(Number(c.rate)) ? Number(c.rate) : D.rate,
    text: {
      enabled: bool(t.enabled, D.text.enabled),
      min: Math.min(min, max),
      max: Math.max(min, max),
      cooldown: int(t.cooldown, D.text.cooldown, 0, 3600),
      forumBonus: int(t.forumBonus, D.text.forumBonus, 0, 1000),
    },
    voice: {
      enabled: bool(v.enabled, D.voice.enabled),
      // perMinute : ancien nom du réglage, repris pour ne rien perdre
      xp: int(v.xp ?? v.perMinute, D.voice.xp, 1, 1000),
      every: int(v.every, D.voice.every, 1, 60),
      needCompany: bool(v.needCompany, D.voice.needCompany),
      ignoreMuted: bool(v.ignoreMuted, D.voice.ignoreMuted),
    },
    noXpRoles: { mode: c.noXpRoles?.mode === 'only' ? 'only' : 'except', ids: ids(c.noXpRoles?.ids) },
    noXpChannels: { mode: c.noXpChannels?.mode === 'only' ? 'only' : 'except', ids: ids(c.noXpChannels?.ids) },
    card: { font: typeof card.font === 'string' ? card.font.slice(0, 30) : D.card.font, colors },
  };
}

const loadConfig = (guildId) => normalizeConfig(getModuleConfig(guildId, MODULE, {}));
const saveConfig = (guildId, cfg) => setModuleConfig(guildId, MODULE, normalizeConfig(cfg));

// ---------- Qui a le droit de gagner de l'XP, et où ----------
function canEarn(member, channel, cfg) {
  const roleListed = cfg.noXpRoles.ids.some((id) => member.roles.cache.has(id));
  if (cfg.noXpRoles.mode === 'except' ? roleListed : !roleListed) return false;

  // Un fil / post de forum suit les règles de son salon parent, un salon celles de sa catégorie
  const chain = [channel?.id, channel?.parentId, channel?.parent?.parentId].filter(Boolean);
  const channelListed = chain.some((id) => cfg.noXpChannels.ids.includes(id));
  return cfg.noXpChannels.mode === 'except' ? !channelListed : channelListed;
}

// ---------- Rôles récompenses ----------
async function syncRewards(member, level, cfg) {
  const guild = member.guild;
  const list = cfg.rewards.list.filter((r) => guild.roles.cache.has(r.roleId));
  if (!list.length) return;

  const earned = list.filter((r) => r.level <= level);
  let wanted;
  if (cfg.rewards.stack) {
    wanted = new Set(earned.map((r) => r.roleId));
  } else {
    const top = earned.length ? earned[earned.length - 1].level : null;
    wanted = new Set(earned.filter((r) => r.level === top).map((r) => r.roleId));
  }

  const toAdd = new Set();
  const toRemove = new Set();
  for (const r of list) {
    const has = member.roles.cache.has(r.roleId);
    if (wanted.has(r.roleId)) {
      if (!has) toAdd.add(r.roleId);
    } else if (has && (r.level <= level || cfg.rewards.removeOnLoss)) {
      // Rôle dépassé (mode « retirer ») ou plus mérité (perte d'XP)
      toRemove.add(r.roleId);
    }
  }

  // Les rôles sont revérifiés à chaque fois (supprimés, devenus trop hauts, permissions sensibles...)
  const usable = (id) => {
    const role = guild.roles.cache.get(id);
    return role && !checkRoleAssignable(guild, role);
  };
  const add = [...toAdd].filter(usable);
  const remove = [...toRemove].filter(usable);
  if (add.length) await member.roles.add(add, `Récompense de niveau ${level}`);
  if (remove.length) await member.roles.remove(remove, `Niveau ${level}`);
}

// ---------- Annonce de montée de niveau ----------
function formatMessage(template, member, level) {
  return template
    .replaceAll('{player}', `<@${member.id}>`)
    .replaceAll('{user}', `<@${member.id}>`)
    .replaceAll('{username}', member.user.username)
    .replaceAll('{level}', String(level))
    .replaceAll('{server}', member.guild.name);
}

async function announce(member, level, cfg, sourceChannel) {
  const mode = cfg.announce.mode;
  if (mode === 'off') return;
  const payload = {
    content: formatMessage(cfg.announce.message, member, level),
    allowedMentions: { users: [member.id] }, // jamais @everyone ni un rôle
  };

  if (mode === 'dm') {
    await member.send(payload).catch(() => {}); // MP fermés : on n'insiste pas
    return;
  }

  const channel =
    mode === 'channel'
      ? await member.guild.channels.fetch(cfg.announce.channelId).catch(() => null)
      : sourceChannel;
  if (!channel?.isTextBased()) return;
  const perms = channel.permissionsFor(member.guild.members.me);
  if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) return;
  await channel.send(payload).catch((err) => console.error('[levels] annonce :', err.message));
}

// ---------- Gain / perte d'XP ----------
// Toutes les modifications passent par ici pour que rôles et annonces restent cohérents
async function applyXp(member, update, { channel = null, announce: doAnnounce = true, cfg = null } = {}) {
  const conf = cfg || loadConfig(member.guild.id);
  const row = getRow(member.guild.id, member.id);
  const before = row.xp;
  const next = { ...row, ...update(row) };
  next.xp = Math.max(0, Math.floor(next.xp));
  stmts.upsert.run(next);

  const oldLevel = levelInfo(before).level;
  const newLevel = levelInfo(next.xp).level;
  if (oldLevel !== newLevel) {
    await syncRewards(member, newLevel, conf).catch((err) => console.error('[levels] rôles :', err.message));
    if (newLevel > oldLevel && doAnnounce) await announce(member, newLevel, conf, channel);
  }
  return { before, after: next.xp, oldLevel, newLevel };
}

const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const FORUM_TYPES = [ChannelType.GuildForum, ChannelType.GuildMedia];

async function handleMessage(message) {
  if (!message.inGuild() || message.author.bot || message.webhookId || message.system) return;
  const cfg = loadConfig(message.guildId);
  if (!cfg.enabled || !cfg.text.enabled) return;

  const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member || !canEarn(member, message.channel, cfg)) return;

  const now = Math.floor(Date.now() / 1000);
  const row = getRow(message.guildId, member.id);

  // Le message qui ouvre un post de forum a le même identifiant que le post
  const isNewPost =
    message.channel.isThread() && message.id === message.channelId && FORUM_TYPES.includes(message.channel.parent?.type);

  let gain = 0;
  let last = row.last_message_at;
  if (now - row.last_message_at >= cfg.text.cooldown) {
    gain += randInt(cfg.text.min, cfg.text.max);
    last = now;
  }
  if (isNewPost) gain += cfg.text.forumBonus;
  gain = Math.round(gain * cfg.rate);

  await applyXp(
    member,
    (r) => ({ xp: r.xp + gain, messages: r.messages + 1, last_message_at: last }),
    { channel: message.channel, cfg }
  );
}

// ---------- XP vocal : une vérification par minute ----------
function handles(client, guildId) {
  if (client.isCustom) return client.customGuildId === guildId;
  return !require('./customBots').isActive(guildId);
}

// Minutes vocales accumulées depuis le dernier gain (guildId:userId -> minutes)
const voiceProgress = new Map();

const isMuted = (vs) => vs.selfMute || vs.selfDeaf || vs.serverMute || vs.serverDeaf;

async function voiceTick(client) {
  for (const guild of client.guilds.cache.values()) {
    if (!handles(client, guild.id) || !guild.voiceStates.cache.size) continue;
    const cfg = loadConfig(guild.id);
    if (!cfg.enabled || !cfg.voice.enabled) continue;

    for (const vs of guild.voiceStates.cache.values()) {
      const channel = vs.channel;
      const member = vs.member;
      if (!channel || !member || member.user.bot) continue;
      if (channel.id === guild.afkChannelId) continue;
      if (cfg.voice.ignoreMuted && isMuted(vs)) continue;
      if (cfg.voice.needCompany) {
        // Il faut au moins une autre vraie personne qui écoute
        const others = channel.members.filter((m) => m.id !== member.id && !m.user.bot && !m.voice.selfDeaf && !m.voice.serverDeaf);
        if (!others.size) continue;
      }
      if (!canEarn(member, channel, cfg)) continue;

      // On compte les minutes ; l'XP tombe toutes les « every » minutes
      const key = `${guild.id}:${member.id}`;
      const minutes = (voiceProgress.get(key) || 0) + 1;
      let gain = 0;
      if (minutes >= cfg.voice.every) {
        gain = Math.round(cfg.voice.xp * cfg.rate);
        voiceProgress.delete(key);
      } else {
        voiceProgress.set(key, minutes);
      }
      await applyXp(member, (r) => ({ xp: r.xp + gain, voice_minutes: r.voice_minutes + 1 }), { channel, cfg }).catch(
        (err) => console.error('[levels] vocal :', err.message)
      );
    }
  }
}

function startVoice(client) {
  if (client.levelsTimer) clearInterval(client.levelsTimer);
  client.levelsTimer = setInterval(() => {
    if (!client.isReady()) {
      // Bot perso arrêté : on arrête aussi son minuteur
      clearInterval(client.levelsTimer);
      client.levelsTimer = null;
      return;
    }
    voiceTick(client).catch((err) => console.error('[levels] vocal :', err));
  }, VOICE_TICK_MS);
}

// ---------- Lecture : rang, classement ----------
function getStats(guildId, userId) {
  const row = getRow(guildId, userId);
  const rank = row.xp > 0 ? stmts.above.get(guildId, row.xp, row.xp, userId).n + 1 : null;
  return { ...row, ...levelInfo(row.xp), rank };
}

function leaderboard(guildId, limit = 10, offset = 0) {
  return stmts.top.all(guildId, limit, offset).map((row, i) => ({ ...row, ...levelInfo(row.xp), rank: offset + i + 1 }));
}

const countRanked = (guildId) => stmts.count.get(guildId).n;

// ---------- Actions des administrateurs ----------
const giveXp = (member, amount, opts) => applyXp(member, (r) => ({ xp: r.xp + amount }), opts);
const setLevel = (member, level, opts) => applyXp(member, () => ({ xp: totalXpForLevel(level) }), opts);
const resetMember = (member) => applyXp(member, () => ({ xp: 0 }), { announce: false }).then(() => stmts.deleteOne.run(member.guild.id, member.id));
const resetGuild = (guildId) => stmts.deleteAll.run(guildId).changes;

module.exports = {
  MODULE, DEFAULTS, RATES, MAX_LEVEL, MAX_REWARDS,
  loadConfig, saveConfig, normalizeConfig,
  xpToNext, levelInfo, totalXpForLevel,
  handleMessage, startVoice, syncRewards,
  getStats, leaderboard, countRanked,
  giveXp, setLevel, resetMember, resetGuild,
};
