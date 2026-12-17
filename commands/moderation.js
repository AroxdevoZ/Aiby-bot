// Commandes de modération (un fichier, plusieurs commandes)
const {
  SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits: P, InteractionContextType, MessageFlags, ChannelType,
} = require('discord.js');
const { COMMANDS, MAX_DURATION_S, loadConfig, parseDuration, formatDuration } = require('../modules/moderation/config');
const sanctions = require('../modules/moderation/sanctions');
const logs = require('../modules/moderation/logs');
const journal = require('../modules/moderation/journal');
const unwarn = require('../modules/moderation/unwarn');

const COLOR = 0x8b4fd0;
const MAX_SLOWMODE_S = 21600;
const desc = Object.fromEntries(COMMANDS.map((c) => [c.key, c.description]));
const PERMS = {
  ban: P.BanMembers, tempban: P.BanMembers, unban: P.BanMembers, kick: P.KickMembers,
  mute: P.ModerateMembers, tempmute: P.ModerateMembers, unmute: P.ModerateMembers, warn: P.ModerateMembers, unwarn: P.ModerateMembers, infractions: P.ModerateMembers,
  clear: P.ManageMessages, slowmode: P.ManageChannels, 'clear-all-infractions': P.ManageGuild,
};

const stamp = (ms, style = 'D') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const answer = (interaction, payload) =>
  interaction.editReply({ allowedMentions: { parse: [] }, ...(typeof payload === 'string' ? { content: payload } : payload) });
const failed = (interaction, reason) => answer(interaction, `⚠️ ${reason.charAt(0).toUpperCase()}${reason.slice(1)}`);

// ---------- Options communes ----------
const memberOpt = (text, required = true) => (o) => o.setName('membre').setDescription(text).setRequired(required);
const reasonOpt = (o) => o.setName('raison').setDescription('La raison (montrée au membre et dans les logs)').setMaxLength(300);
const durationOpt = (text) => (o) => o.setName('duree').setDescription(text).setMaxLength(30).setRequired(true);
const purgeOpt = (o) => o.setName('supprimer_messages').setDescription('Effacer aussi ses messages récents').addChoices(
  { name: 'Dernière heure', value: 3600 }, { name: 'Dernières 24 heures', value: 86400 }, { name: '7 derniers jours', value: 604800 },
);

const reasonOf = (i) => i.options.getString('raison')?.trim() || null;
const why = (reason) => (reason ? `\n**Raison :** ${reason}` : '');
function readDuration(i) {
  const s = parseDuration(i.options.getString('duree', true));
  if (!s) return { error: 'durée illisible. Exemples : `10m`, `2h`, `1h30`, `3j`, `1sem`.' };
  if (s < 10 || s > MAX_DURATION_S) return { error: 'la durée doit être comprise entre 10 secondes et 1 an.' };
  return { seconds: s };
}

// Membre visé, présent sur le serveur et sanctionnable
async function target(i) {
  const user = i.options.getUser('membre', true);
  const member = await i.guild.members.fetch(user.id).catch(() => null);
  if (!member) return { error: 'ce membre n’est pas sur le serveur.' };
  const error = sanctions.checkTarget(i.guild, member, i.member);
  return error ? { error } : { user, member };
}

async function doBan(i, duration = null) {
  const user = i.options.getUser('membre', true);
  const member = await i.guild.members.fetch(user.id).catch(() => null);
  const error = sanctions.checkTarget(i.guild, member, i.member);
  if (error) return failed(i, error);
  const reason = reasonOf(i);
  const res = await sanctions.ban(i.guild, user, { moderator: i.user, reason, duration, deleteSeconds: i.options.getInteger('supprimer_messages') || 0 });
  if (!res.ok) return failed(i, res.reason);
  return answer(i, `🔨 ${user} (${user.username}) a été banni${duration ? ` pendant **${formatDuration(duration)}**` : ''}.${why(reason)}`);
}

async function doMute(i, duration = null) {
  const t = await target(i);
  if (t.error) return failed(i, t.error);
  const reason = reasonOf(i);
  const res = await sanctions.mute(i.guild, t.member, { moderator: i.user, reason, duration });
  if (!res.ok) return failed(i, res.reason);
  return answer(i, `🔇 ${t.user} est muet${duration ? ` pendant **${formatDuration(duration)}**` : ' jusqu’au `/unmute`'}.${why(reason)}`);
}

// ---------- Définitions ----------
// hidden : réponse visible seulement par le modérateur
const DEFS = {
  ban: {
    build: (c) => c.addUserOption(memberOpt('Le membre à bannir (ou son identifiant)')).addStringOption(reasonOpt).addIntegerOption(purgeOpt),
    run: (i) => doBan(i),
  },
  tempban: {
    build: (c) => c.addUserOption(memberOpt('Le membre à bannir')).addStringOption(durationOpt('Durée du ban : 12h, 7j, 1sem…'))
      .addStringOption(reasonOpt).addIntegerOption(purgeOpt),
    run(i) {
      const d = readDuration(i);
      return d.error ? failed(i, d.error) : doBan(i, d.seconds);
    },
  },
  unban: {
    build: (c) => c.addUserOption(memberOpt('Colle l’identifiant du membre à débannir')).addStringOption(reasonOpt),
    async run(i) {
      const user = i.options.getUser('membre', true);
      const res = await sanctions.unban(i.guild, user, { moderator: i.user, reason: reasonOf(i) });
      return res.ok ? answer(i, `✅ ${user} (${user.username}) est débanni.`) : failed(i, res.reason);
    },
  },
  kick: {
    build: (c) => c.addUserOption(memberOpt('Le membre à expulser')).addStringOption(reasonOpt),
    async run(i) {
      const t = await target(i);
      if (t.error) return failed(i, t.error);
      const reason = reasonOf(i);
      const res = await sanctions.kick(i.guild, t.member, { moderator: i.user, reason });
      return res.ok ? answer(i, `👢 ${t.user} (${t.user.username}) a été expulsé.${why(reason)}`) : failed(i, res.reason);
    },
  },
  mute: {
    build: (c) => c.addUserOption(memberOpt('Le membre à rendre muet')).addStringOption(reasonOpt),
    run: (i) => doMute(i),
  },
  tempmute: {
    build: (c) => c.addUserOption(memberOpt('Le membre à rendre muet')).addStringOption(durationOpt('Durée du mute : 10m, 2h, 1h30, 3j…')).addStringOption(reasonOpt),
    run(i) {
      const d = readDuration(i);
      return d.error ? failed(i, d.error) : doMute(i, d.seconds);
    },
  },
  unmute: {
    build: (c) => c.addUserOption(memberOpt('Le membre à qui rendre la parole')).addStringOption(reasonOpt),
    async run(i) {
      const t = await target(i);
      if (t.error) return failed(i, t.error);
      const res = await sanctions.unmute(i.guild, t.member, { moderator: i.user, reason: reasonOf(i) });
      return res.ok ? answer(i, `🔊 ${t.user} peut de nouveau parler.`) : failed(i, res.reason);
    },
  },
  warn: {
    build: (c) => c.addUserOption(memberOpt('Le membre à avertir')).addStringOption((o) => reasonOpt(o).setRequired(true)),
    async run(i) {
      const t = await target(i);
      if (t.error) return failed(i, t.error);
      if (t.user.bot) return failed(i, 'impossible d’avertir un bot.');
      const reason = reasonOf(i);
      const { total, auto } = await sanctions.warn(i.guild, t.member, { moderator: i.user, reason });
      return answer(i, `⚠️ ${t.user} a reçu un avertissement (**${total}** infraction${total > 1 ? 's' : ''} au total).${why(reason)}${auto ? `\n🤖 Action automatique : membre ${auto}.` : ''}`);
    },
  },
  unwarn: {
    hidden: true,
    build: (c) => c.addUserOption(memberOpt('Le membre à qui retirer un avertissement')),
    run: (i) => unwarn.run(i),
  },
  infractions: {
    hidden: true,
    build: (c) => c.addUserOption(memberOpt('Le membre à consulter')),
    run(i) {
      const user = i.options.getUser('membre', true);
      const t = Math.floor(Date.now() / 1000);
      const n = (since) => String(sanctions.countSince(i.guildId, user.id, since));
      const lines = sanctions.listInfractions(i.guildId, user.id, 10)
        .map((x) => `<t:${x.created_at}:R> · ${(x.reason || 'Aucune raison').slice(0, 200)} · par <@${x.moderator_id}>`);
      const embed = new EmbedBuilder().setColor(COLOR)
        .setAuthor({ name: `Infractions de ${user.username}`, iconURL: user.displayAvatarURL({ size: 64 }) })
        .addFields({ name: 'Dernières 24 h', value: n(t - 86400), inline: true }, { name: '7 derniers jours', value: n(t - 7 * 86400), inline: true }, { name: 'Total', value: n(0), inline: true })
        .setDescription(lines.join('\n') || 'Aucune infraction. 🎉');
      return answer(i, { embeds: [embed] });
    },
  },
  'clear-all-infractions': {
    hidden: true,
    build: (c) => c.addBooleanOption((o) => o.setName('confirmer').setDescription('Vrai = supprimer définitivement les infractions de tout le serveur').setRequired(true)),
    run(i) {
      if (!i.options.getBoolean('confirmer', true)) {
        const n = sanctions.totalInfractions(i.guildId);
        return answer(i, `Rien n’a été supprimé. Le serveur compte **${n}** infraction(s) : relance avec \`confirmer: Vrai\` pour tout effacer.`);
      }
      const removed = sanctions.clearAllInfractions(i.guildId);
      if (removed) journal.record(i.guild, 'reset', { moderatorId: i.user.id, amount: removed });
      return answer(i, `🧹 **${removed}** infraction(s) supprimée(s).`);
    },
  },
  clear: {
    hidden: true,
    build: (c) => c.addIntegerOption((o) => o.setName('nombre').setDescription('Combien de messages supprimer (1 à 100)').setMinValue(1).setMaxValue(100).setRequired(true))
      .addUserOption(memberOpt('Seulement les messages de ce membre', false)),
    async run(i) {
      const me = i.channel?.permissionsFor(i.guild.members.me);
      if (!me?.has([P.ViewChannel, P.ManageMessages, P.ReadMessageHistory])) return failed(i, 'il me manque « Gérer les messages » ou « Voir les anciens messages » dans ce salon.');
      const wanted = i.options.getInteger('nombre', true);
      const user = i.options.getUser('membre');
      const oldest = Date.now() - 14 * 86400_000 + 60_000; // Discord refuse les messages de plus de 14 jours
      const picked = [];
      let before;
      let tooOld = false;
      // Avec un filtre par membre, il peut falloir remonter un peu : 500 messages au maximum
      for (let page = 0; page < 5 && picked.length < wanted && !tooOld; page += 1) {
        const batch = await i.channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
        for (const m of batch.values()) {
          if (m.createdTimestamp < oldest) { tooOld = true; break; }
          if (picked.length < wanted && !m.pinned && (!user || m.author.id === user.id)) picked.push(m);
        }
        if (batch.size < 100) break;
        before = batch.lastKey();
      }
      if (!picked.length) return failed(i, 'aucun message à supprimer (les messages épinglés ou de plus de 14 jours sont gardés).');
      logs.markDeleted(picked.map((m) => m.id));
      const done = await i.channel.bulkDelete(picked, true);
      journal.record(i.guild, 'clear', { userId: user?.id, moderatorId: i.user.id, channelId: i.channelId, amount: done.size });
      await logs.mod(i.guild, 'mod_clear', {
        color: 'danger', title: 'Messages supprimés avec /clear', user: i.user,
        fields: [['Par', logs.who(i.user.id), true], ['Salon', `<#${i.channelId}>`, true], ['Messages', done.size, true], ['Messages de', user && logs.who(user.id), true]],
      });
      return answer(i, `🧹 **${done.size}** message(s) supprimé(s)${user ? ` de ${user}` : ''}.`);
    },
  },
  slowmode: {
    build: (c) => c.addStringOption(durationOpt('Délai entre deux messages : 10s, 5m, 1h… (0 pour désactiver)'))
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon (celui-ci par défaut)').addChannelTypes(
        ChannelType.GuildText, ChannelType.GuildForum, ChannelType.GuildVoice, ChannelType.GuildStageVoice, ChannelType.PublicThread,
      )),
    async run(i) {
      const raw = i.options.getString('duree', true).trim();
      const seconds = /^0+\s*[a-z]*$|^(?:off|non)$/i.test(raw) ? 0 : parseDuration(/^\d+$/.test(raw) ? `${raw}s` : raw);
      if (seconds === null || seconds > MAX_SLOWMODE_S) return failed(i, 'indique un délai entre `1s` et `6h`, ou `0` pour désactiver.');
      const channel = i.options.getChannel('salon') || i.channel;
      if (!channel?.setRateLimitPerUser) return failed(i, 'le mode lent n’existe pas dans ce type de salon.');
      // Le membre doit gérer CE salon, pas seulement celui où il écrit la commande
      if (!channel.permissionsFor(i.member)?.has(P.ManageChannels)) return failed(i, 'tu ne peux pas gérer ce salon.');
      if (!channel.permissionsFor(i.guild.members.me)?.has([P.ViewChannel, P.ManageChannels])) return failed(i, 'il me manque la permission « Gérer les salons » sur ce salon.');
      await channel.setRateLimitPerUser(seconds, `/slowmode par ${i.user.username}`);
      return answer(i, seconds ? `🐌 Mode lent dans ${channel} : un message toutes les **${formatDuration(seconds)}**.` : `✅ Mode lent désactivé dans ${channel}.`);
    },
  },
  'user-info': {
    build: (c) => c.addUserOption(memberOpt('Le membre (toi par défaut)', false)),
    async run(i) {
      const user = i.options.getUser('membre') || i.user;
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      const embed = new EmbedBuilder().setColor(member?.displayColor || COLOR)
        .setTitle(member?.displayName || user.globalName || user.username).setThumbnail(user.displayAvatarURL({ size: 256 }))
        .addFields(
          { name: 'Nom d’utilisateur', value: `${user.username}${user.bot ? ' (bot)' : ''}`, inline: true },
          { name: 'Identifiant', value: user.id, inline: true },
          { name: 'Compte créé', value: `${stamp(user.createdTimestamp)} (${stamp(user.createdTimestamp, 'R')})` },
        );
      if (member) {
        const roles = [...member.roles.cache.values()].filter((r) => r.id !== i.guildId).sort((a, b) => b.position - a.position);
        if (member.joinedTimestamp) embed.addFields({ name: 'Arrivé sur le serveur', value: `${stamp(member.joinedTimestamp)} (${stamp(member.joinedTimestamp, 'R')})` });
        embed.addFields({ name: `Rôles (${roles.length})`, value: `${roles.slice(0, 30).join(' ') || 'Aucun'}${roles.length > 30 ? ' …' : ''}` });
      } else embed.setFooter({ text: 'Ce membre n’est pas sur le serveur.' });
      return answer(i, { embeds: [embed] });
    },
  },
  'role-info': {
    build: (c) => c.addRoleOption((o) => o.setName('role').setDescription('Le rôle').setRequired(true)),
    async run(i) {
      const role = i.guild.roles.cache.get(i.options.getRole('role', true).id);
      const yes = (v) => (v ? 'Oui' : 'Non');
      const embed = new EmbedBuilder().setColor(role.color || COLOR).setTitle(`@${role.name}`)
        .addFields(
          { name: 'Identifiant', value: role.id, inline: true }, { name: 'Couleur', value: role.color ? role.hexColor : 'Aucune', inline: true },
          { name: 'Membres', value: String(role.members.size), inline: true }, { name: 'Affiché à part', value: yes(role.hoist), inline: true },
          { name: 'Mentionnable', value: yes(role.mentionable), inline: true }, { name: 'Géré par une intégration', value: yes(role.managed), inline: true },
          { name: 'Créé', value: stamp(role.createdTimestamp) },
        );
      return answer(i, { embeds: [embed] });
    },
  },
  'server-info': {
    build: (c) => c,
    async run(i) {
      const g = i.guild;
      const count = (...types) => String(g.channels.cache.filter((c) => types.includes(c.type)).size);
      const embed = new EmbedBuilder().setColor(COLOR).setTitle(g.name).setThumbnail(g.iconURL({ size: 256 }))
        .addFields(
          { name: 'Propriétaire', value: `<@${g.ownerId}>`, inline: true }, { name: 'Membres', value: g.memberCount.toLocaleString('fr-FR'), inline: true },
          { name: 'Boosts', value: `${g.premiumSubscriptionCount || 0} (niveau ${g.premiumTier})`, inline: true },
          { name: 'Salons textuels', value: count(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum), inline: true },
          { name: 'Salons vocaux', value: count(ChannelType.GuildVoice, ChannelType.GuildStageVoice), inline: true },
          { name: 'Rôles', value: String(g.roles.cache.size - 1), inline: true }, { name: 'Créé', value: `${stamp(g.createdTimestamp)} (${stamp(g.createdTimestamp, 'R')})` },
        ).setFooter({ text: `ID : ${g.id}` });
      return answer(i, { embeds: [embed] });
    },
  },
};

const isOn = (guildId, key) => { const cfg = loadConfig(guildId); return cfg.enabled && cfg.commands[key]; };

module.exports = COMMANDS.map(({ key }) => {
  const def = DEFS[key];
  const data = def.build(new SlashCommandBuilder().setName(key).setDescription(desc[key]).setContexts(InteractionContextType.Guild));
  if (PERMS[key]) data.setDefaultMemberPermissions(PERMS[key]);
  return {
    data,
    isAvailable: (interaction) => isOn(interaction.guildId, key), // pour /help
    async execute(interaction) {
      const refuse = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
      if (!isOn(interaction.guildId, key)) return refuse('⛔ Cette commande est désactivée sur ce serveur.');
      // Vérification côté serveur, on ne se fie pas qu'à Discord
      if (PERMS[key] && !interaction.memberPermissions?.has(PERMS[key])) return refuse('⛔ Tu n’as pas la permission d’utiliser cette commande.');
      await interaction.deferReply(def.hidden ? { flags: MessageFlags.Ephemeral } : {});
      return def.run(interaction);
    },
  };
});
