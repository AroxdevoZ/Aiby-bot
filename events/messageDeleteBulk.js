const { Events } = require('discord.js');
const economy = require('../modules/economy');
const deleteAudit = require('../modules/deleteAudit');
const modLogs = require('../modules/moderation/logs');

module.exports = {
  name: Events.MessageBulkDelete,
  // Le serveur est vérifié dans le module (le premier argument est une liste de messages)
  execute(messages, channel) {
    modLogs.messageDeleteBulk(messages, channel).catch((err) => console.error('[messageDeleteBulk] logs :', err));
    try {
      const results = economy.handleBulkDelete(messages, channel);
      if (results.length) deleteAudit.resolveBulk(channel.guild, channel, results).catch((err) => console.error('[deleteAudit]', err.message));
    } catch (err) {
      console.error('[messageDeleteBulk] coins :', err);
    }
  },
};
