const { Events, MessageFlags } = require('discord.js');
const { handleReactionRoleComponent } = require('../modules/reactionRoles');
const { handleShopInteraction } = require('../modules/shopDiscord');
const pets = require('../modules/pets/interactions');
const staffRating = require('../modules/staffRating');
const tickets = require('../modules/tickets');
const polls = require('../modules/polls');
const unwarn = require('../modules/moderation/unwarn');

module.exports = {
  name: Events.InteractionCreate,
  async execute(interaction) {
    try {
      // Commandes slash
      if (interaction.isChatInputCommand()) {
        const command = interaction.client.commands.get(interaction.commandName);
        if (command) await command.execute(interaction);
        return;
      }

      // Autocomplétion
      if (interaction.isAutocomplete()) {
        const command = interaction.client.commands.get(interaction.commandName);
        if (command?.autocomplete) await command.autocomplete(interaction);
        return;
      }

      // Menus et boutons de la boutique
      if ((interaction.isStringSelectMenu() || interaction.isButton()) && interaction.customId.startsWith('shop:')) {
        await handleShopInteraction(interaction);
        return;
      }

      // Système de Pets : boutons, menus et fenêtres « pet:… »
      if ((interaction.isMessageComponent() || interaction.isModalSubmit()) && interaction.customId.startsWith('pet:')) {
        await pets.handleComponent(interaction);
        return;
      }

      // Tickets : panneau, formulaire, revendication, transfert, aide, fermeture « tk:… »
      if ((interaction.isMessageComponent() || interaction.isModalSubmit()) && interaction.customId.startsWith('tk:')) {
        await tickets.handleComponent(interaction);
        return;
      }

      // Notes du staff : étoiles et commentaire après un ticket « srate:… »
      if ((interaction.isButton() || interaction.isModalSubmit()) && interaction.customId.startsWith('srate:')) {
        await staffRating.handleComponent(interaction);
        return;
      }

      // Sondages : votes, « Mes votes » et clôture « poll:… »
      if (interaction.isButton() && interaction.customId.startsWith('poll:')) {
        await polls.handleComponent(interaction);
        return;
      }

      // Modération : menu de /unwarn « mod:unwarn:… »
      if (interaction.isMessageComponent() && interaction.customId.startsWith('mod:unwarn:')) {
        await unwarn.handleComponent(interaction);
        return;
      }

      // Menus et boutons des rôles réaction
      if (
        (interaction.isStringSelectMenu() || interaction.isButton()) &&
        interaction.customId.startsWith('rr:')
      ) {
        await handleReactionRoleComponent(interaction);
      }
    } catch (error) {
      console.error('[Erreur interaction]', error);
      if (interaction.isAutocomplete()) return;

      const msg = {
        content: '❌ Une erreur est survenue. Réessaie dans un instant.',
        flags: MessageFlags.Ephemeral,
      };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(msg).catch(() => {});
      } else {
        await interaction.reply(msg).catch(() => {});
      }
    }
  },
};