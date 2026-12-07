// Pets des membres : création, stats, niveaux, évolution, équipe, récompenses, classements
const { db } = require('./db');
const { loadConfig, expToNext } = require('./config');
const catalog = require('./catalog');

const MAX_PETS_PER_USER = 500;

const q = {
  get: db.prepare('SELECT * FROM user_pets WHERE id = ?'),
  insert: db.prepare(`
    INSERT INTO user_pets (guild_id, user_id, species_id, stage, level, exp, atk, def, hp, bonus_atk, bonus_def, bonus_hp, team_slot, origin, egg_id)
    VALUES (@guild_id, @user_id, @species_id, @stage, @level, 0, @atk, @def, @hp, @bonus_atk, @bonus_def, @bonus_hp, @team_slot, @origin, @egg_id)`),
  ofUser: db.prepare(`
    SELECT p.*, s.name AS species_name, s.key AS species_key, s.rarity, s.type FROM user_pets p
    JOIN pet_species s ON s.id = p.species_id
    WHERE p.guild_id = ? AND p.user_id = ?
    ORDER BY (p.team_slot IS NULL), p.team_slot, p.level DESC, p.exp DESC, p.id`),
  count: db.prepare('SELECT COUNT(*) AS n FROM user_pets WHERE guild_id = ? AND user_id = ?'),
  team: db.prepare('SELECT * FROM user_pets WHERE guild_id = ? AND user_id = ? AND team_slot IS NOT NULL ORDER BY team_slot'),
  slotOwner: db.prepare('SELECT * FROM user_pets WHERE guild_id = ? AND user_id = ? AND team_slot = ?'),
  setSlot: db.prepare('UPDATE user_pets SET team_slot = ? WHERE id = ?'),
  setProgress: db.prepare('UPDATE user_pets SET level = ?, exp = ?, atk = ?, def = ?, hp = ? WHERE id = ?'),
  setStage: db.prepare('UPDATE user_pets SET stage = ?, atk = ?, def = ?, hp = ?, evolved_at = unixepoch() WHERE id = ?'),
  setStats: db.prepare('UPDATE user_pets SET atk = ?, def = ?, hp = ? WHERE id = ?'),
  rename: db.prepare('UPDATE user_pets SET nickname = ? WHERE id = ?'),
  del: db.prepare('DELETE FROM user_pets WHERE id = ? AND guild_id = ?'),
  record: db.prepare('UPDATE user_pets SET wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE id = ?'),
  ofSpecies: db.prepare('SELECT * FROM user_pets WHERE guild_id = ? AND species_id = ?'),
  ofGuild: db.prepare('SELECT * FROM user_pets WHERE guild_id = ?'),
  addReward: db.prepare(`
    INSERT INTO pet_rewards (guild_id, user_id, source, source_id, coins, exp, pet_id, note)
    VALUES (@guild_id, @user_id, @source, @source_id, @coins, @exp, @pet_id, @note)`),
  userStats: db.prepare(`
    SELECT COUNT(*) AS pets, COUNT(DISTINCT species_id) AS species, COALESCE(MAX(level), 0) AS best,
      COALESCE(SUM(wins), 0) AS wins, COALESCE(SUM(losses), 0) AS losses, COALESCE(SUM(draws), 0) AS draws
    FROM user_pets WHERE guild_id = ? AND user_id = ?`),
  eggsHatched: db.prepare(`SELECT COUNT(*) AS n FROM user_eggs WHERE guild_id = ? AND user_id = ? AND status = 'hatched'`),
  bossDamage: db.prepare(`
    SELECT COALESCE(SUM(c.damage), 0) AS dmg, COUNT(*) AS events FROM boss_contributions c
    JOIN boss_events e ON e.id = c.event_id WHERE e.guild_id = ? AND c.user_id = ?`),
  pvp: db.prepare(`
    SELECT
      SUM(CASE WHEN (user_a = @u AND winner = 'a') OR (user_b = @u AND winner = 'b') THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN (user_a = @u AND winner = 'b') OR (user_b = @u AND winner = 'a') THEN 1 ELSE 0 END) AS losses,
      SUM(CASE WHEN winner = 'draw' THEN 1 ELSE 0 END) AS draws
    FROM pet_battles WHERE guild_id = @g AND kind = 'pvp' AND (user_a = @u OR user_b = @u)`),
  coinsEarned: db.prepare('SELECT COALESCE(SUM(coins), 0) AS n FROM pet_rewards WHERE guild_id = ? AND user_id = ?'),
  speciesCount: db.prepare('SELECT COUNT(*) AS n FROM pet_species WHERE guild_id = ? AND enabled = 1'),

  topLevel: db.prepare(`
    SELECT p.*, s.name AS species_name, s.rarity FROM user_pets p JOIN pet_species s ON s.id = p.species_id
    WHERE p.guild_id = ? ORDER BY p.level DESC, p.exp DESC, p.id LIMIT ? OFFSET ?`),
  topCollection: db.prepare(`
    SELECT user_id, COUNT(DISTINCT species_id) AS species, COUNT(*) AS pets FROM user_pets
    WHERE guild_id = ? GROUP BY user_id ORDER BY species DESC, pets DESC, user_id LIMIT ? OFFSET ?`),
  topPvp: db.prepare(`
    SELECT u AS user_id, SUM(w) AS wins, SUM(l) AS losses FROM (
      SELECT user_a AS u, winner = 'a' AS w, winner = 'b' AS l FROM pet_battles WHERE guild_id = @g AND kind = 'pvp'
      UNION ALL
      SELECT user_b AS u, winner = 'b' AS w, winner = 'a' AS l FROM pet_battles WHERE guild_id = @g AND kind = 'pvp'
    ) GROUP BY u HAVING SUM(w) > 0 ORDER BY wins DESC, losses ASC, u LIMIT @limit OFFSET @offset`),
  topBoss: db.prepare(`
    SELECT c.user_id, SUM(c.damage) AS damage, COUNT(*) AS events FROM boss_contributions c
    JOIN boss_events e ON e.id = c.event_id WHERE e.guild_id = ?
    GROUP BY c.user_id HAVING SUM(c.damage) > 0 ORDER BY damage DESC, c.user_id LIMIT ? OFFSET ?`),
  totals: db.prepare(`SELECT COUNT(*) AS pets, COUNT(DISTINCT user_id) AS owners FROM user_pets WHERE guild_id = ?`),
};

const rand = (max) => (max > 0 ? Math.floor(Math.random() * (max + 1)) : 0);

// Stats d'un Pet : forme actuelle + croissance par niveau + bonus individuel
function computeStats(cfg, sp, pet) {
  const f = sp?.forms?.[pet.stage] || sp?.forms?.[1] || { atk: 1, def: 0, hp: 10 };
  const lv = Math.max(0, pet.level - 1);
  const g = cfg.levels.growth;
  return {
    atk: Math.max(1, f.atk + g.atk * lv + (pet.bonus_atk || 0)),
    def: Math.max(0, f.def + g.def * lv + (pet.bonus_def || 0)),
    hp: Math.max(1, f.hp + g.hp * lv + (pet.bonus_hp || 0)),
  };
}

const getPet = (guildId, id) => {
  const p = /^\d{1,12}$/.test(String(id)) ? q.get.get(Number(id)) : null;
  return p && p.guild_id === guildId ? p : null;
};
const listPets = (guildId, userId) => q.ofUser.all(guildId, userId);
const countPets = (guildId, userId) => q.count.get(guildId, userId).n;
const getTeam = (guildId, userId) => q.team.all(guildId, userId);
const activePet = (guildId, userId) => q.slotOwner.get(guildId, userId, 1) || null;

// Nouveau Pet (éclosion ou don du staff). Le premier Pet devient automatiquement le Pet actif.
const createPet = db.transaction((guildId, userId, sp, { origin = 'egg', eggId = null, level = 1, stage = 1 } = {}) => {
  if (countPets(guildId, userId) >= MAX_PETS_PER_USER) return null;
  const cfg = loadConfig(guildId);
  const pet = {
    guild_id: guildId, user_id: userId, species_id: sp.id,
    stage: catalog.hasForm(sp, stage) ? stage : 1,
    level: Math.min(cfg.levels.maxLevel, Math.max(1, level)),
    bonus_atk: rand(cfg.bonus.atk), bonus_def: rand(cfg.bonus.def), bonus_hp: rand(cfg.bonus.hp),
    team_slot: activePet(guildId, userId) ? null : 1,
    origin, egg_id: eggId,
  };
  Object.assign(pet, computeStats(cfg, sp, pet));
  const id = Number(q.insert.run(pet).lastInsertRowid);
  return q.get.get(id);
});

// ---------- Niveaux ----------
// Ajoute de l'EXP ; plusieurs niveaux d'un coup si besoin. Renvoie ce qui a changé.
const addExp = db.transaction((guildId, petId, amount, cfg = loadConfig(guildId)) => {
  const pet = getPet(guildId, petId);
  if (!pet || amount <= 0) return pet ? { pet, gained: 0, levelsUp: 0, before: pet.level } : null;
  const sp = catalog.getSpecies(guildId, pet.species_id);
  let { level, exp } = pet;
  const before = level;
  exp += Math.trunc(amount);
  while (level < cfg.levels.maxLevel && exp >= expToNext(cfg, level)) {
    exp -= expToNext(cfg, level);
    level += 1;
  }
  if (level >= cfg.levels.maxLevel) { level = cfg.levels.maxLevel; exp = 0; }
  const stats = computeStats(cfg, sp, { ...pet, level });
  q.setProgress.run(level, exp, stats.atk, stats.def, stats.hp, pet.id);
  const updated = q.get.get(pet.id);
  return { pet: updated, gained: amount, before, levelsUp: level - before, evolution: evolutionStatus(cfg, sp, updated) };
});

// Le Pet peut-il évoluer maintenant ? { possible, ready, nextStage, level, name }
function evolutionStatus(cfg, sp, pet) {
  const next = pet.stage + 1;
  if (!sp || next > 3 || !catalog.hasForm(sp, next)) return { possible: false, ready: false };
  const level = catalog.evoLevel(sp, next, cfg);
  return { possible: true, ready: pet.level >= level, nextStage: next, level, name: catalog.formName(sp, next) };
}

// Évolution choisie par le membre : niveau, EXP et identité conservés ; forme, image et stats de forme changent
const evolve = db.transaction((guildId, userId, petId) => {
  const cfg = loadConfig(guildId);
  const pet = getPet(guildId, petId);
  if (!pet || pet.user_id !== userId) return { ok: false, reason: 'Ce Pet ne t’appartient pas.' };
  const sp = catalog.getSpecies(guildId, pet.species_id);
  const st = evolutionStatus(cfg, sp, pet);
  if (!st.possible) return { ok: false, reason: 'Ce Pet a déjà atteint sa forme finale.' };
  if (!st.ready) return { ok: false, reason: `Il doit atteindre le niveau **${st.level}** pour évoluer (niveau actuel : ${pet.level}).` };
  const stats = computeStats(cfg, sp, { ...pet, stage: st.nextStage });
  q.setStage.run(st.nextStage, stats.atk, stats.def, stats.hp, pet.id);
  return { ok: true, before: pet, pet: q.get.get(pet.id), species: sp, fromName: catalog.formName(sp, pet.stage), toName: st.name };
});

// Après une modification d'espèce ou des réglages : les stats enregistrées sont recalculées
const recalc = db.transaction((guildId, speciesId = null) => {
  const cfg = loadConfig(guildId);
  const rows = speciesId ? q.ofSpecies.all(guildId, speciesId) : q.ofGuild.all(guildId);
  const cache = new Map();
  for (const p of rows) {
    if (!cache.has(p.species_id)) cache.set(p.species_id, catalog.getSpecies(guildId, p.species_id));
    const sp = cache.get(p.species_id);
    const level = Math.min(p.level, cfg.levels.maxLevel);
    const stage = catalog.hasForm(sp, p.stage) ? p.stage : 1;
    const s = computeStats(cfg, sp, { ...p, level, stage });
    if (level !== p.level) q.setProgress.run(level, 0, s.atk, s.def, s.hp, p.id);
    else q.setStats.run(s.atk, s.def, s.hp, p.id);
    if (stage !== p.stage) q.setStage.run(stage, s.atk, s.def, s.hp, p.id);
  }
  return rows.length;
});

// ---------- Équipe ----------
// Place un Pet dans l'équipe (1 = Pet actif). S'il y était déjà ailleurs, les deux places s'échangent.
const setTeamSlot = db.transaction((guildId, userId, petId, slot) => {
  const cfg = loadConfig(guildId);
  const pet = getPet(guildId, petId);
  if (!pet || pet.user_id !== userId) return { ok: false, reason: 'Ce Pet ne t’appartient pas.' };
  if (!Number.isInteger(slot) || slot < 1 || slot > cfg.teamSize) return { ok: false, reason: `Place invalide (1 à ${cfg.teamSize}).` };
  const other = q.slotOwner.get(guildId, userId, slot);
  if (other && other.id !== pet.id) q.setSlot.run(pet.team_slot, other.id);
  q.setSlot.run(slot, pet.id);
  return { ok: true, swapped: other && other.id !== pet.id ? other : null };
});

// Remplace les places 2..n de l'équipe par la liste donnée (le Pet actif ne bouge pas)
const setTeam = db.transaction((guildId, userId, petIds) => {
  const cfg = loadConfig(guildId);
  const mine = new Map(listPets(guildId, userId).map((p) => [p.id, p]));
  const ids = [...new Set(petIds.map(Number))].filter((id) => mine.has(id) && mine.get(id).team_slot !== 1).slice(0, cfg.teamSize - 1);
  for (const p of mine.values()) if (p.team_slot && p.team_slot > 1) q.setSlot.run(null, p.id);
  ids.forEach((id, i) => q.setSlot.run(i + 2, id));
  return ids.length;
});

const leaveTeam = (guildId, userId, petId) => {
  const pet = getPet(guildId, petId);
  if (!pet || pet.user_id !== userId || !pet.team_slot || pet.team_slot === 1) return false;
  q.setSlot.run(null, pet.id);
  return true;
};

const rename = (guildId, userId, petId, nickname) => {
  const pet = getPet(guildId, petId);
  if (!pet || pet.user_id !== userId) return false;
  const clean = typeof nickname === 'string' ? nickname.replace(/[\r\n\t<>@`*_~|\\]/g, '').trim().slice(0, 32) : '';
  q.rename.run(clean || null, pet.id);
  return true;
};

const deletePet = (guildId, petId) => q.del.run(Number(petId), guildId).changes > 0;

// Le membre relâche un de ses Pets : il est supprimé pour de bon.
// Si c'était le Pet actif, son meilleur Pet restant (niveau le plus haut) prend la place.
const releasePet = db.transaction((guildId, userId, petId) => {
  const pet = getPet(guildId, petId);
  if (!pet || pet.user_id !== userId) return { ok: false, reason: 'Ce Pet ne t’appartient pas.' };
  q.del.run(pet.id, guildId);
  let newActive = null;
  if (pet.team_slot === 1) {
    const rest = listPets(guildId, userId).sort((a, b) => b.level - a.level || b.exp - a.exp);
    if (rest.length) {
      newActive = rest[0];
      // Il quitte sa place d'équipe éventuelle pour devenir le Pet actif
      q.setSlot.run(1, newActive.id);
    }
  }
  return { ok: true, pet, newActive };
});
const recordResult = (petId, result) => q.record.run(result === 'win' ? 1 : 0, result === 'lose' ? 1 : 0, result === 'draw' ? 1 : 0, petId);

// ---------- Récompenses (coins + EXP) ----------
// L'EXP est donnée à chaque Pet listé ; les coins passent par le module Coins (journal compris).
function giveReward(guildId, userId, { source, sourceId = null, coins = 0, exp = 0, petIds = [], note = null }) {
  const economy = require('../economy');
  const out = { coins: 0, exp, pets: [] };
  if (coins > 0) {
    const eco = economy.loadConfig(guildId);
    if (eco.enabled) {
      economy.addCoins(guildId, userId, coins, { type: 'pet_reward', note: note || `Pets : ${source}` });
      out.coins = coins;
    }
  }
  const cfg = loadConfig(guildId);
  for (const id of petIds) {
    const r = exp > 0 ? addExp(guildId, id, exp, cfg) : null;
    if (r) out.pets.push(r);
  }
  q.addReward.run({
    guild_id: guildId, user_id: userId, source, source_id: sourceId, coins: out.coins, exp,
    pet_id: petIds[0] ?? null, note: note ? String(note).slice(0, 200) : null,
  });
  return out;
}

// ---------- Statistiques et classements ----------
function userStats(guildId, userId) {
  const s = q.userStats.get(guildId, userId);
  const pvp = q.pvp.get({ g: guildId, u: userId });
  const boss = q.bossDamage.get(guildId, userId);
  return {
    ...s,
    totalSpecies: q.speciesCount.get(guildId).n,
    hatched: q.eggsHatched.get(guildId, userId).n,
    pvp: { wins: pvp.wins || 0, losses: pvp.losses || 0, draws: pvp.draws || 0 },
    bossDamage: boss.dmg, bossEvents: boss.events,
    coins: q.coinsEarned.get(guildId, userId).n,
  };
}

function leaderboard(guildId, kind, limit = 10, offset = 0) {
  switch (kind) {
    case 'collection': return q.topCollection.all(guildId, limit, offset);
    case 'pvp': return q.topPvp.all({ g: guildId, limit, offset });
    case 'boss': return q.topBoss.all(guildId, limit, offset);
    default: return q.topLevel.all(guildId, limit, offset);
  }
}
const totals = (guildId) => q.totals.get(guildId);

// Nom affiché : surnom, sinon nom de la forme
function displayName(sp, pet) {
  const form = catalog.formName(sp, pet.stage);
  return pet.nickname ? `${pet.nickname} (${form})` : form;
}

module.exports = {
  MAX_PETS_PER_USER,
  computeStats, getPet, listPets, countPets, getTeam, activePet, createPet,
  addExp, evolutionStatus, evolve, recalc, setTeamSlot, setTeam, leaveTeam, rename, deletePet, releasePet, recordResult,
  giveReward, userStats, leaderboard, totals, displayName,
};
