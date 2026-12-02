const { Events } = require('discord.js');
const { startDashboard } = require('../dashboard/server');
const customBots = require('../modules/customBots');

module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    if (client.isCustom) return; // le dashboard ne démarre qu'avec le bot principal
    console.log(`✅ Connecté en tant que ${client.user.tag}`);
    startDashboard(client);
    customBots.startAll(client).catch((err) => console.error('[customBots]', err));
  },
};