const { Events } = require('discord.js');
const auditLog = require('../modules/auditLog');
const customBots = require('../modules/customBots');
const sanctions = require('../modules/moderation/sanctions');
const modLogs = require('../modules/moderation/logs');

// Nouvelle entrée dans les logs du serveur : on la copie aussitôt dans la base
module.exports = {
  name: Events.GuildAuditLogEntryCreate,
  async execute(entry, guild) {
    try {
      // L'entrée elle-même ne porte pas l'ID du serveur : le tri bot perso / bot principal se fait ici
      const client = guild.client;
      if (client.isCustom ? client.customGuildId !== guild.id : customBots.isActive(guild.id)) return;
      const row = await auditLog.record(guild, entry);
      sanctions.onAuditEntry(guild, row); // mute ou ban levé à la main
      await modLogs.auditEntry(guild, row); // salon de logs
    } catch (err) {
      console.error('[auditLog] événement :', err.message);
    }
  },
};
