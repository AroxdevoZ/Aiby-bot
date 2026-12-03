const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, MessageFlags } = require('discord.js');
const economy = require('../modules/economy');

const memberOpt = (o) => o.setName('membre').setDescription('Le membre concerné').setRequired(true);
const amountOpt = (o) => o.setName('montant').setDescription('Nombre de coins').setMinValue(1).setMaxValue(100_000_000).setRequired(true);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('coins')
    .setDescription('Gérer les coins des membres')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('donner').setDescription('Donner des coins à un membre').addUserOption(memberOpt).addIntegerOption(amountOpt))
    .addSubcommand((s) => s.setName('retirer').setDescription('Retirer des coins à un membre').addUserOption(memberOpt).addIntegerOption(amountOpt))
    .addSubcommand((s) =>
      s
        .setName('definir')
        .setDescription('Fixer le solde exact d’un membre')
        .addUserOption(memberOpt)
        .addIntegerOption((o) => o.setName('montant').setDescription('Nouveau solde').setMinValue(0).setMaxValue(100_000_000).setRequired(true))
    ),

  async execute(interaction) {
    // Vérification côté serveur, on ne se fie pas qu'à Discord
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({ content: "⛔ Tu n'as pas la permission d'utiliser cette commande.", flags: MessageFlags.Ephemeral });
    }
    const user = interaction.options.getUser('membre', true);
    if (user.bot) return interaction.reply({ content: '🤖 Les bots n’ont pas de porte-monnaie.', flags: MessageFlags.Ephemeral });

    const cfg = economy.loadConfig(interaction.guildId);
    const amount = interaction.options.getInteger('montant', true);
    const log = { actorId: interaction.user.id, note: 'Commande /coins' };
    let r;
    switch (interaction.options.getSubcommand()) {
      case 'donner': r = economy.addCoins(interaction.guildId, user.id, amount, log); break;
      case 'retirer': r = economy.addCoins(interaction.guildId, user.id, -amount, log); break;
      default: r = economy.setCoins(interaction.guildId, user.id, amount, log);
    }
    return interaction.reply({
      content: `✅ <@${user.id}> : ${economy.format(cfg, r.before)} → **${economy.format(cfg, r.after)}**` +
        (cfg.enabled ? '' : '\n⚠️ Le module Coins est désactivé : les membres ne verront pas leur solde.'),
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  },
};
