// Réglages généraux du système de Pets (un jeu de réglages par serveur, stocké dans module_settings)
const { getModuleConfig, setModuleConfig } = require('../../database');

const MODULE = 'pets';
const SNOWFLAKE = /^\d{17,20}$/;

// Raretés : clé -> libellé, emoji, couleur des embeds, stats de départ suggérées
const RARITIES = {
  common: { label: 'Commun', emoji: '⚪', color: 0x9aa3ad, order: 1 },
  uncommon: { label: 'Peu commun', emoji: '🟢', color: 0x3ecf8e, order: 2 },
  rare: { label: 'Rare', emoji: '🔵', color: 0x3b82f6, order: 3 },
  epic: { label: 'Épique', emoji: '🟣', color: 0x8b4fd0, order: 4 },
  legendary: { label: 'Légendaire', emoji: '🟡', color: 0xf5c542, order: 5 },
  mythic: { label: 'Mythique', emoji: '🔴', color: 0xf05064, order: 6 },
};
const rarityOf = (key) => RARITIES[key] || RARITIES.common;

// Formes : 0 = œuf, 1 = base, 2 = évolution 1, 3 = évolution 2 (finale)
const STAGES = ['Œuf', 'Forme de base', 'Évolution 1', 'Évolution 2'];

const DEFAULTS = {
  enabled: false,
  // Salon des annonces (éclosions, évolutions). Vide = le salon où ça se passe
  announceChannelId: null,
  // Salon par défaut des Dresseurs et des Boss
  eventsChannelId: null,
  incubation: {
    minLength: 8,        // caractères utiles minimum pour qu'un message compte
    minUniqueChars: 4,   // « aaaaaaaa » ne compte pas
    cooldown: 30,        // secondes entre deux messages comptés
    repeatWindow: 5,     // un message identique à l'un des N derniers ne compte pas
    maxIncubating: 1,    // œufs en incubation en même temps
    maxStored: 10,       // œufs en réserve (achetés mais pas encore en incubation)
  },
  // Salons où les messages font avancer les œufs
  channels: { mode: 'except', ids: [] },
  levels: {
    maxLevel: 50,
    expBase: 100,        // EXP pour passer du niveau 1 au niveau 2
    expStep: 25,         // EXP en plus à chaque niveau
    growth: { atk: 2, def: 1, hp: 5 }, // gain de stats par niveau
    evo1: 10,            // niveau d'évolution par défaut (chaque espèce peut avoir le sien)
    evo2: 25,
  },
  // Bonus aléatoire tiré à l'éclosion (0 à max) : deux Pets de la même espèce ne sont jamais identiques
  bonus: { atk: 3, def: 3, hp: 10 },
  teamSize: 3,
  battle: {
    atkFactor: 1.5,
    defFactor: 0.5,
    critChance: 10,      // %
    critMultiplier: 1.5,
    variance: 15,        // ± % de variation aléatoire des dégâts
    maxRounds: 30,       // au-delà : match nul
    typeMultiplier: 1.25,
    // Avantages de type, une règle par ligne : « feu > plante »
    typeChart: 'feu > plante\nplante > eau\neau > feu\nélectrik > eau\nsol > électrik',
  },
  pvp: {
    channelIds: [],      // salons où les duels sont autorisés (vide = partout)
    mode: 'turn',        // turn = chaque joueur choisit son action ; auto = combat simulé
    turnTimeout: 60,     // secondes pour jouer son tour (sinon attaque automatique)
    exp: { win: 50, lose: 15, draw: 25 },
    coins: { win: 20, lose: 5, draw: 10 },
    cooldown: 60,        // secondes entre deux duels d'un même membre
    inviteTimeout: 60,   // secondes pour accepter
    pairLimit: 3,        // duels récompensés entre les deux mêmes membres…
    pairWindowHours: 24, // … sur cette durée
    dailyLimit: 10,      // duels récompensés par membre et par 24 h
  },
  trainers: { attempts: 3, duration: 1440 },               // minutes
  bosses: { attempts: 3, duration: 1440, rounds: 10 },
};

const int = (v, def, min, max) => {
  const n = Number(v);
  return v !== '' && v !== null && v !== undefined && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
};
const num = (v, def, min, max) => {
  const n = Number(v);
  return v !== '' && v !== null && v !== undefined && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : def;
};
const bool = (v, def) => (typeof v === 'boolean' ? v : def);
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && SNOWFLAKE.test(x)))];
const snow = (v) => (SNOWFLAKE.test(String(v)) ? String(v) : null);

// « feu > plante » -> [['feu', 'plante']]
function parseTypeChart(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.split('>').map((s) => s.trim().toLowerCase());
    if (m.length === 2 && m[0] && m[1] && m[0].length <= 24 && m[1].length <= 24) out.push([m[0], m[1]]);
  }
  return out.slice(0, 100);
}

function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const D = DEFAULTS;
  const inc = c.incubation || {};
  const lv = c.levels || {};
  const g = lv.growth || {};
  const bo = c.bonus || {};
  const b = c.battle || {};
  const p = c.pvp || {};
  const tr = c.trainers || {};
  const bs = c.bosses || {};
  const evo1 = int(lv.evo1, D.levels.evo1, 2, 1000);
  const maxLevel = int(lv.maxLevel, D.levels.maxLevel, 2, 1000);
  const triple = (o, d, max) => ({ win: int(o?.win, d.win, 0, max), lose: int(o?.lose, d.lose, 0, max), draw: int(o?.draw, d.draw, 0, max) });

  return {
    enabled: bool(c.enabled, D.enabled),
    announceChannelId: snow(c.announceChannelId),
    eventsChannelId: snow(c.eventsChannelId),
    incubation: {
      minLength: int(inc.minLength, D.incubation.minLength, 0, 200),
      minUniqueChars: int(inc.minUniqueChars, D.incubation.minUniqueChars, 0, 30),
      cooldown: int(inc.cooldown, D.incubation.cooldown, 0, 3600),
      repeatWindow: int(inc.repeatWindow, D.incubation.repeatWindow, 0, 20),
      maxIncubating: int(inc.maxIncubating, D.incubation.maxIncubating, 1, 5),
      maxStored: int(inc.maxStored, D.incubation.maxStored, 0, 100),
    },
    channels: { mode: c.channels?.mode === 'only' ? 'only' : 'except', ids: ids(c.channels?.ids) },
    levels: {
      maxLevel,
      expBase: int(lv.expBase, D.levels.expBase, 1, 1_000_000),
      expStep: int(lv.expStep, D.levels.expStep, 0, 1_000_000),
      growth: { atk: int(g.atk, D.levels.growth.atk, 0, 1000), def: int(g.def, D.levels.growth.def, 0, 1000), hp: int(g.hp, D.levels.growth.hp, 0, 10_000) },
      evo1,
      evo2: Math.max(evo1 + 1, int(lv.evo2, D.levels.evo2, 3, 1000)),
    },
    bonus: { atk: int(bo.atk, D.bonus.atk, 0, 100), def: int(bo.def, D.bonus.def, 0, 100), hp: int(bo.hp, D.bonus.hp, 0, 1000) },
    teamSize: int(c.teamSize, D.teamSize, 1, 6),
    battle: {
      atkFactor: num(b.atkFactor, D.battle.atkFactor, 0.1, 10),
      defFactor: num(b.defFactor, D.battle.defFactor, 0, 10),
      critChance: int(b.critChance, D.battle.critChance, 0, 100),
      critMultiplier: num(b.critMultiplier, D.battle.critMultiplier, 1, 10),
      variance: int(b.variance, D.battle.variance, 0, 50),
      maxRounds: int(b.maxRounds, D.battle.maxRounds, 2, 200),
      typeMultiplier: num(b.typeMultiplier, D.battle.typeMultiplier, 1, 5),
      typeChart: typeof b.typeChart === 'string' ? b.typeChart.slice(0, 3000) : D.battle.typeChart,
    },
    pvp: {
      channelIds: ids(p.channelIds).slice(0, 25),
      mode: p.mode === 'auto' ? 'auto' : 'turn',
      turnTimeout: int(p.turnTimeout, D.pvp.turnTimeout, 15, 600),
      exp: triple(p.exp, D.pvp.exp, 100_000),
      coins: triple(p.coins, D.pvp.coins, 1_000_000),
      cooldown: int(p.cooldown, D.pvp.cooldown, 0, 86_400),
      inviteTimeout: int(p.inviteTimeout, D.pvp.inviteTimeout, 15, 600),
      pairLimit: int(p.pairLimit, D.pvp.pairLimit, 0, 1000),
      pairWindowHours: int(p.pairWindowHours, D.pvp.pairWindowHours, 1, 720),
      dailyLimit: int(p.dailyLimit, D.pvp.dailyLimit, 0, 1000),
    },
    trainers: { attempts: int(tr.attempts, D.trainers.attempts, 1, 100), duration: int(tr.duration, D.trainers.duration, 5, 60 * 24 * 30) },
    bosses: {
      attempts: int(bs.attempts, D.bosses.attempts, 1, 100),
      duration: int(bs.duration, D.bosses.duration, 5, 60 * 24 * 30),
      rounds: int(bs.rounds, D.bosses.rounds, 1, 100),
    },
  };
}

const loadConfig = (guildId) => normalizeConfig(getModuleConfig(guildId, MODULE, {}));
const saveConfig = (guildId, cfg) => setModuleConfig(guildId, MODULE, normalizeConfig(cfg));

// EXP nécessaire pour passer du niveau « level » au suivant
const expToNext = (cfg, level) => cfg.levels.expBase + cfg.levels.expStep * Math.max(0, level - 1);

module.exports = {
  MODULE, DEFAULTS, RARITIES, STAGES, SNOWFLAKE,
  rarityOf, normalizeConfig, loadConfig, saveConfig, parseTypeChart, expToNext, int, num,
};
