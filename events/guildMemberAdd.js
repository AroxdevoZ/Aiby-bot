const { Events } = require('discord.js');
const { sendWelcome } = require('../modules/welcome');

module.exports = {
  name: Events.GuildMemberAdd,
  async execute(member) {
    if (member.user.bot) return;
    try {
      await sendWelcome(member);
    } catch (err) {
      console.error('[guildMemberAdd]', err);
    }
  },
};