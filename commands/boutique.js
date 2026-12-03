const { SlashCommandBuilder, InteractionContextType } = require('discord.js');
const { openShop } = require('../modules/shopDiscord');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('boutique')
    .setDescription('Ouvre la boutique du serveur')
    .setContexts(InteractionContextType.Guild),

  // Tout se passe dans un message que toi seul vois
  execute: (interaction) => openShop(interaction),
};
