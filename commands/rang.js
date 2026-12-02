const { SlashCommandBuilder, InteractionContextType, AttachmentBuilder, MessageFlags } = require('discord.js');
const levels = require('../modules/levels');
const { createRankCard } = require('../utils/rankCard');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rang')
    .setDescription('Affiche ton niveau ou celui d’un autre membre')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((o) => o.setName('membre').setDescription('Le membre à afficher (toi par défaut)')),

  async execute(interaction) {
    const cfg = levels.loadConfig(interaction.guildId);
    if (!cfg.enabled) {
      return interaction.reply({
        content: "📈 Le système de niveaux n'est pas activé sur ce serveur.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const user = interaction.options.getUser('membre') || interaction.user;
    if (user.bot) {
      return interaction.reply({ content: '🤖 Les bots ne gagnent pas d’XP.', flags: MessageFlags.Ephemeral });
    }
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);

    await interaction.deferReply();
    const stats = levels.getStats(interaction.guildId, user.id);
    try {
      const buffer = await createRankCard({
        displayName: member?.displayName || user.username,
        avatarUrl: (member || user).displayAvatarURL({ extension: 'png', size: 256 }),
        stats,
        card: cfg.card,
      });
      await interaction.editReply({ files: [new AttachmentBuilder(buffer, { name: 'rang.png' })] });
    } catch (err) {
      console.error('[rang] image :', err);
      await interaction.editReply(
        `**${member?.displayName || user.username}** — niveau **${stats.level}** · ${stats.current} / ${stats.needed} XP` +
          (stats.rank ? ` · rang #${stats.rank}` : '')
      );
    }
  },
};
