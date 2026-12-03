const { Events } = require('discord.js');
const economy = require('../modules/economy');
const deleteAudit = require('../modules/deleteAudit');

module.exports = {
  name: Events.MessageDelete,
  execute(message) {
    try {
      const result = economy.handleDelete(message);
      // Qui a supprimé ? (journal d'audit, en arrière-plan)
      if (result && message.guild) deleteAudit.resolveDelete(message.guild, result);
    } catch (err) {
      console.error('[messageDelete] coins :', err);
    }
  },
};
