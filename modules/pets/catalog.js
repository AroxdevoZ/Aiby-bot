// Catalogue : espèces, formes (évolutions) et catégories d'œufs. Tout est configurable sans toucher au code.
const { db } = require('./db');
const { RARITIES, STAGES, int } = require('./config');
const images = require('./images');

const MAX_SPECIES = 200;
const MAX_EGGS = 25;
const KEY_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const CUSTOM_EMOJI = /^<a?:\w{2,32}:\d{17,20}>$/;

const TYPE_EMOJIS = {
  normal: '⚪', feu: '🔥', eau: '💧', plante: '🌿', électrik: '⚡', electrik: '⚡', glace: '❄️', combat: '🥊',
  poison: '☠️', sol: '⛰️', vol: '🪶', psy: '🔮', insecte: '🐛', roche: '🪨', spectre: '👻', dragon: '🐉',
  ténèbres: '🌑', tenebres: '🌑', acier: '⚙️', fée: '✨', fee: '✨', lumière: '☀️', lumiere: '☀️',
};
const typeEmoji = (t) => (t ? TYPE_EMOJIS[t.toLowerCase()] || '🔹' : '');
const typeLabel = (t) => (t ? `${typeEmoji(t)} ${t.charAt(0).toUpperCase()}${t.slice(1)}` : '—');

// Stats de départ proposées selon la rareté (base, évo 1, évo 2)
const BASE_BY_RARITY = { common: 10, uncommon: 12, rare: 14, epic: 17, legendary: 20, mythic: 24 };
function suggestStats(rarity) {
  const b = BASE_BY_RARITY[rarity] || 10;
  const mk = (m) => ({ atk: Math.round(b * m), def: Math.round(b * 0.8 * m), hp: Math.round(b * 5 * m) });
  return { 1: mk(1), 2: mk(1.45), 3: mk(2) };
}

const slugify = (s) =>
  String(s || '')
    .replace(/[œŒ]/g, 'oe').replace(/[æÆ]/g, 'ae').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);

const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : '');
const cleanName = (v, max = 40) => cleanText(v, max).replace(/[<>@`*_~|\\]/g, '');
const cleanLong = (v, max) => (typeof v === 'string' ? v.replace(/\r/g, '').trim().slice(0, max) : '');
const cleanType = (v) => {
  const t = cleanName(v, 24).toLowerCase();
  return t || null;
};
function cleanEmoji(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  if (CUSTOM_EMOJI.test(s)) return s;
  if (s.length <= 16 && !/[<>@`\s\\*_~|#:]/.test(s)) return s;
  return null;
}

// ---------- Requêtes ----------
const q = {
  species: db.prepare('SELECT * FROM pet_species WHERE guild_id = ? ORDER BY name COLLATE NOCASE'),
  speciesById: db.prepare('SELECT * FROM pet_species WHERE id = ?'),
  speciesByKey: db.prepare('SELECT * FROM pet_species WHERE guild_id = ? AND key = ?'),
  countSpecies: db.prepare('SELECT COUNT(*) AS n FROM pet_species WHERE guild_id = ?'),
  addSpecies: db.prepare(`
    INSERT INTO pet_species (guild_id, key, name, description, type, rarity, evo1_level, evo2_level, enabled)
    VALUES (@guild_id, @key, @name, @description, @type, @rarity, @evo1_level, @evo2_level, @enabled)`),
  updSpecies: db.prepare(`
    UPDATE pet_species SET key = @key, name = @name, description = @description, type = @type, rarity = @rarity,
      evo1_level = @evo1_level, evo2_level = @evo2_level, enabled = @enabled
    WHERE id = @id AND guild_id = @guild_id`),
  delSpecies: db.prepare('DELETE FROM pet_species WHERE id = ? AND guild_id = ?'),
  forms: db.prepare('SELECT * FROM pet_forms WHERE species_id = ? ORDER BY stage'),
  formsOfGuild: db.prepare('SELECT f.* FROM pet_forms f JOIN pet_species s ON s.id = f.species_id WHERE s.guild_id = ?'),
  upsertForm: db.prepare(`
    INSERT INTO pet_forms (species_id, stage, name, image, atk, def, hp) VALUES (@species_id, @stage, @name, @image, @atk, @def, @hp)
    ON CONFLICT(species_id, stage) DO UPDATE SET name = excluded.name, atk = excluded.atk, def = excluded.def, hp = excluded.hp`),
  setFormImage: db.prepare(`
    INSERT INTO pet_forms (species_id, stage, image) VALUES (?, ?, ?)
    ON CONFLICT(species_id, stage) DO UPDATE SET image = excluded.image`),
  delForms: db.prepare('DELETE FROM pet_forms WHERE species_id = ?'),
  petsOfSpecies: db.prepare('SELECT COUNT(*) AS n FROM user_pets WHERE species_id = ?'),
  delPetsOfSpecies: db.prepare('DELETE FROM user_pets WHERE species_id = ?'),

  eggs: db.prepare('SELECT * FROM pet_eggs WHERE guild_id = ? ORDER BY position, price, id'),
  eggById: db.prepare('SELECT * FROM pet_eggs WHERE id = ?'),
  eggByKey: db.prepare('SELECT * FROM pet_eggs WHERE guild_id = ? AND key = ?'),
  countEggs: db.prepare('SELECT COUNT(*) AS n FROM pet_eggs WHERE guild_id = ?'),
  addEgg: db.prepare(`
    INSERT INTO pet_eggs (guild_id, key, name, emoji, description, price, messages, color, enabled, position)
    VALUES (@guild_id, @key, @name, @emoji, @description, @price, @messages, @color, @enabled, @position)`),
  updEgg: db.prepare(`
    UPDATE pet_eggs SET key = @key, name = @name, emoji = @emoji, description = @description, price = @price,
      messages = @messages, color = @color, enabled = @enabled, position = @position
    WHERE id = @id AND guild_id = @guild_id`),
  setEggImage: db.prepare('UPDATE pet_eggs SET image = ? WHERE id = ?'),
  delEgg: db.prepare('DELETE FROM pet_eggs WHERE id = ? AND guild_id = ?'),

  pool: db.prepare(`
    SELECT p.species_id, p.weight, s.name, s.key, s.rarity, s.enabled FROM pet_egg_pool p
    JOIN pet_species s ON s.id = p.species_id WHERE p.egg_id = ? ORDER BY p.weight DESC, s.name`),
  poolOfSpecies: db.prepare('SELECT egg_id, weight FROM pet_egg_pool WHERE species_id = ?'),
  setPool: db.prepare(`
    INSERT INTO pet_egg_pool (egg_id, species_id, weight) VALUES (?, ?, ?)
    ON CONFLICT(egg_id, species_id) DO UPDATE SET weight = excluded.weight`),
  delPoolEntry: db.prepare('DELETE FROM pet_egg_pool WHERE egg_id = ? AND species_id = ?'),
  delPoolOfEgg: db.prepare('DELETE FROM pet_egg_pool WHERE egg_id = ?'),
  delPoolOfSpecies: db.prepare('DELETE FROM pet_egg_pool WHERE species_id = ?'),
};

// ---------- Espèces ----------
function withForms(sp) {
  if (!sp) return null;
  const forms = {};
  for (const f of q.forms.all(sp.id)) forms[f.stage] = f;
  return { ...sp, forms };
}

const listSpecies = (guildId) => {
  const all = q.species.all(guildId);
  const byId = new Map(all.map((s) => [s.id, { ...s, forms: {} }]));
  for (const f of q.formsOfGuild.all(guildId)) {
    const s = byId.get(f.species_id);
    if (s) s.forms[f.stage] = f;
  }
  return [...byId.values()];
};

// Par identifiant numérique ou par clé texte
function getSpecies(guildId, ref) {
  if (ref === null || ref === undefined || ref === '') return null;
  let sp = null;
  if (/^\d{1,9}$/.test(String(ref))) sp = q.speciesById.get(Number(ref));
  if (!sp) sp = q.speciesByKey.get(guildId, String(ref).toLowerCase());
  return sp && sp.guild_id === guildId ? withForms(sp) : null;
}

// Une forme « existe » si elle a un nom (l'œuf a toujours un emplacement d'image)
const hasForm = (sp, stage) => Boolean(sp?.forms?.[stage]?.name);
const lastStage = (sp) => (hasForm(sp, 3) && hasForm(sp, 2) ? 3 : hasForm(sp, 2) ? 2 : 1);
const formName = (sp, stage) => sp?.forms?.[stage]?.name || sp?.name || '???';
const evoLevel = (sp, stage, cfg) => (stage === 2 ? sp.evo1_level || cfg.levels.evo1 : stage === 3 ? sp.evo2_level || cfg.levels.evo2 : 1);

// Valide une espèce envoyée par le dashboard ou une commande. Renvoie { ok, species, forms } ou { ok: false, reason }
function parseSpecies(raw, { guildId, currentId = null } = {}) {
  const name = cleanName(raw.name);
  if (!name) return { ok: false, reason: 'Donne un nom à l’espèce (40 caractères max).' };
  const key = (cleanText(raw.key, 32).toLowerCase() || slugify(name));
  if (!KEY_RE.test(key)) return { ok: false, reason: 'Identifiant invalide : 2 à 32 caractères, lettres minuscules, chiffres, - ou _.' };
  const dup = q.speciesByKey.get(guildId, key);
  if (dup && dup.id !== currentId) return { ok: false, reason: `L’identifiant « ${key} » est déjà pris.` };
  const rarity = RARITIES[raw.rarity] ? raw.rarity : 'common';

  const evo = (v) => (v === '' || v === null || v === undefined ? null : int(v, null, 2, 1000));
  const evo1 = evo(raw.evo1Level);
  let evo2 = evo(raw.evo2Level);
  if (evo1 && evo2 && evo2 <= evo1) evo2 = evo1 + 1;

  const forms = {};
  for (const stage of [0, 1, 2, 3]) {
    const f = raw.forms?.[stage] || {};
    const fname = stage === 0 ? cleanName(f.name) || `Œuf de ${name}` : stage === 1 ? cleanName(f.name) || name : cleanName(f.name);
    forms[stage] = {
      stage,
      name: fname,
      atk: stage === 0 ? 0 : int(f.atk, 1, 1, 100_000),
      def: stage === 0 ? 0 : int(f.def, 0, 0, 100_000),
      hp: stage === 0 ? 0 : int(f.hp, 10, 1, 1_000_000),
    };
  }
  if (!forms[2].name && forms[3].name) return { ok: false, reason: 'L’évolution 2 demande une évolution 1.' };

  return {
    ok: true,
    species: {
      key, name, rarity,
      description: cleanLong(raw.description, 500),
      type: cleanType(raw.type),
      evo1_level: evo1, evo2_level: evo2,
      enabled: raw.enabled === false || raw.enabled === 0 ? 0 : 1,
    },
    forms,
  };
}

const saveForms = (speciesId, forms) => {
  for (const f of Object.values(forms)) q.upsertForm.run({ ...f, species_id: speciesId, image: null });
};

const createSpecies = db.transaction((guildId, parsed) => {
  if (q.countSpecies.get(guildId).n >= MAX_SPECIES) return { ok: false, reason: `${MAX_SPECIES} espèces maximum.` };
  const id = Number(q.addSpecies.run({ ...parsed.species, guild_id: guildId }).lastInsertRowid);
  saveForms(id, parsed.forms);
  return { ok: true, id };
});

const updateSpecies = db.transaction((guildId, id, parsed) => {
  const ok = q.updSpecies.run({ ...parsed.species, id, guild_id: guildId }).changes > 0;
  if (ok) saveForms(id, parsed.forms);
  return ok;
});

const countPetsOfSpecies = (id) => q.petsOfSpecies.get(id).n;

// Supprime l'espèce, ses formes, ses images, sa place dans les œufs et les Pets des membres
const deleteSpecies = (guildId, id) => {
  const sp = getSpecies(guildId, id);
  if (!sp) return { ok: false };
  const pets = countPetsOfSpecies(sp.id);
  db.transaction(() => {
    q.delPetsOfSpecies.run(sp.id);
    q.delPoolOfSpecies.run(sp.id);
    q.delForms.run(sp.id);
    q.delSpecies.run(sp.id, guildId);
  })();
  for (const f of Object.values(sp.forms)) images.deleteImage(guildId, f.image);
  return { ok: true, pets, species: sp };
};

function setFormImage(guildId, speciesId, stage, file) {
  const sp = getSpecies(guildId, speciesId);
  if (!sp || ![0, 1, 2, 3].includes(Number(stage))) return false;
  const old = sp.forms[stage]?.image;
  q.setFormImage.run(sp.id, Number(stage), file || null);
  if (old && old !== file) images.deleteImage(guildId, old);
  return true;
}

// ---------- Œufs ----------
const listEggs = (guildId) => q.eggs.all(guildId);
function getEgg(guildId, ref) {
  if (ref === null || ref === undefined || ref === '') return null;
  let egg = null;
  if (/^\d{1,9}$/.test(String(ref))) egg = q.eggById.get(Number(ref));
  if (!egg) egg = q.eggByKey.get(guildId, String(ref).toLowerCase());
  return egg && egg.guild_id === guildId ? egg : null;
}

function parseEgg(raw, { guildId, currentId = null } = {}) {
  const name = cleanName(raw.name);
  if (!name) return { ok: false, reason: 'Donne un nom à l’œuf (40 caractères max).' };
  const key = cleanText(raw.key, 32).toLowerCase() || slugify(name);
  if (!KEY_RE.test(key)) return { ok: false, reason: 'Identifiant invalide : 2 à 32 caractères, lettres minuscules, chiffres, - ou _.' };
  const dup = q.eggByKey.get(guildId, key);
  if (dup && dup.id !== currentId) return { ok: false, reason: `L’identifiant « ${key} » est déjà pris.` };
  const emoji = cleanEmoji(raw.emoji);
  if (emoji === null) return { ok: false, reason: 'Emoji invalide : un emoji simple ou un emoji du serveur (<:nom:id>).' };
  const price = Number(raw.price);
  if (!Number.isInteger(price) || price < 0 || price > 100_000_000) return { ok: false, reason: 'Prix invalide (entier entre 0 et 100 000 000).' };
  const messages = Number(raw.messages);
  if (!Number.isInteger(messages) || messages < 1 || messages > 100_000) return { ok: false, reason: 'Messages pour éclore : entre 1 et 100 000.' };
  const color = HEX_RE.test(String(raw.color)) ? String(raw.color).toLowerCase() : '#8b4fd0';
  return {
    ok: true,
    egg: {
      key, name, emoji: emoji || null, price, messages, color,
      description: cleanLong(raw.description, 300),
      enabled: raw.enabled === false || raw.enabled === 0 ? 0 : 1,
      position: int(raw.position, 0, 0, 1000),
    },
  };
}

function createEgg(guildId, egg) {
  if (q.countEggs.get(guildId).n >= MAX_EGGS) return { ok: false, reason: `${MAX_EGGS} catégories d’œufs maximum.` };
  return { ok: true, id: Number(q.addEgg.run({ ...egg, guild_id: guildId }).lastInsertRowid) };
}
// Les œufs déjà achetés (en incubation ou en réserve) suivent aussi le nouveau nom et le nombre de messages
const syncUserEggs = db.prepare(`UPDATE user_eggs SET required = ?, egg_name = ? WHERE guild_id = ? AND egg_id = ? AND status != 'hatched'`);
const updateEgg = db.transaction((guildId, id, egg) => {
  const ok = q.updEgg.run({ ...egg, id, guild_id: guildId }).changes > 0;
  if (ok) syncUserEggs.run(egg.messages, egg.name, guildId, id);
  return ok;
});
function deleteEgg(guildId, id) {
  const egg = getEgg(guildId, id);
  if (!egg) return false;
  db.transaction(() => { q.delPoolOfEgg.run(egg.id); q.delEgg.run(egg.id, guildId); })();
  images.deleteImage(guildId, egg.image);
  return true;
}
function setEggImage(guildId, id, file) {
  const egg = getEgg(guildId, id);
  if (!egg) return false;
  q.setEggImage.run(file || null, egg.id);
  if (egg.image && egg.image !== file) images.deleteImage(guildId, egg.image);
  return true;
}

// Contenu d'un œuf avec les probabilités en % (seules les espèces actives comptent)
function poolOf(eggId) {
  const rows = q.pool.all(eggId);
  const total = rows.filter((r) => r.enabled).reduce((s, r) => s + r.weight, 0);
  return rows.map((r) => ({ ...r, percent: r.enabled && total > 0 ? (r.weight / total) * 100 : 0 }));
}

// Remplace tout le contenu d'un œuf : entries = [{ speciesId, weight }]
const setPool = db.transaction((guildId, eggId, entries) => {
  const egg = getEgg(guildId, eggId);
  if (!egg) return false;
  q.delPoolOfEgg.run(egg.id);
  for (const e of entries) {
    const sp = q.speciesById.get(Number(e.speciesId));
    const w = Number(e.weight);
    if (sp && sp.guild_id === guildId && Number.isFinite(w) && w > 0) q.setPool.run(egg.id, sp.id, Math.min(1_000_000, w));
  }
  return true;
});

// Dans quels œufs apparaît une espèce : { eggId: weight }
const eggsOfSpecies = (speciesId) => Object.fromEntries(q.poolOfSpecies.all(speciesId).map((r) => [r.egg_id, r.weight]));

// Fixe la place d'une espèce dans chaque œuf du serveur : weights = { eggId: poids } (0 ou absent = retiré)
const setSpeciesEggs = db.transaction((guildId, speciesId, weights) => {
  for (const egg of listEggs(guildId)) {
    const w = Number(weights[egg.id]);
    if (Number.isFinite(w) && w > 0) q.setPool.run(egg.id, speciesId, Math.min(1_000_000, w));
    else q.delPoolEntry.run(egg.id, speciesId);
  }
});

// Tirage pondéré au moment de l'éclosion
function pickFromEgg(guildId, eggId) {
  const pool = q.pool.all(eggId).filter((r) => r.enabled);
  let candidates = pool;
  // Œuf supprimé ou vide : n'importe quelle espèce active
  if (!candidates.length) candidates = q.species.all(guildId).filter((s) => s.enabled).map((s) => ({ species_id: s.id, weight: 1 }));
  if (!candidates.length) return null;
  const total = candidates.reduce((s, r) => s + r.weight, 0);
  let roll = Math.random() * total;
  for (const c of candidates) {
    roll -= c.weight;
    if (roll <= 0) return getSpecies(guildId, c.species_id);
  }
  return getSpecies(guildId, candidates[candidates.length - 1].species_id);
}

module.exports = {
  MAX_SPECIES, MAX_EGGS, STAGES, TYPE_EMOJIS,
  typeEmoji, typeLabel, suggestStats, slugify, cleanEmoji,
  listSpecies, getSpecies, parseSpecies, createSpecies, updateSpecies, deleteSpecies, countPetsOfSpecies, setFormImage,
  hasForm, lastStage, formName, evoLevel,
  listEggs, getEgg, parseEgg, createEgg, updateEgg, deleteEgg, setEggImage, poolOf, setPool, eggsOfSpecies, setSpeciesEggs, pickFromEgg,
};
