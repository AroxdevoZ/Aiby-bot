// Objets de combat des Pets (potions) : sac des membres, effets, création des potions dans la boutique.
// Les potions sont des articles de la boutique (table shop_items, colonne pet_item) :
// à l'achat, elles arrivent dans le sac du membre, puis s'utilisent en duel, contre un Dresseur ou un Boss.
const { db } = require('../../database');
const { loadConfig } = require('./config');

db.exec(`
  -- Sac : potions possédées par chaque membre (une ligne par article de la boutique)
  CREATE TABLE IF NOT EXISTS pet_inventory (
    guild_id     TEXT    NOT NULL,
    user_id      TEXT    NOT NULL,
    shop_item_id INTEGER NOT NULL,
    name         TEXT    NOT NULL,
    emoji        TEXT,
    effect       TEXT    NOT NULL,   -- JSON : { kind: 'heal' | 'atk' | 'def', percent, turns? }
    qty          INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id, shop_item_id)
  );

  -- Serveurs où les 3 potions de base ont déjà été ajoutées à la boutique (une seule fois :
  -- un admin qui en supprime une ne la voit pas revenir)
  CREATE TABLE IF NOT EXISTS pet_items_seeded (
    guild_id TEXT PRIMARY KEY
  );
`);

const q = {
  list: db.prepare('SELECT * FROM pet_inventory WHERE guild_id = ? AND user_id = ? AND qty > 0 ORDER BY shop_item_id'),
  give: db.prepare(`
    INSERT INTO pet_inventory (guild_id, user_id, shop_item_id, name, emoji, effect, qty) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id, user_id, shop_item_id) DO UPDATE SET
      qty = qty + excluded.qty, name = excluded.name, emoji = excluded.emoji, effect = excluded.effect`),
  take: db.prepare('UPDATE pet_inventory SET qty = qty - ? WHERE guild_id = ? AND user_id = ? AND shop_item_id = ? AND qty >= ?'),
  seeded: db.prepare('SELECT 1 FROM pet_items_seeded WHERE guild_id = ?'),
  markSeeded: db.prepare('INSERT OR IGNORE INTO pet_items_seeded (guild_id) VALUES (?)'),
};

// ---------- Effets ----------
const KINDS = {
  heal: { label: 'Soin', emoji: '🧪' },
  atk: { label: 'Attaque', emoji: '🗡️' },
  def: { label: 'Défense', emoji: '🛡️' },
};
const int = (v, def, min, max) => {
  const n = Number(v);
  return v !== '' && v !== null && v !== undefined && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

// Effet valide ou null (tout ce qui vient de la base ou du dashboard est revérifié)
function parseEffect(raw) {
  let e = raw;
  if (typeof raw === 'string') { try { e = JSON.parse(raw); } catch { return null; } }
  if (!e || typeof e !== 'object' || !KINDS[e.kind]) return null;
  if (e.kind === 'heal') return { kind: 'heal', percent: int(e.percent, 35, 1, 100) };
  return { kind: e.kind, percent: int(e.percent, 30, 1, 300), turns: int(e.turns, 3, 1, 20) };
}

function effectText(e) {
  const x = parseEffect(e);
  if (!x) return '';
  if (x.kind === 'heal') return `Rend ${x.percent} % des PV max`;
  return `+${x.percent} % ${x.kind === 'atk' ? 'd’ATK' : 'de DEF'} pendant ${x.turns} tour${x.turns > 1 ? 's' : ''}`;
}

// ---------- Sac ----------
// Objet du sac : { id (article de la boutique), name, emoji, effect, qty }
function list(guildId, userId) {
  return q.list.all(guildId, userId)
    .map((r) => ({ id: r.shop_item_id, name: r.name, emoji: r.emoji, effect: parseEffect(r.effect), qty: r.qty }))
    .filter((it) => it.effect);
}

// Ajout au sac (achat). item = ligne de shop_items
function give(guildId, userId, item, qty = 1) {
  const effect = parseEffect(item.pet_item);
  if (!effect) return false;
  q.give.run(guildId, userId, item.id, item.name, item.emoji || null, JSON.stringify(effect), qty);
  return true;
}

// Retrait atomique : false s'il n'en reste pas assez
const take = (guildId, userId, shopItemId, qty = 1) => q.take.run(qty, guildId, userId, Number(shopItemId), qty).changes > 0;

// ---------- Les 3 potions de base ----------
const STARTER = [
  { name: 'Potion de soin', emoji: '🧪', price: 60, description: 'Rend 35 % des PV max à ton Pet pendant un combat.', effect: { kind: 'heal', percent: 35 } },
  { name: 'Potion d’attaque', emoji: '🗡️', price: 80, description: '+30 % d’ATK pour ton Pet pendant 3 tours de combat.', effect: { kind: 'atk', percent: 30, turns: 3 } },
  { name: 'Potion de défense', emoji: '🛡️', price: 80, description: '+30 % de DEF pour ton Pet pendant 3 tours de combat.', effect: { kind: 'def', percent: 30, turns: 3 } },
];

// Ajoute les 3 potions à la boutique la première fois que les Pets sont activés sur le serveur.
// Renvoie true si des articles ont été créés (pour mettre à jour le panneau de la boutique).
function ensurePotions(guildId) {
  if (q.seeded.get(guildId) || !loadConfig(guildId).enabled) return false;
  const economy = require('../economy');
  const already = economy.listItems(guildId).some((it) => parseEffect(it.pet_item));
  let created = 0;
  if (!already) {
    for (const p of STARTER) {
      const r = economy.createItem(guildId, {
        name: p.name, description: p.description, emoji: p.emoji, price: p.price, role_id: null,
        stock: null, per_user: null, enabled: 1, pet_item: JSON.stringify(p.effect),
      });
      if (r.ok) created += 1;
    }
  }
  q.markSeeded.run(guildId);
  return created > 0;
}

// ---------- Branchement sur les duels au tour par tour ----------
require('./duel').setItemProvider({
  list: (guildId, userId) => list(guildId, userId),
  consume: (guildId, userId, itemId) => take(guildId, userId, itemId),
});

module.exports = { KINDS, STARTER, parseEffect, effectText, list, give, take, ensurePotions };
