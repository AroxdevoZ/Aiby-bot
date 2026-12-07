const { Events } = require('discord.js');
const tempVoice = require('../modules/tempVoice');

module.exports = {
  name: Events.VoiceStateUpdate,
  async execute(oldState, newState) {
    try {
      await tempVoice.onVoiceStateUpdate(oldState, newState);
    } catch (err) {
      console.error('[voiceStateUpdate] salons temporaires :', err);
    }
  },
};
