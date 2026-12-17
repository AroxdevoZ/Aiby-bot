const { Events } = require('discord.js');
const { sendWelcome, giveAutoRoles } = require('../modules/welcome');
const sanctions = require('../modules/moderation/sanctions');
const modLogs = require('../modules/moderation/logs');

module.exports = {
  name: Events.GuildMemberAdd,
  async execute(member) {
    modLogs.memberJoin(member).catch((err) => console.error('[guildMemberAdd] logs :', err));
    if (member.user.bot) return;
    sanctions.onJoin(member).catch((err) => console.error('[guildMemberAdd] mute :', err));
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