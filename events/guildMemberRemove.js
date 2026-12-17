const { Events } = require('discord.js');
const { sendGoodbye } = require('../modules/goodbye');
const modLogs = require('../modules/moderation/logs');

module.exports = {
  name: Events.GuildMemberRemove,
  async execute(member) {
    modLogs.memberLeave(member).catch((err) => console.error('[guildMemberRemove] logs :', err));
    try {
      await sendGoodbye(member);
    } catch (err) {
      console.error('[guildMemberRemove]', err);
    }
  },
};