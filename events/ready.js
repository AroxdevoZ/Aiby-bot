const { Events } = require('discord.js');
const { startDashboard } = require('../dashboard/server');

module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    console.log(`✅ Connecté en tant que ${client.user.tag}`);
    startDashboard(client);
  },
};