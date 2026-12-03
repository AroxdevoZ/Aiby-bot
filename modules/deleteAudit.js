// Retrouve QUI a supprimé un message, grâce au journal d'audit du serveur.
// Discord n'envoie pas cette information avec l'événement de suppression.
//
// Particularités du journal d'audit :
// - une suppression par l'auteur lui-même n'y apparaît jamais ;
// - plusieurs suppressions du même modérateur, du même membre, dans le même salon, sont regroupées
//   dans UNE entrée dont le compteur augmente (sa date ne change pas) ;
// - l'entrée arrive parfois une seconde après l'événement.
// On compare donc les compteurs d'un appel à l'autre, et chaque hausse est « créditée » au modérateur.
const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const economy = require('./economy');

const WAIT_MS = 1500;          // laisse à Discord le temps d'écrire l'entrée
const FRESH_MS = 20_000;       // une entrée jamais vue n'est prise en compte que si elle est récente
const state = new Map();       // guildId -> { counts: Map(entryId -> compteur), credits: Map(clé -> [executorId…]), queue: Promise }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canRead = (guild) => guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog);

function guildState(guildId) {
  if (!state.has(guildId)) state.set(guildId, { counts: new Map(), credits: new Map(), queue: Promise.resolve(), primed: false });
  return state.get(guildId);
}

// Lit les dernières entrées « message supprimé » et crédite chaque nouvelle suppression à son auteur
async function readDeletes(guild, st, { prime = false } = {}) {
  const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MessageDelete, limit: 50 }).catch(() => null);
  if (!logs) return;
  const now = Date.now();
  for (const e of logs.entries.values()) {
    const count = e.extra?.count ?? 1;
    const prev = st.counts.get(e.id);
    st.counts.set(e.id, count);
    if (prime || !e.executorId) continue;
    const added = prev === undefined ? (now - e.createdTimestamp < FRESH_MS ? count : 0) : count - prev;
    if (added <= 0) continue;
    const key = `${e.targetId}:${e.extra?.channel?.id}`;
    const list = st.credits.get(key) || [];
    for (let i = 0; i < added; i += 1) list.push(e.executorId);
    st.credits.set(key, list);
  }
  // Évite que la mémoire grossisse indéfiniment
  if (st.counts.size > 500) st.counts = new Map([...st.counts].slice(-200));
}

function takeCredit(st, userId, channelId) {
  const list = st.credits.get(`${userId}:${channelId}`);
  if (!list?.length) return null;
  const who = list.shift();
  if (!list.length) st.credits.delete(`${userId}:${channelId}`);
  return who;
}

// Au démarrage : mémorise les compteurs actuels pour ne pas attribuer d'anciennes suppressions
async function prime(guild) {
  if (!canRead(guild)) return;
  const st = guildState(guild.id);
  if (st.primed) return;
  st.primed = true;
  await readDeletes(guild, st, { prime: true });
}

// Une suppression simple. result = retour de economy.handleDelete
function resolveDelete(guild, result) {
  if (!result?.logId) return Promise.resolve();
  const st = guildState(guild.id);
  // Une file par serveur : deux suppressions rapprochées ne se volent pas le même crédit
  st.queue = st.queue.then(async () => {
    const base = result.channelName ? `${result.channelName} · ` : '';
    if (!canRead(guild)) {
      economy.setLogActor(result.logId, null, `${base}auteur de la suppression inconnu (permission « Voir les logs du serveur » manquante)`);
      return;
    }
    if (!st.primed) { st.primed = true; await readDeletes(guild, st, { prime: false }); }
    let who = takeCredit(st, result.userId, result.channelId);
    if (!who) {
      await sleep(WAIT_MS);
      await readDeletes(guild, st);
      who = takeCredit(st, result.userId, result.channelId);
    }
    if (who) economy.setLogActor(result.logId, who, `${base}supprimé par un modérateur`);
    // Rien dans le journal d'audit : c'est le membre qui a supprimé son propre message
    else economy.setLogActor(result.logId, result.userId, `${base}supprimé par l'auteur`);
  }).catch((err) => console.error('[deleteAudit]', err.message));
  return st.queue;
}

// Suppression en masse (purge) : une seule entrée d'audit pour tout le salon
async function resolveBulk(guild, channel, results) {
  if (!results.length) return;
  const base = `#${channel.name} · purge`;
  if (!canRead(guild)) {
    for (const r of results) economy.setLogActor(r.logId, null, `${base} · auteur inconnu (permission « Voir les logs du serveur » manquante)`);
    return;
  }
  await sleep(WAIT_MS);
  const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MessageBulkDelete, limit: 10 }).catch(() => null);
  const entry = logs?.entries.find((e) => e.targetId === channel.id && Date.now() - e.createdTimestamp < FRESH_MS);
  for (const r of results) {
    economy.setLogActor(r.logId, entry?.executorId ?? null, entry ? `${base} de ${results.length} message(s)` : `${base} · auteur introuvable`);
  }
}

module.exports = { prime, resolveDelete, resolveBulk, canRead };

// Au démarrage du bot : prépare les serveurs où la pénalité est active
async function primeAll(client) {
  for (const guild of client.guilds.cache.values()) {
    if (client.isCustom ? client.customGuildId !== guild.id : require('./customBots').isActive(guild.id)) continue;
    const cfg = economy.loadConfig(guild.id);
    if (cfg.enabled && cfg.deletePenalty.enabled) await prime(guild).catch(() => {});
  }
}
module.exports.primeAll = primeAll;
