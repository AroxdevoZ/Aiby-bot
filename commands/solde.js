const {
  SlashCommandBuilder, InteractionContextType, EmbedBuilder, AttachmentBuilder, MessageFlags,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const economy = require('../modules/economy');

// Ouvre la boutique pour celui qui clique (message que lui seul voit)
const shopRow = () =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('shop:open').setLabel('Ouvrir la boutique').setEmoji('🛒').setStyle(ButtonStyle.Primary)
  );

module.exports = {
  data: new SlashCommandBuilder()
    .setName('solde')
    .setDescription('Affiche ton porte-monnaie ou celui d’un autre membre')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((o) => o.setName('membre').setDescription('Le membre à afficher (toi par défaut)')),

  async execute(interaction) {
    const cfg = economy.loadConfig(interaction.guildId);
    if (!cfg.enabled) {
      return interaction.reply({ content: "🪙 Les coins ne sont pas activés sur ce serveur.", flags: MessageFlags.Ephemeral });
    }
    const user = interaction.options.getUser('membre') || interaction.user;
    if (user.bot) return interaction.reply({ content: '🤖 Les bots n’ont pas de porte-monnaie.', flags: MessageFlags.Ephemeral });

    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    const name = member?.displayName || user.username;
    const s = economy.getBalance(interaction.guildId, user.id);

    const embed = new EmbedBuilder()
      .setColor(0xf5c542)
      .setAuthor({ name, iconURL: (member || user).displayAvatarURL({ size: 64 }) })
      .setTitle(`Porte-monnaie`)
      .setDescription(`## ${economy.format(cfg, s.balance)}`)
      .addFields(
        { name: 'Rang', value: s.rank ? `#${s.rank}` : '—', inline: true },
        { name: 'Gagnés au total', value: s.earned.toLocaleString('fr-FR'), inline: true },
        { name: 'Dépensés', value: s.spent.toLocaleString('fr-FR'), inline: true }
      );

    const files = [];
    if (economy.hasLogo(interaction.guildId)) {
      files.push(new AttachmentBuilder(economy.logoPath(interaction.guildId), { name: 'coin.png' }));
      embed.setThumbnail('attachment://coin.png');
    }
    const row = cfg.shop.enabled ? shopRow() : null;
    await interaction.reply({ embeds: [embed], files, components: row ? [row] : [], allowedMentions: { parse: [] } });
  },
};
