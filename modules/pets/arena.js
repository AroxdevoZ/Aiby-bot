// Combats : duels entre membres (PvP), Dresseurs et Boss communautaires. Logique et base de données uniquement.
const { db } = require('./db');
const { loadConfig, int } = require('./config');
const catalog = require('./catalog');
const pets = require('./pets');
const battle = require('./battle');

const MAX_TRAINERS = 50;
const MAX_BOSSES = 50;
const MAX_TEAM = 6;
const now = () => Math.floor(Date.now() / 1000);
const json = (s, def) => { try { return JSON.parse(s); } catch { return def; } };

const q = {
  addBattle: db.prepare(`
    INSERT INTO pet_battles (guild_id, kind, user_a, user_b, pet_a, pet_b, trainer_id, event_id, winner, rounds, damage, rewarded, summary)
    VALUES (@guild_id, @kind, @user_a, @user_b, @pet_a, @pet_b, @trainer_id, @event_id, @winner, @rounds, @damage, @rewarded, @summary)`),
  lastPvp: db.prepare(`SELECT MAX(created_at) AS t FROM pet_battles WHERE guild_id = ? AND kind = 'pvp' AND (user_a = ? OR user_b = ?)`),
  pairCount: db.prepare(`
    SELECT COUNT(*) AS n FROM pet_battles WHERE guild_id = ? AND kind = 'pvp' AND rewarded = 1 AND created_at >= ?
      AND ((user_a = ? AND user_b = ?) OR (user_a = ? AND user_b = ?))`),
  dailyCount: db.prepare(`
    SELECT COUNT(*) AS n FROM pet_battles WHERE guild_id = ? AND kind = 'pvp' AND rewarded = 1 AND created_at >= ? AND (user_a = ? OR user_b = ?)`),
  recentBattles: db.prepare('SELECT * FROM pet_battles WHERE guild_id = ? ORDER BY id DESC LIMIT ?'),
  userBattles: db.prepare('SELECT * FROM pet_battles WHERE guild_id = ? AND (user_a = ? OR user_b = ?) ORDER BY id DESC LIMIT ?'),

  trainers: db.prepare(`SELECT * FROM pet_trainers WHERE guild_id = ? ORDER BY (status = 'active') DESC, id DESC`),
  trainer: db.prepare('SELECT * FROM pet_trainers WHERE id = ?'),
  countTrainers: db.prepare('SELECT COUNT(*) AS n FROM pet_trainers WHERE guild_id = ?'),
  addTrainer: db.prepare(`
    INSERT INTO pet_trainers (guild_id, name, description, image, difficulty, team, duration, attempts, rewards, mode)
    VALUES (@guild_id, @name, @description, @image, @difficulty, @team, @duration, @attempts, @rewards, @mode)`),
  updTrainer: db.prepare(`
    UPDATE pet_trainers SET name = @name, description = @description, difficulty = @difficulty, team = @team,
      duration = @duration, attempts = @attempts, rewards = @rewards, mode = @mode WHERE id = @id AND guild_id = @guild_id`),
  setTrainerImage: db.prepare('UPDATE pet_trainers SET image = ? WHERE id = ?'),
  launchTrainer: db.prepare(`UPDATE pet_trainers SET status = 'active', starts_at = ?, ends_at = ?, channel_id = ?, message_id = NULL WHERE id = ?`),
  trainerMessage: db.prepare('UPDATE pet_trainers SET message_id = ? WHERE id = ?'),
  endTrainer: db.prepare(`UPDATE pet_trainers SET status = 'ended', ends_at = MIN(COALESCE(ends_at, unixepoch()), unixepoch()) WHERE id = ? AND status = 'active'`),
  delTrainer: db.prepare('DELETE FROM pet_trainers WHERE id = ? AND guild_id = ?'),
  trainerTries: db.prepare(`SELECT COUNT(*) AS n, SUM(winner = 'a') AS wins FROM pet_battles WHERE trainer_id = ? AND user_a = ? AND created_at >= ?`),
  trainerStats: db.prepare(`SELECT COUNT(*) AS tries, COUNT(DISTINCT user_a) AS players, COALESCE(SUM(winner = 'a'), 0) AS wins FROM pet_battles WHERE trainer_id = ? AND created_at >= ?`),
  trainerWinners: db.prepare(`SELECT DISTINCT user_a FROM pet_battles WHERE trainer_id = ? AND winner = 'a' AND created_at >= ? LIMIT 50`),
  expiredTrainers: db.prepare(`SELECT * FROM pet_trainers WHERE status = 'active' AND ends_at <= ?`),

  bosses: db.prepare('SELECT * FROM pet_bosses WHERE guild_id = ? ORDER BY id DESC'),
  boss: db.prepare('SELECT * FROM pet_bosses WHERE id = ?'),
  countBosses: db.prepare('SELECT COUNT(*) AS n FROM pet_bosses WHERE guild_id = ?'),
  addBoss: db.prepare(`
    INSERT INTO pet_bosses (guild_id, name, description, image, type, hp, atk, def, difficulty, duration, attempts, rounds, rewards)
    VALUES (@guild_id, @name, @description, @image, @type, @hp, @atk, @def, @difficulty, @duration, @attempts, @rounds, @rewards)`),
  updBoss: db.prepare(`
    UPDATE pet_bosses SET name = @name, description = @description, type = @type, hp = @hp, atk = @atk, def = @def,
      difficulty = @difficulty, duration = @duration, attempts = @attempts, rounds = @rounds, rewards = @rewards
    WHERE id = @id AND guild_id = @guild_id`),
  setBossImage: db.prepare('UPDATE pet_bosses SET image = ? WHERE id = ?'),
  delBoss: db.prepare('DELETE FROM pet_bosses WHERE id = ? AND guild_id = ?'),

  activeEvent: db.prepare(`SELECT * FROM boss_events WHERE guild_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1`),
  event: db.prepare('SELECT * FROM boss_events WHERE id = ?'),
  events: db.prepare('SELECT * FROM boss_events WHERE guild_id = ? ORDER BY id DESC LIMIT ?'),
  addEvent: db.prepare(`
    INSERT INTO boss_events (guild_id, boss_id, name, image, type, hp_max, hp, atk, def, attempts, rounds, rewards, ends_at, channel_id)
    VALUES (@guild_id, @boss_id, @name, @image, @type, @hp_max, @hp, @atk, @def, @attempts, @rounds, @rewards, @ends_at, @channel_id)`),
  eventMessage: db.prepare('UPDATE boss_events SET message_id = ? WHERE id = ?'),
  hitBoss: db.prepare(`UPDATE boss_events SET hp = MAX(0, hp - ?) WHERE id = ? AND status = 'active' RETURNING hp`),
  finishEvent: db.prepare(`UPDATE boss_events SET status = ?, ended_at = unixepoch(), killer_id = COALESCE(?, killer_id) WHERE id = ? AND status = 'active'`),
  expiredEvents: db.prepare(`SELECT * FROM boss_events WHERE status = 'active' AND ends_at <= ?`),
  contribution: db.prepare('SELECT * FROM boss_contributions WHERE event_id = ? AND user_id = ?'),
  contribute: db.prepare(`
    INSERT INTO boss_contributions (event_id, user_id, damage, attempts, last_at) VALUES (?, ?, ?, 1, unixepoch())
    ON CONFLICT(event_id, user_id) DO UPDATE SET damage = damage + excluded.damage, attempts = attempts + 1, last_at = unixepoch()`),
  contributions: db.prepare('SELECT * FROM boss_contributions WHERE event_id = ? ORDER BY damage DESC, last_at ASC'),
  delEvent: db.prepare('DELETE FROM boss_events WHERE id = ? AND guild_id = ?'),
  delContribs: db.prepare('DELETE FROM boss_contributions WHERE event_id = ?'),
};

// ---------- Équipes ----------
// Pets d'un membre prêts à combattre (Pet actif d'abord) ; withSpecies pour les noms et les types
function playerTeam(guildId, userId, { leaderOnly = false } = {}) {
  const team = pets.getTeam(guildId, userId);
  const list = leaderOnly ? team.filter((p) => p.team_slot === 1) : team;
  return list.map((p) => {
    const sp = catalog.getSpecies(guildId, p.species_id);
    return {
      name: pets.displayName(sp, p).slice(0, 60), atk: p.atk, def: p.def, hp: p.hp, maxHp: p.hp,
      type: sp?.type, level: p.level, petId: p.id, image: sp?.forms?.[p.stage]?.image || null,
    };
  });
}

const summary = (result) => JSON.stringify({ log: result.log.slice(-12), dealt: result.dealt, timeout: result.timeout });

// ---------- Duels (PvP) ----------
// Raison pour laquelle le duel est impossible (null = possible)
function duelProblem(guildId, aId, bId) {
  const cfg = loadConfig(guildId);
  if (!cfg.enabled) return 'Le système de Pets est désactivé.';
  if (aId === bId) return 'Tu ne peux pas te défier toi-même.';
  if (!pets.activePet(guildId, aId)) return 'Tu n’as pas de Pet actif. Choisis-en un avec `/pet equipe`.';
  if (!pets.activePet(guildId, bId)) return 'Ce membre n’a pas encore de Pet actif.';
  const t = now();
  for (const [id, who] of [[aId, 'Tu dois'], [bId, 'Ce membre doit']]) {
    const last = q.lastPvp.get(guildId, id, id).t || 0;
    if (t - last < cfg.pvp.cooldown) return `${who} attendre encore ${cfg.pvp.cooldown - (t - last)} s avant un nouveau duel.`;
  }
  return null;
}

// Le duel rapporte-t-il quelque chose ? (anti-farm : mêmes adversaires, nombre par jour)
function duelRewarded(guildId, aId, bId, cfg = loadConfig(guildId)) {
  const t = now();
  const pair = q.pairCount.get(guildId, t - cfg.pvp.pairWindowHours * 3600, aId, bId, bId, aId).n;
  if (cfg.pvp.pairLimit > 0 && pair >= cfg.pvp.pairLimit) return { ok: false, reason: `déjà ${pair} duel(s) récompensé(s) entre vous sur ${cfg.pvp.pairWindowHours} h` };
  for (const id of [aId, bId]) {
    const n = q.dailyCount.get(guildId, t - 86400, id, id).n;
    if (cfg.pvp.dailyLimit > 0 && n >= cfg.pvp.dailyLimit) return { ok: false, reason: `<@${id}> a atteint ${cfg.pvp.dailyLimit} duels récompensés sur 24 h` };
  }
  return { ok: true };
}

// Enregistre un duel terminé et donne les récompenses (commun aux duels auto et au tour par tour).
// forfeit = 'a' | 'b' : ce joueur a abandonné ; il ne gagne rien, et rien du tout n'est donné avant le 2e tour.
function recordDuel(guildId, { aId, bId, petA, petB, winner, rounds, dealtA, log = [], forfeit = null }) {
  const cfg = loadConfig(guildId);
  let rewarded = duelRewarded(guildId, aId, bId, cfg);
  if (rewarded.ok && forfeit && rounds < 2) rewarded = { ok: false, reason: 'abandon dès le premier tour' };
  const outcome = { a: winner === 'a' ? 'win' : winner === 'b' ? 'lose' : 'draw' };
  outcome.b = outcome.a === 'win' ? 'lose' : outcome.a === 'lose' ? 'win' : 'draw';
  const battleId = Number(q.addBattle.run({
    guild_id: guildId, kind: 'pvp', user_a: aId, user_b: bId, pet_a: petA, pet_b: petB, trainer_id: null, event_id: null,
    winner, rounds, damage: dealtA, rewarded: rewarded.ok ? 1 : 0,
    summary: JSON.stringify({ log: log.slice(-12), forfeit }),
  }).lastInsertRowid);
  pets.recordResult(petA, outcome.a);
  pets.recordResult(petB, outcome.b);

  const rewards = {};
  for (const [side, userId, petId] of [['a', aId, petA], ['b', bId, petB]]) {
    rewards[side] = rewarded.ok && forfeit !== side
      ? pets.giveReward(guildId, userId, { source: 'pvp', sourceId: battleId, coins: cfg.pvp.coins[outcome[side]], exp: cfg.pvp.exp[outcome[side]], petIds: [petId], note: 'Duel PvP' })
      : null;
  }
  return { battleId, outcome, rewarded, rewards };
}

// Duel automatique (mode « auto » des réglages)
function runDuel(guildId, aId, bId) {
  const problem = duelProblem(guildId, aId, bId);
  if (problem) return { ok: false, reason: problem };
  const cfg = loadConfig(guildId);
  const teamA = playerTeam(guildId, aId, { leaderOnly: true });
  const teamB = playerTeam(guildId, bId, { leaderOnly: true });
  const result = battle.fightTeams(teamA, teamB, { battle: cfg.battle });
  const rec = recordDuel(guildId, {
    aId, bId, petA: teamA[0].petId, petB: teamB[0].petId, winner: result.winner, rounds: result.rounds, dealtA: result.dealt.a, log: result.log,
  });
  return { ok: true, result, teamA, teamB, ...rec };
}

// ---------- Dresseurs ----------
const trainerOf = (row) => (row ? { ...row, team: json(row.team, []), rewards: json(row.rewards, {}) } : null);
const listTrainers = (guildId) => q.trainers.all(guildId).map(trainerOf);
function getTrainer(guildId, id) {
  const t = /^\d{1,9}$/.test(String(id)) ? q.trainer.get(Number(id)) : null;
  return t && t.guild_id === guildId ? trainerOf(t) : null;
}

const rewardPair = (r = {}) => ({ coins: int(r.coins, 0, 0, 100_000_000), exp: int(r.exp, 0, 0, 1_000_000) });
const cleanName = (v, max = 40) => (typeof v === 'string' ? v.replace(/[\r\n\t<>@`*_~|\\]/g, ' ').trim().slice(0, max) : '');
const cleanDesc = (v, max = 500) => (typeof v === 'string' ? v.replace(/\r/g, '').trim().slice(0, max) : '');

// Un membre de l'équipe : stats saisies, ou calculées depuis une espèce si elles sont vides
function teamMember(guildId, raw, cfg) {
  const sp = raw.speciesId ? catalog.getSpecies(guildId, raw.speciesId) : null;
  const level = int(raw.level, 1, 1, 1000);
  const stage = sp && catalog.hasForm(sp, int(raw.stage, 1, 1, 3)) ? int(raw.stage, 1, 1, 3) : 1;
  const auto = sp ? pets.computeStats(cfg, sp, { stage, level, bonus_atk: 0, bonus_def: 0, bonus_hp: 0 }) : { atk: 10, def: 5, hp: 50 };
  const blank = (v) => v === '' || v === null || v === undefined;
  const name = cleanName(raw.name) || (sp ? catalog.formName(sp, stage) : '');
  if (!name) return null;
  return {
    name, speciesId: sp?.id ?? null, stage, level,
    atk: blank(raw.atk) ? auto.atk : int(raw.atk, auto.atk, 1, 1_000_000),
    def: blank(raw.def) ? auto.def : int(raw.def, auto.def, 0, 1_000_000),
    hp: blank(raw.hp) ? auto.hp : int(raw.hp, auto.hp, 1, 100_000_000),
    type: cleanName(raw.type, 24).toLowerCase() || sp?.type || null,
  };
}

function parseTrainer(guildId, raw) {
  const cfg = loadConfig(guildId);
  const name = cleanName(raw.name);
  if (!name) return { ok: false, reason: 'Donne un nom au Dresseur.' };
  const team = (Array.isArray(raw.team) ? raw.team : []).map((m) => teamMember(guildId, m || {}, cfg)).filter(Boolean).slice(0, MAX_TEAM);
  if (!team.length) return { ok: false, reason: 'L’équipe du Dresseur doit avoir au moins un Pet (un nom ou une espèce).' };
  return {
    ok: true,
    trainer: {
      name, description: cleanDesc(raw.description),
      difficulty: int(raw.difficulty, 1, 1, 5),
      mode: raw.mode === 'turn' ? 'turn' : 'auto',
      team: JSON.stringify(team),
      duration: int(raw.duration, cfg.trainers.duration, 5, 60 * 24 * 30),
      attempts: int(raw.attempts, cfg.trainers.attempts, 1, 100),
      rewards: JSON.stringify({ win: rewardPair(raw.rewards?.win), lose: rewardPair(raw.rewards?.lose) }),
    },
  };
}

function createTrainer(guildId, t) {
  if (q.countTrainers.get(guildId).n >= MAX_TRAINERS) return { ok: false, reason: `${MAX_TRAINERS} Dresseurs maximum.` };
  return { ok: true, id: Number(q.addTrainer.run({ ...t, image: null, guild_id: guildId }).lastInsertRowid) };
}
const updateTrainer = (guildId, id, t) => q.updTrainer.run({ ...t, id, guild_id: guildId }).changes > 0;
function setTrainerImage(guildId, id, file) {
  const t = getTrainer(guildId, id);
  if (!t) return false;
  q.setTrainerImage.run(file || null, t.id);
  if (t.image && t.image !== file) require('./images').deleteImage(guildId, t.image);
  return true;
}
function deleteTrainer(guildId, id) {
  const t = getTrainer(guildId, id);
  if (!t) return null;
  q.delTrainer.run(t.id, guildId);
  require('./images').deleteImage(guildId, t.image);
  return t;
}

// Lancement (durée en minutes, facultative)
function launchTrainer(guildId, id, channelId, duration = null) {
  const t = getTrainer(guildId, id);
  if (!t) return { ok: false, reason: 'Dresseur introuvable.' };
  const start = now();
  const minutes = duration ? int(duration, t.duration, 5, 60 * 24 * 30) : t.duration;
  q.launchTrainer.run(start, start + minutes * 60, channelId, t.id);
  return { ok: true, trainer: getTrainer(guildId, t.id) };
}
const setTrainerMessage = (id, messageId) => q.trainerMessage.run(messageId, id);
const endTrainer = (guildId, id) => {
  const t = getTrainer(guildId, id);
  if (!t || t.status !== 'active') return null;
  q.endTrainer.run(t.id);
  return getTrainer(guildId, t.id);
};
const trainerStats = (t) => ({ ...q.trainerStats.get(t.id, t.starts_at || 0), winners: q.trainerWinners.all(t.id, t.starts_at || 0).map((r) => r.user_a) });
const trainerTries = (t, userId) => {
  const r = q.trainerTries.get(t.id, userId, t.starts_at || 0);
  return { used: r.n, won: (r.wins || 0) > 0, left: Math.max(0, t.attempts - r.n) };
};
const expiredTrainers = () => q.expiredTrainers.all(now()).map(trainerOf);

// Le membre peut-il affronter ce Dresseur maintenant ? Renvoie { ok, trainer, team, foes } ou { ok: false, reason }
function trainerCheck(guildId, userId, trainerId) {
  const cfg = loadConfig(guildId);
  if (!cfg.enabled) return { ok: false, reason: 'Le système de Pets est désactivé.' };
  const t = getTrainer(guildId, trainerId);
  if (!t || t.status !== 'active' || t.ends_at <= now()) return { ok: false, reason: 'Ce Dresseur n’est plus disponible.' };
  const tries = trainerTries(t, userId);
  if (tries.won) return { ok: false, reason: `Tu as déjà battu **${t.name}** ! Laisse la place aux autres 😉` };
  if (tries.left <= 0) return { ok: false, reason: `Tu as utilisé tes ${t.attempts} tentative(s) contre **${t.name}**.` };
  const team = playerTeam(guildId, userId);
  if (!team.length) return { ok: false, reason: 'Tu n’as pas de Pet actif. Choisis-en un avec `/pet equipe`.' };
  const foes = t.team.map((m) => ({ ...m, maxHp: m.hp, image: m.speciesId ? catalog.getSpecies(guildId, m.speciesId)?.forms?.[m.stage]?.image : null }));
  return { ok: true, trainer: t, team, foes };
}

// Enregistre un combat contre un Dresseur (auto ou tour par tour) et donne les récompenses.
// Un abandon compte comme une tentative perdue, sans récompense.
function recordTrainerFight(guildId, userId, t, { petIds, winner, rounds, dealtA, log = [], forfeit = false }) {
  const won = winner === 'a';
  const battleId = Number(q.addBattle.run({
    guild_id: guildId, kind: 'trainer', user_a: userId, user_b: null, pet_a: petIds[0], pet_b: null, trainer_id: t.id, event_id: null,
    winner, rounds, damage: dealtA, rewarded: forfeit ? 0 : 1, summary: JSON.stringify({ log: log.slice(-12), forfeit }),
  }).lastInsertRowid);
  for (const id of petIds) pets.recordResult(id, won ? 'win' : winner === 'draw' ? 'draw' : 'lose');
  const r = won ? t.rewards.win : t.rewards.lose;
  const reward = forfeit ? null : pets.giveReward(guildId, userId, {
    source: 'trainer', sourceId: t.id, coins: r?.coins || 0, exp: r?.exp || 0, petIds, note: `Dresseur ${t.name}`,
  });
  return { battleId, won, reward, tries: trainerTries(t, userId) };
}

// Combat automatique contre un Dresseur
// ---------- Potions emportées dans un combat automatique ----------
// itemIds : articles choisis par le membre (une potion de chacun). Chargé à la demande (boucle de require).
function bagFor(guildId, userId, itemIds = []) {
  if (!itemIds.length) return [];
  const want = new Set(itemIds.map(String));
  return require('./items').list(guildId, userId)
    .filter((it) => want.has(String(it.id)) && it.qty > 0)
    .map(({ id, name, emoji, effect }) => ({ id, name, emoji, effect }));
}
// Retire du sac les potions réellement bues pendant le combat
function consumeUsed(guildId, userId, result) {
  const items = require('./items');
  for (const id of result.used?.a || []) items.take(guildId, userId, id);
}

function fightTrainer(guildId, userId, trainerId, itemIds = []) {
  const c = trainerCheck(guildId, userId, trainerId);
  if (!c.ok) return c;
  const bag = bagFor(guildId, userId, itemIds);
  const result = battle.fightTeams(c.team, c.foes, { battle: loadConfig(guildId).battle, bags: { a: bag } });
  consumeUsed(guildId, userId, result);
  const rec = recordTrainerFight(guildId, userId, c.trainer, {
    petIds: c.team.map((f) => f.petId), winner: result.winner, rounds: result.rounds, dealtA: result.dealt.a, log: result.log.map(battle.describe),
  });
  return { ok: true, trainer: c.trainer, team: c.team, foes: c.foes, result, ...rec };
}

// ---------- Boss ----------
const bossOf = (row) => (row ? { ...row, rewards: json(row.rewards, {}) } : null);
const listBosses = (guildId) => q.bosses.all(guildId).map(bossOf);
function getBoss(guildId, id) {
  const b = /^\d{1,9}$/.test(String(id)) ? q.boss.get(Number(id)) : null;
  return b && b.guild_id === guildId ? bossOf(b) : null;
}

function parseBoss(guildId, raw) {
  const cfg = loadConfig(guildId);
  const name = cleanName(raw.name);
  if (!name) return { ok: false, reason: 'Donne un nom au Boss.' };
  const top = (Array.isArray(raw.rewards?.top) ? raw.rewards.top : []).map(rewardPair).slice(0, 10);
  while (top.length && !top[top.length - 1].coins && !top[top.length - 1].exp) top.pop();
  return {
    ok: true,
    boss: {
      name, description: cleanDesc(raw.description),
      type: cleanName(raw.type, 24).toLowerCase() || null,
      hp: int(raw.hp, 5000, 1, 2_000_000_000),
      atk: int(raw.atk, 30, 1, 10_000_000),
      def: int(raw.def, 10, 0, 10_000_000),
      difficulty: int(raw.difficulty, 3, 1, 5),
      duration: int(raw.duration, cfg.bosses.duration, 5, 60 * 24 * 30),
      attempts: int(raw.attempts, cfg.bosses.attempts, 1, 100),
      rounds: int(raw.rounds, cfg.bosses.rounds, 1, 100),
      rewards: JSON.stringify({
        top,
        participation: rewardPair(raw.rewards?.participation),
        attemptExp: int(raw.rewards?.attemptExp, 0, 0, 1_000_000),
      }),
    },
  };
}

function createBoss(guildId, b) {
  if (q.countBosses.get(guildId).n >= MAX_BOSSES) return { ok: false, reason: `${MAX_BOSSES} Boss maximum.` };
  return { ok: true, id: Number(q.addBoss.run({ ...b, image: null, guild_id: guildId }).lastInsertRowid) };
}
const updateBoss = (guildId, id, b) => q.updBoss.run({ ...b, id, guild_id: guildId }).changes > 0;
function setBossImage(guildId, id, file) {
  const b = getBoss(guildId, id);
  if (!b) return false;
  q.setBossImage.run(file || null, b.id);
  // L'ancienne image peut encore servir à un événement en cours : on ne la supprime que si rien ne l'utilise
  if (b.image && b.image !== file && !db.prepare('SELECT 1 FROM boss_events WHERE image = ? LIMIT 1').get(b.image)) {
    require('./images').deleteImage(guildId, b.image);
  }
  return true;
}
function deleteBoss(guildId, id) {
  const b = getBoss(guildId, id);
  if (!b) return null;
  q.delBoss.run(b.id, guildId);
  if (b.image && !db.prepare('SELECT 1 FROM boss_events WHERE image = ? LIMIT 1').get(b.image)) require('./images').deleteImage(guildId, b.image);
  return b;
}

const eventOf = (row) => (row ? { ...row, rewards: json(row.rewards, {}) } : null);
const activeEvent = (guildId) => eventOf(q.activeEvent.get(guildId));
function getEvent(guildId, id) {
  const e = /^\d{1,12}$/.test(String(id)) ? q.event.get(Number(id)) : null;
  return e && e.guild_id === guildId ? eventOf(e) : null;
}
const listEvents = (guildId, limit = 20) => q.events.all(guildId, limit).map(eventOf);
const contributions = (eventId) => q.contributions.all(eventId);
const expiredEvents = () => q.expiredEvents.all(now()).map(eventOf);
const setEventMessage = (id, messageId) => q.eventMessage.run(messageId, id);

// Invocation : on copie les caractéristiques du modèle (le modifier ensuite ne change pas l'événement en cours)
function summonBoss(guildId, bossId, channelId, duration = null) {
  const cfg = loadConfig(guildId);
  if (!cfg.enabled) return { ok: false, reason: 'Le système de Pets est désactivé.' };
  const b = getBoss(guildId, bossId);
  if (!b) return { ok: false, reason: 'Boss introuvable.' };
  if (activeEvent(guildId)) return { ok: false, reason: 'Un Boss est déjà en cours. Termine-le d’abord.' };
  const minutes = duration ? int(duration, b.duration, 5, 60 * 24 * 30) : b.duration;
  const id = Number(q.addEvent.run({
    guild_id: guildId, boss_id: b.id, name: b.name, image: b.image, type: b.type, hp_max: b.hp, hp: b.hp, atk: b.atk, def: b.def,
    attempts: b.attempts, rounds: b.rounds, rewards: JSON.stringify(b.rewards), ends_at: now() + minutes * 60, channel_id: channelId,
  }).lastInsertRowid);
  return { ok: true, event: getEvent(guildId, id) };
}

function attackBoss(guildId, userId, eventId, itemIds = []) {
  const cfg = loadConfig(guildId);
  if (!cfg.enabled) return { ok: false, reason: 'Le système de Pets est désactivé.' };
  const ev = getEvent(guildId, eventId);
  if (!ev || ev.status !== 'active' || ev.ends_at <= now()) return { ok: false, reason: 'Ce Boss n’est plus là.' };
  const mine = q.contribution.get(ev.id, userId);
  if (mine && mine.attempts >= ev.attempts) return { ok: false, reason: `Tu as utilisé tes ${ev.attempts} tentative(s) contre **${ev.name}**.` };
  const team = playerTeam(guildId, userId);
  if (!team.length) return { ok: false, reason: 'Tu n’as pas de Pet actif. Choisis-en un avec `/pet equipe`.' };

  const boss = { name: ev.name, atk: ev.atk, def: ev.def, hp: ev.hp, maxHp: ev.hp_max, type: ev.type };
  const result = battle.fightTeams(team, [boss], { battle: cfg.battle, maxRounds: ev.rounds, bags: { a: bagFor(guildId, userId, itemIds) } });

  // Les dégâts sont appliqués de façon atomique : deux attaques simultanées ne se marchent pas dessus
  const out = db.transaction(() => {
    const row = q.hitBoss.get(result.dealt.a, ev.id);
    if (!row) return null;
    q.contribute.run(ev.id, userId, result.dealt.a);
    q.addBattle.run({
      guild_id: guildId, kind: 'boss', user_a: userId, user_b: null, pet_a: team[0].petId, pet_b: null, trainer_id: null, event_id: ev.id,
      winner: row.hp <= 0 ? 'a' : result.winner, rounds: result.rounds, damage: result.dealt.a, rewarded: 1, summary: summary(result),
    });
    return row.hp;
  })();
  if (out === null) return { ok: false, reason: 'Ce Boss n’est plus là.' };
  consumeUsed(guildId, userId, result); // le Boss était encore là : les potions bues sont retirées du sac

  let reward = null;
  if (ev.rewards.attemptExp > 0) {
    reward = pets.giveReward(guildId, userId, { source: 'boss', sourceId: ev.id, exp: ev.rewards.attemptExp, petIds: team.map((f) => f.petId), note: `Attaque de ${ev.name}` });
  }
  const after = q.contribution.get(ev.id, userId);
  return {
    ok: true, event: { ...ev, hp: out }, team, result, damage: result.dealt.a, defeated: out <= 0, reward,
    mine: { damage: after.damage, attempts: after.attempts, left: Math.max(0, ev.attempts - after.attempts) },
  };
}

// Fin d'un Boss : won | failed | cancelled. Récompenses seulement s'il est vaincu.
function finishBoss(guildId, eventId, status, killerId = null) {
  const ev = getEvent(guildId, eventId);
  if (!ev || ev.status !== 'active') return null;
  if (q.finishEvent.run(status, killerId, ev.id).changes === 0) return null;
  const board = contributions(ev.id);
  const given = [];
  if (status === 'won') {
    const top = ev.rewards.top || [];
    const part = ev.rewards.participation || {};
    board.forEach((c, i) => {
      if (c.damage <= 0) return;
      const bonus = top[i] || { coins: 0, exp: 0 };
      const coins = (part.coins || 0) + (bonus.coins || 0);
      const exp = (part.exp || 0) + (bonus.exp || 0);
      const team = pets.getTeam(guildId, c.user_id).map((p) => p.id);
      const r = pets.giveReward(guildId, c.user_id, { source: 'boss', sourceId: ev.id, coins, exp, petIds: team, note: `Boss ${ev.name} vaincu` });
      given.push({ userId: c.user_id, rank: i + 1, damage: c.damage, coins: r.coins, exp, top: Boolean(top[i]) });
    });
  }
  return { event: getEvent(guildId, ev.id), board, given };
}

function deleteEvent(guildId, eventId) {
  const ev = getEvent(guildId, eventId);
  if (!ev) return false;
  db.transaction(() => { q.delContribs.run(ev.id); q.delEvent.run(ev.id, guildId); })();
  return true;
}

const recentBattles = (guildId, limit = 20) => q.recentBattles.all(guildId, limit);
const userBattles = (guildId, userId, limit = 10) => q.userBattles.all(guildId, userId, userId, limit);

module.exports = {
  MAX_TRAINERS, MAX_BOSSES, MAX_TEAM,
  playerTeam, duelProblem, duelRewarded, recordDuel, runDuel,
  listTrainers, getTrainer, parseTrainer, createTrainer, updateTrainer, setTrainerImage, deleteTrainer,
  launchTrainer, setTrainerMessage, endTrainer, trainerStats, trainerTries, expiredTrainers, trainerCheck, recordTrainerFight, fightTrainer,
  listBosses, getBoss, parseBoss, createBoss, updateBoss, setBossImage, deleteBoss,
  activeEvent, getEvent, listEvents, contributions, expiredEvents, setEventMessage, summonBoss, attackBoss, finishBoss, deleteEvent,
  recentBattles, userBattles,
};
