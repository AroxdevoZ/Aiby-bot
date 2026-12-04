// Œufs : achat (avec la monnaie du module Coins), incubation par les messages, anti-abus et éclosion
const crypto = require('node:crypto');
const { GatewayIntentBits } = require('discord.js');
const { db } = require('./db');
const { loadConfig } = require('./config');
const catalog = require('./catalog');
const pets = require('./pets');

const q = {
  mine: db.prepare(`SELECT * FROM user_eggs WHERE guild_id = ? AND user_id = ? AND status != 'hatched' ORDER BY (status = 'stored'), id`),
  incubating: db.prepare(`SELECT * FROM user_eggs WHERE guild_id = ? AND user_id = ? AND status = 'incubating' ORDER BY id`),
  hasIncubating: db.prepare(`SELECT 1 FROM user_eggs WHERE guild_id = ? AND user_id = ? AND status = 'incubating' LIMIT 1`),
  countByStatus: db.prepare(`SELECT status, COUNT(*) AS n FROM user_eggs WHERE guild_id = ? AND user_id = ? AND status != 'hatched' GROUP BY status`),
  get: db.prepare('SELECT * FROM user_eggs WHERE id = ?'),
  insert: db.prepare(`
    INSERT INTO user_eggs (guild_id, user_id, egg_id, egg_name, required, status, paid, started_at)
    VALUES (@guild_id, @user_id, @egg_id, @egg_name, @required, @status, @paid, @started_at)`),
  start: db.prepare(`UPDATE user_eggs SET status = 'incubating', started_at = unixepoch() WHERE id = ? AND status = 'stored'`),
  bump: db.prepare(`UPDATE user_eggs SET progress = MIN(required, progress + 1) WHERE guild_id = ? AND user_id = ? AND status = 'incubating'`),
  hatched: db.prepare(`UPDATE user_eggs SET status = 'hatched', progress = required, pet_id = ?, hatched_at = unixepoch() WHERE id = ?`),
  del: db.prepare('DELETE FROM user_eggs WHERE id = ? AND guild_id = ?'),
  state: db.prepare('SELECT * FROM pet_incubation_state WHERE guild_id = ? AND user_id = ?'),
  saveState: db.prepare(`
    INSERT INTO pet_incubation_state (guild_id, user_id, last_counted_at, recent) VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET last_counted_at = excluded.last_counted_at, recent = excluded.recent`),
  stats: db.prepare(`
    SELECT status, COUNT(*) AS n FROM user_eggs WHERE guild_id = ? GROUP BY status`),
};

// Les œufs déjà achetés suivent le nombre de messages actuel de leur catégorie (réglé dans le dashboard)
const syncRequired = db.prepare(`
  UPDATE user_eggs SET required = (SELECT e.messages FROM pet_eggs e WHERE e.id = user_eggs.egg_id)
  WHERE guild_id = ? AND user_id = ? AND status != 'hatched'
    AND egg_id IN (SELECT id FROM pet_eggs WHERE guild_id = user_eggs.guild_id)`);

const counts = (guildId, userId) => {
  const c = { stored: 0, incubating: 0 };
  for (const r of q.countByStatus.all(guildId, userId)) c[r.status] = r.n;
  return c;
};
const listUserEggs = (guildId, userId) => {
  syncRequired.run(guildId, userId);
  return q.mine.all(guildId, userId);
};
const getUserEgg = (guildId, id) => {
  const e = /^\d{1,12}$/.test(String(id)) ? q.get.get(Number(id)) : null;
  return e && e.guild_id === guildId ? e : null;
};
const guildEggStats = (guildId) => Object.fromEntries(q.stats.all(guildId).map((r) => [r.status, r.n]));

// Ajoute un œuf à un membre (acheté ou donné) ; il part en incubation s'il reste une place
function addEgg(guildId, userId, egg, { paid = 0 } = {}) {
  const cfg = loadConfig(guildId);
  const c = counts(guildId, userId);
  if (c.incubating < cfg.incubation.maxIncubating) {
    const id = Number(q.insert.run({
      guild_id: guildId, user_id: userId, egg_id: egg.id, egg_name: egg.name, required: egg.messages,
      status: 'incubating', paid, started_at: Math.floor(Date.now() / 1000),
    }).lastInsertRowid);
    return { ok: true, id, status: 'incubating' };
  }
  if (c.stored >= cfg.incubation.maxStored) {
    return { ok: false, reason: `Ton incubateur est plein et ta réserve aussi (${cfg.incubation.maxStored} œuf(s) max). Fais d’abord éclore tes œufs.` };
  }
  const id = Number(q.insert.run({
    guild_id: guildId, user_id: userId, egg_id: egg.id, egg_name: egg.name, required: egg.messages,
    status: 'stored', paid, started_at: null,
  }).lastInsertRowid);
  return { ok: true, id, status: 'stored' };
}

// Achat : place vérifiée AVANT de payer, puis paiement et ajout dans la même transaction
const buyEgg = db.transaction((guildId, userId, eggId) => {
  const economy = require('../economy');
  const cfg = loadConfig(guildId);
  const eco = economy.loadConfig(guildId);
  if (!cfg.enabled) return { ok: false, reason: 'Le système de Pets est désactivé.' };
  if (!eco.enabled) return { ok: false, reason: 'Le module Coins est désactivé : impossible d’acheter des œufs.' };
  const egg = catalog.getEgg(guildId, eggId);
  if (!egg || !egg.enabled) return { ok: false, reason: 'Cet œuf n’est plus en vente.' };
  if (!catalog.poolOf(egg.id).some((p) => p.enabled)) return { ok: false, reason: 'Cet œuf ne contient encore aucune créature.' };
  const c = counts(guildId, userId);
  if (c.incubating >= cfg.incubation.maxIncubating && c.stored >= cfg.incubation.maxStored) {
    return { ok: false, reason: `Ton incubateur est plein et ta réserve aussi (${cfg.incubation.maxStored} œuf(s) max).` };
  }
  const paid = economy.spendCoins(guildId, userId, egg.price, { type: 'egg_purchase', itemName: egg.name, note: 'Œuf de Pet' });
  if (!paid.ok) return { ok: false, reason: `Il te manque ${economy.format(eco, paid.missing, false)}.` };
  const added = addEgg(guildId, userId, egg, { paid: egg.price });
  if (!added.ok) throw new Error(added.reason); // annule le paiement (ne devrait pas arriver)
  return { ok: true, egg, status: added.status, balance: paid.after };
});

function startIncubation(guildId, userId, userEggId) {
  const cfg = loadConfig(guildId);
  const e = getUserEgg(guildId, userEggId);
  if (!e || e.user_id !== userId || e.status !== 'stored') return { ok: false, reason: 'Œuf introuvable.' };
  if (counts(guildId, userId).incubating >= cfg.incubation.maxIncubating) {
    return { ok: false, reason: `Ton incubateur est déjà occupé (${cfg.incubation.maxIncubating} œuf(s) à la fois).` };
  }
  q.start.run(e.id);
  return { ok: true };
}

const removeUserEgg = (guildId, id) => q.del.run(Number(id), guildId).changes > 0;

// ---------- Anti-abus ----------
// Retire liens, mentions et emojis ; garde lettres et chiffres
function normalize(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/<a?:\w+:\d+>|<[@#][!&]?\d+>|<\/[\w ]+:\d+>/g, ' ')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Raison pour laquelle le texte ne compte pas (null = il compte)
function textProblem(text, cfg, recent) {
  const norm = normalize(text);
  const letters = norm.replace(/\s/g, '');
  if (letters.length < cfg.incubation.minLength) return 'short';
  if (new Set(letters).size < Math.min(cfg.incubation.minUniqueChars, letters.length)) return 'repeat-chars';
  const words = norm.split(' ').filter(Boolean);
  if (words.length >= 4 && new Set(words).size / words.length < 0.35) return 'repeat-words';
  const fp = crypto.createHash('sha1').update(norm).digest('base64').slice(0, 12);
  if (cfg.incubation.repeatWindow > 0 && recent.includes(fp)) return 'duplicate';
  return { fp };
}

function channelAllowed(channel, cfg) {
  // Un fil suit les règles de son salon parent, un salon celles de sa catégorie
  const chain = [channel?.id, channel?.parentId, channel?.parent?.parentId].filter(Boolean);
  const listed = chain.some((id) => cfg.channels.ids.includes(id));
  return cfg.channels.mode === 'except' ? !listed : listed;
}

const contentAvailable = (client) => Boolean(client?.options?.intents?.has?.(GatewayIntentBits.MessageContent));

// Un message peut faire avancer les œufs en incubation. Renvoie les éclosions éventuelles.
async function handleMessage(message) {
  if (!message.inGuild() || message.author.bot || message.webhookId || message.system) return [];
  const guildId = message.guildId;
  const userId = message.author.id;
  if (!q.hasIncubating.get(guildId, userId)) return []; // le plus fréquent : rien à faire
  const cfg = loadConfig(guildId);
  if (!cfg.enabled || !channelAllowed(message.channel, cfg)) return [];

  const now = Math.floor(Date.now() / 1000);
  const state = q.state.get(guildId, userId) || { last_counted_at: 0, recent: '[]' };
  if (now - state.last_counted_at < cfg.incubation.cooldown) return [];

  let recent = [];
  try { recent = JSON.parse(state.recent); } catch { recent = []; }
  let fp = null;
  // Sans l'intent « Message Content », Discord ne donne pas le texte : seuls le délai et les salons s'appliquent
  if (contentAvailable(message.client)) {
    const check = textProblem(message.content, cfg, recent);
    if (typeof check === 'string') return [];
    fp = check.fp;
  }

  const hatchedEggs = db.transaction(() => {
    syncRequired.run(guildId, userId);
    q.saveState.run(guildId, userId, now, JSON.stringify(fp ? [fp, ...recent].slice(0, cfg.incubation.repeatWindow) : recent));
    q.bump.run(guildId, userId);
    return q.incubating.all(guildId, userId).filter((e) => e.progress >= e.required);
  })();

  const results = [];
  for (const e of hatchedEggs) {
    const r = hatch(guildId, e);
    if (r) results.push(r);
  }
  return results;
}

// Éclosion : tirage de l'espèce, création du Pet, puis l'œuf suivant de la réserve prend la place
const hatch = (guildId, userEgg) => db.transaction(() => {
  const fresh = q.get.get(userEgg.id);
  if (!fresh || fresh.status !== 'incubating') return null;
  const sp = catalog.pickFromEgg(guildId, fresh.egg_id);
  if (!sp) return null; // aucun Pet disponible : l'œuf attend
  const pet = pets.createPet(guildId, fresh.user_id, sp, { origin: 'egg', eggId: fresh.egg_id });
  if (!pet) return null;
  q.hatched.run(pet.id, fresh.id);
  const next = q.mine.all(guildId, fresh.user_id).find((x) => x.status === 'stored');
  const cfg = loadConfig(guildId);
  if (next && counts(guildId, fresh.user_id).incubating < cfg.incubation.maxIncubating) q.start.run(next.id);
  return { userEgg: fresh, pet, species: sp, egg: catalog.getEgg(guildId, fresh.egg_id), nextEgg: next || null };
})();

// Le staff fait éclore un œuf tout de suite (tests, événements…)
function forceHatch(guildId, userEggId) {
  const e = getUserEgg(guildId, userEggId);
  if (!e || e.status !== 'incubating') return null;
  return hatch(guildId, e);
}

module.exports = {
  normalize, textProblem, channelAllowed, contentAvailable,
  counts, listUserEggs, getUserEgg, guildEggStats, addEgg, buyEgg, startIncubation, removeUserEgg,
  handleMessage, hatch, forceHatch,
};
