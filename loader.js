const fs = require('node:fs');
const path = require('node:path');
const { Collection } = require('discord.js');

const guildIdOf = (a) => a?.guildId ?? a?.guild?.id ?? a?.message?.guildId ?? null;

function shouldHandle(client, arg) {
  const gid = guildIdOf(arg);
  if (!gid) return true;
  // Un bot perso ne s'occupe que de son serveur
  if (client.isCustom) return client.customGuildId === gid;
  // Le bot principal se tait sur les serveurs gérés par un bot perso actif
  return !require('./modules/customBots').isActive(gid);
}

function loadHandlers(client) {
  client.commands = new Collection();
  const commandsPath = path.join(__dirname, 'commands');
  for (const file of fs.readdirSync(commandsPath).filter((f) => f.endsWith('.js'))) {
    // Un fichier peut exporter une commande ou une liste de commandes (ex. commands/voice.js)
    for (const command of [].concat(require(path.join(commandsPath, file)))) {
      client.commands.set(command.data.name, command);
    }
  }

  const eventsPath = path.join(__dirname, 'events');
  for (const file of fs.readdirSync(eventsPath).filter((f) => f.endsWith('.js'))) {
    const event = require(path.join(eventsPath, file));
    const run = (...args) => (shouldHandle(client, args[0]) ? event.execute(...args) : undefined);
    if (event.once) client.once(event.name, run);
    else client.on(event.name, run);
  }
}

module.exports = { loadHandlers };