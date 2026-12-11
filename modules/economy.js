const fs = require('node:fs');
const path = require('node:path');
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { db, getModuleConfig, setModuleConfig } = require('../database');
const { checkRoleAssignable } = require('./reactionRoles');

const MODULE = 'economy';
const MAX_ITEMS = 50;
const MAX_PRICE = 100_000_000;
const MAX_COOLDOWN = 24 * 60 * 60; // 24 h
const LOGO_SIZE = 256;
const VOICE_TICK_MS = 60 * 1000;
// Auteurs des messages gardés 30 jours : après, une suppression ne coûte plus rien
const MESSAGE_RETENTION_S = 30 * 24 * 60 * 60;
// Journal des mouvements gardé 1 an
const LOG_RETENTION_S = 365 * 24 * 60 * 60;

// Types d'entrées du journal (clé -> libellé, groupe)
const LOG_TYPES = {
  earn_text: { label: 'Message', icon: '💬', group: 'Gains' },
  earn_voice: { label: 'Vocal', icon: '🎙️', group: 'Gains' },
  delete_penalty: { label: 'Message supprimé', icon: '🗑️', group: 'Pertes' },
  admin_add: { label: 'Ajout par le staff', icon: '➕', group: 'Staff' },
  admin_remove: { label: 'Retrait par le staff', icon: '➖', group: 'Staff' },
  admin_set: { label: 'Solde fixé', icon: '✏️', group: 'Staff' },
  reset: { label: 'Remise à zéro', icon: '♻️', group: 'Staff' },
  purchase: { label: 'Achat', icon: '🛒', group: 'Boutique' },
  refund: { label: 'Remboursement', icon: '↩️', group: 'Boutique' },
  deliver: { label: 'Livraison', icon: '📦', group: 'Boutique' },
  egg_purchase: { label: 'Achat d’œuf', icon: '🥚', group: 'Pets' },
  pet_reward: { label: 'Récompense Pets', icon: '🏆', group: 'Pets' },
};
const LOGO_DIR = path.join(__dirname, '..', 'data', 'economy');

const DEFAULTS = {
  enabled: false,
  currency: { name: 'Coins', emoji: '🪙', logoVersion: 0 },
  // cooldown en secondes : délai minimum entre deux gains (anti-spam)
  text: { enabled: true, min: 1, max: 5, cooldown: 60 },
  // « amount » coins toutes les « every » minutes passées en vocal
  voice: { enabled: false, amount: 5, every: 5, needCompany: true, ignoreMuted: true },
  // Coins retirés à l'auteur quand un de ses messages est supprimé
  deletePenalty: { enabled: false, amount: 1 },
  // except = tout le monde gagne sauf la liste ; only = personne sauf la liste
  noCoinRoles: { mode: 'except', ids: [] },
  noCoinChannels: { mode: 'except', ids: [] },
  // panel : message public avec un bouton « Ouvrir la boutique »
  shop: {
    enabled: false, title: 'Boutique', description: '', logChannelId: null, panel: { channelId: null, messageId: null },
    // Couleur des boutons sur Discord : primary (bleu) | secondary (gris) | success (vert) | danger (rouge)
    buttons: { role: 'primary', pet: 'success', egg: 'danger', other: 'secondary', open: 'primary' },
  },
};
const BUTTON_COLORS = ['primary', 'secondary', 'success', 'danger'];

// ---------- Base de données ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS economy_members (
    guild_id        TEXT    NOT NULL,
    user_id         TEXT    NOT NULL,
    balance         INTEGER NOT NULL DEFAULT 0,
    earned          INTEGER NOT NULL DEFAULT 0,
    spent           INTEGER NOT NULL DEFAULT 0,
    last_message_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS economy_members_balance ON economy_members (guild_id, balance DESC);

  -- Qui a écrit quel message (Discord ne le dit pas toujours à la suppression)
  CREATE TABLE IF NOT EXISTS economy_messages (
    message_id TEXT    PRIMARY KEY,
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS economy_messages_age ON economy_messages (created_at);

  -- Journal de tous les mouvements de coins et actions de la boutique
  CREATE TABLE IF NOT EXISTS economy_logs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id      TEXT    NOT NULL,
    type          TEXT    NOT NULL,
    user_id       TEXT,             -- membre concerné (NULL pour une remise à zéro générale)
    actor_id      TEXT,             -- qui a fait l'action (NULL = automatique)
    amount        INTEGER NOT NULL DEFAULT 0,   -- variation réelle du solde
    balance_after INTEGER,
    item_id       INTEGER,
    item_name     TEXT,
    purchase_id   INTEGER,
    note          TEXT,
    created_at    INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS economy_logs_guild ON economy_logs (guild_id, id DESC);
  CREATE INDEX IF NOT EXISTS economy_logs_user ON economy_logs (guild_id, user_id, id DESC);
  CREATE INDEX IF NOT EXISTS economy_logs_age ON economy_logs (created_at);

  CREATE TABLE IF NOT EXISTS shop_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    emoji       TEXT,
    price       INTEGER NOT NULL,
    role_id     TEXT,
    stock       INTEGER,            -- NULL = illimité
    per_user    INTEGER,            -- NULL = illimité
    enabled     INTEGER NOT NULL DEFAULT 1,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS shop_items_guild ON shop_items (guild_id);

  CREATE TABLE IF NOT EXISTS shop_purchases (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    item_id    INTEGER NOT NULL,
    item_name  TEXT    NOT NULL,
    price      INTEGER NOT NULL,
    status     TEXT    NOT NULL,     -- done | pending (à livrer à la main) | refunded
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS shop_purchases_guild ON shop_purchases (guild_id, id DESC);
  CREATE INDEX IF NOT EXISTS shop_purchases_user ON shop_purchases (guild_id, user_id, item_id);
`);

// Potions de Pet : effet de l'article (JSON), NULL pour un article classique
if (!db.prepare('PRAGMA table_info(shop_items)').all().some((c) => c.name === 'pet_item')) {
  db.exec('ALTER TABLE shop_items ADD COLUMN pet_item TEXT');
}
const petItems = () => require('./pets/items'); // chargé à la demande (évite une boucle de require)

const stmts = {
  get: db.prepare('SELECT * FROM economy_members WHERE guild_id = ? AND user_id = ?'),
  ensure: db.prepare('INSERT OR IGNORE INTO economy_members (guild_id, user_id) VALUES (?, ?)'),
  earn: db.prepare(`
    INSERT INTO economy_members (guild_id, user_id, balance, earned, last_message_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET
      balance = balance + excluded.balance, earned = earned + excluded.earned, last_message_at = excluded.last_message_at
  `),
  setBalance: db.prepare('UPDATE economy_members SET balance = ? WHERE guild_id = ? AND user_id = ?'),
  spend: db.prepare('UPDATE economy_members SET balance = balance - ?, spent = spent + ? WHERE guild_id = ? AND user_id = ?'),
  top: db.prepare('SELECT * FROM economy_members WHERE guild_id = ? AND balance > 0 ORDER BY balance DESC, user_id LIMIT ? OFFSET ?'),
  count: db.prepare('SELECT COUNT(*) AS n FROM economy_members WHERE guild_id = ? AND balance > 0'),
  above: db.prepare('SELECT COUNT(*) AS n FROM economy_members WHERE guild_id = ? AND (balance > ? OR (balance = ? AND user_id < ?))'),
  total: db.prepare('SELECT COALESCE(SUM(balance), 0) AS n FROM economy_members WHERE guild_id = ?'),
  trackMessage: db.prepare('INSERT OR IGNORE INTO economy_messages (message_id, guild_id, user_id) VALUES (?, ?, ?)'),
  takeMessage: db.prepare('DELETE FROM economy_messages WHERE message_id = ? AND guild_id = ? RETURNING user_id'),
  pruneMessages: db.prepare('DELETE FROM economy_messages WHERE created_at < ?'),
  pruneLogs: db.prepare('DELETE FROM economy_logs WHERE created_at < ?'),
  addLog: db.prepare(`
    INSERT INTO economy_logs (guild_id, type, user_id, actor_id, amount, balance_after, item_id, item_name, purchase_id, note)
    VALUES (@guild_id, @type, @user_id, @actor_id, @amount, @balance_after, @item_id, @item_name, @purchase_id, @note)
  `),
  setLogActor: db.prepare('UPDATE economy_logs SET actor_id = ?, note = ? WHERE id = ?'),
  balanceOf: db.prepare('SELECT balance FROM economy_members WHERE guild_id = ? AND user_id = ?'),
  resetAll: db.prepare('DELETE FROM economy_members WHERE guild_id = ?'),

  items: db.prepare('SELECT * FROM shop_items WHERE guild_id = ? ORDER BY price, id'),
  item: db.prepare('SELECT * FROM shop_items WHERE id = ?'),
  countItems: db.prepare('SELECT COUNT(*) AS n FROM shop_items WHERE guild_id = ?'),
  addItem: db.prepare(`
    INSERT INTO shop_items (guild_id, name, description, emoji, price, role_id, stock, per_user, enabled, pet_item)
    VALUES (@guild_id, @name, @description, @emoji, @price, @role_id, @stock, @per_user, @enabled, @pet_item)
  `),
  updateItem: db.prepare(`
    UPDATE shop_items SET name = @name, description = @description, emoji = @emoji, price = @price,
      role_id = @role_id, stock = @stock, per_user = @per_user, enabled = @enabled, pet_item = @pet_item
    WHERE id = @id AND guild_id = @guild_id
  `),
  deleteItem: db.prepare('DELETE FROM shop_items WHERE id = ? AND guild_id = ?'),
  stockDown: db.prepare('UPDATE shop_items SET stock = stock - 1 WHERE id = ? AND stock IS NOT NULL'),
  stockUp: db.prepare('UPDATE shop_items SET stock = stock + 1 WHERE id = ? AND stock IS NOT NULL'),

  bought: db.prepare(`SELECT COUNT(*) AS n FROM shop_purchases WHERE guild_id = ? AND user_id = ? AND item_id = ? AND status != 'refunded'`),
  addPurchase: db.prepare(`INSERT INTO shop_purchases (guild_id, user_id, item_id, item_name, price, status) VALUES (?, ?, ?, ?, ?, ?)`),
  purchase: db.prepare('SELECT * FROM shop_purchases WHERE id = ?'),
  setStatus: db.prepare('UPDATE shop_purchases SET status = ? WHERE id = ?'),
  purchases: db.prepare('SELECT * FROM shop_purchases WHERE guild_id = ? ORDER BY id DESC LIMIT ?'),
  pendingPurchases: db.prepare(`SELECT * FROM shop_purchases WHERE guild_id = ? AND status = 'pending' ORDER BY id LIMIT ?`),
  userPurchases: db.prepare('SELECT * FROM shop_purchases WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?'),
  pendingCount: db.prepare(`SELECT COUNT(*) AS n FROM shop_purchases WHERE guild_id = ? AND status = 'pending'`),
};

// Une entrée du journal ; le solde final est relu en base si on ne le donne pas
function writeLog(guildId, type, { userId = null, actorId = null, amount = 0, balanceAfter, itemId = null, itemName = null, purchaseId = null, note = null } = {}) {
  const after = balanceAfter !== undefined ? balanceAfter : userId ? stmts.balanceOf.get(guildId, userId)?.balance ?? 0 : null;
  const info = stmts.addLog.run({
    guild_id: guildId, type, user_id: userId, actor_id: actorId, amount: Math.trunc(amount), balance_after: after,
    item_id: itemId, item_name: itemName, purchase_id: purchaseId, note: note ? String(note).slice(0, 300) : null,
  });
  return Number(info.lastInsertRowid);
}

// Complète une entrée après coup (ex. : auteur d'une suppression lu dans le journal d'audit)
const setLogActor = (logId, actorId, note) => stmts.setLogActor.run(actorId, note ? String(note).slice(0, 300) : null, logId);

// Première ouverture : les achats faits avant le journal y sont recopiés
if (!db.prepare('SELECT 1 FROM economy_logs LIMIT 1').get()) {
  db.exec(`
    INSERT INTO economy_logs (guild_id, type, user_id, amount, item_id, item_name, purchase_id, created_at)
    SELECT guild_id, 'purchase', user_id, -price, item_id, item_name, id, created_at FROM shop_purchases ORDER BY id
  `);
}

// ---------- Validation (tout est revalidé, même ce qui vient de la base) ----------
const SNOWFLAKE = /^\d{17,20}$/;
const CUSTOM_EMOJI = /^<a?:\w{2,32}:\d{17,20}>$/;
const int = (v, def, min, max) => {
  const n = Number(v);
  return v !== '' && v !== null && v !== undefined && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};
const bool = (v, def) => (typeof v === 'boolean' ? v : def);
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && SNOWFLAKE.test(x)))];
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : '');

// Emoji unicode court ou emoji perso Discord (<:nom:id>) — rien qui puisse mentionner
function cleanEmoji(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  if (CUSTOM_EMOJI.test(s)) return s;
  if (s.length <= 16 && !/[<>@`\s\\*_~|#:]/.test(s)) return s;
  return null; // invalide
}

// Nom de la monnaie : pas de mentions ni de mise en forme Markdown
const cleanName = (v) => cleanText(v, 32).replace(/[<>@`*_~|\\]/g, '');

function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const D = DEFAULTS;
  const cur = c.currency || {};
  const t = c.text || {};
  const v = c.voice || {};
  const dp = c.deletePenalty || {};
  const s = c.shop || {};
  const min = int(t.min, D.text.min, 0, 10_000);
  const max = int(t.max, D.text.max, 0, 10_000);
  const emoji = cleanEmoji(cur.emoji);

  return {
    enabled: bool(c.enabled, D.enabled),
    currency: {
      name: cleanName(cur.name) || D.currency.name,
      // Champ absent = emoji par défaut ; vide = pas d'emoji
      emoji: emoji === null || cur.emoji === undefined ? D.currency.emoji : emoji,
      logoVersion: int(cur.logoVersion, 0, 0, Number.MAX_SAFE_INTEGER),
    },
    text: {
      enabled: bool(t.enabled, D.text.enabled),
      min: Math.min(min, max),
      max: Math.max(min, max),
      cooldown: int(t.cooldown, D.text.cooldown, 0, MAX_COOLDOWN),
    },
    voice: {
      enabled: bool(v.enabled, D.voice.enabled),
      amount: int(v.amount, D.voice.amount, 1, 10_000),
      every: int(v.every, D.voice.every, 1, 60),
      needCompany: bool(v.needCompany, D.voice.needCompany),
      ignoreMuted: bool(v.ignoreMuted, D.voice.ignoreMuted),
    },
    deletePenalty: {
      enabled: bool(dp.enabled, D.deletePenalty.enabled),
      amount: int(dp.amount, D.deletePenalty.amount, 1, 10_000),
    },
    noCoinRoles: { mode: c.noCoinRoles?.mode === 'only' ? 'only' : 'except', ids: ids(c.noCoinRoles?.ids) },
    noCoinChannels: { mode: c.noCoinChannels?.mode === 'only' ? 'only' : 'except', ids: ids(c.noCoinChannels?.ids) },
    shop: {
      enabled: bool(s.enabled, D.shop.enabled),
      title: cleanText(s.title, 60) || D.shop.title,
      description: typeof s.description === 'string' ? s.description.trim().slice(0, 500) : '',
      logChannelId: SNOWFLAKE.test(String(s.logChannelId)) ? String(s.logChannelId) : null,
      panel: {
        channelId: SNOWFLAKE.test(String(s.panel?.channelId)) ? String(s.panel.channelId) : null,
        messageId: SNOWFLAKE.test(String(s.panel?.messageId)) ? String(s.panel.messageId) : null,
      },
      buttons: Object.fromEntries(Object.entries(D.shop.buttons).map(([k, def]) => [
        k, BUTTON_COLORS.includes(s.buttons?.[k]) ? s.buttons[k] : def,
      ])),
    },
  };
}

const loadConfig = (guildId) => normalizeConfig(getModuleConfig(guildId, MODULE, {}));
const saveConfig = (guildId, cfg) => setModuleConfig(guildId, MODULE, normalizeConfig(cfg));

// « 1 250 Coins 🪙 »
// withEmoji: false pour le site (un emoji perso <:nom:id> ne s'y affiche pas)
function format(cfg, amount, withEmoji = true) {
  const n = Number(amount || 0).toLocaleString('fr-FR');
  return `${n} ${cfg.currency.name}${withEmoji && cfg.currency.emoji ? ` ${cfg.currency.emoji}` : ''}`;
}

// ---------- Logo de la monnaie ----------
const isGuildId = (id) => SNOWFLAKE.test(String(id));
const logoPath = (guildId) => path.join(LOGO_DIR, `${guildId}.png`);
const hasLogo = (guildId) => isGuildId(guildId) && fs.existsSync(logoPath(guildId));

// On vérifie le contenu réel du fichier, pas son extension
function looksLikeImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  const png = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const webp = buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  return png || jpg || webp;
}

// Décode, recadre en carré au centre et réencode : rien du fichier d'origine n'est conservé
async function saveLogo(guildId, buffer) {
  if (!isGuildId(guildId)) throw new Error('Serveur invalide');
  if (!looksLikeImage(buffer)) throw new Error('Format non supporté');
  const img = await loadImage(buffer);
  if (img.width < 32 || img.height < 32 || img.width > 8000 || img.height > 8000) throw new Error('Dimensions invalides');

  const canvas = createCanvas(LOGO_SIZE, LOGO_SIZE);
  const ctx = canvas.getContext('2d');
  const scale = Math.max(LOGO_SIZE / img.width, LOGO_SIZE / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  ctx.drawImage(img, (LOGO_SIZE - w) / 2, (LOGO_SIZE - h) / 2, w, h);

  fs.mkdirSync(LOGO_DIR, { recursive: true });
  fs.writeFileSync(logoPath(guildId), canvas.toBuffer('image/png'));
  const cfg = loadConfig(guildId);
  cfg.currency.logoVersion = Date.now();
  saveConfig(guildId, cfg);
}

function deleteLogo(guildId) {
  if (hasLogo(guildId)) fs.unlinkSync(logoPath(guildId));
  const cfg = loadConfig(guildId);
  cfg.currency.logoVersion = 0;
  saveConfig(guildId, cfg);
}

// ---------- Qui a le droit de gagner des coins, et où ----------
function canEarn(member, channel, cfg) {
  const roleListed = cfg.noCoinRoles.ids.some((id) => member.roles.cache.has(id));
  if (cfg.noCoinRoles.mode === 'except' ? roleListed : !roleListed) return false;

  // Un fil / post de forum suit les règles de son salon parent, un salon celles de sa catégorie
  const chain = [channel?.id, channel?.parentId, channel?.parent?.parentId].filter(Boolean);
  const listed = chain.some((id) => cfg.noCoinChannels.ids.includes(id));
  return cfg.noCoinChannels.mode === 'except' ? !listed : listed;
}

// ---------- Gains en écrivant ----------
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

async function handleMessage(message) {
  if (!message.inGuild() || message.author.bot || message.webhookId || message.system) return;
  const cfg = loadConfig(message.guildId);
  if (!cfg.enabled) return;
  // On retient l'auteur pour pouvoir le pénaliser si le message est supprimé plus tard
  if (cfg.deletePenalty.enabled) stmts.trackMessage.run(message.id, message.guildId, message.author.id);
  if (!cfg.text.enabled || cfg.text.max <= 0) return;

  const now = Math.floor(Date.now() / 1000);
  const row = stmts.get.get(message.guildId, message.author.id);
  // Anti-spam : un seul gain par délai, les messages entre deux ne rapportent rien
  if (row && now - row.last_message_at < cfg.text.cooldown) return;

  const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  if (!member || !canEarn(member, message.channel, cfg)) return;

  const gain = randInt(cfg.text.min, cfg.text.max);
  stmts.earn.run(message.guildId, member.id, gain, gain, now);
  writeLog(message.guildId, 'earn_text', { userId: member.id, amount: gain, note: message.channel?.name ? `#${message.channel.name}` : null });
}

// ---------- Perte de coins quand un message est supprimé ----------
// Fonctionne aussi pour les messages anciens que le bot n'a plus en mémoire (auteur retrouvé en base)
function handleDelete(message) {
  const guildId = message.guildId;
  if (!guildId) return null;
  const tracked = stmts.takeMessage.get(message.id, guildId);
  const cfg = loadConfig(guildId);
  if (!cfg.enabled || !cfg.deletePenalty.enabled) return null;

  let userId = tracked?.user_id;
  // Message envoyé avant l'activation de l'option mais encore en mémoire
  if (!userId && !message.partial && message.author && !message.author.bot && !message.webhookId && !message.system) {
    userId = message.author.id;
  }
  if (!userId) return null;
  const channelName = message.channel?.name ? `#${message.channel.name}` : null;
  const result = addCoins(guildId, userId, -cfg.deletePenalty.amount, { type: 'delete_penalty', note: channelName });
  return { ...result, userId, channelId: message.channelId, channelName };
}

// Suppression en masse (purge d'un modérateur) : un retrait par message
function handleBulkDelete(messages, channel) {
  if (!channel?.guildId || !handles(channel.client, channel.guildId)) return 0;
  const done = [];
  for (const m of messages.values()) {
    const r = handleDelete(m);
    if (r) done.push(r);
  }
  return done;
}

const pruneLogs = () => stmts.pruneLogs.run(Math.floor(Date.now() / 1000) - LOG_RETENTION_S).changes;
const pruneMessages = () => stmts.pruneMessages.run(Math.floor(Date.now() / 1000) - MESSAGE_RETENTION_S).changes;

// ---------- Gains en vocal : une vérification par minute ----------
// Un bot perso ne s'occupe que de son serveur ; le bot principal laisse ces serveurs-là au bot perso
function handles(client, guildId) {
  if (client.isCustom) return client.customGuildId === guildId;
  return !require('./customBots').isActive(guildId);
}

// Minutes vocales accumulées depuis le dernier gain (guildId:userId -> minutes)
const voiceProgress = new Map();
const isMuted = (vs) => vs.selfMute || vs.selfDeaf || vs.serverMute || vs.serverDeaf;
const voiceEarn = db.prepare(`
  INSERT INTO economy_members (guild_id, user_id, balance, earned) VALUES (?, ?, ?, ?)
  ON CONFLICT(guild_id, user_id) DO UPDATE SET balance = balance + excluded.balance, earned = earned + excluded.earned
`);

function voiceTick(client) {
  for (const guild of client.guilds.cache.values()) {
    if (!handles(client, guild.id) || !guild.voiceStates.cache.size) continue;
    const cfg = loadConfig(guild.id);
    if (!cfg.enabled || !cfg.voice.enabled) continue;

    for (const vs of guild.voiceStates.cache.values()) {
      const channel = vs.channel;
      const member = vs.member;
      if (!channel || !member || member.user.bot) continue;
      if (channel.id === guild.afkChannelId) continue;
      if (cfg.voice.ignoreMuted && isMuted(vs)) continue;
      if (cfg.voice.needCompany) {
        // Il faut au moins une autre vraie personne qui écoute
        const others = channel.members.filter((m) => m.id !== member.id && !m.user.bot && !m.voice.selfDeaf && !m.voice.serverDeaf);
        if (!others.size) continue;
      }
      if (!canEarn(member, channel, cfg)) continue;

      // On compte les minutes ; les coins tombent toutes les « every » minutes
      const key = `${guild.id}:${member.id}`;
      const minutes = (voiceProgress.get(key) || 0) + 1;
      if (minutes >= cfg.voice.every) {
        voiceEarn.run(guild.id, member.id, cfg.voice.amount, cfg.voice.amount);
        writeLog(guild.id, 'earn_voice', { userId: member.id, amount: cfg.voice.amount, note: `🔊 ${channel.name}` });
        voiceProgress.delete(key);
      } else {
        voiceProgress.set(key, minutes);
      }
    }
  }
}

function startVoice(client) {
  // Ménage des anciens messages : une fois au démarrage puis toutes les heures (bot principal seulement)
  if (!client.isCustom && !client.economyPrune) {
    pruneMessages();
    pruneLogs();
    client.economyPrune = setInterval(() => {
      try { pruneMessages(); pruneLogs(); } catch (err) { console.error('[economy] ménage :', err.message); }
    }, 60 * 60 * 1000);
  }
  if (client.economyTimer) clearInterval(client.economyTimer);
  client.economyTimer = setInterval(() => {
    if (!client.isReady()) {
      // Bot perso arrêté : on arrête aussi son minuteur
      clearInterval(client.economyTimer);
      client.economyTimer = null;
      return;
    }
    try {
      voiceTick(client);
    } catch (err) {
      console.error('[economy] vocal :', err);
    }
  }, VOICE_TICK_MS);
}

// ---------- Soldes ----------
function getBalance(guildId, userId) {
  const row = stmts.get.get(guildId, userId) || { balance: 0, earned: 0, spent: 0 };
  const rank = row.balance > 0 ? stmts.above.get(guildId, row.balance, row.balance, userId).n + 1 : null;
  return { balance: row.balance, earned: row.earned, spent: row.spent, rank };
}

// Ajoute (ou retire si négatif) ; le solde ne descend jamais sous 0.
// log : { type, actorId, note } — par défaut, ajout/retrait par le staff
const addCoins = db.transaction((guildId, userId, amount, log = {}) => {
  stmts.ensure.run(guildId, userId);
  const before = stmts.get.get(guildId, userId).balance;
  const after = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, before + Math.trunc(amount)));
  stmts.setBalance.run(after, guildId, userId);
  const type = log.type || (amount >= 0 ? 'admin_add' : 'admin_remove');
  const logId = writeLog(guildId, type, { userId, actorId: log.actorId, amount: after - before, balanceAfter: after, note: log.note });
  return { before, after, logId };
});

const setCoins = db.transaction((guildId, userId, amount, log = {}) => {
  stmts.ensure.run(guildId, userId);
  const before = stmts.get.get(guildId, userId).balance;
  const after = Math.max(0, Math.trunc(amount));
  stmts.setBalance.run(after, guildId, userId);
  writeLog(guildId, 'admin_set', { userId, actorId: log.actorId, amount: after - before, balanceAfter: after, note: log.note });
  return { before, after };
});

// Dépense (achat d'un œuf…) : refusée si le solde ne suffit pas, comptée dans « dépensés »
const spendCoins = db.transaction((guildId, userId, amount, log = {}) => {
  const price = Math.max(0, Math.trunc(amount));
  stmts.ensure.run(guildId, userId);
  const before = stmts.get.get(guildId, userId).balance;
  if (before < price) return { ok: false, before, missing: price - before };
  stmts.spend.run(price, price, guildId, userId);
  writeLog(guildId, log.type || 'purchase', { userId, amount: -price, itemName: log.itemName || null, note: log.note || null });
  return { ok: true, before, after: before - price };
});

const leaderboard = (guildId, limit = 10, offset = 0) =>
  stmts.top.all(guildId, limit, offset).map((r, i) => ({ ...r, rank: offset + i + 1 }));
const countRich = (guildId) => stmts.count.get(guildId).n;
const totalSupply = (guildId) => stmts.total.get(guildId).n;
const resetGuild = db.transaction((guildId, actorId = null) => {
  const supply = stmts.total.get(guildId).n;
  const n = stmts.resetAll.run(guildId).changes;
  writeLog(guildId, 'reset', { actorId, amount: -supply, balanceAfter: null, note: `${n} membre(s) remis à zéro` });
  return n;
});

// ---------- Articles de la boutique ----------
const listItems = (guildId) => stmts.items.all(guildId);
const getItem = (guildId, id) => {
  const item = /^\d{1,9}$/.test(String(id)) ? stmts.item.get(Number(id)) : null;
  return item && item.guild_id === guildId ? item : null;
};

// Valide un article envoyé par le dashboard. Renvoie { ok, item } ou { ok: false, reason }
function parseItem(raw) {
  const name = cleanText(raw.name, 60);
  if (!name) return { ok: false, reason: "Donne un nom à l'article (60 caractères max)." };
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 300) : '';
  const emoji = cleanEmoji(raw.emoji);
  if (emoji === null) return { ok: false, reason: 'Emoji invalide : un emoji simple ou un emoji du serveur (<:nom:id>).' };

  const price = Number(raw.price);
  if (!Number.isInteger(price) || price < 0 || price > MAX_PRICE) {
    return { ok: false, reason: `Prix invalide (nombre entier entre 0 et ${MAX_PRICE.toLocaleString('fr-FR')}).` };
  }
  const optional = (v, label) => {
    if (v === '' || v === undefined || v === null) return { value: null };
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000) return { error: `${label} invalide (vide = illimité).` };
    return { value: n };
  };
  const stock = optional(raw.stock, 'Stock');
  if (stock.error) return { ok: false, reason: stock.error };
  const perUser = optional(raw.perUser, 'Limite par membre');
  if (perUser.error) return { ok: false, reason: perUser.error };
  if (perUser.value === 0) return { ok: false, reason: 'La limite par membre doit être d’au moins 1 (vide = illimité).' };

  // Potion de Pet : livrée dans le sac du membre (pas de rôle)
  let petItem = null;
  if (raw.petKind) {
    const effect = petItems().parseEffect({ kind: raw.petKind, percent: raw.petPercent, turns: raw.petTurns });
    if (!effect) return { ok: false, reason: 'Type de potion invalide.' };
    petItem = JSON.stringify(effect);
  }
  const roleId = !petItem && SNOWFLAKE.test(String(raw.roleId)) ? String(raw.roleId) : null;
  return {
    ok: true,
    item: {
      name, description, emoji: emoji || null, price, role_id: roleId,
      stock: stock.value, per_user: perUser.value, enabled: raw.enabled ? 1 : 0, pet_item: petItem,
    },
  };
}

function createItem(guildId, item) {
  if (stmts.countItems.get(guildId).n >= MAX_ITEMS) return { ok: false, reason: `${MAX_ITEMS} articles maximum.` };
  const info = stmts.addItem.run({ pet_item: null, ...item, guild_id: guildId });
  return { ok: true, id: Number(info.lastInsertRowid) };
}
const updateItem = (guildId, id, item) => stmts.updateItem.run({ pet_item: null, ...item, id, guild_id: guildId }).changes > 0;
const deleteItem = (guildId, id) => stmts.deleteItem.run(id, guildId).changes > 0;

// Pourquoi un membre ne peut pas acheter cet article (null = il peut)
function whyNot(member, item, balance, cfg) {
  if (!item.enabled) return 'Article indisponible.';
  if (item.stock !== null && item.stock <= 0) return 'Rupture de stock.';
  if (item.per_user !== null && stmts.bought.get(member.guild.id, member.id, item.id).n >= item.per_user) {
    return item.per_user === 1 ? 'Déjà acheté.' : `Limite atteinte (${item.per_user} par membre).`;
  }
  if (item.pet_item) {
    if (!petItems().parseEffect(item.pet_item)) return 'Article indisponible.';
    if (!require('./pets/config').loadConfig(member.guild.id).enabled) return 'Le système de Pets est désactivé.';
  }
  if (item.role_id) {
    const role = member.guild.roles.cache.get(item.role_id);
    if (!role) return 'Le rôle de cet article n’existe plus.';
    if (member.roles.cache.has(role.id)) return 'Tu as déjà ce rôle.';
    if (checkRoleAssignable(member.guild, role)) return 'Aiby ne peut pas donner ce rôle pour le moment.';
  }
  if (balance < item.price) return `Il te manque ${format(cfg, item.price - balance, false)}.`;
  return null;
}

// Paiement atomique : on revérifie tout dans la transaction (deux clics rapides ne paient pas deux fois)
const pay = db.transaction((member, itemId, cfg) => {
  const guildId = member.guild.id;
  const item = getItem(guildId, itemId);
  if (!item) return { ok: false, reason: 'Article introuvable.' };
  stmts.ensure.run(guildId, member.id);
  const balance = stmts.get.get(guildId, member.id).balance;
  const reason = whyNot(member, item, balance, cfg);
  if (reason) return { ok: false, reason };

  stmts.spend.run(item.price, item.price, guildId, member.id);
  stmts.stockDown.run(item.id);
  // Potion : mise dans le sac tout de suite, dans la même transaction que le paiement
  if (item.pet_item && !petItems().give(guildId, member.id, item)) throw new Error('Potion invalide');
  const status = item.role_id || item.pet_item ? 'done' : 'pending';
  const info = stmts.addPurchase.run(guildId, member.id, item.id, item.name, item.price, status);
  const purchaseId = Number(info.lastInsertRowid);
  writeLog(guildId, 'purchase', {
    userId: member.id, amount: -item.price, itemId: item.id, itemName: item.name, purchaseId,
    note: item.pet_item ? 'Potion ajoutée au sac du membre' : item.role_id ? 'Rôle donné automatiquement' : 'À livrer par le staff',
  });
  return { ok: true, item, purchaseId, status };
});

// Remboursement : coins rendus, stock remis, achat marqué comme remboursé
const refund = db.transaction((guildId, purchaseId, { actorId = null, note = null } = {}) => {
  const p = stmts.purchase.get(purchaseId);
  if (!p || p.guild_id !== guildId || p.status === 'refunded') return false;
  // Potion remboursée : on la reprend si elle est encore dans le sac (déjà bue = coins rendus quand même)
  if (stmts.item.get(p.item_id)?.pet_item) petItems().take(guildId, p.user_id, p.item_id);
  stmts.ensure.run(guildId, p.user_id);
  stmts.spend.run(-p.price, -p.price, guildId, p.user_id);
  stmts.stockUp.run(p.item_id);
  stmts.setStatus.run('refunded', p.id);
  writeLog(guildId, 'refund', { userId: p.user_id, actorId, amount: p.price, itemId: p.item_id, itemName: p.item_name, purchaseId: p.id, note });
  return true;
});

function markDelivered(guildId, purchaseId, { actorId = null } = {}) {
  const p = stmts.purchase.get(purchaseId);
  if (!p || p.guild_id !== guildId || p.status !== 'pending') return false;
  stmts.setStatus.run('done', p.id);
  writeLog(guildId, 'deliver', { userId: p.user_id, actorId, amount: 0, itemId: p.item_id, itemName: p.item_name, purchaseId: p.id });
  return true;
}

// Reçu d'achat (embed « Nouvel achat »)
function purchaseEmbed(member, item, status, cfg) {
  return new EmbedBuilder()
    .setColor(status === 'pending' ? 0xf0b43c : 0x3ecf8e)
    .setTitle('🛒 Nouvel achat')
    .setDescription(
      `<@${member.id}> a acheté **${item.emoji ? `${item.emoji} ` : ''}${item.name}** pour **${format(cfg, item.price)}**.` +
        (status === 'pending'
          ? '\n⏳ À livrer à la main (puis « Marquer comme livré » dans le dashboard).'
          : item.pet_item ? '\n🎒 Potion ajoutée à son sac.' : '\n✅ Rôle donné automatiquement.')
    )
    .setTimestamp();
}

// Le salon des achats est-il le même que celui du panneau de la boutique ?
// Dans ce cas on n'y publie rien : le reçu est envoyé en privé (éphémère) à l'acheteur, pour ne pas polluer le salon.
const receiptIsPrivate = (cfg) => !!cfg.shop.logChannelId && cfg.shop.logChannelId === cfg.shop.panel?.channelId;

async function logPurchase(member, item, status, cfg) {
  if (!cfg.shop.logChannelId || receiptIsPrivate(cfg)) return;
  const channel = await member.guild.channels.fetch(cfg.shop.logChannelId).catch(() => null);
  if (!channel?.isTextBased()) return;
  const perms = channel.permissionsFor(member.guild.members.me);
  if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return;
  const embed = purchaseEmbed(member, item, status, cfg);
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch((err) => console.error('[economy] log :', err.message));
}

// Achat complet : paiement, puis livraison du rôle (remboursé automatiquement si ça échoue)
async function buy(member, itemId) {
  const cfg = loadConfig(member.guild.id);
  if (!cfg.enabled || !cfg.shop.enabled) return { ok: false, reason: 'La boutique est fermée.' };

  let result;
  try {
    result = pay(member, itemId, cfg);
  } catch (err) {
    console.error('[economy] achat :', err.message);
    return { ok: false, reason: 'Achat impossible pour le moment.' };
  }
  if (!result.ok) return result;
  const { item, purchaseId, status } = result;

  if (item.role_id) {
    try {
      await member.roles.add(item.role_id, `Achat boutique : ${item.name}`);
    } catch (err) {
      console.error('[economy] rôle :', err.message);
      refund(member.guild.id, purchaseId, { note: 'Remboursement automatique : rôle impossible à donner' });
      return { ok: false, reason: "Impossible de te donner le rôle : tu as été remboursé. Préviens un admin." };
    }
  }
  await logPurchase(member, item, status, cfg);
  return {
    ok: true, item, status, balance: getBalance(member.guild.id, member.id).balance,
    privateReceipt: receiptIsPrivate(cfg) ? purchaseEmbed(member, item, status, cfg) : null,
  };
}

// ---------- Recherche dans le journal ----------
const LOG_SORTS = {
  recent: 'l.id DESC',
  old: 'l.id ASC',
  big: 'ABS(l.amount) DESC, l.id DESC',
};
// Filtres déjà validés par l'appelant : userIds / actorIds (listes), types, from/to (secondes), etc.
function buildLogQuery(guildId, f) {
  const where = ['l.guild_id = ?'];
  const args = [guildId];
  const inList = (col, list) => {
    where.push(`${col} IN (${list.map(() => '?').join(',')})`);
    args.push(...list);
  };
  if (f.userIds) {
    if (!f.userIds.length) where.push('0');
    else inList('l.user_id', f.userIds);
  }
  if (f.actor === 'system') where.push('l.actor_id IS NULL');
  else if (f.actor === 'staff') where.push('l.actor_id IS NOT NULL AND l.actor_id IS NOT l.user_id');
  else if (f.actor === 'self') where.push('l.actor_id = l.user_id');
  if (f.actorIds) {
    if (!f.actorIds.length) where.push('0');
    else inList('l.actor_id', f.actorIds);
  }
  if (f.types?.length) inList('l.type', f.types);
  if (f.item) {
    where.push("(l.item_name LIKE ? ESCAPE '\\' OR l.note LIKE ? ESCAPE '\\')");
    const like = `%${f.item.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    args.push(like, like);
  }
  if (f.from) { where.push('l.created_at >= ?'); args.push(f.from); }
  if (f.to) { where.push('l.created_at < ?'); args.push(f.to); }
  if (f.min !== null && f.min !== undefined) { where.push('ABS(l.amount) >= ?'); args.push(f.min); }
  if (f.max !== null && f.max !== undefined) { where.push('ABS(l.amount) <= ?'); args.push(f.max); }
  if (f.status) { where.push('p.status = ?'); args.push(f.status); }
  return { sql: `FROM economy_logs l LEFT JOIN shop_purchases p ON p.id = l.purchase_id WHERE ${where.join(' AND ')}`, args };
}

function searchLogs(guildId, f, { limit = 50, offset = 0 } = {}) {
  const { sql, args } = buildLogQuery(guildId, f);
  const order = LOG_SORTS[f.sort] || LOG_SORTS.recent;
  const rows = db.prepare(`SELECT l.*, p.status AS purchase_status ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
  const stats = db.prepare(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN l.amount > 0 THEN l.amount END), 0) AS gained,
      COALESCE(SUM(CASE WHEN l.amount < 0 THEN -l.amount END), 0) AS lost,
      COUNT(DISTINCT l.user_id) AS members
    ${sql}`).get(...args);
  return { rows, stats };
}

const recentPurchases =(guildId, limit = 30) => stmts.purchases.all(guildId, limit);
const userPurchases = (guildId, userId, limit = 10) => stmts.userPurchases.all(guildId, userId, limit);
const pendingPurchases = (guildId, limit = 50) => stmts.pendingPurchases.all(guildId, limit);
const pendingCount = (guildId) => stmts.pendingCount.get(guildId).n;
const purchasedCount = (guildId, userId, itemId) => stmts.bought.get(guildId, userId, itemId).n;

module.exports = {
  BUTTON_COLORS,
  MODULE, DEFAULTS, LOG_TYPES, LOG_SORTS, MAX_ITEMS, MAX_PRICE, MAX_COOLDOWN,
  loadConfig, saveConfig, normalizeConfig, format, cleanEmoji,
  hasLogo, logoPath, saveLogo, deleteLogo,
  handleMessage, handleDelete, handleBulkDelete, startVoice, voiceTick,
  getBalance, addCoins, setCoins, spendCoins, leaderboard, countRich, totalSupply, resetGuild,
  listItems, getItem, parseItem, createItem, updateItem, deleteItem,
  whyNot, buy, purchaseEmbed, refund, searchLogs, writeLog, setLogActor, markDelivered, recentPurchases, pendingPurchases, userPurchases, pendingCount, purchasedCount,
};
