const { AttachmentBuilder, AuditLogEvent, PermissionFlagsBits, escapeMarkdown } = require('discord.js');
const { getModuleConfig } = require('../database');
const { createWelcomeCard } = require('../utils/welcomeCard');

const MODULE = 'goodbye';
const DEFAULTS = {
  enabled: false,
  channelId: null,
  message: '**{username}** a quitté **{server}**. À bientôt ! 👋',
};

// ---------- Pourquoi le membre est-il parti ? ----------
// Discord ne dit pas, dans l'événement de départ, s'il s'agit d'un ban ou d'une expulsion :
// on va lire le journal d'audit du serveur. L'entrée peut arriver une ou deux secondes
// après le départ, d'où les essais espacés.
const RETRY_DELAYS = [1500, 2500, 4000];
const MAX_AGE_MS = 30_000; // une sanction plus ancienne ne concerne pas ce départ
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LEAVE = { type: 'leave', moderator: null, reason: null };
const UNKNOWN = { type: 'unknown', moderator: null, reason: null };

async function findSanction(guild, userId) {
  const types = [
    [AuditLogEvent.MemberBanAdd, 'ban'],
    [AuditLogEvent.MemberKick, 'kick'],
  ];
  for (const [event, type] of types) {
    const logs = await guild.fetchAuditLogs({ type: event, limit: 5 });
    const entry = logs.entries.find(
      (e) => e.targetId === userId && Date.now() - e.createdTimestamp < MAX_AGE_MS
    );
    if (entry) {
      let executor = entry.executor;
      if (!executor && entry.executorId) {
        executor = await guild.client.users.fetch(entry.executorId).catch(() => null);
      }
      return {
        type,
        moderator: executor ? (executor.globalName ?? executor.username) : null,
        reason: entry.reason?.trim() || null,
      };
    }
  }
  return null;
}

async function detectDeparture(member) {
  const guild = member.guild;
  // Sans cette permission on ne peut pas savoir : on n'affiche pas de cause plutôt qu'une fausse
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) return UNKNOWN;

  try {
    for (const delay of RETRY_DELAYS) {
      await sleep(delay);
      const sanction = await findSanction(guild, member.id);
      if (sanction) return sanction;
    }
    return LEAVE;
  } catch (err) {
    console.error('[goodbye] Lecture du journal d\'audit impossible :', err.message);
    return UNKNOWN;
  }
}

// Texte de la cause : version Discord (avec gras) et version carte (texte brut)
function describeDeparture(dep, { markdown }) {
  const b = (s) => (markdown ? `**${escapeMarkdown(s)}**` : s);
  const reason = dep.reason ? (markdown ? escapeMarkdown(dep.reason) : dep.reason).slice(0, 200) : null;
  const by = dep.moderator ? ` par ${b(dep.moderator)}` : '';
  const why = reason ? (markdown ? ` · Raison : ${reason}` : ` · ${reason}`) : '';

  switch (dep.type) {
    case 'ban':
      return `${markdown ? '🔨 ' : ''}Banni${by}${why}`;
    case 'kick':
      return `${markdown ? '👢 ' : ''}Expulsé${by}${why}`;
    case 'leave':
      return `${markdown ? '🚪 ' : ''}Départ volontaire`;
    default:
      return '';
  }
}

const CAUSE_VARS = ['{cause}', '{moderator}', '{reason}'];

// Les noms viennent des membres : on neutralise le Markdown
function formatMessage(template, ctx) {
  let text = template;
  // Si le message ne place pas lui-même la cause, on l'ajoute sur une ligne à part
  if (ctx.cause && !CAUSE_VARS.some((v) => text.includes(v))) text += '\n{cause}';

  return text
    .replaceAll('{user}', escapeMarkdown(ctx.displayName))
    .replaceAll('{username}', escapeMarkdown(ctx.username))
    .replaceAll('{server}', ctx.server)
    .replaceAll('{count}', String(ctx.count))
    .replaceAll('{cause}', ctx.cause)
    .replaceAll('{moderator}', ctx.moderator ? escapeMarkdown(ctx.moderator) : '—')
    .replaceAll('{reason}', ctx.reason ? escapeMarkdown(ctx.reason).slice(0, 200) : 'Aucune raison indiquée')
    .trim();
}

async function sendGoodbye(member, { ignoreEnabled = false, departure } = {}) {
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

  // Message de test (dashboard) : le membre n'est pas vraiment parti, inutile d'attendre les logs
  const dep = departure ?? (ignoreEnabled ? LEAVE : await detectDeparture(member));

  const username = user.username ?? 'Un membre';
  const displayName = member.nickname ?? user.globalName ?? username;

  const payload = {
    content: formatMessage(cfg.message, {
      displayName,
      username,
      server: guild.name,
      count: guild.memberCount,
      cause: describeDeparture(dep, { markdown: true }),
      moderator: dep.moderator,
      reason: dep.reason,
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
      cause: describeDeparture(dep, { markdown: false }),
      card: cfg.card,
    });
    payload.files = [new AttachmentBuilder(buffer, { name: 'aurevoir.png' })];
  } catch (err) {
    console.error('[goodbye] Erreur génération image :', err);
  }

  await channel.send(payload);
  return { ok: true };
}

module.exports = { MODULE, DEFAULTS, sendGoodbye, detectDeparture };
