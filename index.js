require('dotenv').config();
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { loadHandlers } = require('./loader');
require('./database'); // initialise la base au démarrage

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMessages,     // XP des messages (le contenu n'est pas lu)
    GatewayIntentBits.GuildVoiceStates,  // XP du vocal
    GatewayIntentBits.GuildModeration,   // logs du serveur en direct (dashboard)
  ],
  partials: [Partials.GuildMember, Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
});

loadHandlers(client);

process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));

client.login(process.env.DISCORD_TOKEN);