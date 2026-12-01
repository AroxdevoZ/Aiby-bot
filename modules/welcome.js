const { AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const { getModuleConfig } = require('../database');
const { createWelcomeCard } = require('../utils/welcomeCard');

const MODULE = 'welcome';
const DEFAULTS = {
  enabled: false,
  channelId: null,
  message: 'Bienvenue {user} sur **{server}** ! 🎉 Tu es le membre n°{count}.',
};

function formatMessage(template, member) {
  return template
    .replaceAll('{user}', `<@${member.id}>`)
    .replaceAll('{username}', member.user.username)
    .replaceAll('{server}', member.guild.name)
    .replaceAll('{count}', String(member.guild.memberCount));
}

async function sendWelcome(member, { ignoreEnabled = false } = {}) {
  const cfg = getModuleConfig(member.guild.id, MODULE, DEFAULTS);

  if (!cfg.enabled && !ignoreEnabled) return { ok: false, reason: 'Module désactivé.' };
  if (!cfg.channelId) return { ok: false, reason: "Aucun salon n'est configuré." };

  const channel = await member.guild.channels.fetch(cfg.channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return { ok: false, reason: 'Le salon configuré est introuvable.' };
  }

  const perms = channel.permissionsFor(member.guild.members.me);
  const needed = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.AttachFiles,
  ];
  if (!perms || !perms.has(needed)) {
    return { ok: false, reason: "Je n'ai pas les permissions nécessaires dans ce salon." };
  }

  const payload = {
    content: formatMessage(cfg.message, member),
    // Seul le nouveau membre peut être mentionné, jamais @everyone ni un rôle
    allowedMentions: { users: [member.id] },
  };

  try {
    const buffer = await createWelcomeCard({
      kind: 'welcome',
      guildId: member.guild.id,
      username: member.user.username,
      displayName: member.displayName,
      serverName: member.guild.name,
      avatarUrl: member.displayAvatarURL({ extension: 'png', size: 256 }),
      memberCount: member.guild.memberCount,
      card: cfg.card,
    });
    payload.files = [new AttachmentBuilder(buffer, { name: 'bienvenue.png' })];
  } catch (err) {
    console.error('[welcome] Erreur génération image :', err);
  }

  await channel.send(payload);
  return { ok: true };
}

module.exports = { MODULE, DEFAULTS, sendWelcome };