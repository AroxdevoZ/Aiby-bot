const { Events } = require('discord.js');
const levels = require('../modules/levels');
const economy = require('../modules/economy');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    try {
      await levels.handleMessage(message);
    } catch (err) {
      console.error('[messageCreate] niveaux :', err);
    }
    try {
      await economy.handleMessage(message);
    } catch (err) {
      console.error('[messageCreate] coins :', err);
    }
  },
};
