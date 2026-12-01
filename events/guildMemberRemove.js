const { Events } = require('discord.js');
const { sendGoodbye } = require('../modules/goodbye');

module.exports = {
  name: Events.GuildMemberRemove,
  async execute(member) {
    try {
      await sendGoodbye(member);
    } catch (err) {
      console.error('[guildMemberRemove]', err);
    }
  },
};