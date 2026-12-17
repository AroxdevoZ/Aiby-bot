const { Events } = require('discord.js');
const modLogs = require('../modules/moderation/logs');

module.exports = {
  name: Events.UserUpdate,
  // Pas de serveur dans cet événement : le tri bot perso / bot principal se fait dans le module
  async execute(oldUser, newUser) {
    try {
      await modLogs.userUpdate(oldUser, newUser);
    } catch (err) {
      console.error('[userUpdate] logs :', err);
    }
  },
};
