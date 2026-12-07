// Salons vocaux temporaires : rejoindre un « hub » crée un salon vocal perso,
// supprimé automatiquement dès qu'il est vide.
const { ChannelType, PermissionFlagsBits, OverwriteType, EmbedBuilder } = require('discord.js');
const { db, getModuleConfig, setModuleConfig } = require('../database');

const MODULE = 'tempvoice';
const MAX_HUBS = 100;
const DEFAULT_TEMPLATE = 'Salon de {displayname}';
const CREATE_COOLDOWN_MS = 10_000;      // anti-spam : un salon toutes les 10 s par membre
const RENAME_WINDOW_MS = 10 * 60_000;   // Discord : 2 renommages max par salon toutes les 10 min
const RENAME_MAX = 2;

// Commandes du module (l'ordre est celui du dashboard)
const COMMANDS = [
  { key: 'ban', description: 'Bannir un utilisateur du salon vocal temporaire' },
  { key: 'claim', description: 'Réclamer la propriété du salon vocal temporaire' },
  { key: 'clean', description: 'Supprimer tous les salons temporaires inactifs' },
  { key: 'hide', description: 'Masquer le salon vocal temporaire' },
  { key: 'kick', description: 'Expulser un utilisateur du salon vocal temporaire' },
  { key: 'limit', description: "Modifier la limite d'utilisateurs d'un salon vocal temporaire" },
  { key: 'lock', description: 'Verrouiller le salon vocal temporaire' },
  { key: 'owner', description: 'Vérifier la propriété du salon vocal temporaire' },
  { key: 'rename', description: 'Renommer le salon vocal temporaire' },
  { key: 'reveal', description: 'Révéler le salon vocal temporaire' },
  { key: 'transfer', description: 'Transférer la propriété du salon vocal temporaire' },
  { key: 'unban', description: 'Débannir un utilisateur du salon vocal temporaire' },
  { key: 'unlock', description: 'Déverrouiller le salon vocal temporaire' },
];
const COMMAND_KEYS = COMMANDS.map((c) => c.key);

const DEFAULTS = {
  enabled: true,
  commands: Object.fromEntries(COMMAND_KEYS.map((k) => [k, true])),
};

// ---------- Base de données ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS temp_voice_hubs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id      TEXT NOT NULL,
    channel_id    TEXT NOT NULL UNIQUE,
    category_id   TEXT,
    name_template TEXT NOT NULL DEFAULT '${DEFAULT_TEMPLATE}',
    user_limit    INTEGER NOT NULL DEFAULT 0,
    bitrate       INTEGER,
    welcome       INTEGER NOT NULL DEFAULT 1,
    created_at    INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS temp_voice_hubs_guild ON temp_voice_hubs (guild_id);
  CREATE TABLE IF NOT EXISTS temp_voice_channels (
    channel_id TEXT PRIMARY KEY,
    guild_id   TEXT NOT NULL,
    hub_id     INTEGER,
    owner_id   TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS temp_voice_channels_guild ON temp_voice_channels (guild_id);
`);

const q = {
  hubs: db.prepare('SELECT * FROM temp_voice_hubs WHERE guild_id = ? ORDER BY id'),
  hub: db.prepare('SELECT * FROM temp_voice_hubs WHERE id = ?'),
  hubByChannel: db.prepare('SELECT * FROM temp_voice_hubs WHERE channel_id = ?'),
  countHubs: db.prepare('SELECT COUNT(*) AS n FROM temp_voice_hubs WHERE guild_id = ?'),
  insertHub: db.prepare(`
    INSERT INTO temp_voice_hubs (guild_id, channel_id, category_id, name_template, user_limit, bitrate, welcome)
    VALUES (@guild_id, @channel_id, @category_id, @name_template, @user_limit, @bitrate, @welcome)
  `),
  updateHub: db.prepare(`
    UPDATE temp_voice_hubs SET channel_id = @channel_id, category_id = @category_id, name_template = @name_template,
      user_limit = @user_limit, bitrate = @bitrate, welcome = @welcome WHERE id = @id
  `),
  deleteHub: db.prepare('DELETE FROM temp_voice_hubs WHERE id = ?'),
  temps: db.prepare('SELECT * FROM temp_voice_channels WHERE guild_id = ? ORDER BY created_at'),
  temp: db.prepare('SELECT * FROM temp_voice_channels WHERE channel_id = ?'),
  tempOfOwner: db.prepare('SELECT * FROM temp_voice_channels WHERE guild_id = ? AND owner_id = ?'),
  countFromHub: db.prepare('SELECT COUNT(*) AS n FROM temp_voice_channels WHERE hub_id = ?'),
  insertTemp: db.prepare('INSERT INTO temp_voice_channels (channel_id, guild_id, hub_id, owner_id) VALUES (?, ?, ?, ?)'),
  setOwner: db.prepare('UPDATE temp_voice_channels SET owner_id = ? WHERE channel_id = ?'),
  deleteTemp: db.prepare('DELETE FROM temp_voice_channels WHERE channel_id = ?'),
  detachHub: db.prepare('UPDATE temp_voice_channels SET hub_id = NULL WHERE hub_id = ?'),
};

// ---------- Réglages ----------
function loadConfig(guildId) {
  const cfg = getModuleConfig(guildId, MODULE, DEFAULTS);
  const commands = { ...DEFAULTS.commands };
  for (const k of COMMAND_KEYS) if (cfg.commands && typeof cfg.commands[k] === 'boolean') commands[k] = cfg.commands[k];
  return { enabled: cfg.enabled !== false, commands };
}

function saveConfig(guildId, cfg) {
  const commands = {};
  for (const k of COMMAND_KEYS) commands[k] = cfg.commands?.[k] !== false;
  setModuleConfig(guildId, MODULE, { enabled: Boolean(cfg.enabled), commands });
}

// ---------- Hubs ----------
const listHubs = (guildId) => q.hubs.all(guildId);
const getHub = (id) => q.hub.get(id) || null;
const hubByChannel = (channelId) => q.hubByChannel.get(channelId) || null;
const countHubs = (guildId) => q.countHubs.get(guildId).n;

// Valeurs déjà vérifiées par le dashboard ; on borne quand même ici
function hubRow(data) {
  return {
    channel_id: data.channelId,
    category_id: data.categoryId || null,
    name_template: String(data.nameTemplate || DEFAULT_TEMPLATE).slice(0, 100),
    user_limit: Math.min(99, Math.max(0, Number(data.userLimit) || 0)),
    bitrate: data.bitrate ? Math.min(384, Math.max(8, Number(data.bitrate))) : null,
    welcome: data.welcome ? 1 : 0,
  };
}
function createHub(guildId, data) {
  return q.insertHub.run({ guild_id: guildId, ...hubRow(data) }).lastInsertRowid;
}
function updateHub(id, data) {
  q.updateHub.run({ id, ...hubRow(data) });
}
function deleteHub(id) {
  q.detachHub.run(id); // les salons déjà ouverts restent gérés jusqu'à ce qu'ils se vident
  q.deleteHub.run(id);
}

// ---------- Salons temporaires ----------
const listTemps = (guildId) => q.temps.all(guildId);
const getTemp = (channelId) => q.temp.get(channelId) || null;
const forgetTemp = (channelId) => q.deleteTemp.run(channelId);
const humans = (channel) => channel.members.filter((m) => !m.user.bot).size;

// Permissions données au propriétaire et au bot dans le salon créé
const OWNER_PERMS = [
  PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak,
  PermissionFlagsBits.Stream, PermissionFlagsBits.UseVAD,
];
const BOT_PERMS = [
  PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.MoveMembers, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
];

// Permissions indispensables au bot (le dashboard les affiche si elles manquent)
const REQUIRED = [
  { flag: PermissionFlagsBits.ManageChannels, label: 'Gérer les salons', why: 'créer et supprimer les salons' },
  { flag: PermissionFlagsBits.MoveMembers, label: 'Déplacer des membres', why: 'déplacer les membres dans leur salon' },
  { flag: PermissionFlagsBits.ManageRoles, label: 'Gérer les rôles', why: 'verrouiller, masquer, bannir' },
  { flag: PermissionFlagsBits.Connect, label: 'Se connecter', why: 'gérer les salons vocaux' },
  { flag: PermissionFlagsBits.ViewChannel, label: 'Voir les salons', why: 'voir les hubs' },
];
function missingPermissions(guild) {
  const me = guild.members.me;
  if (!me) return REQUIRED;
  return REQUIRED.filter((p) => !me.permissions.has(p.flag));
}

function formatName(template, member, hubChannel, hubId) {
  const name = String(template || DEFAULT_TEMPLATE)
    .replaceAll('{username}', member.user.username)
    .replaceAll('{displayname}', member.displayName)
    .replaceAll('{hub}', hubChannel?.name || '')
    .replaceAll('{count}', String((hubId ? q.countFromHub.get(hubId).n : 0) + 1))
    .trim();
  return (name || `Salon de ${member.displayName}`).slice(0, 100);
}

function addOverwrite(list, id, type, allowFlags) {
  const allow = allowFlags.reduce((a, f) => a | f, 0n);
  const found = list.find((o) => o.id === id);
  if (found) {
    found.allow = BigInt(found.allow) | allow;
    found.deny = BigInt(found.deny) & ~allow;
  } else {
    list.push({ id, type, allow, deny: 0n });
  }
  return list;
}

const cooldowns = new Map(); // guildId:userId -> horodatage
const creating = new Set();

async function onJoinHub(member, hubChannel, hub) {
  const guild = member.guild;
  const key = `${guild.id}:${member.id}`;
  if (creating.has(key)) return;

  // Le membre a déjà un salon : on le renvoie dedans plutôt que d'en créer un autre
  const existing = q.tempOfOwner.get(guild.id, member.id);
  if (existing) {
    const ch = guild.channels.cache.get(existing.channel_id);
    if (ch) {
      await member.voice.setChannel(ch, 'Salon temporaire existant').catch(() => {});
      return;
    }
    forgetTemp(existing.channel_id);
  }

  const last = cooldowns.get(key) || 0;
  if (Date.now() - last < CREATE_COOLDOWN_MS) {
    await member.voice.disconnect('Anti-spam salons temporaires').catch(() => {});
    return;
  }

  const me = guild.members.me;
  if (!me?.permissions.has([PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers])) {
    console.warn(`[tempVoice ${guild.id}] permissions « Gérer les salons » / « Déplacer des membres » manquantes`);
    return;
  }

  creating.add(key);
  cooldowns.set(key, Date.now());
  let channel = null;
  try {
    const parent = (hub.category_id && guild.channels.cache.get(hub.category_id)) || hubChannel.parent || null;
    // Le salon reprend les permissions de sa catégorie, plus celles du propriétaire et du bot
    const overwrites = parent
      ? parent.permissionOverwrites.cache.map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield }))
      : [];
    addOverwrite(overwrites, member.id, OverwriteType.Member, OWNER_PERMS.filter((f) => me.permissions.has(f)));
    addOverwrite(overwrites, me.id, OverwriteType.Member, BOT_PERMS.filter((f) => me.permissions.has(f)));

    const options = {
      name: formatName(hub.name_template, member, hubChannel, hub.id),
      type: ChannelType.GuildVoice,
      parent: parent?.id ?? null,
      userLimit: hub.user_limit || 0,
      permissionOverwrites: overwrites,
      reason: `Salon temporaire de ${member.user.tag}`,
    };
    if (hub.bitrate) options.bitrate = Math.min(hub.bitrate * 1000, guild.maximumBitrate || 96_000);

    channel = await guild.channels.create(options);
    q.insertTemp.run(channel.id, guild.id, hub.id, member.id);

    try {
      await member.voice.setChannel(channel, 'Salon temporaire');
    } catch {
      // Le membre est parti entre-temps : on ne laisse pas un salon vide traîner
      await deleteIfEmpty(channel);
      return;
    }

    if (hub.welcome) await sendWelcome(channel, member).catch(() => {});
  } catch (err) {
    console.error(`[tempVoice ${guild.id}] création :`, err.message);
    if (channel) await deleteIfEmpty(channel);
  } finally {
    creating.delete(key);
  }
}

async function sendWelcome(channel, member) {
  const cfg = loadConfig(channel.guild.id);
  const cmds = COMMANDS.filter((c) => cfg.commands[c.key] && c.key !== 'clean').map((c) => `\`/voice-${c.key}\``);
  const embed = new EmbedBuilder()
    .setColor(0x4d6bfe)
    .setTitle('🔊 Ton salon temporaire')
    .setDescription(
      `Bienvenue ${member} ! Ce salon est à toi : il sera supprimé dès qu'il sera vide.` +
      (cmds.length ? `\n\n**Commandes :** ${cmds.join(' ')}` : '')
    );
  await channel.send({ content: `${member}`, embeds: [embed], allowedMentions: { users: [member.id] } });
}

async function deleteIfEmpty(channel) {
  if (!channel || humans(channel) > 0) return false;
  forgetTemp(channel.id);
  await channel.delete('Salon temporaire vide').catch((err) => {
    if (err.code !== 10003) console.error(`[tempVoice ${channel.guild.id}] suppression :`, err.message);
  });
  return true;
}

// Appelé à chaque changement d'état vocal
async function onVoiceStateUpdate(oldState, newState) {
  const guild = newState.guild || oldState.guild;

  // Départ d'un salon temporaire → suppression s'il est vide
  if (oldState.channelId && oldState.channelId !== newState.channelId && getTemp(oldState.channelId)) {
    const ch = oldState.channel || guild.channels.cache.get(oldState.channelId);
    if (ch) await deleteIfEmpty(ch);
    else forgetTemp(oldState.channelId);
  }

  // Arrivée dans un hub → création du salon
  if (newState.channelId && newState.channelId !== oldState.channelId) {
    const member = newState.member;
    if (!member || member.user.bot) return;
    const hub = hubByChannel(newState.channelId);
    if (!hub || hub.guild_id !== guild.id) return;
    if (!loadConfig(guild.id).enabled) return;
    await onJoinHub(member, newState.channel, hub);
  }
}

// Au démarrage : on oublie les salons disparus, on supprime les vides
// et on s'occupe des membres déjà assis dans un hub
async function cleanGuild(guild) {
  let removed = 0;
  for (const row of listTemps(guild.id)) {
    const ch = guild.channels.cache.get(row.channel_id);
    if (!ch) { forgetTemp(row.channel_id); continue; }
    if (await deleteIfEmpty(ch)) removed++;
  }
  return removed;
}

async function start(client) {
  const customBots = require('./customBots');
  for (const guild of client.guilds.cache.values()) {
    const handles = client.isCustom ? client.customGuildId === guild.id : !customBots.isActive(guild.id);
    if (!handles) continue;
    try {
      await cleanGuild(guild);
      if (!loadConfig(guild.id).enabled) continue;
      for (const hub of listHubs(guild.id)) {
        const hubChannel = guild.channels.cache.get(hub.channel_id);
        if (!hubChannel) continue;
        for (const member of hubChannel.members.values()) {
          if (!member.user.bot) await onJoinHub(member, hubChannel, hub);
        }
      }
    } catch (err) {
      console.error(`[tempVoice ${guild.id}] démarrage :`, err.message);
    }
  }
}

// ---------- Actions utilisées par les commandes ----------
async function setOwner(channel, row, newOwnerId) {
  const me = channel.guild.members.me;
  q.setOwner.run(newOwnerId, channel.id);
  await channel.permissionOverwrites.edit(
    newOwnerId,
    Object.fromEntries(OWNER_PERMS.filter((f) => me.permissions.has(f)).map((f) => [permName(f), true])),
    { reason: 'Nouveau propriétaire du salon temporaire' }
  );
  if (row.owner_id !== newOwnerId) {
    await channel.permissionOverwrites.delete(row.owner_id, 'Ancien propriétaire').catch(() => {});
  }
}

const permName = (flag) => Object.keys(PermissionFlagsBits).find((k) => PermissionFlagsBits[k] === flag);

// Verrouiller / masquer : on retire la permission à @everyone et à chaque rôle du salon.
// Déverrouiller / révéler : on remet la valeur de la catégorie.
async function setRolePermission(channel, flag, blocked, reason) {
  const name = permName(flag);
  const parent = channel.parent;
  const roleIds = new Set([channel.guild.roles.everyone.id]);
  for (const o of channel.permissionOverwrites.cache.values()) if (o.type === OverwriteType.Role) roleIds.add(o.id);
  for (const id of roleIds) {
    let value = false;
    if (!blocked) {
      const p = parent?.permissionOverwrites.cache.get(id);
      value = p?.allow.has(flag) ? true : p?.deny.has(flag) ? false : null;
    }
    await channel.permissionOverwrites.edit(id, { [name]: value }, { reason });
  }
}

function isBlocked(channel, flag) {
  const o = channel.permissionOverwrites.cache.get(channel.guild.roles.everyone.id);
  return Boolean(o?.deny.has(flag));
}

// Renommage : Discord n'accepte que 2 changements de nom par salon toutes les 10 minutes
const renames = new Map(); // channelId -> [horodatages]
function renameWait(channelId) {
  const now = Date.now();
  const list = (renames.get(channelId) || []).filter((t) => now - t < RENAME_WINDOW_MS);
  renames.set(channelId, list);
  return list.length >= RENAME_MAX ? RENAME_WINDOW_MS - (now - list[0]) : 0;
}
function noteRename(channelId) {
  renames.get(channelId)?.push(Date.now()) ?? renames.set(channelId, [Date.now()]);
}

module.exports = {
  MODULE, DEFAULTS, MAX_HUBS, DEFAULT_TEMPLATE, COMMANDS, COMMAND_KEYS, REQUIRED,
  loadConfig, saveConfig, missingPermissions,
  listHubs, getHub, hubByChannel, countHubs, createHub, updateHub, deleteHub,
  listTemps, getTemp, forgetTemp, humans, deleteIfEmpty, cleanGuild,
  onVoiceStateUpdate, start,
  setOwner, setRolePermission, isBlocked, renameWait, noteRename,
};
