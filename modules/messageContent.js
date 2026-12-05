// « Message Content Intent » est-il coché pour cette application sur le portail Discord ?
// On le demande à Discord AVANT de se connecter : demander l'intent sans l'avoir coché bloque la connexion.
const { REST, Routes, ApplicationFlags } = require('discord.js');

const FLAGS = ApplicationFlags.GatewayMessageContent | ApplicationFlags.GatewayMessageContentLimited;

async function hasMessageContentIntent(token) {
  if (/^(false|0|non|no)$/i.test(String(process.env.MESSAGE_CONTENT_INTENT || '').trim())) return false;
  try {
    const app = await new REST({ version: '10' }).setToken(token).get(Routes.currentApplication());
    return Boolean(Number(app?.flags || 0) & FLAGS);
  } catch (err) {
    console.warn('[intents] Vérification de « Message Content Intent » impossible :', err.message);
    return false;
  }
}

module.exports = { hasMessageContentIntent };
