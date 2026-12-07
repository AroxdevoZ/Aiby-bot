// Commandes /voice-… des salons vocaux temporaires (un fichier, plusieurs commandes)
const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, MessageFlags } = require('discord.js');
const tv = require('../modules/tempVoice');

const desc = Object.fromEntries(tv.COMMANDS.map((c) => [c.key, c.description]));
const reply = (interaction, content) =>
  interaction.deferred || interaction.replied
    ? interaction.editReply({ content, allowedMentions: { parse: [] } })
    : interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

// Permissions dont le bot a besoin pour chaque commande
const P = PermissionFlagsBits;
const MANAGE = [P.ManageChannels, 'Gérer les salons'];
const ROLES = [P.ManageRoles, 'Gérer les rôles'];
const MOVE = [P.MoveMembers, 'Déplacer des membres'];
const BOT_NEEDS = {
  ban: [MANAGE, ROLES, MOVE], unban: [MANAGE, ROLES], kick: [MOVE], limit: [MANAGE], rename: [MANAGE],
  lock: [MANAGE, ROLES], unlock: [MANAGE, ROLES], hide: [MANAGE, ROLES], reveal: [MANAGE, ROLES],
  claim: [MANAGE, ROLES], transfer: [MANAGE, ROLES],
};

const memberOption = (text) => (o) => o.setName('membre').setDescription(text).setRequired(true);

// Vérifications communes : module actif, commande active, salon temporaire, propriétaire
async function context(interaction, key, { ownerOnly = true } = {}) {
  const cfg = tv.loadConfig(interaction.guildId);
  if (!cfg.enabled) return { error: '⛔ Les salons temporaires sont désactivés sur ce serveur.' };
  if (!cfg.commands[key]) return { error: '⛔ Cette commande est désactivée sur ce serveur.' };

  const member = await interaction.guild.members.fetch(interaction.user.id);
  const channel = member.voice.channel;
  const row = channel ? tv.getTemp(channel.id) : null;
  if (!row) return { error: '🔇 Tu dois être dans un salon vocal temporaire pour utiliser cette commande.' };

  const isOwner = row.owner_id === member.id;
  const isMod = member.permissions.has(PermissionFlagsBits.ManageChannels);
  if (ownerOnly && !isOwner && !isMod) {
    return { error: `⛔ Seul le propriétaire du salon (<@${row.owner_id}>) peut faire ça.` };
  }
  const me = interaction.guild.members.me;
  const perms = channel.permissionsFor(me);
  for (const [flag, label] of BOT_NEEDS[key] || []) {
    if (!perms?.has(flag)) return { error: `⚠️ Il me manque la permission « ${label} » pour faire ça.` };
  }
  return { member, channel, row, isOwner, isMod };
}

// Membre ciblé : jamais soi-même, jamais le propriétaire, jamais un bot
function checkTarget(ctx, user, { allowInChannelOnly = false } = {}) {
  if (user.id === ctx.member.id) return '🙃 Tu ne peux pas faire ça sur toi-même.';
  if (user.id === ctx.row.owner_id) return '⛔ Impossible : c’est le propriétaire du salon.';
  if (user.bot) return '🤖 Impossible sur un bot.';
  if (allowInChannelOnly && !ctx.channel.members.has(user.id)) return `${user} n'est pas dans ton salon.`;
  return null;
}

const handlers = {
  async ban(interaction, ctx) {
    const user = interaction.options.getUser('membre', true);
    const bad = checkTarget(ctx, user);
    if (bad) return reply(interaction, bad);
    await ctx.channel.permissionOverwrites.edit(user.id, { Connect: false }, { reason: `voice-ban par ${interaction.user.tag}` });
    const target = ctx.channel.members.get(user.id);
    if (target) await target.voice.disconnect('Banni du salon temporaire').catch(() => {});
    return reply(interaction, `🚫 ${user} est banni de ton salon.`);
  },

  async unban(interaction, ctx) {
    const user = interaction.options.getUser('membre', true);
    const o = ctx.channel.permissionOverwrites.cache.get(user.id);
    if (!o?.deny.has(PermissionFlagsBits.Connect)) return reply(interaction, `${user} n'est pas banni de ton salon.`);
    if (o.allow.bitfield === 0n && o.deny.bitfield === PermissionFlagsBits.Connect) {
      await ctx.channel.permissionOverwrites.delete(user.id, `voice-unban par ${interaction.user.tag}`);
    } else {
      await ctx.channel.permissionOverwrites.edit(user.id, { Connect: null }, { reason: `voice-unban par ${interaction.user.tag}` });
    }
    return reply(interaction, `✅ ${user} peut de nouveau rejoindre ton salon.`);
  },

  async kick(interaction, ctx) {
    const user = interaction.options.getUser('membre', true);
    const bad = checkTarget(ctx, user, { allowInChannelOnly: true });
    if (bad) return reply(interaction, bad);
    await ctx.channel.members.get(user.id).voice.disconnect(`voice-kick par ${interaction.user.tag}`);
    return reply(interaction, `👢 ${user} a été expulsé de ton salon. Utilise \`/voice-ban\` pour l'empêcher de revenir.`);
  },

  async limit(interaction, ctx) {
    const n = interaction.options.getInteger('nombre', true);
    await ctx.channel.setUserLimit(n, `voice-limit par ${interaction.user.tag}`);
    return reply(interaction, n ? `👥 Limite fixée à **${n}** membre(s).` : '👥 Limite retirée.');
  },

  async lock(interaction, ctx) {
    if (tv.isBlocked(ctx.channel, PermissionFlagsBits.Connect)) return reply(interaction, '🔒 Ton salon est déjà verrouillé.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await tv.setRolePermission(ctx.channel, PermissionFlagsBits.Connect, true, `voice-lock par ${interaction.user.tag}`);
    return reply(interaction, '🔒 Salon verrouillé : plus personne ne peut entrer (ceux déjà présents restent).');
  },

  async unlock(interaction, ctx) {
    if (!tv.isBlocked(ctx.channel, PermissionFlagsBits.Connect)) return reply(interaction, "🔓 Ton salon n'est pas verrouillé.");
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await tv.setRolePermission(ctx.channel, PermissionFlagsBits.Connect, false, `voice-unlock par ${interaction.user.tag}`);
    return reply(interaction, '🔓 Salon déverrouillé.');
  },

  async hide(interaction, ctx) {
    if (tv.isBlocked(ctx.channel, PermissionFlagsBits.ViewChannel)) return reply(interaction, '🙈 Ton salon est déjà masqué.');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await tv.setRolePermission(ctx.channel, PermissionFlagsBits.ViewChannel, true, `voice-hide par ${interaction.user.tag}`);
    return reply(interaction, '🙈 Salon masqué : il n’apparaît plus dans la liste des salons.');
  },

  async reveal(interaction, ctx) {
    if (!tv.isBlocked(ctx.channel, PermissionFlagsBits.ViewChannel)) return reply(interaction, "👀 Ton salon n'est pas masqué.");
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await tv.setRolePermission(ctx.channel, PermissionFlagsBits.ViewChannel, false, `voice-reveal par ${interaction.user.tag}`);
    return reply(interaction, '👀 Salon de nouveau visible.');
  },

  async rename(interaction, ctx) {
    const name = interaction.options.getString('nom', true).trim();
    if (!name) return reply(interaction, 'Le nom ne peut pas être vide.');
    const wait = tv.renameWait(ctx.channel.id);
    if (wait) {
      return reply(interaction, `⏳ Discord limite à 2 renommages toutes les 10 minutes. Réessaie <t:${Math.ceil((Date.now() + wait) / 1000)}:R>.`);
    }
    tv.noteRename(ctx.channel.id);
    await ctx.channel.setName(name, `voice-rename par ${interaction.user.tag}`);
    return reply(interaction, `✏️ Salon renommé en **${name.replace(/[*_`~|]/g, '')}**.`);
  },

  async claim(interaction, ctx) {
    if (ctx.isOwner) return reply(interaction, '👑 Tu es déjà le propriétaire de ce salon.');
    if (ctx.channel.members.has(ctx.row.owner_id) && !ctx.isMod) {
      return reply(interaction, `⛔ Le propriétaire (<@${ctx.row.owner_id}>) est encore dans le salon.`);
    }
    await tv.setOwner(ctx.channel, ctx.row, ctx.member.id);
    return reply(interaction, '👑 Tu es maintenant le propriétaire de ce salon.');
  },

  async transfer(interaction, ctx) {
    const user = interaction.options.getUser('membre', true);
    const bad = checkTarget(ctx, user, { allowInChannelOnly: true });
    if (bad) return reply(interaction, bad);
    await tv.setOwner(ctx.channel, ctx.row, user.id);
    return reply(interaction, `👑 ${user} est maintenant le propriétaire du salon.`);
  },

  async owner(interaction, ctx) {
    const here = ctx.channel.members.has(ctx.row.owner_id);
    return reply(
      interaction,
      `👑 Le propriétaire de ce salon est <@${ctx.row.owner_id}>${here ? '.' : ' (absent : `/voice-claim` pour récupérer le salon).'}`
    );
  },
};

// /voice-clean ne dépend pas du salon où l'on se trouve
async function clean(interaction) {
  const cfg = tv.loadConfig(interaction.guildId);
  if (!cfg.commands.clean) return reply(interaction, '⛔ Cette commande est désactivée sur ce serveur.');
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)) {
    return reply(interaction, "⛔ Il faut la permission « Gérer les salons » pour utiliser cette commande.");
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const n = await tv.cleanGuild(interaction.guild);
  return reply(interaction, n ? `🧹 ${n} salon(s) temporaire(s) vide(s) supprimé(s).` : '🧹 Aucun salon temporaire vide à supprimer.');
}

function build(key) {
  const data = new SlashCommandBuilder()
    .setName(`voice-${key}`)
    .setDescription(desc[key])
    .setContexts(InteractionContextType.Guild);

  if (['ban', 'unban', 'kick', 'transfer'].includes(key)) {
    const text = { ban: 'Le membre à bannir', unban: 'Le membre à débannir', kick: 'Le membre à expulser', transfer: 'Le nouveau propriétaire' }[key];
    data.addUserOption(memberOption(text));
  }
  if (key === 'limit') {
    data.addIntegerOption((o) => o.setName('nombre').setDescription('Nombre de places (0 = illimité)').setMinValue(0).setMaxValue(99).setRequired(true));
  }
  if (key === 'rename') {
    data.addStringOption((o) => o.setName('nom').setDescription('Le nouveau nom du salon').setMinLength(1).setMaxLength(100).setRequired(true));
  }
  if (key === 'clean') data.setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels);

  return {
    data,
    // Pour /help : masque la commande si le module ou la commande est désactivé sur ce serveur
    isAvailable(interaction) {
      const cfg = tv.loadConfig(interaction.guildId);
      return cfg.enabled && cfg.commands[key];
    },
    async execute(interaction) {
      if (key === 'clean') return clean(interaction);
      const ctx = await context(interaction, key, { ownerOnly: key !== 'owner' && key !== 'claim' });
      if (ctx.error) return reply(interaction, ctx.error);
      return handlers[key](interaction, ctx);
    },
  };
}

module.exports = tv.COMMAND_KEYS.map(build);
