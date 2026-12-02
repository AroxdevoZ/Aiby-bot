const { Events } = require('discord.js');
const levels = require('../modules/levels');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    try {
      await levels.handleMessage(message);
    } catch (err) {
      console.error('[messageCreate] niveaux :', err);
    }
  },
};
