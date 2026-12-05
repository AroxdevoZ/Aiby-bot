require('dotenv').config();
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { loadHandlers } = require('./loader');
require('./database'); // initialise la base au démarrage

const { hasMessageContentIntent } = require('./modules/messageContent');

function createClient(withContent) {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.GuildMessages,     // XP des messages
      GatewayIntentBits.GuildVoiceStates,  // XP du vocal
      GatewayIntentBits.GuildModeration,   // logs du serveur en direct (dashboard)
      ...(withContent ? [GatewayIntentBits.MessageContent] : []),
    ],
    partials: [Partials.GuildMember, Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
  });
  loadHandlers(client);
  return client;
}

process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));

(async () => {
  // Anti-spam des œufs (longueur, répétitions) : on lit le texte des messages seulement si
  // « Message Content Intent » est coché sur le portail Discord (sinon la connexion serait refusée).
  const withContent = await hasMessageContentIntent(process.env.DISCORD_TOKEN);
  if (!withContent) console.warn('ℹ️ « Message Content Intent » non coché sur le portail Discord : anti-spam des œufs partiel.');
  await createClient(withContent).login(process.env.DISCORD_TOKEN);
})().catch((err) => console.error('[démarrage]', err));
