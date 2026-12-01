const { Events } = require('discord.js');
const { handleReaction } = require('../modules/reactionRoles');

module.exports = {
  name: Events.MessageReactionRemove,
  async execute(reaction, user) {
    try {
      await handleReaction(reaction, user, false);
    } catch (err) {
      console.error('[messageReactionRemove]', err);
    }
  },
};