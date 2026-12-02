const { SlashCommandBuilder, InteractionContextType, EmbedBuilder, MessageFlags } = require('discord.js');
const levels = require('../modules/levels');

const PER_PAGE = 10;
const MEDALS = ['🥇', '🥈', '🥉'];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('classement')
    .setDescription('Affiche le classement des membres les plus actifs')
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((o) => o.setName('page').setDescription('Numéro de page').setMinValue(1)),

  async execute(interaction) {
    const cfg = levels.loadConfig(interaction.guildId);
    if (!cfg.enabled) {
      return interaction.reply({
        content: "📈 Le système de niveaux n'est pas activé sur ce serveur.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const total = levels.countRanked(interaction.guildId);
    const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    const page = Math.min(interaction.options.getInteger('page') || 1, pages);
    const rows = levels.leaderboard(interaction.guildId, PER_PAGE, (page - 1) * PER_PAGE);

    const lines = rows.map((r) => {
      const pos = MEDALS[r.rank - 1] || `**#${r.rank}**`;
      return `${pos} <@${r.user_id}> — niveau **${r.level}** · ${r.xp.toLocaleString('fr-FR')} XP`;
    });

    const me = levels.getStats(interaction.guildId, interaction.user.id);
    const embed = new EmbedBuilder()
      .setColor(0x8b4fd0)
      .setTitle(`📈 Classement de ${interaction.guild.name}`)
      .setDescription(lines.join('\n') || "Personne n'a encore gagné d'XP. À vos claviers !")
      .setFooter({
        text: `Page ${page}/${pages} · Ton rang : ${me.rank ? `#${me.rank}` : '—'} (niveau ${me.level})`,
      });

    // Les mentions de l'embed ne notifient personne
    await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
  },
};
