const { Events } = require('discord.js');
const auditLog = require('../modules/auditLog');
const customBots = require('../modules/customBots');

// Nouvelle entrée dans les logs du serveur : on la copie aussitôt dans la base
module.exports = {
  name: Events.GuildAuditLogEntryCreate,
  async execute(entry, guild) {
    try {
      // L'entrée elle-même ne porte pas l'ID du serveur : le tri bot perso / bot principal se fait ici
      const client = guild.client;
      if (client.isCustom ? client.customGuildId !== guild.id : customBots.isActive(guild.id)) return;
      await auditLog.record(guild, entry);
    } catch (err) {
      console.error('[auditLog] événement :', err.message);
    }
  },
};
