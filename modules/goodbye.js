const { AttachmentBuilder, PermissionFlagsBits, escapeMarkdown } = require('discord.js');
const { getModuleConfig } = require('../database');
const { createWelcomeCard } = require('../utils/welcomeCard');

const MODULE = 'goodbye';
const DEFAULTS = {
  enabled: false,
  channelId: null,
  message: '**{username}** a quitté **{server}**. À bientôt ! 👋',
};

// Les noms viennent des membres : on neutralise le Markdown
function formatMessage(template, ctx) {
  return template
    .replaceAll('{user}', escapeMarkdown(ctx.displayName))
    .replaceAll('{username}', escapeMarkdown(ctx.username))
    .replaceAll('{server}', ctx.server)
    .replaceAll('{count}', String(ctx.count));
}

async function sendGoodbye(member, { ignoreEnabled = false } = {}) {
  const guild = member.guild;
  const cfg = getModuleConfig(guild.id, MODULE, DEFAULTS);

  if (!cfg.enabled && !ignoreEnabled) return { ok: false, reason: 'Module désactivé.' };
  if (!cfg.channelId) return { ok: false, reason: "Aucun salon n'est configuré." };

  // Un membre « partiel » ne contient que son identifiant : on récupère son profil
  const user = member.user;
  if (user.partial || !user.username) await user.fetch().catch(() => {});
  if (user.bot && !ignoreEnabled) return { ok: false, reason: 'Bot ignoré.' };

  const channel = await guild.channels.fetch(cfg.channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return { ok: false, reason: 'Le salon configuré est introuvable.' };
  }

  const perms = channel.permissionsFor(guild.members.me);
  const needed = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.AttachFiles,
  ];
  if (!perms || !perms.has(needed)) {
    return { ok: false, reason: "Je n'ai pas les permissions nécessaires dans ce salon." };
  }

  const username = user.username ?? 'Un membre';
  const displayName = member.nickname ?? user.globalName ?? username;

  const payload = {
    content: formatMessage(cfg.message, {
      displayName,
      username,
      server: guild.name,
      count: guild.memberCount,
    }),
    allowedMentions: { parse: [] }, // jamais de ping, quoi que contienne un pseudo
  };

  try {
    const buffer = await createWelcomeCard({
      kind: 'goodbye',
      guildId: guild.id,
      username,
      displayName,
      serverName: guild.name,
      avatarUrl: user.displayAvatarURL({ extension: 'png', size: 256 }),
      memberCount: guild.memberCount,
      card: cfg.card,
    });
    payload.files = [new AttachmentBuilder(buffer, { name: 'aurevoir.png' })];
  } catch (err) {
    console.error('[goodbye] Erreur génération image :', err);
  }

  await channel.send(payload);
  return { ok: true };
}

module.exports = { MODULE, DEFAULTS, sendGoodbye };