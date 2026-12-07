require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { REST, Routes } = require('discord.js');

const commands = [];
const commandsPath = path.join(__dirname, 'commands');
for (const file of fs.readdirSync(commandsPath).filter((f) => f.endsWith('.js'))) {
  // Un fichier peut exporter une commande ou une liste de commandes (ex. commands/voice.js)
  for (const command of [].concat(require(path.join(commandsPath, file)))) commands.push(command.data.toJSON());
}

const rest = new REST().setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    // Commandes globales : disponibles sur tous les serveurs où Aiby est présent
    await rest.put(Routes.applicationCommands(process.env.CLIENT_ID), { body: commands });
    console.log(`✅ ${commands.length} commande(s) globale(s) enregistrée(s).`);

    // Nettoyage : supprime les anciennes commandes de ton serveur de test,
    // sinon chaque commande apparaîtrait en double là-bas
    if (process.env.GUILD_ID) {
      await rest.put(
        Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
        { body: [] }
      );
      console.log('🧹 Anciennes commandes du serveur de test supprimées.');
    }
  } catch (error) {
    console.error(error);
  }
})();