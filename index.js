require('dotenv').config();
const { Client, GatewayIntentBits, Partials } = require('discord.js');
const { loadHandlers } = require('./loader');
require('./database'); // initialise la base au démarrage

// Anti-spam des œufs (longueur, répétitions) : Aiby essaie de lire le texte des messages.
// Si « Message Content Intent » n'est pas coché sur le portail Discord, il redémarre sans (rien ne casse).
const wantContent = !/^(false|0|non|no)$/i.test(String(process.env.MESSAGE_CONTENT_INTENT || '').trim());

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
  const client = createClient(wantContent);
  try {
    await client.login(process.env.DISCORD_TOKEN);
  } catch (err) {
    if (!wantContent || err.code !== 'DisallowedIntents') throw err;
    console.warn('⚠️ « Message Content Intent » n’est pas coché sur le portail Discord : anti-spam des œufs partiel.');
    client.destroy();
    await createClient(false).login(process.env.DISCORD_TOKEN);
  }
})();
