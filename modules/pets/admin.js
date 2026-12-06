// Commande /admin : gestion des espèces, œufs, Dresseurs, Boss et réglages depuis Discord.
// Le dashboard offre les mêmes réglages en plus complet (statistiques de chaque forme, contenu des œufs…).
const { MessageFlags, EmbedBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const { loadConfig, saveConfig, RARITIES, STAGES } = require('./config');
const catalog = require('./catalog');
const pets = require('./pets');
const incubator = require('./incubator');
const arena = require('./arena');
const images = require('./images');
const ui = require('./ui');
const interactions = require('./interactions');

const EPH = MessageFlags.Ephemeral;
const dashUrl = (guildId, path = '') => `${process.env.DASHBOARD_URL || 'le dashboard'}${process.env.DASHBOARD_URL ? `/guild/${guildId}/pets${path}` : ''}`;
const ok = (text) => ({ embeds: [new EmbedBuilder().setColor(ui.GOOD).setDescription(text)], allowedMentions: { parse: [] } });
const ko = (text) => ({ embeds: [new EmbedBuilder().setColor(ui.BAD).setDescription(`❌ ${text}`)], allowedMentions: { parse: [] } });

// ---------- Autocomplétion ----------
function autocomplete(i) {
  const f = i.options.getFocused(true);
  const ql = String(f.value || '').toLowerCase();
  const match = (s) => !ql || s.toLowerCase().includes(ql);
  let list = [];
  switch (f.name) {
    case 'espece':
      list = catalog.listSpecies(i.guildId).map((s) => ({ name: `${RARITIES[s.rarity]?.emoji || ''} ${s.name} (${s.key})${s.enabled ? '' : ' — désactivée'}`, value: String(s.id) }));
      break;
    case 'oeuf':
      list = catalog.listEggs(i.guildId).map((e) => ({ name: `${e.emoji || '🥚'} ${e.name} (${e.key}) — ${e.price}`, value: String(e.id) }));
      break;
    case 'dresseur':
      list = arena.listTrainers(i.guildId).map((t) => ({ name: `${t.status === 'active' ? '🟢' : t.status === 'ended' ? '⚪' : '📝'} ${t.name} · ${t.team.length} Pet(s)`, value: String(t.id) }));
      break;
    case 'boss':
      list = arena.listBosses(i.guildId).map((b) => ({ name: `👹 ${b.name} · ${b.hp} PV`, value: String(b.id) }));
      break;
    case 'pet': {
      const owner = i.options.get('membre')?.value;
      list = owner ? interactions.petChoices(i.guildId, owner, '') : [];
      break;
    }
    default:
  }
  return i.respond(list.filter((c) => match(c.name)).slice(0, 25).map((c) => ({ name: ui.cut(c.name, 100), value: c.value })));
}

// Pièce jointe -> image enregistrée (null si aucune)
async function imageOption(i, name) {
  const att = i.options.getAttachment(name);
  if (!att) return null;
  if (att.contentType && !/^image\/(png|jpe?g|webp|gif)$/.test(att.contentType)) throw new Error(`${name} : PNG, JPG, WebP ou GIF uniquement.`);
  return images.saveFromUrl(i.guildId, att.url);
}

function eventChannel(i) {
  const cfg = loadConfig(i.guildId);
  const picked = i.options.getChannel('salon');
  return picked?.id || cfg.eventsChannelId || i.channelId;
}

// ---------- Espèces ----------
// Formulaire « à plat » pour réutiliser la validation du dashboard
function speciesRaw(sp) {
  return {
    key: sp.key, name: sp.name, description: sp.description, type: sp.type, rarity: sp.rarity,
    evo1Level: sp.evo1_level ?? '', evo2Level: sp.evo2_level ?? '', enabled: Boolean(sp.enabled),
    forms: Object.fromEntries([0, 1, 2, 3].map((s) => [s, { ...(sp.forms[s] || { name: '', atk: '', def: '', hp: '' }) }])),
  };
}

async function petGroup(i, sub) {
  const g = i.guildId;
  switch (sub) {
    case 'creer': {
      const rarity = i.options.getString('rarete') || 'common';
      const stats = catalog.suggestStats(rarity);
      const raw = {
        name: i.options.getString('nom', true), key: i.options.getString('identifiant') || '',
        description: i.options.getString('description') || '', type: i.options.getString('type') || '', rarity,
        forms: {
          0: { name: '' },
          1: { name: i.options.getString('nom', true), ...stats[1] },
          2: { name: i.options.getString('nom_evo1') || '', ...stats[2] },
          3: { name: i.options.getString('nom_evo2') || '', ...stats[3] },
        },
      };
      const parsed = catalog.parseSpecies(raw, { guildId: g });
      if (!parsed.ok) return i.editReply(ko(parsed.reason));
      const r = catalog.createSpecies(g, parsed);
      if (!r.ok) return i.editReply(ko(r.reason));
      const warnings = [];
      for (const [opt, stage] of [['image_oeuf', 0], ['image_base', 1], ['image_evo1', 2], ['image_evo2', 3]]) {
        try {
          const file = await imageOption(i, opt);
          if (file) catalog.setFormImage(g, r.id, stage, file);
        } catch (err) { warnings.push(err.message); }
      }
      const egg = i.options.getString('oeuf');
      if (egg && catalog.getEgg(g, egg)) catalog.setSpeciesEggs(g, r.id, { ...catalog.eggsOfSpecies(r.id), [catalog.getEgg(g, egg).id]: i.options.getNumber('poids') || 1 });
      const sp = catalog.getSpecies(g, r.id);
      return i.editReply(ok([
        `✅ Espèce **${sp.name}** créée (\`${sp.key}\`, ${RARITIES[sp.rarity].label}).`,
        `Formes : ${[1, 2, 3].filter((s) => catalog.hasForm(sp, s)).map((s) => `${STAGES[s]} « ${sp.forms[s].name} »`).join(' → ')}`,
        'Stats proposées selon la rareté ; ajuste-les avec `/admin pet modifier` ou dans le dashboard.',
        egg ? '' : '⚠️ Elle n’est dans aucun œuf : ajoute-la avec l’option `oeuf` de `/admin pet modifier`.',
        warnings.length ? `⚠️ ${warnings.join(' ')}` : '',
      ].filter(Boolean).join('\n')));
    }
    case 'modifier': {
      const sp = catalog.getSpecies(g, i.options.getString('espece', true));
      if (!sp) return i.editReply(ko('Espèce introuvable.'));
      const raw = speciesRaw(sp);
      const set = (k, v) => { if (v !== null && v !== undefined) raw[k] = v; };
      set('name', i.options.getString('nom'));
      set('description', i.options.getString('description'));
      set('type', i.options.getString('type'));
      set('rarity', i.options.getString('rarete'));
      set('enabled', i.options.getBoolean('active'));
      const stage = i.options.getInteger('forme');
      const touchesForm = ['nom_forme', 'atk', 'def', 'pv', 'niveau_evolution'].some((k) => i.options.get(k)) || i.options.getAttachment('image');
      if (touchesForm && stage === null) return i.editReply(ko('Précise la `forme` à modifier (œuf, base, évolution 1 ou 2).'));
      if (stage !== null) {
        const f = raw.forms[stage];
        // Nouvelle évolution : on part des stats proposées pour sa rareté
        if (stage >= 1 && !f.name) Object.assign(f, catalog.suggestStats(raw.rarity)[stage]);
        if (i.options.getString('nom_forme') !== null) f.name = i.options.getString('nom_forme');
        if (i.options.getInteger('atk') !== null) f.atk = i.options.getInteger('atk');
        if (i.options.getInteger('def') !== null) f.def = i.options.getInteger('def');
        if (i.options.getInteger('pv') !== null) f.hp = i.options.getInteger('pv');
        const lvl = i.options.getInteger('niveau_evolution');
        if (lvl !== null && stage === 2) raw.evo1Level = lvl;
        if (lvl !== null && stage === 3) raw.evo2Level = lvl;
      }
      const parsed = catalog.parseSpecies(raw, { guildId: g, currentId: sp.id });
      if (!parsed.ok) return i.editReply(ko(parsed.reason));
      catalog.updateSpecies(g, sp.id, parsed);
      const warnings = [];
      if (stage !== null) {
        try {
          const file = await imageOption(i, 'image');
          if (file) catalog.setFormImage(g, sp.id, stage, file);
        } catch (err) { warnings.push(err.message); }
      }
      const eggRef = i.options.getString('oeuf');
      if (eggRef) {
        const egg = catalog.getEgg(g, eggRef);
        if (!egg) warnings.push('Œuf introuvable.');
        else catalog.setSpeciesEggs(g, sp.id, { ...catalog.eggsOfSpecies(sp.id), [egg.id]: i.options.getNumber('poids') ?? 1 });
      }
      const n = pets.recalc(g, sp.id);
      const fresh = catalog.getSpecies(g, sp.id);
      const formLines = [0, 1, 2, 3].filter((s) => s === 0 || catalog.hasForm(fresh, s)).map((s) => {
        const f = fresh.forms[s] || {};
        return s === 0 ? `🥚 ${f.name || 'Œuf'}${f.image ? ' 🖼️' : ''}` : `**${STAGES[s]}** · ${f.name}${f.image ? ' 🖼️' : ''} — ⚔️ ${f.atk} · 🛡️ ${f.def} · ❤️ ${f.hp}${s > 1 ? ` · niv. ${catalog.evoLevel(fresh, s, loadConfig(g))}` : ''}`;
      });
      const inEggs = Object.entries(catalog.eggsOfSpecies(sp.id)).map(([id, w]) => `${catalog.getEgg(g, id)?.name} (poids ${w})`);
      return i.editReply(ok([
        `✅ **${fresh.name}** mise à jour${n ? ` (${n} Pet(s) recalculé(s))` : ''}.`,
        ...formLines,
        `Œufs : ${inEggs.join(', ') || 'aucun'}`,
        warnings.length ? `⚠️ ${warnings.join(' ')}` : '',
      ].filter(Boolean).join('\n')));
    }
    case 'supprimer': {
      const sp = catalog.getSpecies(g, i.options.getString('espece', true));
      if (!sp) return i.editReply(ko('Espèce introuvable.'));
      const count = catalog.countPetsOfSpecies(sp.id);
      if (!i.options.getBoolean('confirmer')) {
        return i.editReply(ko(`Supprimer **${sp.name}** effacera aussi **${count}** Pet(s) de membres. Relance la commande avec \`confirmer: True\`.`));
      }
      const r = catalog.deleteSpecies(g, sp.id);
      return i.editReply(ok(`🗑️ **${sp.name}** supprimée (${r.pets} Pet(s) retiré(s) aux membres).`));
    }
    case 'donner': {
      const user = i.options.getUser('membre', true);
      if (user.bot) return i.editReply(ko('Les bots n’ont pas de Pets.'));
      const sp = catalog.getSpecies(g, i.options.getString('espece', true));
      if (!sp) return i.editReply(ko('Espèce introuvable.'));
      const p = pets.createPet(g, user.id, sp, { origin: 'admin', level: i.options.getInteger('niveau') || 1, stage: i.options.getInteger('forme') || 1 });
      if (!p) return i.editReply(ko('Ce membre a déjà trop de Pets.'));
      return i.editReply(ok(`🎁 <@${user.id}> reçoit **${pets.displayName(sp, p)}** (niv. ${p.level}, Pet #${p.id}).`));
    }
    case 'retirer': {
      const user = i.options.getUser('membre', true);
      const p = pets.getPet(g, String(i.options.getString('pet', true)).replace(/^#/, ''));
      if (!p || p.user_id !== user.id) return i.editReply(ko('Ce Pet n’appartient pas à ce membre.'));
      const sp = catalog.getSpecies(g, p.species_id);
      pets.deletePet(g, p.id);
      // Le membre garde un Pet actif s'il en a encore
      const rest = pets.listPets(g, user.id);
      if (p.team_slot === 1 && rest.length && !pets.activePet(g, user.id)) pets.setTeamSlot(g, user.id, rest[0].id, 1);
      return i.editReply(ok(`🗑️ **${pets.displayName(sp, p)}** (Pet #${p.id}) retiré à <@${user.id}>.`));
    }
    default: return undefined;
  }
}

// ---------- Œufs ----------
async function eggGroup(i, sub) {
  const g = i.guildId;
  if (sub === 'donner') {
    const user = i.options.getUser('membre', true);
    const egg = catalog.getEgg(g, i.options.getString('oeuf', true));
    if (!egg) return i.editReply(ko('Œuf introuvable.'));
    const r = incubator.addEgg(g, user.id, egg);
    if (!r.ok) return i.editReply(ko(r.reason));
    return i.editReply(ok(`🎁 <@${user.id}> reçoit un **${egg.name}** (${r.status === 'incubating' ? 'en incubation' : 'en réserve'}).`));
  }
  const current = sub === 'modifier' ? catalog.getEgg(g, i.options.getString('oeuf', true)) : null;
  if (sub === 'modifier' && !current) return i.editReply(ko('Œuf introuvable.'));
  const pick = (name, getter, fallback) => { const v = getter(name); return v === null || v === undefined ? fallback : v; };
  const s = (n) => i.options.getString(n);
  const n = (n2) => i.options.getInteger(n2);
  const raw = {
    name: pick('nom', s, current?.name), key: pick('identifiant', s, current?.key || ''),
    emoji: pick('emoji', s, current?.emoji || '🥚'), description: pick('description', s, current?.description || ''),
    price: pick('prix', n, current?.price ?? 0), messages: pick('messages', n, current?.messages ?? 100),
    color: pick('couleur', s, current?.color || '#8b4fd0'), enabled: pick('en_vente', (x) => i.options.getBoolean(x), current ? Boolean(current.enabled) : true),
    position: current?.position ?? 0,
  };
  const parsed = catalog.parseEgg(raw, { guildId: g, currentId: current?.id ?? null });
  if (!parsed.ok) return i.editReply(ko(parsed.reason));
  let id = current?.id;
  if (current) catalog.updateEgg(g, id, parsed.egg);
  else {
    const r = catalog.createEgg(g, parsed.egg);
    if (!r.ok) return i.editReply(ko(r.reason));
    id = r.id;
  }
  let warn = '';
  try {
    const file = await imageOption(i, 'image');
    if (file) catalog.setEggImage(g, id, file);
  } catch (err) { warn = `\n⚠️ ${err.message}`; }
  const egg = catalog.getEgg(g, id);
  const pool = catalog.poolOf(id).filter((p) => p.enabled);
  return i.editReply(ok([
    `✅ ${egg.emoji || '🥚'} **${egg.name}** ${current ? 'mis à jour' : 'créé'} : ${ui.money(g, egg.price)}, ${egg.messages} messages, ${egg.enabled ? 'en vente' : 'masqué'}.`,
    pool.length ? `Contenu : ${pool.map((p) => `${p.name} ${p.percent.toFixed(1)} %`).join(', ')}` : '⚠️ Cet œuf est vide : ajoute des espèces avec `/admin pet modifier espece:… oeuf:…` ou dans le dashboard.',
  ].join('\n') + warn));
}

// ---------- Réglages ----------
async function configGroup(i) {
  const g = i.guildId;
  const cfg = loadConfig(g);
  const changes = [];
  const b = i.options.getBoolean('activer');
  if (b !== null) { cfg.enabled = b; changes.push(b ? 'système activé' : 'système désactivé'); }
  const ann = i.options.getChannel('salon_annonces');
  if (ann) { cfg.announceChannelId = ann.id; changes.push(`annonces dans <#${ann.id}>`); }
  const evc = i.options.getChannel('salon_evenements');
  if (evc) { cfg.eventsChannelId = evc.id; changes.push(`événements dans <#${evc.id}>`); }
  const duelCh = i.options.getChannel('salon_duels');
  if (duelCh) { cfg.pvp.channelIds = [duelCh.id]; changes.push(`duels seulement dans <#${duelCh.id}>`); }
  if (i.options.getBoolean('duels_partout')) { cfg.pvp.channelIds = []; changes.push('duels autorisés partout'); }
  const cd = i.options.getInteger('delai');
  if (cd !== null) { cfg.incubation.cooldown = cd; changes.push(`délai entre messages : ${cd} s`); }
  const ml = i.options.getInteger('longueur_min');
  if (ml !== null) { cfg.incubation.minLength = ml; changes.push(`longueur minimum : ${ml}`); }
  const mi = i.options.getInteger('oeufs_actifs');
  if (mi !== null) { cfg.incubation.maxIncubating = mi; changes.push(`œufs en incubation : ${mi}`); }
  if (changes.length) saveConfig(g, cfg);
  const c = loadConfig(g);
  const embed = new EmbedBuilder()
    .setColor(ui.COLOR)
    .setTitle('🐾 Réglages des Pets')
    .setDescription(changes.length ? `✅ ${changes.join(' · ')}` : 'Aucun changement. Voici les réglages actuels :')
    .addFields(
      { name: 'État', value: c.enabled ? '🟢 Activé' : '🔴 Désactivé', inline: true },
      { name: 'Annonces', value: c.announceChannelId ? `<#${c.announceChannelId}>` : 'Salon du message', inline: true },
      { name: 'Événements', value: c.eventsChannelId ? `<#${c.eventsChannelId}>` : 'Salon de la commande', inline: true },
      { name: 'Incubation', value: `${c.incubation.cooldown} s entre messages · ${c.incubation.minLength} caractères min · ${c.incubation.maxIncubating} œuf(s) actif(s) · réserve ${c.incubation.maxStored}` },
      { name: 'Niveaux', value: `max ${c.levels.maxLevel} · EXP ${c.levels.expBase} (+${c.levels.expStep}/niv.) · +${c.levels.growth.atk} ATK, +${c.levels.growth.def} DEF, +${c.levels.growth.hp} PV par niveau · évolutions ${c.levels.evo1}/${c.levels.evo2}` },
      { name: 'Duels', value: c.pvp.channelIds.length ? c.pvp.channelIds.map((id) => `<#${id}>`).join(', ') : 'Tous les salons', inline: true },
      { name: 'PvP', value: `EXP ${c.pvp.exp.win}/${c.pvp.exp.lose}/${c.pvp.exp.draw} · coins ${c.pvp.coins.win}/${c.pvp.coins.lose}/${c.pvp.coins.draw} (V/D/N)` },
      { name: 'Tout le reste', value: `Dans le dashboard : ${dashUrl(g)}` },
    );
  if (changes.some((x) => x.startsWith('système')) || ml !== null || cd !== null) pets.recalc(g);
  return i.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}

// ---------- Dresseurs ----------
// « flamouche:12, herbinou:8 » -> équipe (clé ou nom d'espèce : niveau)
function parseTeamText(g, text) {
  const out = [];
  for (const part of String(text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [ref, lvl] = part.split(':').map((s) => s.trim());
    const sp = catalog.getSpecies(g, ref) || catalog.listSpecies(g).find((s) => s.name.toLowerCase() === ref.toLowerCase());
    if (!sp) return { error: `Espèce inconnue : « ${ref} ».` };
    const level = Number(lvl) || 5;
    const cfg = loadConfig(g);
    const stage = catalog.hasForm(sp, 3) && level >= catalog.evoLevel(sp, 3, cfg) ? 3 : catalog.hasForm(sp, 2) && level >= catalog.evoLevel(sp, 2, cfg) ? 2 : 1;
    out.push({ speciesId: sp.id, level, stage });
  }
  return { team: out };
}

async function trainerGroup(i, sub) {
  const g = i.guildId;
  if (sub === 'creer') {
    const team = parseTeamText(g, i.options.getString('equipe', true));
    if (team.error) return i.editReply(ko(`${team.error} Format : \`espece:niveau, espece:niveau\`.`));
    const parsed = arena.parseTrainer(g, {
      name: i.options.getString('nom', true), description: i.options.getString('description') || '',
      difficulty: i.options.getInteger('difficulte') || 1, team: team.team, mode: i.options.getString('combat') || 'auto',
      duration: i.options.getInteger('duree') ?? '', attempts: i.options.getInteger('tentatives') ?? '',
      rewards: {
        win: { coins: i.options.getInteger('coins_victoire') || 0, exp: i.options.getInteger('exp_victoire') || 0 },
        lose: { coins: i.options.getInteger('coins_defaite') || 0, exp: i.options.getInteger('exp_defaite') || 0 },
      },
    });
    if (!parsed.ok) return i.editReply(ko(parsed.reason));
    const r = arena.createTrainer(g, parsed.trainer);
    if (!r.ok) return i.editReply(ko(r.reason));
    let warn = '';
    try { const f = await imageOption(i, 'image'); if (f) arena.setTrainerImage(g, r.id, f); } catch (err) { warn = `\n⚠️ ${err.message}`; }
    const t = arena.getTrainer(g, r.id);
    return i.editReply(ok(`✅ Dresseur **${t.name}** créé avec ${t.team.length} Pet(s). Lance-le avec \`/admin dresseur lancer\`.${warn}`));
  }
  const t = arena.getTrainer(g, i.options.getString('dresseur', true));
  if (!t) return i.editReply(ko('Dresseur introuvable.'));
  if (sub === 'lancer') {
    if (!loadConfig(g).enabled) return i.editReply(ko('Active d’abord le système de Pets.'));
    if (t.status === 'active') arena.endTrainer(g, t.id);
    const r = arena.launchTrainer(g, t.id, eventChannel(i), i.options.getInteger('duree'));
    if (!r.ok) return i.editReply(ko(r.reason));
    const posted = await interactions.postPanel(i.guild, 'trainer', r.trainer);
    if (!posted.ok) { arena.endTrainer(g, t.id); return i.editReply(ko(posted.reason)); }
    return i.editReply(ok(`🧢 **${t.name}** est lancé jusqu’à <t:${r.trainer.ends_at}:f> : ${posted.url}`));
  }
  if (sub === 'terminer') {
    const ended = arena.endTrainer(g, t.id);
    if (!ended) return i.editReply(ko('Ce Dresseur n’est pas en cours.'));
    await interactions.publishTrainerEnd(i.guild, ended);
    return i.editReply(ok(`🏁 **${t.name}** est terminé.`));
  }
  return undefined;
}

// ---------- Boss ----------
// « 500/200, 300/100 » -> [{ coins: 500, exp: 200 }, …]
const parseTop = (text) => String(text || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 10)
  .map((s) => { const [c, e] = s.split('/').map((x) => Number(x) || 0); return { coins: c, exp: e }; });

async function bossGroup(i, sub) {
  const g = i.guildId;
  if (sub === 'creer') {
    const parsed = arena.parseBoss(g, {
      name: i.options.getString('nom', true), description: i.options.getString('description') || '', type: i.options.getString('type') || '',
      hp: i.options.getInteger('pv', true), atk: i.options.getInteger('atk', true), def: i.options.getInteger('def', true),
      difficulty: i.options.getInteger('difficulte') || 3, duration: i.options.getInteger('duree') ?? '',
      attempts: i.options.getInteger('tentatives') ?? '', rounds: i.options.getInteger('tours') ?? '',
      rewards: {
        participation: { coins: i.options.getInteger('coins_participation') || 0, exp: i.options.getInteger('exp_participation') || 0 },
        top: parseTop(i.options.getString('recompenses_top')),
        attemptExp: i.options.getInteger('exp_attaque') || 0,
      },
    });
    if (!parsed.ok) return i.editReply(ko(parsed.reason));
    const r = arena.createBoss(g, parsed.boss);
    if (!r.ok) return i.editReply(ko(r.reason));
    let warn = '';
    try { const f = await imageOption(i, 'image'); if (f) arena.setBossImage(g, r.id, f); } catch (err) { warn = `\n⚠️ ${err.message}`; }
    return i.editReply(ok(`✅ Boss **${parsed.boss.name}** créé (${ui.fr(parsed.boss.hp)} PV). Invoque-le avec \`/admin boss invoquer\`.${warn}`));
  }
  if (sub === 'terminer') {
    const ev = arena.activeEvent(g);
    if (!ev) return i.editReply(ko('Aucun Boss en cours.'));
    const status = i.options.getString('issue') || 'failed';
    const fin = arena.finishBoss(g, ev.id, status);
    if (!fin) return i.editReply(ko('Impossible de terminer cet événement.'));
    await interactions.publishBossEnd(i.guild, fin);
    return i.editReply(ok(`🏁 **${ev.name}** terminé (${{ won: 'victoire, récompenses distribuées', failed: 'échec', cancelled: 'annulé' }[status]}).`));
  }
  const b = arena.getBoss(g, i.options.getString('boss', true));
  if (!b) return i.editReply(ko('Boss introuvable.'));
  if (sub === 'invoquer') {
    const r = arena.summonBoss(g, b.id, eventChannel(i), i.options.getInteger('duree'));
    if (!r.ok) return i.editReply(ko(r.reason));
    const posted = await interactions.postPanel(i.guild, 'boss', r.event);
    if (!posted.ok) { arena.finishBoss(g, r.event.id, 'cancelled'); return i.editReply(ko(posted.reason)); }
    return i.editReply(ok(`👹 **${b.name}** est invoqué jusqu’à <t:${r.event.ends_at}:f> : ${posted.url}`));
  }
  if (sub === 'supprimer') {
    arena.deleteBoss(g, b.id);
    return i.editReply(ok(`🗑️ Boss **${b.name}** supprimé (l’historique des événements est conservé).`));
  }
  return undefined;
}

// Le panneau de la boutique sur Discord liste les œufs : on le met à jour après un changement
function refreshShop(i) {
  require('../shopDiscord').refreshPanel(i.guild).catch(() => {});
}

async function run(i) {
  if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return i.reply({ content: '⛔ Tu n’as pas la permission d’utiliser cette commande.', flags: EPH });
  }
  const group = i.options.getSubcommandGroup();
  const sub = i.options.getSubcommand();
  await i.deferReply({ flags: EPH });
  try {
    switch (group) {
      case 'pet': return await petGroup(i, sub);
      case 'oeuf': return await eggGroup(i, sub).finally(() => refreshShop(i));
      case 'pets': return await configGroup(i).finally(() => refreshShop(i));
      case 'dresseur': return await trainerGroup(i, sub);
      case 'boss': return await bossGroup(i, sub);
      default: return i.editReply(ko('Commande inconnue.'));
    }
  } catch (err) {
    console.error('[pets admin]', err);
    return i.editReply(ko(err.message || 'Erreur inattendue.')).catch(() => {});
  }
}

const TEXT_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
module.exports = { run, autocomplete, parseTeamText, parseTop, TEXT_CHANNELS };
