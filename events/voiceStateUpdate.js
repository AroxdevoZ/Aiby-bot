const { Events } = require('discord.js');
const tempVoice = require('../modules/tempVoice');
const modLogs = require('../modules/moderation/logs');

module.exports = {
  name: Events.VoiceStateUpdate,
  async execute(oldState, newState) {
    modLogs.voice(oldState, newState).catch((err) => console.error('[voiceStateUpdate] logs :', err));
    try {
      await tempVoice.onVoiceStateUpdate(oldState, newState);
    } catch (err) {
      console.error('[voiceStateUpdate] salons temporaires :', err);
    }
  },
};
