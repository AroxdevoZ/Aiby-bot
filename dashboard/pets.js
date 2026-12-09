// Pages du dashboard pour le système de Pets : réglages, espèces, œufs, Dresseurs et Boss.
// Tout ce qui arrive du formulaire est revalidé par les modules (parseSpecies, parseEgg, normalizeConfig…).
const express = require('express');
const { ChannelType } = require('discord.js');
const petsCfg = require('../modules/pets/config');
const catalog = require('../modules/pets/catalog');
const pets = require('../modules/pets/pets');
const incubator = require('../modules/pets/incubator');
const arena = require('../modules/pets/arena');
const images = require('../modules/pets/images');
const petsDiscord = require('../modules/pets/interactions');
const economy = require('../modules/economy');

const POST_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

module.exports = function registerPetRoutes(app, h) {
  const { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, nameOf, channelPicker } = h;
  const base = (gid) => `/guild/${gid}/pets`;
  const imgUrl = (gid, file) => (file && images.hasImage(gid, file) ? `${base(gid)}/img/${file}` : null);
  const postable = (guild) => [...guild.channels.cache.values()]
    .filter((c) => POST_TYPES.includes(c.type))
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((c) => ({ id: c.id, name: c.name }));
  const back = (req, res, url, type, text) => { setFlash(req, type, text); res.redirect(url); };
  const common = (req, active, extra) => ({
    guild: guildView(req.guild), active, base: base(req.guild.id), cfg: petsCfg.loadConfig(req.guild.id),
    RARITIES: petsCfg.RARITIES, STAGES: petsCfg.STAGES, imgUrl: (f) => imgUrl(req.guild.id, f), ...extra,
  });
  const fr = (n) => Number(n || 0).toLocaleString('fr-FR');

  // ---------- Réglages ----------
  app.get('/guild/:guildId/pets', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const species = catalog.listSpecies(guild.id);
    const eggs = catalog.listEggs(guild.id);
    const battles = arena.recentBattles(guild.id, 15).map((b) => ({
      ...b, a: nameOf(guild, b.user_a), b: b.user_b ? nameOf(guild, b.user_b) : null,
      trainer: b.trainer_id ? arena.getTrainer(guild.id, b.trainer_id)?.name : null,
      event: b.event_id ? arena.getEvent(guild.id, b.event_id)?.name : null,
      date: new Date(b.created_at * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }),
    }));
    res.render('pets', common(req, 'pets', {
      textChannels: postable(guild),
      channels: channelPicker(guild),
      totals: pets.totals(guild.id),
      eggStats: incubator.guildEggStats(guild.id),
      speciesCount: species.length,
      speciesOn: species.filter((s) => s.enabled).length,
      eggCount: eggs.length,
      emptyEggs: eggs.filter((e) => !catalog.poolOf(e.id).some((p) => p.enabled)).map((e) => e.name),
      contentIntent: incubator.contentAvailable(req.guild.client), // le bot de ce serveur (Aiby ou bot perso)
      economyOn: economy.loadConfig(guild.id).enabled,
      activeEvent: arena.activeEvent(guild.id),
      activeTrainers: arena.listTrainers(guild.id).filter((t) => t.status === 'active').length,
      battles,
      top: pets.leaderboard(guild.id, 'level', 10).map((p) => ({ ...p, owner: nameOf(guild, p.user_id), sp: catalog.getSpecies(guild.id, p.species_id) })),
      displayName: pets.displayName,
    }));
  });

  // Le panneau public de la boutique affiche les œufs : on le met à jour après une modification
  // des réglages des Pets (activation) ou des œufs
  app.use('/guild/:guildId/pets', (req, res, next) => {
    if (req.method === 'POST' && (req.path === '/' || req.path.startsWith('/eggs') || req.path.startsWith('/image/egg'))) {
      res.on('finish', () => {
        if (!req.guild || res.statusCode >= 400) return;
        try { require('../modules/pets/items').ensurePotions(req.guild.id); } catch { /* rien */ }
        require('../modules/shopDiscord').refreshPanel(req.guild).catch(() => {});
      });
    }
    next();
  });

  app.post('/guild/:guildId/pets', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const b = req.body;
    const chan = (v) => {
      const id = str(v);
      return SNOWFLAKE.test(id) && guild.channels.cache.has(id) ? id : null;
    };
    const current = petsCfg.loadConfig(guild.id);
    const next = petsCfg.normalizeConfig({
      ...current,
      enabled: b.enabled === 'on',
      announceChannelId: chan(b.announceChannelId),
      eventsChannelId: chan(b.eventsChannelId),
      incubation: {
        minLength: b.inc_minLength, minUniqueChars: b.inc_minUniqueChars, cooldown: b.inc_cooldown,
        repeatWindow: b.inc_repeatWindow, maxIncubating: b.inc_maxIncubating, maxStored: b.inc_maxStored,
      },
      channels: { mode: b.channelsMode, ids: list(b.channelIds).filter((id) => SNOWFLAKE.test(id) && guild.channels.cache.has(id)) },
      levels: {
        maxLevel: b.lv_maxLevel, expBase: b.lv_expBase, expStep: b.lv_expStep, evo1: b.lv_evo1, evo2: b.lv_evo2,
        growth: { atk: b.g_atk, def: b.g_def, hp: b.g_hp },
      },
      bonus: { atk: b.b_atk, def: b.b_def, hp: b.b_hp },
      teamSize: b.teamSize,
      battle: {
        atkFactor: b.bt_atkFactor, defFactor: b.bt_defFactor, critChance: b.bt_critChance, critMultiplier: b.bt_critMultiplier,
        variance: b.bt_variance, maxRounds: b.bt_maxRounds, typeMultiplier: b.bt_typeMultiplier, typeChart: typeof b.bt_typeChart === 'string' ? b.bt_typeChart : '',
      },
      pvp: {
        mode: str(b.pvp_mode), turnTimeout: b.pvp_turnTimeout,
        channelIds: list(b.pvp_channelIds).filter((id) => SNOWFLAKE.test(id) && guild.channels.cache.has(id)),
        exp: { win: b.pvp_exp_win, lose: b.pvp_exp_lose, draw: b.pvp_exp_draw },
        coins: { win: b.pvp_coins_win, lose: b.pvp_coins_lose, draw: b.pvp_coins_draw },
        cooldown: b.pvp_cooldown, inviteTimeout: b.pvp_inviteTimeout, pairLimit: b.pvp_pairLimit,
        pairWindowHours: b.pvp_pairWindowHours, dailyLimit: b.pvp_dailyLimit,
      },
      trainers: { attempts: b.tr_attempts, duration: b.tr_duration },
      bosses: { attempts: b.bs_attempts, duration: b.bs_duration, rounds: b.bs_rounds },
    });
    petsCfg.saveConfig(guild.id, next);
    const n = pets.recalc(guild.id); // croissance ou niveau max modifiés : stats recalculées
    const warnings = [];
    if (next.enabled && !economy.loadConfig(guild.id).enabled) warnings.push('le module Coins est désactivé : les œufs ne peuvent pas être achetés.');
    if (next.channels.mode === 'only' && !next.channels.ids.length) warnings.push('aucun salon n’est autorisé : les œufs n’avanceront pas.');
    setFlash(req, warnings.length ? 'warning' : 'success', warnings.length ? `Enregistré, mais ${warnings.join(' ')}` : `Réglages enregistrés ✅${n ? ` (${n} Pet(s) recalculé(s))` : ''}`);
    res.redirect(base(guild.id));
  });

  // ---------- Images ----------
  app.get('/guild/:guildId/pets/img/:file', requireLogin, requireGuildAdmin, (req, res) => {
    const p = images.imagePath(req.guild.id, req.params.file);
    if (!p || !images.hasImage(req.guild.id, req.params.file)) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=604800, immutable');
    res.sendFile(p);
  });

  const imgUpload = express.raw({ type: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], limit: '5mb' });
  // kind : form (id = espèce, stage = forme) | egg | trainer | boss
  function assignImage(gid, kind, id, stage, file) {
    switch (kind) {
      case 'form': return /^[0-3]$/.test(String(stage)) && catalog.setFormImage(gid, id, Number(stage), file);
      case 'egg': return catalog.setEggImage(gid, id, file);
      case 'trainer': return arena.setTrainerImage(gid, id, file);
      case 'boss': return arena.setBossImage(gid, id, file);
      default: return false;
    }
  }
  app.post('/guild/:guildId/pets/image/:kind/:id/:stage', requireLogin, strictLimiter, requireGuildAdmin, imgUpload, async (req, res) => {
    const { kind, id, stage } = req.params;
    if (!/^\d{1,9}$/.test(id)) return res.status(404).json({ error: 'Introuvable.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Image manquante ou format non supporté (PNG, JPG, WebP, GIF).' });
    let file;
    try {
      file = await images.saveImage(req.guild.id, req.body);
    } catch (err) {
      return res.status(400).json({ error: `Image illisible : ${err.message}.` });
    }
    if (!assignImage(req.guild.id, kind, Number(id), stage, file)) {
      images.deleteImage(req.guild.id, file);
      return res.status(404).json({ error: 'Élément introuvable.' });
    }
    if (kind === 'trainer' || kind === 'boss') refreshPanels(req.guild, kind, Number(id));
    res.json({ ok: true, url: imgUrl(req.guild.id, file) });
  });
  app.post('/guild/:guildId/pets/image/:kind/:id/:stage/delete', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    const { kind, id, stage } = req.params;
    if (!/^\d{1,9}$/.test(id) || !assignImage(req.guild.id, kind, Number(id), stage, null)) return res.status(404).json({ error: 'Introuvable.' });
    res.json({ ok: true });
  });

  // Les panneaux publiés sur Discord suivent les modifications
  function refreshPanels(guild, kind, id) {
    if (kind === 'trainer') {
      const t = arena.getTrainer(guild.id, id);
      if (t?.status === 'active') petsDiscord.scheduleRefresh(guild, 'trainer', t.id);
    }
  }

  // ---------- Espèces ----------
  app.get('/guild/:guildId/pets/species', requireLogin, requireGuildAdmin, (req, res) => {
    const gid = req.guild.id;
    const eggs = catalog.listEggs(gid);
    const species = catalog.listSpecies(gid).map((s) => {
      const inEggs = catalog.eggsOfSpecies(s.id);
      return {
        ...s, pets: catalog.countPetsOfSpecies(s.id),
        eggs: eggs.filter((e) => inEggs[e.id]).map((e) => `${e.emoji || '🥚'} ${e.name}`),
        image: imgUrl(gid, s.forms[1]?.image) || imgUrl(gid, s.forms[0]?.image),
        stages: [1, 2, 3].filter((st) => catalog.hasForm(s, st)).map((st) => s.forms[st].name),
      };
    }).sort((a, b) => petsCfg.rarityOf(a.rarity).order - petsCfg.rarityOf(b.rarity).order || a.name.localeCompare(b.name, 'fr'));
    res.render('pets-species', common(req, 'petspecies', { species, maxSpecies: catalog.MAX_SPECIES, typeLabel: catalog.typeLabel }));
  });

  function loadSpecies(req, res, next) {
    const sp = catalog.getSpecies(req.guild.id, /^\d{1,9}$/.test(req.params.sid) ? req.params.sid : null);
    if (!sp) return res.status(404).render('error', { message: 'Espèce introuvable.' });
    req.species = sp;
    next();
  }

  function speciesForm(req, res, sp, { values = null } = {}) {
    const gid = req.guild.id;
    const cfg = petsCfg.loadConfig(gid);
    const sug = catalog.suggestStats(sp?.rarity || 'common');
    const blank = { stage: 0, name: '', atk: '', def: '', hp: '', image: null };
    // Évolution absente : on propose les stats de sa rareté plutôt que des valeurs vides
    const forms = [0, 1, 2, 3].map((s) => {
      const saved = sp?.forms?.[s];
      const keep = saved && (s <= 1 || saved.name) ? saved : { image: saved?.image || null };
      return { ...blank, ...(s ? sug[s] : {}), stage: s, ...keep };
    });
    if (!sp) { forms[2].name = ''; forms[3].name = ''; }
    const weights = sp ? catalog.eggsOfSpecies(sp.id) : {};
    res.render('pets-species-edit', common(req, 'petspecies', {
      sp, values, forms: forms.map((f) => ({ ...f, img: imgUrl(gid, f.image) })), eggs: catalog.listEggs(gid), weights,
      evoDefaults: { 2: cfg.levels.evo1, 3: cfg.levels.evo2 }, suggest: { common: catalog.suggestStats('common') },
      allSuggest: Object.fromEntries(Object.keys(petsCfg.RARITIES).map((r) => [r, catalog.suggestStats(r)])),
      petCount: sp ? catalog.countPetsOfSpecies(sp.id) : 0,
    }));
  }

  // Formulaire « à plat » -> objet attendu par parseSpecies
  const speciesFromBody = (b) => ({
    name: b.name, key: str(b.key), description: b.description, type: b.type, rarity: str(b.rarity),
    evo1Level: str(b.evo1Level), evo2Level: str(b.evo2Level), enabled: b.enabled === 'on',
    forms: Object.fromEntries([0, 1, 2, 3].map((s) => [s, {
      name: b[`f${s}_name`], atk: str(b[`f${s}_atk`]), def: str(b[`f${s}_def`]), hp: str(b[`f${s}_hp`]),
    }])),
  });
  const saveSpeciesEggs = (gid, sid, b) => {
    const weights = {};
    for (const e of catalog.listEggs(gid)) weights[e.id] = Number(str(b[`egg_${e.id}`])) || 0;
    catalog.setSpeciesEggs(gid, sid, weights);
  };

  app.get('/guild/:guildId/pets/species/new', requireLogin, requireGuildAdmin, (req, res) => speciesForm(req, res, null));
  app.post('/guild/:guildId/pets/species/new', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const gid = req.guild.id;
    const parsed = catalog.parseSpecies(speciesFromBody(req.body), { guildId: gid });
    if (!parsed.ok) { res.locals.flash = { type: 'error', text: parsed.reason }; return speciesForm(req, res, null, { values: req.body }); }
    const r = catalog.createSpecies(gid, parsed);
    if (!r.ok) return back(req, res, `${base(gid)}/species`, 'error', r.reason);
    saveSpeciesEggs(gid, r.id, req.body);
    back(req, res, `${base(gid)}/species/${r.id}`, 'success', `« ${parsed.species.name} » créée ✅ Ajoute maintenant ses images.`);
  });

  app.get('/guild/:guildId/pets/species/:sid', requireLogin, requireGuildAdmin, loadSpecies, (req, res) => speciesForm(req, res, req.species));
  app.post('/guild/:guildId/pets/species/:sid', requireLogin, writeLimiter, requireGuildAdmin, loadSpecies, (req, res) => {
    const gid = req.guild.id;
    const url = `${base(gid)}/species/${req.species.id}`;
    const parsed = catalog.parseSpecies(speciesFromBody(req.body), { guildId: gid, currentId: req.species.id });
    if (!parsed.ok) return back(req, res, url, 'error', parsed.reason);
    catalog.updateSpecies(gid, req.species.id, parsed);
    saveSpeciesEggs(gid, req.species.id, req.body);
    const n = pets.recalc(gid, req.species.id);
    back(req, res, url, 'success', `« ${parsed.species.name} » enregistrée ✅${n ? ` (${n} Pet(s) de membres mis à jour)` : ''}`);
  });
  app.post('/guild/:guildId/pets/species/:sid/delete', requireLogin, strictLimiter, requireGuildAdmin, loadSpecies, (req, res) => {
    const gid = req.guild.id;
    if (str(req.body.confirm) !== req.species.key) return back(req, res, `${base(gid)}/species/${req.species.id}`, 'error', `Tape l’identifiant « ${req.species.key} » pour confirmer.`);
    const r = catalog.deleteSpecies(gid, req.species.id);
    back(req, res, `${base(gid)}/species`, 'success', `« ${req.species.name} » supprimée (${r.pets} Pet(s) retiré(s) aux membres).`);
  });

  // ---------- Œufs ----------
  app.get('/guild/:guildId/pets/eggs', requireLogin, requireGuildAdmin, (req, res) => {
    const gid = req.guild.id;
    const species = catalog.listSpecies(gid).sort((a, b) => petsCfg.rarityOf(a.rarity).order - petsCfg.rarityOf(b.rarity).order || a.name.localeCompare(b.name, 'fr'));
    const eggs = catalog.listEggs(gid).map((e) => {
      const pool = catalog.poolOf(e.id);
      return { ...e, img: imgUrl(gid, e.image), pool, weights: Object.fromEntries(pool.map((p) => [p.species_id, p.weight])) };
    });
    res.render('pets-eggs', common(req, 'petseggs', {
      eggs, species, maxEggs: catalog.MAX_EGGS, currency: economy.loadConfig(gid).currency.name,
    }));
  });
  const eggFromBody = (b) => ({
    name: b.name, key: str(b.key), emoji: str(b.emoji), description: b.description, price: Number(str(b.price)),
    messages: Number(str(b.messages)), color: str(b.color), enabled: b.enabled === 'on', position: str(b.position),
  });
  function loadEgg(req, res, next) {
    const egg = catalog.getEgg(req.guild.id, /^\d{1,9}$/.test(req.params.eid) ? req.params.eid : null);
    if (!egg) return res.status(404).render('error', { message: 'Œuf introuvable.' });
    req.egg = egg;
    next();
  }
  app.post('/guild/:guildId/pets/eggs/new', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const gid = req.guild.id;
    const parsed = catalog.parseEgg(eggFromBody(req.body), { guildId: gid });
    if (!parsed.ok) return back(req, res, `${base(gid)}/eggs`, 'error', parsed.reason);
    const r = catalog.createEgg(gid, parsed.egg);
    back(req, res, r.ok ? `${base(gid)}/eggs#egg-${r.id}` : `${base(gid)}/eggs`, r.ok ? 'success' : 'error', r.ok ? 'Œuf créé ✅ Choisis maintenant ce qu’il contient.' : r.reason);
  });
  app.post('/guild/:guildId/pets/eggs/:eid', requireLogin, writeLimiter, requireGuildAdmin, loadEgg, (req, res) => {
    const gid = req.guild.id;
    const url = `${base(gid)}/eggs#egg-${req.egg.id}`;
    const parsed = catalog.parseEgg(eggFromBody(req.body), { guildId: gid, currentId: req.egg.id });
    if (!parsed.ok) return back(req, res, url, 'error', parsed.reason);
    catalog.updateEgg(gid, req.egg.id, parsed.egg);
    // Le contenu est envoyé avec le même formulaire
    const entries = catalog.listSpecies(gid).map((s) => ({ speciesId: s.id, weight: Number(str(req.body[`w_${s.id}`])) || 0 }));
    catalog.setPool(gid, req.egg.id, entries);
    const empty = !catalog.poolOf(req.egg.id).some((p) => p.enabled);
    back(req, res, url, empty ? 'warning' : 'success', empty ? `« ${parsed.egg.name} » enregistré, mais il ne contient aucune espèce active : il ne peut pas être acheté.` : `« ${parsed.egg.name} » enregistré ✅`);
  });
  app.post('/guild/:guildId/pets/eggs/:eid/delete', requireLogin, writeLimiter, requireGuildAdmin, loadEgg, (req, res) => {
    catalog.deleteEgg(req.guild.id, req.egg.id);
    back(req, res, `${base(req.guild.id)}/eggs`, 'success', `« ${req.egg.name} » supprimé. Les œufs déjà achetés éclosent quand même.`);
  });

  // ---------- Dresseurs ----------
  app.get('/guild/:guildId/pets/trainers', requireLogin, requireGuildAdmin, (req, res) => {
    const gid = req.guild.id;
    const trainers = arena.listTrainers(gid).map((t) => ({ ...t, img: imgUrl(gid, t.image), stats: arena.trainerStats(t) }));
    res.render('pets-trainers', common(req, 'petstrainers', { trainers, maxTrainers: arena.MAX_TRAINERS }));
  });
  function loadTrainer(req, res, next) {
    const t = arena.getTrainer(req.guild.id, req.params.tid);
    if (!t) return res.status(404).render('error', { message: 'Dresseur introuvable.' });
    req.trainer = t;
    next();
  }
  const trainerFromBody = (b) => ({
    name: b.name, description: b.description, difficulty: str(b.difficulty), duration: str(b.duration), attempts: str(b.attempts), mode: str(b.mode),
    team: [0, 1, 2, 3, 4, 5].map((n) => ({
      name: b[`t${n}_name`], speciesId: str(b[`t${n}_species`]) || null, stage: str(b[`t${n}_stage`]), level: str(b[`t${n}_level`]),
      atk: str(b[`t${n}_atk`]), def: str(b[`t${n}_def`]), hp: str(b[`t${n}_hp`]), type: b[`t${n}_type`],
    })).filter((m) => str(m.name) || m.speciesId),
    rewards: { win: { coins: str(b.win_coins), exp: str(b.win_exp) }, lose: { coins: str(b.lose_coins), exp: str(b.lose_exp) } },
  });
  function trainerForm(req, res, t) {
    const gid = req.guild.id;
    res.render('pets-trainer-edit', common(req, 'petstrainers', {
      t, img: t ? imgUrl(gid, t.image) : null, species: catalog.listSpecies(gid), textChannels: postable(req.guild),
      stats: t ? arena.trainerStats(t) : null, typeEmoji: catalog.typeEmoji,
      panelUrl: t?.message_id && t.channel_id ? `https://discord.com/channels/${gid}/${t.channel_id}/${t.message_id}` : null,
      winners: t ? arena.trainerStats(t).winners.map((u) => nameOf(req.guild, u)) : [],
    }));
  }
  app.get('/guild/:guildId/pets/trainers/new', requireLogin, requireGuildAdmin, (req, res) => trainerForm(req, res, null));
  app.post('/guild/:guildId/pets/trainers/new', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const gid = req.guild.id;
    const parsed = arena.parseTrainer(gid, trainerFromBody(req.body));
    if (!parsed.ok) return back(req, res, `${base(gid)}/trainers/new`, 'error', parsed.reason);
    const r = arena.createTrainer(gid, parsed.trainer);
    back(req, res, r.ok ? `${base(gid)}/trainers/${r.id}` : `${base(gid)}/trainers`, r.ok ? 'success' : 'error', r.ok ? 'Dresseur créé ✅' : r.reason);
  });
  app.get('/guild/:guildId/pets/trainers/:tid', requireLogin, requireGuildAdmin, loadTrainer, (req, res) => trainerForm(req, res, req.trainer));
  app.post('/guild/:guildId/pets/trainers/:tid', requireLogin, writeLimiter, requireGuildAdmin, loadTrainer, (req, res) => {
    const gid = req.guild.id;
    const url = `${base(gid)}/trainers/${req.trainer.id}`;
    const parsed = arena.parseTrainer(gid, trainerFromBody(req.body));
    if (!parsed.ok) return back(req, res, url, 'error', parsed.reason);
    arena.updateTrainer(gid, req.trainer.id, parsed.trainer);
    refreshPanels(req.guild, 'trainer', req.trainer.id);
    back(req, res, url, 'success', 'Dresseur enregistré ✅');
  });
  app.post('/guild/:guildId/pets/trainers/:tid/launch', requireLogin, strictLimiter, requireGuildAdmin, loadTrainer, async (req, res, next) => {
    try {
      const gid = req.guild.id;
      const url = `${base(gid)}/trainers/${req.trainer.id}`;
      if (!petsCfg.loadConfig(gid).enabled) return back(req, res, url, 'error', 'Active d’abord le système de Pets.');
      const channelId = str(req.body.channelId);
      if (!SNOWFLAKE.test(channelId) || !req.guild.channels.cache.has(channelId)) return back(req, res, url, 'error', 'Choisis un salon.');
      if (req.trainer.status === 'active') arena.endTrainer(gid, req.trainer.id);
      const r = arena.launchTrainer(gid, req.trainer.id, channelId, str(req.body.duration) || null);
      if (!r.ok) return back(req, res, url, 'error', r.reason);
      const posted = await petsDiscord.postPanel(req.guild, 'trainer', r.trainer);
      if (!posted.ok) { arena.endTrainer(gid, req.trainer.id); return back(req, res, url, 'error', posted.reason); }
      back(req, res, url, 'success', `Dresseur lancé sur Discord ✅ (jusqu’au ${new Date(r.trainer.ends_at * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })})`);
    } catch (err) { next(err); }
  });
  app.post('/guild/:guildId/pets/trainers/:tid/end', requireLogin, strictLimiter, requireGuildAdmin, loadTrainer, async (req, res, next) => {
    try {
      const ended = arena.endTrainer(req.guild.id, req.trainer.id);
      if (ended) await petsDiscord.publishTrainerEnd(req.guild, ended);
      back(req, res, `${base(req.guild.id)}/trainers/${req.trainer.id}`, ended ? 'success' : 'error', ended ? 'Dresseur terminé ✅' : 'Ce Dresseur n’est pas en cours.');
    } catch (err) { next(err); }
  });
  app.post('/guild/:guildId/pets/trainers/:tid/delete', requireLogin, writeLimiter, requireGuildAdmin, loadTrainer, (req, res) => {
    arena.deleteTrainer(req.guild.id, req.trainer.id);
    back(req, res, `${base(req.guild.id)}/trainers`, 'success', `« ${req.trainer.name} » supprimé.`);
  });

  // ---------- Boss ----------
  const eventView = (guild, ev) => ({
    ...ev, img: imgUrl(guild.id, ev.image),
    board: arena.contributions(ev.id).slice(0, 10).map((c) => ({ ...c, name: nameOf(guild, c.user_id) })),
    participants: arena.contributions(ev.id).length,
    start: new Date(ev.started_at * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }),
    end: new Date((ev.ended_at || ev.ends_at) * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }),
    url: ev.message_id && ev.channel_id ? `https://discord.com/channels/${guild.id}/${ev.channel_id}/${ev.message_id}` : null,
  });
  app.get('/guild/:guildId/pets/bosses', requireLogin, requireGuildAdmin, (req, res) => {
    const gid = req.guild.id;
    res.render('pets-bosses', common(req, 'petsbosses', {
      bosses: arena.listBosses(gid).map((b) => ({ ...b, img: imgUrl(gid, b.image) })),
      events: arena.listEvents(gid, 15).map((e) => eventView(req.guild, e)),
      live: arena.activeEvent(gid) ? eventView(req.guild, arena.activeEvent(gid)) : null,
      maxBosses: arena.MAX_BOSSES, fr,
    }));
  });
  function loadBoss(req, res, next) {
    const b = arena.getBoss(req.guild.id, req.params.bid);
    if (!b) return res.status(404).render('error', { message: 'Boss introuvable.' });
    req.boss = b;
    next();
  }
  const bossFromBody = (b) => ({
    name: b.name, description: b.description, type: b.type, hp: str(b.hp), atk: str(b.atk), def: str(b.def),
    difficulty: str(b.difficulty), duration: str(b.duration), attempts: str(b.attempts), rounds: str(b.rounds),
    rewards: {
      participation: { coins: str(b.part_coins), exp: str(b.part_exp) },
      attemptExp: str(b.attempt_exp),
      top: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ coins: str(b[`top${n}_coins`]), exp: str(b[`top${n}_exp`]) })),
    },
  });
  function bossForm(req, res, boss) {
    res.render('pets-boss-edit', common(req, 'petsbosses', {
      b: boss, img: boss ? imgUrl(req.guild.id, boss.image) : null, textChannels: postable(req.guild), live: arena.activeEvent(req.guild.id),
    }));
  }
  app.get('/guild/:guildId/pets/bosses/new', requireLogin, requireGuildAdmin, (req, res) => bossForm(req, res, null));
  app.post('/guild/:guildId/pets/bosses/new', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const gid = req.guild.id;
    const parsed = arena.parseBoss(gid, bossFromBody(req.body));
    if (!parsed.ok) return back(req, res, `${base(gid)}/bosses/new`, 'error', parsed.reason);
    const r = arena.createBoss(gid, parsed.boss);
    back(req, res, r.ok ? `${base(gid)}/bosses/${r.id}` : `${base(gid)}/bosses`, r.ok ? 'success' : 'error', r.ok ? 'Boss créé ✅ Ajoute-lui une image puis invoque-le.' : r.reason);
  });
  app.get('/guild/:guildId/pets/bosses/:bid', requireLogin, requireGuildAdmin, loadBoss, (req, res) => bossForm(req, res, req.boss));
  app.post('/guild/:guildId/pets/bosses/:bid', requireLogin, writeLimiter, requireGuildAdmin, loadBoss, (req, res) => {
    const gid = req.guild.id;
    const url = `${base(gid)}/bosses/${req.boss.id}`;
    const parsed = arena.parseBoss(gid, bossFromBody(req.body));
    if (!parsed.ok) return back(req, res, url, 'error', parsed.reason);
    arena.updateBoss(gid, req.boss.id, parsed.boss);
    back(req, res, url, 'success', 'Boss enregistré ✅ (un Boss déjà invoqué garde ses anciennes caractéristiques)');
  });
  app.post('/guild/:guildId/pets/bosses/:bid/summon', requireLogin, strictLimiter, requireGuildAdmin, loadBoss, async (req, res, next) => {
    try {
      const gid = req.guild.id;
      const url = `${base(gid)}/bosses/${req.boss.id}`;
      const channelId = str(req.body.channelId);
      if (!SNOWFLAKE.test(channelId) || !req.guild.channels.cache.has(channelId)) return back(req, res, url, 'error', 'Choisis un salon.');
      const r = arena.summonBoss(gid, req.boss.id, channelId, str(req.body.duration) || null);
      if (!r.ok) return back(req, res, url, 'error', r.reason);
      const posted = await petsDiscord.postPanel(req.guild, 'boss', r.event);
      if (!posted.ok) { arena.finishBoss(gid, r.event.id, 'cancelled'); return back(req, res, url, 'error', posted.reason); }
      back(req, res, `${base(gid)}/bosses`, 'success', `${req.boss.name} est invoqué sur Discord ✅`);
    } catch (err) { next(err); }
  });
  app.post('/guild/:guildId/pets/bosses/:bid/delete', requireLogin, writeLimiter, requireGuildAdmin, loadBoss, (req, res) => {
    arena.deleteBoss(req.guild.id, req.boss.id);
    back(req, res, `${base(req.guild.id)}/bosses`, 'success', `« ${req.boss.name} » supprimé (historique conservé).`);
  });
  app.post('/guild/:guildId/pets/events/:evid/end', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const gid = req.guild.id;
      const status = ['won', 'failed', 'cancelled'].includes(str(req.body.status)) ? str(req.body.status) : 'failed';
      const fin = arena.finishBoss(gid, req.params.evid, status);
      if (fin) await petsDiscord.publishBossEnd(req.guild, fin);
      back(req, res, `${base(gid)}/bosses`, fin ? 'success' : 'error', fin ? 'Événement terminé ✅' : 'Cet événement n’est pas en cours.');
    } catch (err) { next(err); }
  });
  app.post('/guild/:guildId/pets/events/:evid/delete', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const ev = arena.getEvent(req.guild.id, req.params.evid);
    if (ev?.status === 'active') return back(req, res, `${base(req.guild.id)}/bosses`, 'error', 'Termine d’abord cet événement.');
    const ok = arena.deleteEvent(req.guild.id, req.params.evid);
    back(req, res, `${base(req.guild.id)}/bosses`, ok ? 'success' : 'error', ok ? 'Événement retiré de l’historique.' : 'Événement introuvable.');
  });
};
