const { Events } = require('discord.js');
const { startDashboard } = require('../dashboard/server');
const customBots = require('../modules/customBots');
const rss = require('../modules/rss');
const levels = require('../modules/levels');
const economy = require('../modules/economy');
const deleteAudit = require('../modules/deleteAudit');

module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    levels.startVoice(client); // XP vocal : pour le bot principal comme pour les bots perso
    economy.startVoice(client); // coins en vocal, idem
    deleteAudit.primeAll(client).catch(() => {}); // pour savoir qui supprime les messages
    if (client.isCustom) return; // le dashboard ne démarre qu'avec le bot principal
    console.log(`✅ Connecté en tant que ${client.user.tag}`);
    startDashboard(client);
    rss.start(client);
    customBots.startAll(client).catch((err) => console.error('[customBots]', err));
  },
};