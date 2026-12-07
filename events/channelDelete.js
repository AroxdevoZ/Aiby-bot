const { Events } = require('discord.js');
const tempVoice = require('../modules/tempVoice');

module.exports = {
  name: Events.ChannelDelete,
  execute(channel) {
    // Un salon temporaire supprimé à la main : on l'oublie
    if (tempVoice.getTemp(channel.id)) tempVoice.forgetTemp(channel.id);
  },
};
