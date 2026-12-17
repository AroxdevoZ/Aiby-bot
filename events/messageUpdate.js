const { Events } = require('discord.js');
const automod = require('../modules/moderation/automod');

module.exports = {
  name: Events.MessageUpdate,
  async execute(oldMessage, newMessage) {
    try {
      await automod.onEdit(oldMessage, newMessage); // salon de logs + auto-modération
    } catch (err) {
      console.error('[messageUpdate] modération :', err);
    }
  },
};
