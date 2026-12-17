const {
  Client, GatewayIntentBits, Partials, ActivityType, Events, Routes,
  PermissionFlagsBits, PermissionsBitField,
} = require('discord.js');
const { db, getModuleConfig, setModuleConfig } = require('../database');
const { encrypt, decrypt } = require('../utils/secrets');
const { loadHandlers } = require('../loader');

const MODULE = 'custombot';
const API = 'https://discord.com/api/v10';
const DEFAULTS = {
  enabled: false, clientId: null, botTag: null, tokenEnc: null,
  status: 'online', activityType: 'Listening', activityText: '/help',
};
const STATUSES = ['online', 'idle', 'dnd', 'invisible'];
const ACTIVITY_TYPES = ['Playing', 'Listening', 'Watching', 'Competing'];
const INVITE_PERMS = new PermissionsBitField([
  PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.ManageMessages, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ViewAuditLog,
  PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers, PermissionFlagsBits.Connect, // salons temporaires
  PermissionFlagsBits.ModerateMembers, PermissionFlagsBits.KickMembers, PermissionFlagsBits.BanMembers, // modération
]).bitfield.toString();

const clients = new Map(); // guildId -> Client
let mainClient = null;

const isActive = (guildId) => {
  const c = clients.get(guildId);
  return Boolean(c?.isReady() && c.guilds.cache.has(guildId));
};
const guildFor = (guildId) => (isActive(guildId) ? clients.get(guildId).guilds.cache.get(guildId) : null);

// Vérifie le jeton AVANT de l'enregistrer
async function inspectToken(token) {
  const headers = { Authorization: `Bot ${token}` };
  const me = await fetch(`${API}/users/@me`, { headers }).catch(() => null);
  if (!me) return { ok: false, reason: 'Impossible de joindre Discord.' };
  if (me.status === 401) return { ok: false, reason: 'Jeton invalide.' };
  if (!me.ok) return { ok: false, reason: `Discord a répondu ${me.status}.` };
  const user = await me.json();
  if (!user.bot) return { ok: false, reason: "Ce jeton n'appartient pas à un bot." };

  // « Server Members Intent » (bit 14 = activé, bit 15 = activé et limité à <100 serveurs)
  const app = await fetch(`${API}/applications/@me`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (app && !(app.flags & ((1 << 14) | (1 << 15)))) {
    return { ok: false, reason: 'Active « Server Members Intent » dans l’onglet Bot du Developer Portal, puis réessaie.' };
  }
  return { ok: true, id: user.id, tag: user.username };
}

function applyPresence(client, cfg) {
  client.user.setPresence({
    status: STATUSES.includes(cfg.status) ? cfg.status : 'online',
    activities: cfg.activityText
      ? [{ name: cfg.activityText, type: ActivityType[ACTIVITY_TYPES.includes(cfg.activityType) ? cfg.activityType : 'Playing'] }]
      : [],
  });
}

// Le bot perso ne reste que dans SON serveur et y enregistre ses commandes
async function onGuild(client, guild) {
  if (guild.id !== client.customGuildId) {
    await guild.leave().catch(() => {});
    return;
  }
  const body = [...client.commands.values()].map((c) => c.data.toJSON());
  await client.rest
    .put(Routes.applicationGuildCommands(client.user.id, guild.id), { body })
    .catch((err) => console.error(`[customBot ${guild.id}] commandes :`, err.message));
}

async function stop(guildId) {
  const c = clients.get(guildId);
  if (c) { c.destroy(); clients.delete(guildId); }
}

async function start(guildId) {
  await stop(guildId);
  const cfg = getModuleConfig(guildId, MODULE, DEFAULTS);
  if (!cfg.enabled || !cfg.tokenEnc) return;
  // Anti-spam des œufs de Pets : texte des messages lu seulement si l'intent est coché sur le portail
  const withContent = await require('./messageContent').hasMessageContentIntent(decrypt(cfg.tokenEnc), `bot perso du serveur ${guildId}`);

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildModeration,
      // Anti-spam des œufs de Pets : utilisé seulement si « Message Content Intent » est coché sur le portail
      ...(withContent ? [GatewayIntentBits.MessageContent] : []),
    ],
    partials: [Partials.GuildMember, Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
  });
  client.isCustom = true;
  client.customGuildId = guildId;
  loadHandlers(client);
  client.on(Events.Error, (err) => console.error(`[customBot ${guildId}]`, err.message));
  client.on(Events.GuildCreate, (g) => onGuild(client, g));

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Délai dépassé')), 30_000);
      client.once(Events.ClientReady, () => { clearTimeout(timer); resolve(); });
      client.login(decrypt(cfg.tokenEnc)).catch((err) => { clearTimeout(timer); reject(err); });
    });
  } catch (err) {
    client.destroy();
    throw err;
  }

  clients.set(guildId, client);
  for (const g of client.guilds.cache.values()) await onGuild(client, g);
  applyPresence(client, cfg);
  const guild = client.guilds.cache.get(guildId);
  if (guild) console.log(`🤖 Bot perso en ligne pour ${guild.name} (${guildId}) : ${client.user.tag}`);
  else {
    // Retiré du serveur (ou serveur supprimé) : on l'arrête et on le met en pause (le jeton est gardé)
    await stop(guildId);
    const cur = getModuleConfig(guildId, MODULE, DEFAULTS);
    setModuleConfig(guildId, MODULE, { ...cur, enabled: false });
    console.warn(`🛑 Bot perso ${client.user.tag} arrêté : il n'est plus sur son serveur ${guildId}. Pour le remettre : réinvite-le puis réactive-le dans le dashboard (Bot personnalisé).`);
  }
}

// Désactive un bot perso qui ne peut plus fonctionner (le jeton chiffré est oublié, le reste est gardé)
function disable(guildId, why) {
  const cfg = getModuleConfig(guildId, MODULE, DEFAULTS);
  setModuleConfig(guildId, MODULE, { ...cfg, enabled: false, tokenEnc: null });
  console.warn(`🛑 Bot perso du serveur ${guildId} désactivé : ${why}. Colle un nouveau jeton dans le dashboard (Bot personnalisé) pour le réactiver.`);
}

async function startAll(main) {
  mainClient = main;
  const rows = db.prepare('SELECT guild_id FROM module_settings WHERE module = ?').all(MODULE);
  for (const { guild_id } of rows) {
    await start(guild_id).catch((err) => {
      // Jeton refusé par Discord : application supprimée ou jeton régénéré. Inutile de réessayer à chaque démarrage.
      if (err.code === 'TokenInvalid' || err.status === 401) disable(guild_id, 'jeton refusé par Discord (bot supprimé ou jeton régénéré)');
      else console.error(`[customBot ${guild_id}] démarrage :`, err.message);
    });
  }
}

function explain(err) {
  if (err.code === 'DisallowedIntents') return 'Active « Server Members Intent » dans le Developer Portal (onglet Bot).';
  if (err.code === 'TokenInvalid') return 'Jeton invalide.';
  return `Connexion impossible : ${err.message}`;
}

// Enregistre le formulaire du dashboard. Retourne { ok, reason? }
async function save(guildId, body) {
  const cur = getModuleConfig(guildId, MODULE, DEFAULTS);
  const next = { ...cur };

  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (token) {
    const info = await inspectToken(token);
    if (!info.ok) return info;
    if (mainClient && info.id === mainClient.user.id) return { ok: false, reason: 'Utilise le jeton de TON application, pas celui d’Aiby.' };
    const rows = db.prepare('SELECT guild_id, config FROM module_settings WHERE module = ?').all(MODULE);
    if (rows.some((r) => r.guild_id !== guildId && JSON.parse(r.config).clientId === info.id)) {
      return { ok: false, reason: 'Cette application est déjà utilisée sur un autre serveur.' };
    }
    next.tokenEnc = encrypt(token);
    next.clientId = info.id;
    next.botTag = info.tag;
  }

  next.enabled = body.enabled === 'on';
  if (next.enabled && !next.tokenEnc) return { ok: false, reason: 'Colle d’abord le jeton de ton bot.' };
  next.status = STATUSES.includes(body.status) ? body.status : 'online';
  next.activityType = ACTIVITY_TYPES.includes(body.activityType) ? body.activityType : 'Playing';
  next.activityText = typeof body.activityText === 'string' ? body.activityText.trim().slice(0, 128) : '';
  setModuleConfig(guildId, MODULE, next);

  if (!next.enabled) { await stop(guildId); return { ok: true }; }
  try {
    await start(guildId);
  } catch (err) {
    return { ok: false, reason: `Enregistré, mais ${explain(err)}` };
  }
  return { ok: true };
}

async function remove(guildId) {
  await stop(guildId);
  setModuleConfig(guildId, MODULE, { ...DEFAULTS });
}

// Ce qu'on peut montrer à la vue : jamais le jeton
function publicView(guildId) {
  const cfg = getModuleConfig(guildId, MODULE, DEFAULTS);
  return {
    enabled: cfg.enabled,
    hasToken: Boolean(cfg.tokenEnc),
    botTag: cfg.botTag,
    status: cfg.status,
    activityType: cfg.activityType,
    activityText: cfg.activityText,
    activityTypes: ACTIVITY_TYPES,
    online: Boolean(clients.get(guildId)?.isReady()),
    inGuild: isActive(guildId),
    inviteUrl: cfg.clientId
      ? `https://discord.com/oauth2/authorize?client_id=${cfg.clientId}&scope=bot%20applications.commands&permissions=${INVITE_PERMS}&guild_id=${guildId}&disable_guild_select=true`
      : null,
  };
}

// Le serveur vu par le bot qui s'en occupe : le bot perso s'il est actif, sinon Aiby (null si aucun n'y est)
const anyGuild = (guildId) => guildFor(guildId) || mainClient?.guilds.cache.get(guildId) || null;

module.exports = { MODULE, DEFAULTS, isActive, guildFor, anyGuild, startAll, save, remove, publicView };