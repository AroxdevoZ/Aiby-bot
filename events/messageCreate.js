const { Events } = require('discord.js');
const automod = require('../modules/moderation/automod');
const modLogs = require('../modules/moderation/logs');
const levels = require('../modules/levels');
const economy = require('../modules/economy');
const pets = require('../modules/pets/interactions');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    modLogs.invitePosted(message).catch((err) => console.error('[messageCreate] logs :', err));
    try {
      // Message supprimé par la modération : il ne rapporte ni XP, ni coins, ni incubation
      if (await automod.onMessage(message)) return;
    } catch (err) {
      console.error('[messageCreate] modération :', err);
    }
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
    try {
      await pets.onMessage(message); // incubation des œufs
    } catch (err) {
      console.error('[messageCreate] pets :', err);
    }
  },
};
