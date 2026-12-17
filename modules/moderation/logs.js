// Salon de logs : un message (embed) par événement coché dans le dashboard.
// Les actions faites sur le serveur (rôles, salons, bans…) viennent du journal d'audit :
// c'est la seule source qui dit QUI a fait l'action.
const { EmbedBuilder, escapeMarkdown } = require('discord.js');
const { loadConfig, handles, inChannels, logChannel, logChannelId } = require('./config');
const auditLog = require('../auditLog');
const { inviteCodes } = require('./checks');
const embeds = require('./embeds');

const COLORS = { ok: 0x34c38f, info: 0x4d6bfe, warn: 0xe9b44c, danger: 0xf06a7a };
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const who = (id) => (id ? `<@${id}> (\`${id}\`)` : 'Inconnu');

// Messages supprimés par Aiby elle-même : déjà signalés, l'événement de suppression ne doit pas les répéter
const ownDeletes = new Set();
function markDeleted(ids) {
  for (const id of ids) ownDeletes.add(id);
  setTimeout(() => ids.forEach((id) => ownDeletes.delete(id)), 60_000).unref?.();
}

// La config si cet événement doit être enregistré, sinon null
function active(guild, key) {
  if (!guild || !handles(guild.client, guild.id)) return null;
  const cfg = loadConfig(guild.id);
  return cfg.enabled && cfg.logs.events[key] && logChannelId(cfg.logs, key) ? cfg : null;
}

// Sur un autre serveur, Discord affiche « inconnu » pour les rôles et les salons d'ici : on écrit leur nom
const readable = (guild, text) => String(text)
  .replace(/<#(\d{17,20})>/g, (raw, id) => {
    const c = guild.channels.cache.get(id);
    return c ? `[#${escapeMarkdown(c.name)}](https://discord.com/channels/${guild.id}/${id})` : raw;
  })
  .replace(/<@&(\d{17,20})>/g, (raw, id) => {
    const r = guild.roles.cache.get(id);
    return r ? `**@${escapeMarkdown(r.name)}**` : raw;
  })
  .replace(/<@!?(\d{17,20})>/g, (raw, id) => {
    const name = guild.members.cache.get(id)?.displayName || guild.client.users.cache.get(id)?.username;
    return name ? `**${escapeMarkdown(name)}** ${raw}` : raw;
  });

// Envoie un log. data : { color, title, user, fields: [[nom, valeur, côte à côte]] }
// currentId : avertissement qui vient d'être donné (exclu du rappel des précédents)
async function send(guild, cfg, key, data) {
  const channel = logChannel(guild, cfg, key);
  if (!channel?.isTextBased?.()) return;
  const embed = cfg.logs.advanced ? customEmbed(guild, cfg, key, data, channel) : standardEmbed(guild, cfg, data, channel);
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } })
    .catch((err) => console.error(`[modération] salon de logs ${guild.id} (${key}) :`, err.message));
}

const shower = (guild, channel) => (v) => (channel.guild.id !== guild.id ? readable(guild, v) : String(v));
const authorOf = (cfg, user) => ({ name: cut(user.username || user.id, 200), ...(!cfg.logs.hideAvatars && user.displayAvatarURL ? { iconURL: user.displayAvatarURL({ size: 64 }) } : {}) });
// Plusieurs serveurs peuvent partager le même salon de logs : on précise d'où vient le log
const originFooter = (guild) => ({ text: cut(guild.name, 200), iconURL: guild.iconURL({ size: 64 }) || undefined });

function standardEmbed(guild, cfg, { color = 'info', title, user, fields = [] }, channel) {
  const show = shower(guild, channel);
  const embed = new EmbedBuilder().setColor(COLORS[color]).setTitle(title).setTimestamp();
  if (user) embed.setAuthor(authorOf(cfg, user));
  const list = fields.filter(([, v]) => v).slice(0, 25).map(([name, value, inline]) => ({ name, value: cut(show(value), 1024), inline: Boolean(inline) }));
  if (list.length) embed.addFields(list);
  if (channel.guild.id !== guild.id) embed.setFooter(originFooter(guild));
  return embed;
}

// ---------- Mode avancé ----------
// Nom d'un champ du log standard -> variable de l'embed. Un champ absent d'ici va dans {details}.
const FIELD_VARS = {
  Raison: 'raison', Durée: 'duree', Avertissement: 'avertissement', Règle: 'regle', Salon: 'salon', Contenu: 'contenu', Avant: 'avant', Après: 'apres',
  Lien: 'lien', Fichiers: 'fichiers', Messages: 'nombre', Invitation: 'invitation', 'Compte créé': 'compte', Membres: 'effectif', Arrivé: 'arrivee',
  Rôles: 'roles', Cible: 'cible', Détails: 'details',
};
const MEMBER_FIELDS = ['Membre', 'Auteur', 'Messages de'];
const STAFF_FIELDS = ['Par', 'Retiré par'];

// Rappel des avertissements : les plus récents d'abord, sans dépasser la place d'un champ
function history(guild, userId, currentId, show) {
  const sanctions = require('./sanctions'); // chargé ici : sanctions.js a besoin de ce fichier
  const rows = sanctions.listInfractions(guild.id, userId, 11).filter((r) => r.id !== currentId).slice(0, 10);
  if (!rows.length) return 'Aucun avertissement précédent.';
  const total = sanctions.countSince(guild.id, userId) - (currentId ? 1 : 0);
  const more = (n) => (n > 0 ? `\n… et ${n} de plus (\`/infractions\`)` : '');
  const lines = [];
  for (const r of rows) {
    const by = r.moderator_id === guild.client.user.id ? '🤖 automatique' : `par <@${r.moderator_id}>`;
    const line = `<t:${r.created_at}:d> · ${cut((r.reason || 'Aucune raison').replace(/\s+/g, ' '), 100)} · ${by}`;
    if (show([...lines, line].join('\n')).length > 950) break;
    lines.push(line);
  }
  return lines.join('\n') + more(total - lines.length);
}

function variables(guild, key, { title, user, fields = [], currentId = null }, show) {
  const vars = { action: title, serveur: escapeMarkdown(guild.name), date: `<t:${Math.floor(Date.now() / 1000)}:f>` };
  const details = [];
  let staffId = null;
  for (const [name, value] of fields) {
    if (!value) continue;
    const id = /<@(\d{17,20})>/.exec(String(value))?.[1];
    if (MEMBER_FIELDS.includes(name)) {
      vars['membre.id'] = id || '';
      vars.membre = id ? `<@${id}>` : String(value);
      const known = id && (user?.id === id ? user : guild.client.users.cache.get(id));
      vars['membre.nom'] = known?.username ? escapeMarkdown(known.username) : id || 'Inconnu';
    } else if (STAFF_FIELDS.includes(name)) { staffId = id; vars.staff = id ? `<@${id}>` : String(value); }
    else if (FIELD_VARS[name]) vars[FIELD_VARS[name]] = String(value);
    else if (name !== 'Infractions' && name !== 'Restants') details.push(`**${name}** : ${value}`);
  }
  if (details.length) vars.details = [vars.details, ...details].filter(Boolean).join('\n');

  const sanction = key.startsWith('mod_');
  const auto = sanction && (!staffId || staffId === guild.client.user.id);
  vars.origine = auto ? 'Automatique' : 'Manuelle';
  if (auto) vars.staff = ['mod_unmute', 'mod_unban'].includes(key) ? '🤖 Action automatique' : '🤖 Sanction automatique';
  const memberId = vars['membre.id'];
  if (memberId && embeds.varsOf(key).includes('historique')) {
    vars.infractions = String(require('./sanctions').countSince(guild.id, memberId));
    vars.historique = history(guild, memberId, currentId, show);
  }
  return vars;
}

// Titres, en-têtes et pieds d'embed n'affichent pas les mentions : on écrit les noms
function plainText(guild, text) {
  const name = (id) => guild.members.cache.get(id)?.displayName || guild.client.users.cache.get(id)?.username || id;
  return String(text)
    .replace(/<@&(\d+)>/g, (_, id) => `@${guild.roles.cache.get(id)?.name || id}`)
    .replace(/<@!?(\d+)>/g, (_, id) => `@${name(id)}`)
    .replace(/<#(\d+)>/g, (_, id) => `#${guild.channels.cache.get(id)?.name || id}`)
    .replace(/<t:(\d+)(?::\w)?>/g, (_, t) => new Date(t * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }))
    .replace(/\[([^\]]+)\]\(https?:[^)]+\)/g, '$1')
    .replace(/\\([\\*_`~|>])/g, '$1');
}

function renderEmbed(guild, cfg, tpl, vars, { user, channel }) {
  const show = shower(guild, channel);
  const plain = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, plainText(guild, v)]));
  let room = 5800; // Discord refuse un embed de plus de 6000 caractères en tout
  const take = (text, max) => { const t = cut(text, Math.min(max, room)); room -= t.length; return t; };
  const embed = new EmbedBuilder().setColor(parseInt(tpl.color.slice(1), 16)).setTimestamp();

  const title = take(embeds.fill(tpl.title, plain), 256);
  if (title) embed.setTitle(title);
  if (tpl.header && user) embed.setAuthor(authorOf(cfg, user));
  if (tpl.thumbnail && !cfg.logs.hideAvatars && user?.displayAvatarURL) embed.setThumbnail(user.displayAvatarURL({ size: 256 }));
  const footer = take(embeds.fill(tpl.footer, plain), 500);
  if (footer) embed.setFooter({ text: footer });
  else if (channel.guild.id !== guild.id) embed.setFooter(originFooter(guild));
  const description = take(show(embeds.fill(tpl.description, vars)), 3000);
  if (description) embed.setDescription(description);
  for (const f of tpl.fields) {
    const name = cut(embeds.fill(f.name, plain), 256);
    const value = show(embeds.fill(f.value, vars));
    if (!name || !value || room < name.length + 20) continue;
    room -= name.length;
    embed.addFields({ name, value: take(value, 1024), inline: f.inline });
  }
  // Tout était vide pour cet événement : Discord refuserait l'embed
  if (!title && !description && !embed.data.fields?.length) embed.setTitle(cut(plain.action, 256));
  return embed;
}

const customEmbed = (guild, cfg, key, data, channel) =>
  renderEmbed(guild, cfg, cfg.logs.embeds[key] || embeds.defaultEmbed(key), variables(guild, key, data, shower(guild, channel)), { user: data.user, channel });

// Bouton « Envoyer un exemple » du dashboard. Retourne { ok, reason? }
async function sendSample(guild, key, user) {
  const cfg = loadConfig(guild.id);
  const channel = logChannel(guild, cfg, key) || logChannel(guild, { logs: { ...cfg.logs, advanced: true } }, key);
  if (!channel?.isTextBased?.()) return { ok: false, reason: 'choisis d’abord un salon pour ce log.' };
  const vars = { ...embeds.sampleOf(key), serveur: escapeMarkdown(guild.name) };
  const tpl = cfg.logs.embeds[key] || embeds.defaultEmbed(key);
  try {
    await channel.send({ content: '🧪 Exemple de log (aucune sanction réelle)', embeds: [renderEmbed(guild, cfg, tpl, vars, { user, channel })], allowedMentions: { parse: [] } });
    return { ok: true, channel };
  } catch (err) {
    return { ok: false, reason: err.code === 50013 || err.code === 50001 ? 'le bot ne peut pas écrire dans ce salon.' : err.message };
  }
}

// ---------- Actions d'Aiby ----------
async function mod(guild, key, data) {
  const cfg = active(guild, key);
  if (cfg) await send(guild, cfg, key, data);
}

// ---------- Messages ----------
const isLogChannel = (id, cfg) => id === cfg.logs.channelId || (cfg.logs.advanced && Object.values(cfg.logs.channels).includes(id));
const skipMessage = (message, cfg) =>
  inChannels(message.channel, cfg.logs.ignoredChannelIds) || isLogChannel(message.channelId, cfg) || (cfg.logs.ignoreBots && message.author?.bot);
const quote = (text) => (text ? cut(text, 1000) : null);

async function messageDelete(message) {
  const cfg = active(message.guild, 'message_delete');
  if (!cfg || ownDeletes.has(message.id) || skipMessage(message, cfg)) return;
  const files = [...(message.attachments?.values?.() || [])].map((a) => a.name).join(', ');
  await send(message.guild, cfg, 'message_delete', {
    color: 'danger', title: 'Message supprimé', user: message.author,
    fields: [
      ['Auteur', message.author ? who(message.author.id) : 'Inconnu (message trop ancien)', true], ['Salon', `<#${message.channelId}>`, true],
      ['Contenu', quote(message.content)], ['Fichiers', files],
    ],
  });
}

async function messageDeleteBulk(messages, channel) {
  const cfg = active(channel.guild, 'message_delete');
  if (!cfg || inChannels(channel, cfg.logs.ignoredChannelIds)) return;
  const n = [...messages.keys()].filter((id) => !ownDeletes.has(id)).length;
  if (n) await send(channel.guild, cfg, 'message_delete', { color: 'danger', title: 'Suppression en masse', fields: [['Salon', `<#${channel.id}>`, true], ['Messages', n, true]] });
}

async function messageUpdate(oldMessage, message) {
  const cfg = active(message.guild, 'message_edit');
  if (!cfg || skipMessage(message, cfg)) return;
  await send(message.guild, cfg, 'message_edit', {
    color: 'warn', title: 'Message modifié', user: message.author,
    fields: [
      ['Auteur', who(message.author?.id), true], ['Salon', `<#${message.channelId}>`, true], ['Lien', `[Voir le message](${message.url})`, true],
      ['Avant', oldMessage.partial ? 'Inconnu (message trop ancien)' : quote(oldMessage.content)], ['Après', quote(message.content)],
    ],
  });
}

async function invitePosted(message) {
  const codes = inviteCodes(message.content || '');
  if (!codes.length) return;
  const cfg = active(message.guild, 'message_invite');
  if (!cfg || skipMessage(message, cfg)) return;
  await send(message.guild, cfg, 'message_invite', {
    color: 'warn', title: 'Invitation postée', user: message.author,
    fields: [['Auteur', who(message.author.id), true], ['Salon', `<#${message.channelId}>`, true], ['Invitation', codes.slice(0, 5).map((c) => `discord.gg/${c}`).join('\n')]],
  });
}

// ---------- Membres ----------
async function memberJoin(member) {
  const cfg = active(member.guild, 'member_join');
  if (!cfg) return;
  await send(member.guild, cfg, 'member_join', {
    color: 'ok', title: member.user.bot ? 'Un bot a été ajouté' : 'Un membre a rejoint le serveur', user: member.user,
    fields: [['Membre', who(member.id), true], ['Compte créé', `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, true], ['Membres', member.guild.memberCount, true]],
  });
}

async function memberLeave(member) {
  const cfg = active(member.guild, 'member_leave');
  if (!cfg) return;
  const roles = [...(member.roles?.cache?.values?.() || [])].filter((r) => r.id !== member.guild.id).map((r) => `<@&${r.id}>`).join(' ');
  await send(member.guild, cfg, 'member_leave', {
    color: 'danger', title: 'Un membre a quitté le serveur', user: member.user,
    fields: [['Membre', who(member.id), true], ['Arrivé', member.joinedTimestamp ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : null, true], ['Rôles', cut(roles, 1000)]],
  });
}

// Nom ou avatar du compte Discord : un envoi par serveur où se trouve le membre
async function userUpdate(oldUser, user) {
  if (oldUser.partial) return;
  const fields = [];
  if (oldUser.username !== user.username) fields.push(['Nom d’utilisateur', `${escapeMarkdown(oldUser.username)} → ${escapeMarkdown(user.username)}`]);
  if (oldUser.globalName !== user.globalName) fields.push(['Nom affiché', `${escapeMarkdown(oldUser.globalName || '—')} → ${escapeMarkdown(user.globalName || '—')}`]);
  if (oldUser.avatar !== user.avatar) fields.push(['Avatar', 'Modifié']);
  if (!fields.length) return;
  for (const guild of user.client.guilds.cache.values()) {
    if (!guild.members.cache.has(user.id)) continue;
    const cfg = active(guild, 'user_update');
    if (!cfg || (cfg.logs.ignoreBots && user.bot)) continue;
    await send(guild, cfg, 'user_update', { title: 'Utilisateur modifié', user, fields: [['Membre', who(user.id)], ...fields] });
  }
}

// ---------- Vocal ----------
async function voice(oldState, newState) {
  const { guild } = newState;
  if (oldState.channelId === newState.channelId) return; // micro coupé, partage d'écran…
  const joined = newState.channelId ? active(guild, 'voice_join') : null;
  const left = oldState.channelId ? active(guild, 'voice_leave') : null;
  const cfg = joined || left;
  const user = newState.member?.user ?? oldState.member?.user;
  if (!cfg || (cfg.logs.ignoreBots && user?.bot)) return;
  const moved = oldState.channelId && newState.channelId;
  await send(guild, cfg, joined ? 'voice_join' : 'voice_leave', {
    color: newState.channelId ? 'ok' : 'danger', user,
    title: moved ? 'Changement de salon vocal' : newState.channelId ? 'Un membre a rejoint un salon vocal' : 'Un membre a quitté un salon vocal',
    fields: [['Membre', who(newState.id), true], ['Salon', moved ? `<#${oldState.channelId}> → <#${newState.channelId}>` : `<#${newState.channelId || oldState.channelId}>`, true]],
  });
}

// ---------- Journal d'audit ----------
const AUDIT = {
  role_create: ['role_create', 'Rôle créé', 'ok'], role_update: ['role_update', 'Rôle modifié', 'info'], role_delete: ['role_delete', 'Rôle supprimé', 'danger'],
  member_role: ['member_roles', 'Rôles du membre modifiés', 'info'], guild_update: ['guild_update', 'Serveur modifié', 'info'],
  channel_create: ['channel_create', 'Salon créé', 'ok'], channel_update: ['channel_update', 'Salon mis à jour', 'info'],
  channel_overwrite: ['channel_update', 'Permissions du salon modifiées', 'info'], channel_delete: ['channel_delete', 'Salon supprimé', 'danger'],
  member_ban: ['member_ban', 'Membre banni', 'danger'], member_unban: ['member_unban', 'Membre débanni', 'ok'],
  member_kick: ['mod_kick', 'Membre expulsé', 'danger'],
};
const USER_TARGET = new Set(['member_role', 'member_ban', 'member_unban', 'member_kick', 'member_timeout', 'member_update']);

// row : la ligne que modules/auditLog.js vient d'enregistrer
async function auditEntry(guild, row) {
  if (!row) return;
  let changes = [];
  try { changes = JSON.parse(row.changes); } catch { /* entrée énorme tronquée : on se passe du détail */ }
  let spec = AUDIT[row.kind];
  if (row.kind === 'emoji_sticker' && row.action >= 60 && row.action <= 62) {
    spec = ['emoji_update', { 60: 'Émoji ajouté', 61: 'Émoji modifié', 62: 'Émoji supprimé' }[row.action], 'info'];
  }
  if (row.kind === 'member_update' && changes.some((c) => c.key === 'nick')) spec = ['member_nick', 'Pseudo modifié', 'info'];
  if (row.kind === 'member_timeout') {
    const until = changes.find((c) => c.key === 'communication_disabled_until')?.new;
    spec = until ? ['mod_mute', 'Membre rendu muet', 'warn'] : ['mod_unmute', 'Parole rendue au membre', 'ok'];
  }
  if (!spec) return;

  const cfg = active(guild, spec[0]);
  if (!cfg) return;
  // Les sanctions d'Aiby ont déjà leur propre message
  const mine = row.executor_id === guild.client.user.id;
  if (mine && ['member_ban', 'member_unban', 'member_kick', 'member_timeout'].includes(row.kind)) return;
  if (cfg.logs.ignoreBots && (row.executor_bot || mine)) return;

  const isUser = USER_TARGET.has(row.kind);
  const user = isUser ? guild.client.users.cache.get(row.target_id) : null;
  const target = isUser ? who(row.target_id)
    : row.kind.startsWith('channel_') && row.kind !== 'channel_delete' ? `<#${row.target_id}>`
      : row.target_name ? escapeMarkdown(row.target_name) : null;
  const details = auditLog.describeChanges(guild, row).slice(0, 12).map((c) => `**${c.label}** : ${escapeMarkdown(c.text)}`).join('\n');
  await send(guild, cfg, spec[0], {
    color: spec[2], title: spec[1], user,
    fields: [[isUser ? 'Membre' : 'Cible', target, true], ['Par', who(row.executor_id), true], ['Raison', row.reason], ['Détails', cut(details, 1000)]],
  });
}

module.exports = { who, markDeleted, mod, sendSample, messageDelete, messageDeleteBulk, messageUpdate, invitePosted, memberJoin, memberLeave, userUpdate, voice, auditEntry };
