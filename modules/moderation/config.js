// Réglages du module Modération : règles, actions automatiques, salons restreints, logs, commandes.
// Tout ce qui est lu en base ou reçu du dashboard repasse par normalizeConfig().
const { GatewayIntentBits, PermissionFlagsBits: P } = require('discord.js');
const { getModuleConfig, setModuleConfig } = require('../../database');
const { normalizeEmbed } = require('./embeds');

const MODULE = 'moderation';

// Ce que fait une règle quand elle se déclenche (« avertir » = ajouter une infraction)
const RULE_ACTIONS = {
  off: 'Désactivé',
  delete: 'Supprimer le message',
  warn: 'Avertir le membre',
  delete_warn: 'Supprimer et avertir',
};

// params : réglages numériques de la règle (min / max appliqués à l'enregistrement)
const RULES = [
  { key: 'badwords', label: 'Mots interdits', reason: 'Mot interdit', desc: 'Les accents et les majuscules ne comptent pas.', words: true },
  {
    key: 'repeated', label: 'Texte répétitif', reason: 'Texte répétitif', desc: 'Caractères, mots ou messages répétés à la suite.',
    params: [
      { key: 'chars', label: 'Même caractère à la suite', min: 4, max: 100, def: 15 },
      { key: 'words', label: 'Même mot à la suite', min: 3, max: 50, def: 6 },
      { key: 'messages', label: 'Même message à la suite (en 1 min)', min: 2, max: 20, def: 4 },
    ],
  },
  { key: 'invites', label: 'Invitations de serveur', reason: 'Invitation vers un autre serveur', desc: 'Les invitations vers ce serveur restent autorisées.', guilds: true },
  { key: 'links', label: 'Liens externes', reason: 'Lien externe', desc: 'Tous les liens, sauf ceux des sites autorisés.', domains: true },
  {
    key: 'caps', label: 'Majuscules excessives', reason: 'Trop de majuscules', desc: 'Les messages courts sont ignorés.',
    params: [
      { key: 'percent', label: 'Majuscules (%) à partir de', min: 30, max: 100, def: 70 },
      { key: 'min', label: 'Lettres minimum', min: 4, max: 200, def: 10 },
    ],
  },
  { key: 'emojis', label: 'Émojis excessifs', reason: 'Trop d’émojis', desc: 'Émojis classiques et émojis du serveur.', params: [{ key: 'max', label: 'Émojis autorisés par message', min: 1, max: 100, def: 10 }] },
  { key: 'spoilers', label: 'Spoilers excessifs', reason: 'Trop de spoilers', desc: 'Textes cachés avec ||…||.', params: [{ key: 'max', label: 'Spoilers autorisés par message', min: 1, max: 50, def: 5 }] },
  { key: 'pings', label: 'Pings interdits', reason: 'Ping interdit', desc: 'Seuls les rôles choisis peuvent ping.', pings: true },
  { key: 'mentions', label: 'Mentions excessives', reason: 'Trop de mentions', desc: 'Membres et rôles différents mentionnés.', params: [{ key: 'max', label: 'Mentions autorisées par message', min: 1, max: 50, def: 5 }] },
  { key: 'zalgo', label: 'Zalgo', reason: 'Texte zalgo', desc: 'Texte déformé par des accents empilés.' },
  {
    key: 'spam', label: 'Anti-spam', reason: 'Spam', desc: 'Trop de messages en peu de temps.',
    params: [
      { key: 'max', label: 'Messages', min: 3, max: 30, def: 6 },
      { key: 'seconds', label: 'En combien de secondes', min: 2, max: 60, def: 5 },
    ],
  },
];
// Ce que la règle « Pings interdits » peut bloquer (def : coché au départ)
const PING_KINDS = {
  everyone: { label: '@everyone et @here', def: true },
  roles: { label: 'Les rôles', def: true },
  members: { label: 'Les membres', def: false },
};
const RULE = Object.fromEntries(RULES.map((r) => [r.key, r]));

// Actions automatiques, de la plus légère à la plus sévère (la plus sévère l'emporte)
const AUTO_ACTIONS = {
  tempmute: { label: 'Rendre temporairement muet', level: 1, timed: true },
  mute: { label: 'Rendre muet', level: 2 },
  kick: { label: 'Expulser', level: 3 },
  tempban: { label: 'Bannir temporairement', level: 4, timed: true },
  ban: { label: 'Bannir', level: 5 },
};
const UNITS = { s: ['secondes', 1], m: ['minutes', 60], h: ['heures', 3600], d: ['jours', 86400] };

const LOG_EVENTS = [
  {
    group: 'Modération',
    events: {
      mod_warn: 'Membre averti (infraction)', mod_unwarn: 'Avertissement retiré', mod_mute: 'Membre rendu muet', mod_unmute: 'Parole rendue au membre', mod_kick: 'Membre expulsé',
      mod_ban: 'Ban par Aiby (commande ou action automatique)', mod_unban: 'Débannissement par Aiby',
      mod_automod: 'Message supprimé par l’auto-modération', mod_clear: 'Messages supprimés avec /clear',
    },
  },
  { group: 'Messages', events: { message_edit: 'Message modifié', message_delete: 'Message supprimé', message_invite: 'Invitation postée' } },
  {
    group: 'Membres',
    events: {
      member_nick: 'Pseudo modifié', member_ban: 'Membre banni (à la main ou par un autre bot)', member_join: 'Un membre a rejoint le serveur',
      member_leave: 'Un membre a quitté le serveur', member_unban: 'Membre débanni (à la main ou par un autre bot)', user_update: 'Utilisateur modifié (nom, avatar)',
    },
  },
  { group: 'Rôles', events: { role_create: 'Rôle créé', role_update: 'Rôle modifié', role_delete: 'Rôle supprimé', member_roles: 'Rôles du membre modifiés' } },
  { group: 'Vocal', events: { voice_join: 'Un membre a rejoint un salon vocal', voice_leave: 'Un membre a quitté un salon vocal' } },
  { group: 'Serveur', events: { guild_update: 'Serveur modifié', emoji_update: 'Émojis modifiés' } },
  { group: 'Salons', events: { channel_create: 'Salon créé', channel_update: 'Salon mis à jour', channel_delete: 'Salon supprimé' } },
];
const LOG_KEYS = LOG_EVENTS.flatMap((g) => Object.keys(g.events));
const LOG_DEFAULT_ON = LOG_KEYS.filter((k) => k.startsWith('mod_'));

const COMMANDS = [
  { key: 'ban', description: 'Bannir un membre du serveur', needs: 'Bannir des membres' },
  { key: 'tempban', description: 'Bannir temporairement un membre du serveur', needs: 'Bannir des membres' },
  { key: 'clear', description: 'Supprimer les derniers messages d’un salon', needs: 'Gérer les messages' },
  { key: 'clear-all-infractions', description: 'Supprimer toutes les infractions de tous les membres', needs: 'Gérer le serveur' },
  { key: 'infractions', description: 'Afficher les infractions d’un membre', needs: 'Exclure temporairement des membres' },
  { key: 'kick', description: 'Expulser un membre du serveur', needs: 'Expulser des membres' },
  { key: 'mute', description: 'Rendre muet un membre du serveur', needs: 'Exclure temporairement des membres' },
  { key: 'tempmute', description: 'Rendre temporairement muet un membre du serveur', needs: 'Exclure temporairement des membres' },
  { key: 'role-info', description: 'Obtenir des informations sur un rôle', needs: null },
  { key: 'server-info', description: 'Obtenir des informations sur le serveur', needs: null },
  { key: 'slowmode', description: 'Activer ou désactiver le mode lent dans un salon', needs: 'Gérer les salons' },
  { key: 'unban', description: 'Débannir un membre du serveur', needs: 'Bannir des membres' },
  { key: 'unmute', description: 'Rendre la parole à un membre du serveur', needs: 'Exclure temporairement des membres' },
  { key: 'unwarn', description: 'Retirer un avertissement à un membre', needs: 'Exclure temporairement des membres' },
  { key: 'user-info', description: 'Obtenir des informations sur un membre', needs: null },
  { key: 'warn', description: 'Avertir un membre (ajoute une infraction)', needs: 'Exclure temporairement des membres' },
];
const COMMAND_KEYS = COMMANDS.map((c) => c.key);

const MAX_WORDS = 300;
const MAX_PARTNERS = 100;
const MAX_AUTO_ACTIONS = 10;
const MAX_RESTRICTED = 25;
const MAX_DURATION_S = 365 * 86400;
const SNOWFLAKE = /^\d{17,20}$/;
// Les GIF du sélecteur de Discord sont des liens : sans ces sites, la règle « Liens externes » les bloquerait
const DEFAULT_DOMAINS = ['tenor.com', 'giphy.com', 'klipy.com', 'discord.com', 'discordapp.com', 'discordapp.net'];

// ---------- Nettoyage ----------
const int = (v, min, max, def) => {
  const n = v === '' || v === null || v === undefined ? NaN : Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => SNOWFLAKE.test(x)))].slice(0, 200);
const bool = (v, def) => (typeof v === 'boolean' ? v : def);

const cleanWords = (v) => [...new Set((Array.isArray(v) ? v : []).map((w) => String(w).trim().toLowerCase()).filter((w) => w.replace(/\*/g, '') && w.length <= 60))].slice(0, MAX_WORDS);
const cleanDomains = (v) => [...new Set((Array.isArray(v) ? v : [])
  .map((d) => String(d).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^\*?\./, '').replace(/^www\./, '').replace(/[/?#:].*$/, ''))
  .filter((d) => /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u.test(d)))].slice(0, 100);

// Serveurs partenaires : { id, name } (le nom ne sert qu'à l'affichage)
const cleanGuilds = (v) => {
  const seen = new Set();
  return (Array.isArray(v) ? v : [])
    .filter((g) => g && SNOWFLAKE.test(g.id) && !seen.has(g.id) && seen.add(g.id))
    .map((g) => ({ id: g.id, name: String(g.name || `Serveur ${g.id}`).slice(0, 100) }))
    .slice(0, MAX_PARTNERS);
};

function normalizeConfig(raw = {}) {
  const a = raw.automod || {};
  const rules = {};
  for (const r of RULES) {
    const cur = a.rules?.[r.key] || {};
    const out = { action: Object.hasOwn(RULE_ACTIONS, cur.action) ? cur.action : 'off' };
    for (const p of r.params || []) out[p.key] = int(cur[p.key], p.min, p.max, p.def);
    if (r.words) out.words = cleanWords(cur.words);
    if (r.domains) out.allowed = cleanDomains(cur.allowed ?? DEFAULT_DOMAINS);
    if (r.pings) {
      for (const [k, x] of Object.entries(PING_KINDS)) out[k] = bool(cur[k], x.def);
      out.roleIds = ids(cur.roleIds); // rôles qui ont le droit de ping
    }
    if (r.guilds) out.guilds = cleanGuilds(cur.guilds);
    rules[r.key] = out;
  }

  const autoActions = (Array.isArray(raw.autoActions) ? raw.autoActions : [])
    .filter((x) => x && Object.hasOwn(AUTO_ACTIONS, x.action))
    .slice(0, MAX_AUTO_ACTIONS)
    .map((x) => ({
      action: x.action,
      count: int(x.count, 1, 50, 3),
      window: int(x.window, 10, MAX_DURATION_S, 1800),
      duration: AUTO_ACTIONS[x.action].timed ? int(x.duration, 10, MAX_DURATION_S, 3600) : null,
    }));

  const seen = new Set();
  const restricted = (Array.isArray(raw.restricted) ? raw.restricted : [])
    .filter((x) => x && SNOWFLAKE.test(x.channelId) && !seen.has(x.channelId) && seen.add(x.channelId))
    .map((x) => ({ channelId: x.channelId, commands: x.commands === true, images: x.images === true, videos: x.videos === true }))
    // Un salon sans rien d'autorisé effacerait tous les messages
    .filter((x) => x.commands || x.images || x.videos)
    .slice(0, MAX_RESTRICTED);

  const logs = raw.logs || {};
  return {
    enabled: bool(raw.enabled, false),
    automod: { ignoreBots: bool(a.ignoreBots, true), ignoredChannelIds: ids(a.ignoredChannelIds), rules },
    autoActions,
    restricted,
    restrictedNotify: { dm: bool(raw.restrictedNotify?.dm, true), reply: bool(raw.restrictedNotify?.reply, false) },
    immuneRoleIds: ids(raw.immuneRoleIds),
    dmSanctions: bool(raw.dmSanctions, true),
    logs: {
      channelId: SNOWFLAKE.test(logs.channelId) ? logs.channelId : null,
      guildId: SNOWFLAKE.test(logs.guildId) ? logs.guildId : null, // serveur du salon de logs (null = ce serveur)
      events: Object.fromEntries(LOG_KEYS.map((k) => [k, bool(logs.events?.[k], LOG_DEFAULT_ON.includes(k))])),
      ignoredChannelIds: ids(logs.ignoredChannelIds),
      ignoreBots: bool(logs.ignoreBots, true),
      hideAvatars: bool(logs.hideAvatars, false),
      // Mode avancé : un salon et un embed par log. Les réglages restent enregistrés quand on le coupe.
      advanced: bool(logs.advanced, false),
      channels: Object.fromEntries(LOG_KEYS.filter((k) => SNOWFLAKE.test(logs.channels?.[k])).map((k) => [k, logs.channels[k]])),
      embeds: Object.fromEntries(LOG_KEYS.map((k) => [k, normalizeEmbed(logs.embeds?.[k])]).filter(([, e]) => e)),
    },
    commands: Object.fromEntries(COMMAND_KEYS.map((k) => [k, bool(raw.commands?.[k], true)])),
  };
}

const loadConfig = (guildId) => normalizeConfig(getModuleConfig(guildId, MODULE, {}));
const saveConfig = (guildId, cfg) => setModuleConfig(guildId, MODULE, normalizeConfig(cfg));

// ---------- Outils partagés ----------
// Un seul bot s'occupe d'un serveur : le bot perso s'il est actif, sinon Aiby
function handles(client, guildId) {
  if (client.isCustom) return client.customGuildId === guildId;
  return !require('../customBots').isActive(guildId);
}

// Sans « Message Content Intent », Discord envoie des messages vides : on ne peut rien vérifier
const canReadContent = (client) => Boolean(client?.options?.intents?.has?.(GatewayIntentBits.MessageContent));

const inChannels = (channel, list) => {
  if (!channel || !list.length) return false;
  return [channel.id, channel.parentId, channel.parent?.parentId].some((id) => id && list.includes(id));
};

// Salon de logs, ici ou sur un autre serveur. Un bot perso ne quitte pas son serveur :
// c'est alors le bot présent sur l'autre serveur (Aiby en général) qui envoie.
// Sans key : le salon par défaut.
const logChannelId = (logs, key) => (logs.advanced && logs.channels?.[key]) || logs.channelId;
function logGuild(guild, guildId) {
  if (!guildId || guildId === guild.id) return guild;
  return require('../customBots').anyGuild(guildId) || guild.client.guilds.cache.get(guildId) || null;
}
function logChannel(guild, cfg, key) {
  const channelId = logChannelId(cfg.logs, key);
  if (!channelId) return null;
  return logGuild(guild, cfg.logs.guildId)?.channels.cache.get(channelId) || null;
}

// Membres que ni l'auto-modération ni les commandes ne touchent
function isImmune(member, cfg) {
  return member.id === member.guild.ownerId
    || member.id === member.client.user.id
    || member.permissions.has(P.Administrator)
    || member.permissions.has(P.ManageGuild)
    || cfg.immuneRoleIds.some((id) => member.roles.cache.has(id));
}

// « 1h30 », « 10m », « 2 jours », « 1sem » -> secondes (null si illisible)
const DURATION_UNITS = [
  [/^(?:s|sec|secs|seconde|secondes)$/, 1], [/^(?:m|mn|min|mins|minute|minutes)$/, 60], [/^(?:h|heure|heures)$/, 3600],
  [/^(?:j|d|jour|jours|day|days)$/, 86400], [/^(?:w|sem|semaine|semaines)$/, 7 * 86400], [/^(?:mois)$/, 30 * 86400],
];
function parseDuration(text) {
  const s = String(text || '').toLowerCase().replace(/[\s,]|et/g, '');
  if (!s || !/^(?:\d{1,6}[a-z]+)+(?:\d{1,2})?$/.test(s)) return null;
  let total = 0;
  let last = null;
  for (const [, n, u] of s.matchAll(/(\d+)([a-z]*)/g)) {
    // « 1h30 » : un nombre final sans unité prend l'unité juste en dessous
    const mult = u ? DURATION_UNITS.find(([re]) => re.test(u))?.[1] : { 3600: 60, 60: 1 }[last];
    if (!mult) return null;
    total += Number(n) * mult;
    last = mult;
  }
  return total > 0 ? total : null;
}

function formatDuration(seconds) {
  const parts = [];
  let left = seconds;
  for (const [size, one, many] of [[86400, 'jour', 'jours'], [3600, 'heure', 'heures'], [60, 'minute', 'minutes'], [1, 'seconde', 'secondes']]) {
    const n = Math.floor(left / size);
    if (n) parts.push(`${n} ${n > 1 ? many : one}`);
    left -= n * size;
  }
  return parts.slice(0, 2).join(' ') || '0 seconde';
}

// Secondes -> { n, unit } pour les champs du dashboard
function splitDuration(seconds) {
  for (const unit of ['d', 'h', 'm']) if (seconds % UNITS[unit][1] === 0) return { n: seconds / UNITS[unit][1], unit };
  return { n: seconds, unit: 's' };
}

// Permissions Discord manquantes au bot
const NEEDED = [
  [P.ManageMessages, 'Gérer les messages'], [P.ModerateMembers, 'Exclure temporairement des membres'], [P.KickMembers, 'Expulser des membres'],
  [P.BanMembers, 'Bannir des membres'], [P.ManageChannels, 'Gérer les salons'], [P.ViewAuditLog, 'Voir les logs du serveur'],
];
const missingPermissions = (guild) => NEEDED.filter(([flag]) => !guild.members.me?.permissions.has(flag)).map(([, label]) => label);

module.exports = {
  MODULE, RULES, RULE, PING_KINDS, RULE_ACTIONS, AUTO_ACTIONS, UNITS, LOG_EVENTS, LOG_KEYS, COMMANDS, COMMAND_KEYS,
  MAX_WORDS, MAX_PARTNERS, MAX_AUTO_ACTIONS, MAX_RESTRICTED, MAX_DURATION_S,
  normalizeConfig, loadConfig, saveConfig, handles, canReadContent, inChannels, logChannel, logChannelId, logGuild, isImmune,
  parseDuration, formatDuration, splitDuration, missingPermissions,
};
