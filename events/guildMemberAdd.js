const { Events } = require('discord.js');
const { sendWelcome, giveAutoRoles } = require('../modules/welcome');

module.exports = {
  name: Events.GuildMemberAdd,
  async execute(member) {
    if (member.user.bot) return;
    try {
      await giveAutoRoles(member);
    } catch (err) {
      console.error('[guildMemberAdd] rôles auto :', err);
    }
    try {
      await sendWelcome(member);
    } catch (err) {
      console.error('[guildMemberAdd]', err);
    }
  },
};