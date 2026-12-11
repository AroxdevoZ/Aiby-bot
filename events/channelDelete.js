const { Events } = require('discord.js');
const tempVoice = require('../modules/tempVoice');
const tickets = require('../modules/tickets');

module.exports = {
  name: Events.ChannelDelete,
  execute(channel) {
    // Un salon temporaire supprimé à la main : on l'oublie
    if (tempVoice.getTemp(channel.id)) tempVoice.forgetTemp(channel.id);
    // Un ticket supprimé à la main : il passe en « supprimé »
    tickets.forgetChannel(channel.id);
  },
};
