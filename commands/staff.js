// /staff noter : donner une note de 1 à 5 étoiles à un membre du staff
// /staff note  : voir la note moyenne d'un membre du staff
const { SlashCommandBuilder, InteractionContextType, EmbedBuilder, MessageFlags } = require('discord.js');
const sr = require('../modules/staffRating');

const STAR_CHOICES = [5, 4, 3, 2, 1].map((n) => ({ name: `${sr.starText(n)} (${n}/5)`, value: n }));
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

const data = new SlashCommandBuilder()
  .setName('staff')
  .setDescription('Notation des membres du staff')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s
    .setName('noter')
    .setDescription('Donner une note de 1 à 5 étoiles à un membre du staff')
    .addUserOption((o) => o.setName('membre').setDescription('Le membre du staff à noter').setRequired(true))
    .addIntegerOption((o) => o.setName('note').setDescription('Ta note').setRequired(true).addChoices(...STAR_CHOICES))
    .addStringOption((o) => o.setName('commentaire').setDescription('Un mot pour expliquer ta note (facultatif)').setMaxLength(sr.MAX_COMMENT)))
  .addSubcommand((s) => s
    .setName('note')
    .setDescription('Voir la note d’un membre du staff')
    .addUserOption((o) => o.setName('membre').setDescription('Le membre du staff').setRequired(true)));

async function rate(interaction, cfg) {
  if (!cfg.staffRoleIds.length) return interaction.reply(ephemeral('⚙️ Aucun rôle staff n’est configuré dans le dashboard.'));
  if (!sr.canRateHere(interaction.channel, cfg)) {
    const where = cfg.channelIds
      .map((id) => interaction.guild.channels.cache.get(id))
      .filter(Boolean)
      .slice(0, 5)
      .map((c) => `<#${c.id}>`);
    return interaction.reply(ephemeral(`⛔ Tu ne peux pas noter le staff dans ce salon.${where.length ? ` Utilise plutôt : ${where.join(', ')}.` : ''}`));
  }

  const user = interaction.options.getUser('membre', true);
  const stars = interaction.options.getInteger('note', true);
  const comment = cfg.comments ? interaction.options.getString('commentaire') : null;

  if (user.id === interaction.user.id) return interaction.reply(ephemeral('🙃 Tu ne peux pas te noter toi-même.'));
  const target = await interaction.guild.members.fetch(user.id).catch(() => null);
  if (!sr.isStaff(target, cfg)) return interaction.reply(ephemeral(`${user} ne fait pas partie du staff.`));

  const left = sr.cooldownLeft(interaction.guildId, interaction.user.id, user.id, cfg);
  if (left) {
    const at = Math.ceil(Date.now() / 1000) + left;
    return interaction.reply(ephemeral(`⏳ Tu as déjà noté ${user} récemment. Tu pourras le refaire <t:${at}:R>.`));
  }

  sr.addRating({
    guildId: interaction.guildId, staffId: user.id, raterId: interaction.user.id,
    stars, comment, source: 'command', channelId: interaction.channelId,
  });

  const embed = new EmbedBuilder()
    .setColor(0xe8c15a)
    .setDescription(`⭐ Merci ! Tu as donné **${sr.starText(stars)}** à ${user}.${comment ? `\n> ${comment.replace(/\n/g, '\n> ')}` : ''}`);
  // La note reste discrète : seul l'auteur la voit (le détail est dans le dashboard)
  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

async function show(interaction, cfg) {
  const user = interaction.options.getUser('membre', true);
  const member = await interaction.guild.members.fetch(user.id).catch(() => null);
  const s = sr.summary(interaction.guildId, user.id);
  if (!member && !s.count) return interaction.reply(ephemeral(`${user} n'est pas sur le serveur et n'a aucune note.`));
  if (member && !sr.isStaff(member, cfg) && !s.count) return interaction.reply(ephemeral(`${user} ne fait pas partie du staff.`));

  const embed = member
    ? sr.summaryEmbed(member, s)
    : sr.summaryEmbed({ displayName: user.username, displayAvatarURL: (o) => user.displayAvatarURL(o), toString: () => `${user}` }, s);

  const board = sr.leaderboard(interaction.guildId, cfg.minVotes);
  const pos = board.find((r) => r.staff_id === user.id);
  if (pos) embed.setFooter({ text: `Classement du staff : #${pos.rank} sur ${board.length}` });

  return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
}

module.exports = {
  data,
  // Pour /help : masque la commande si le module est désactivé
  isAvailable(interaction) {
    return sr.loadConfig(interaction.guildId).enabled;
  },
  async execute(interaction) {
    const cfg = sr.loadConfig(interaction.guildId);
    if (!cfg.enabled) return interaction.reply(ephemeral('⛔ La notation du staff est désactivée sur ce serveur.'));
    const sub = interaction.options.getSubcommand();
    if (sub === 'noter') return rate(interaction, cfg);
    return show(interaction, cfg);
  },
};
