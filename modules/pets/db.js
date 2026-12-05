// Tables du système de Pets. Toutes les requêtes passent par des paramètres (pas d'injection SQL).
const { db } = require('../../database');

db.exec(`
  -- Espèces : ce qui ne change pas d'une forme à l'autre
  CREATE TABLE IF NOT EXISTS pet_species (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    key         TEXT    NOT NULL,              -- identifiant lisible (ex. « flamouche »)
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    type        TEXT,                          -- type élémentaire facultatif
    rarity      TEXT    NOT NULL DEFAULT 'common',
    evo1_level  INTEGER,                       -- NULL = valeur des réglages généraux
    evo2_level  INTEGER,
    enabled     INTEGER NOT NULL DEFAULT 1,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE (guild_id, key)
  );

  -- Formes : 0 = œuf, 1 = base, 2 = évolution 1, 3 = évolution 2
  CREATE TABLE IF NOT EXISTS pet_forms (
    species_id INTEGER NOT NULL REFERENCES pet_species(id) ON DELETE CASCADE,
    stage      INTEGER NOT NULL CHECK (stage BETWEEN 0 AND 3),
    name       TEXT    NOT NULL DEFAULT '',
    image      TEXT,                           -- fichier dans data/pets/<serveur>/
    atk        INTEGER NOT NULL DEFAULT 0,
    def        INTEGER NOT NULL DEFAULT 0,
    hp         INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (species_id, stage)
  );

  -- Catégories d'œufs
  CREATE TABLE IF NOT EXISTS pet_eggs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    key         TEXT    NOT NULL,
    name        TEXT    NOT NULL,
    emoji       TEXT,
    description TEXT    NOT NULL DEFAULT '',
    price       INTEGER NOT NULL DEFAULT 0,
    messages    INTEGER NOT NULL DEFAULT 100,  -- messages pour éclore
    color       TEXT    NOT NULL DEFAULT '#8b4fd0',
    image       TEXT,
    enabled     INTEGER NOT NULL DEFAULT 1,    -- en vente
    position    INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE (guild_id, key)
  );

  -- Ce qu'un œuf peut donner, avec un poids (les % sont calculés à partir des poids)
  CREATE TABLE IF NOT EXISTS pet_egg_pool (
    egg_id     INTEGER NOT NULL REFERENCES pet_eggs(id) ON DELETE CASCADE,
    species_id INTEGER NOT NULL REFERENCES pet_species(id) ON DELETE CASCADE,
    weight     REAL    NOT NULL DEFAULT 1,
    PRIMARY KEY (egg_id, species_id)
  );

  -- Pets des membres : chaque ligne est une créature unique avec sa propre progression
  CREATE TABLE IF NOT EXISTS user_pets (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    user_id     TEXT    NOT NULL,
    species_id  INTEGER NOT NULL REFERENCES pet_species(id) ON DELETE CASCADE,
    stage       INTEGER NOT NULL DEFAULT 1,
    nickname    TEXT,
    level       INTEGER NOT NULL DEFAULT 1,
    exp         INTEGER NOT NULL DEFAULT 0,    -- EXP dans le niveau en cours
    atk         INTEGER NOT NULL DEFAULT 1,
    def         INTEGER NOT NULL DEFAULT 1,
    hp          INTEGER NOT NULL DEFAULT 1,
    bonus_atk   INTEGER NOT NULL DEFAULT 0,
    bonus_def   INTEGER NOT NULL DEFAULT 0,
    bonus_hp    INTEGER NOT NULL DEFAULT 0,
    team_slot   INTEGER,                       -- 1 = Pet actif, 2..n = équipe
    wins        INTEGER NOT NULL DEFAULT 0,
    losses      INTEGER NOT NULL DEFAULT 0,
    draws       INTEGER NOT NULL DEFAULT 0,
    origin      TEXT    NOT NULL DEFAULT 'egg', -- egg | admin
    egg_id      INTEGER,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    evolved_at  INTEGER
  );
  CREATE INDEX IF NOT EXISTS user_pets_owner ON user_pets (guild_id, user_id);
  CREATE INDEX IF NOT EXISTS user_pets_level ON user_pets (guild_id, level DESC, exp DESC);

  -- Œufs des membres : en réserve, en incubation ou éclos
  CREATE TABLE IF NOT EXISTS user_eggs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id        TEXT    NOT NULL,
    user_id         TEXT    NOT NULL,
    egg_id          INTEGER,
    egg_name        TEXT    NOT NULL,
    progress        INTEGER NOT NULL DEFAULT 0,
    required        INTEGER NOT NULL,
    status          TEXT    NOT NULL DEFAULT 'stored', -- stored | incubating | hatched
    paid            INTEGER NOT NULL DEFAULT 0,
    pet_id          INTEGER,
    created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
    started_at      INTEGER,
    hatched_at      INTEGER
  );
  CREATE INDEX IF NOT EXISTS user_eggs_owner ON user_eggs (guild_id, user_id, status);

  -- Dernier message compté (anti-spam de l'incubateur)
  CREATE TABLE IF NOT EXISTS pet_incubation_state (
    guild_id        TEXT    NOT NULL,
    user_id         TEXT    NOT NULL,
    last_counted_at INTEGER NOT NULL DEFAULT 0,
    recent          TEXT    NOT NULL DEFAULT '[]', -- empreintes des derniers messages comptés
    PRIMARY KEY (guild_id, user_id)
  );

  -- Historique de tous les combats
  CREATE TABLE IF NOT EXISTS pet_battles (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    kind        TEXT    NOT NULL,              -- pvp | trainer | boss
    user_a      TEXT    NOT NULL,
    user_b      TEXT,
    pet_a       INTEGER,
    pet_b       INTEGER,
    trainer_id  INTEGER,
    event_id    INTEGER,
    winner      TEXT    NOT NULL,              -- a | b | draw
    rounds      INTEGER NOT NULL DEFAULT 0,
    damage      INTEGER NOT NULL DEFAULT 0,    -- dégâts infligés par A (utile pour les Boss)
    rewarded    INTEGER NOT NULL DEFAULT 1,
    summary     TEXT,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS pet_battles_guild ON pet_battles (guild_id, id DESC);
  CREATE INDEX IF NOT EXISTS pet_battles_user ON pet_battles (guild_id, user_a, created_at);
  CREATE INDEX IF NOT EXISTS pet_battles_trainer ON pet_battles (trainer_id, user_a);

  -- Dresseurs créés par le staff
  CREATE TABLE IF NOT EXISTS pet_trainers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    image       TEXT,
    difficulty  INTEGER NOT NULL DEFAULT 1,    -- 1 à 5 étoiles
    team        TEXT    NOT NULL DEFAULT '[]', -- [{ name, speciesId, stage, level, atk, def, hp, type }]
    duration    INTEGER NOT NULL DEFAULT 1440, -- minutes
    attempts    INTEGER NOT NULL DEFAULT 3,
    rewards     TEXT    NOT NULL DEFAULT '{}', -- { win: { coins, exp }, lose: { coins, exp } }
    status      TEXT    NOT NULL DEFAULT 'draft', -- draft | active | ended
    starts_at   INTEGER,
    ends_at     INTEGER,
    channel_id  TEXT,
    message_id  TEXT,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS pet_trainers_guild ON pet_trainers (guild_id, status);

  -- Modèles de Boss
  CREATE TABLE IF NOT EXISTS pet_bosses (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    image       TEXT,
    type        TEXT,
    hp          INTEGER NOT NULL,
    atk         INTEGER NOT NULL,
    def         INTEGER NOT NULL,
    difficulty  INTEGER NOT NULL DEFAULT 3,
    duration    INTEGER NOT NULL DEFAULT 1440,
    attempts    INTEGER NOT NULL DEFAULT 3,
    rounds      INTEGER NOT NULL DEFAULT 10,   -- tours par tentative
    rewards     TEXT    NOT NULL DEFAULT '{}', -- { top: [{ coins, exp }...], participation: { coins, exp }, minDamage }
    created_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );

  -- Boss invoqués (en cours ou terminés)
  CREATE TABLE IF NOT EXISTS boss_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT    NOT NULL,
    boss_id     INTEGER,
    name        TEXT    NOT NULL,
    image       TEXT,
    type        TEXT,
    hp_max      INTEGER NOT NULL,
    hp          INTEGER NOT NULL,
    atk         INTEGER NOT NULL,
    def         INTEGER NOT NULL,
    attempts    INTEGER NOT NULL,
    rounds      INTEGER NOT NULL,
    rewards     TEXT    NOT NULL DEFAULT '{}',
    status      TEXT    NOT NULL DEFAULT 'active', -- active | won | failed | cancelled
    killer_id   TEXT,
    started_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    ends_at     INTEGER NOT NULL,
    ended_at    INTEGER,
    channel_id  TEXT,
    message_id  TEXT
  );
  CREATE INDEX IF NOT EXISTS boss_events_guild ON boss_events (guild_id, status);

  CREATE TABLE IF NOT EXISTS boss_contributions (
    event_id INTEGER NOT NULL REFERENCES boss_events(id) ON DELETE CASCADE,
    user_id  TEXT    NOT NULL,
    damage   INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (event_id, user_id)
  );

  -- Toutes les récompenses données (coins et EXP)
  CREATE TABLE IF NOT EXISTS pet_rewards (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT    NOT NULL,
    user_id    TEXT    NOT NULL,
    source     TEXT    NOT NULL,               -- pvp | trainer | boss | admin
    source_id  INTEGER,
    coins      INTEGER NOT NULL DEFAULT 0,
    exp        INTEGER NOT NULL DEFAULT 0,
    pet_id     INTEGER,
    note       TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS pet_rewards_user ON pet_rewards (guild_id, user_id, id DESC);
`);

// Migrations : colonnes ajoutées après la première version
const hasColumn = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
if (!hasColumn('pet_trainers', 'mode')) db.exec(`ALTER TABLE pet_trainers ADD COLUMN mode TEXT NOT NULL DEFAULT 'auto'`); // auto | turn

module.exports = { db };
