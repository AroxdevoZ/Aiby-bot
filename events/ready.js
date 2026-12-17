const { Events } = require('discord.js');
const { startDashboard } = require('../dashboard/server');
const customBots = require('../modules/customBots');
const rss = require('../modules/rss');
const episodes = require('../modules/episodes');
const levels = require('../modules/levels');
const economy = require('../modules/economy');
const deleteAudit = require('../modules/deleteAudit');
const auditLog = require('../modules/auditLog');
const pets = require('../modules/pets/interactions');
const tempVoice = require('../modules/tempVoice');
const polls = require('../modules/polls');
const sanctions = require('../modules/moderation/sanctions');

module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    levels.startVoice(client); // XP vocal : pour le bot principal comme pour les bots perso
    economy.startVoice(client); // coins en vocal, idem
    deleteAudit.primeAll(client).catch(() => {}); // pour savoir qui supprime les messages
    tempVoice.start(client).catch((err) => console.error('[tempVoice]', err)); // ménage des salons temporaires vides
    sanctions.start(client); // fin des bans et des mutes temporaires
    polls.start(client); // fermeture automatique des sondages arrivés à échéance
    auditLog.start(client).catch((err) => console.error('[auditLog]', err)); // logs du serveur pour le dashboard
    if (client.isCustom) return; // le dashboard ne démarre qu'avec le bot principal
    console.log(`✅ Connecté en tant que ${client.user.tag}`);
    startDashboard(client);
    pets.startScheduler(client); // fin automatique des Dresseurs et des Boss
    require('../modules/shopDiscord').seedAll(client).catch((err) => console.error('[shop] potions :', err)); // potions de Pets dans la boutique
    rss.start(client);
    episodes.start(client); // annonces des épisodes VF du jour (API du site)
    customBots.startAll(client).catch((err) => console.error('[customBots]', err));
  },
};