// Commandes /pet, boutons et menus « pet:… », annonces et minuteur des événements
const {
  MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, AttachmentBuilder,
} = require('discord.js');
const { loadConfig, rarityOf, STAGES } = require('./config');
const catalog = require('./catalog');
const pets = require('./pets');
const incubator = require('./incubator');
const arena = require('./arena');
const images = require('./images');
const ui = require('./ui');
const duel = require('./duel');
const items = require('./items');
const { renderScene } = require('./scene');

const EPH = MessageFlags.Ephemeral;
const busy = new Set();          // membres en plein combat (évite les doubles clics)
const handledDuels = new Set();  // invitations déjà traitées
const refreshTimers = new Map(); // mises à jour groupées des panneaux Dresseur / Boss
// Une invitation expire au bout de 10 min max : on oublie ensuite son identifiant
const markDuel = (id) => { handledDuels.add(id); setTimeout(() => handledDuels.delete(id), 15 * 60_000).unref?.(); };

const disabled = (text) => ({ content: text, flags: EPH });
const isEphemeral = (i) => Boolean(i.message?.flags?.has?.(MessageFlags.Ephemeral));
const invokerOf = (i) => i.message?.interactionMetadata?.user?.id || i.message?.interaction?.user?.id || null;

// Sur un message que lui seul voit : on le modifie ; sinon on répond en privé
async function show(i, payload, { owner = null } = {}) {
  const mine = isEphemeral(i) || (owner ? owner === i.user.id && invokerOf(i) === i.user.id : invokerOf(i) === i.user.id);
  if (mine) return i.update(payload);
  return i.reply({ ...payload, flags: EPH });
}

function enabledOrReply(i) {
  const cfg = loadConfig(i.guildId);
  if (cfg.enabled) return cfg;
  i.reply(disabled('🐾 Le système de Pets n’est pas activé sur ce serveur.')).catch(() => {});
  return null;
}

// ---------- Annonces ----------
async function announceChannel(guild, fallback) {
  const cfg = loadConfig(guild.id);
  if (cfg.announceChannelId) {
    const ch = await guild.channels.fetch(cfg.announceChannelId).catch(() => null);
    if (ui.canPost(ch)) return ch;
  }
  return ui.canPost(fallback) ? fallback : null;
}

// Appelé à chaque message : fait avancer l'œuf, annonce les éclosions
async function onMessage(message) {
  const hatches = await incubator.handleMessage(message);
  for (const h of hatches) {
    const ch = await announceChannel(message.guild, message.channel);
    if (ch) await ch.send(ui.hatchAnnounce(message.guild, message.author.id, h)).catch((err) => console.error('[pets] éclosion :', err.message));
  }
}

// ---------- Autocomplétion ----------
function petChoices(guildId, userId, query) {
  const ql = String(query || '').toLowerCase();
  return pets.listPets(guildId, userId)
    .map((p) => {
      const sp = catalog.getSpecies(guildId, p.species_id);
      return { name: ui.cut(`${pets.displayName(sp, p)} · Niv. ${p.level} · #${p.id}`, 100), value: String(p.id) };
    })
    .filter((c) => !ql || c.name.toLowerCase().includes(ql))
    .slice(0, 25);
}

async function autocomplete(i) {
  const focused = i.options.getFocused(true);
  if (focused.name === 'pet') {
    const owner = i.options.get('membre')?.value || i.user.id;
    return i.respond(petChoices(i.guildId, owner, focused.value));
  }
  return i.respond([]);
}

// Le Pet choisi dans une option (identifiant), seulement s'il appartient à ce membre
function petOption(i, userId, name = 'pet') {
  const raw = i.options.getString(name);
  const p = pets.getPet(i.guildId, String(raw || '').replace(/^#/, ''));
  if (p && p.user_id === userId) return p;
  // Saisie libre : on cherche par nom
  const ql = String(raw || '').toLowerCase();
  return pets.listPets(i.guildId, userId).find((x) => {
    const sp = catalog.getSpecies(i.guildId, x.species_id);
    return ql && pets.displayName(sp, x).toLowerCase().includes(ql);
  }) || null;
}

// ---------- Sac (potions) ----------
function bagView(guild, userId) {
  const bag = items.list(guild.id, userId);
  const embed = new EmbedBuilder()
    .setColor(ui.COLOR)
    .setTitle('🎒 Ton sac')
    .setDescription(bag.length
      ? bag.map((it) => `${it.emoji || '🧪'} **${it.name}** ×${it.qty}\n-# ${items.effectText(it.effect)}`).join('\n\n').slice(0, 4000)
      : '*Ton sac est vide.* Les potions s’achètent dans la boutique du serveur.')
    .setFooter({ text: 'Duel et Dresseur au tour par tour : bouton « Objet » · Boss et Dresseur automatique : choix avant le combat' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('shop:open').setLabel('Ouvrir la boutique').setEmoji('🛒').setStyle(ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row] };
}

// ---------- /pet ----------
async function runPetCommand(i) {
  const sub = i.options.getSubcommand();
  if (!enabledOrReply(i)) return undefined;
  const guild = i.guild;
  await guild.members.fetch(i.user.id).catch(() => null);

  switch (sub) {
    case 'boutique': return i.reply({ ...ui.shopView(guild, i.user.id), flags: EPH });
    case 'incubateur': return i.reply({ ...ui.incubatorView(guild, i.user.id), flags: EPH });
    case 'sac': return i.reply({ ...bagView(guild, i.user.id), flags: EPH });
    case 'collection': {
      const user = i.options.getUser('membre') || i.user;
      if (user.bot) return i.reply(disabled('🤖 Les bots n’ont pas de Pets.'));
      await guild.members.fetch(user.id).catch(() => null);
      return i.reply(ui.collectionView(guild, user.id, i.user.id, (i.options.getInteger('page') || 1) - 1));
    }
    case 'voir': {
      const user = i.options.getUser('membre') || i.user;
      await guild.members.fetch(user.id).catch(() => null);
      const p = i.options.getString('pet') ? petOption(i, user.id) : pets.activePet(i.guildId, user.id);
      if (!p) return i.reply(disabled(i.options.getString('pet') ? '❌ Pet introuvable.' : '❌ Aucun Pet actif. Précise le Pet à afficher.'));
      return i.reply(ui.petCard(guild, p, { viewerId: i.user.id }));
    }
    case 'equipe': {
      const p = i.options.getString('pet') ? petOption(i, i.user.id) : null;
      if (i.options.getString('pet') && !p) return i.reply(disabled('❌ Ce Pet ne t’appartient pas.'));
      if (p) {
        const r = pets.setTeamSlot(i.guildId, i.user.id, p.id, i.options.getInteger('place') || 1);
        if (!r.ok) return i.reply(disabled(`❌ ${r.reason}`));
      }
      return i.reply({ ...ui.teamView(guild, i.user.id), flags: EPH });
    }
    case 'evoluer': {
      const p = petOption(i, i.user.id);
      if (!p) return i.reply(disabled('❌ Ce Pet ne t’appartient pas.'));
      return i.reply({ ...evolveConfirm(guild, p), flags: EPH });
    }
    case 'renommer': {
      const p = petOption(i, i.user.id);
      if (!p) return i.reply(disabled('❌ Ce Pet ne t’appartient pas.'));
      pets.rename(i.guildId, i.user.id, p.id, i.options.getString('nom') || '');
      return i.reply({ ...ui.petCard(guild, pets.getPet(i.guildId, p.id), { viewerId: i.user.id }), flags: EPH });
    }
    case 'relacher': {
      const p = petOption(i, i.user.id);
      if (!p) return i.reply(disabled('❌ Ce Pet ne t’appartient pas.'));
      return i.reply({ ...ui.releaseConfirm(guild, p), flags: EPH });
    }
    case 'stats': {
      const user = i.options.getUser('membre') || i.user;
      await guild.members.fetch(user.id).catch(() => null);
      return i.reply(ui.statsView(guild, user.id));
    }
    case 'classement': return i.reply(ui.leaderboardView(guild, i.options.getString('type') || 'level', 0));
    case 'duel': return startDuel(i);
    case 'dresseurs': {
      const list = arena.listTrainers(i.guildId).filter((t) => t.status === 'active' && t.ends_at > Math.floor(Date.now() / 1000));
      if (!list.length) return i.reply(disabled('🧢 Aucun Dresseur n’est disponible pour le moment.'));
      const t = list[0];
      const panel = ui.trainerPanel(guild, t);
      if (list.length > 1) panel.embeds[panel.embeds.length - 1].setFooter({ text: `+ ${list.length - 1} autre(s) Dresseur(s) : ${list.slice(1).map((x) => x.name).join(', ')}` });
      if (list.length > 1) {
        panel.components.push(new ActionRowBuilder().addComponents(list.slice(1, 5).map((x) =>
          new ButtonBuilder().setCustomId(`pet:trv:${x.id}`).setLabel(ui.cut(x.name, 60)).setEmoji('🧢').setStyle(ButtonStyle.Secondary))));
      }
      return i.reply({ ...panel, flags: EPH });
    }
    case 'boss': {
      const ev = arena.activeEvent(i.guildId);
      if (!ev) return i.reply(disabled('👹 Aucun Boss en ce moment.'));
      return i.reply({ ...ui.bossPanel(guild, ev), flags: EPH });
    }
    default: return undefined;
  }
}

// ---------- Évolution ----------
function evolveConfirm(guild, p) {
  const cfg = loadConfig(guild.id);
  const sp = catalog.getSpecies(guild.id, p.species_id);
  const evo = pets.evolutionStatus(cfg, sp, p);
  if (!evo.possible) return ui.notice(`🏁 **${pets.displayName(sp, p)}** a déjà atteint sa forme finale.`, ui.COLOR);
  const after = pets.computeStats(cfg, sp, { ...p, stage: evo.nextStage });
  const embed = new EmbedBuilder()
    .setColor(evo.ready ? ui.GOOD : 0x7a7290)
    .setTitle(`🧬 Évolution de ${pets.displayName(sp, p)}`)
    .setDescription(evo.ready
      ? `**${catalog.formName(sp, p.stage)}** ➜ **${evo.name}** (${STAGES[evo.nextStage]})\nSon niveau, son EXP et son identité sont conservés.`
      : `Il faut atteindre le niveau **${evo.level}** pour évoluer en **${evo.name}** (niveau actuel : ${p.level}).`)
    .addFields(
      { name: '⚔️ ATK', value: `${p.atk} ➜ **${after.atk}**`, inline: true },
      { name: '🛡️ DEF', value: `${p.def} ➜ **${after.def}**`, inline: true },
      { name: '❤️ PV', value: `${p.hp} ➜ **${after.hp}**`, inline: true },
    );
  const img = images.attach(guild.id, sp.forms?.[evo.nextStage]?.image, 'next.png');
  if (img.url && evo.ready) embed.setThumbnail(img.url);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`pet:evoyes:${p.id}`).setLabel('Faire évoluer').setEmoji('🧬').setStyle(ButtonStyle.Success).setDisabled(!evo.ready),
    new ButtonBuilder().setCustomId(`pet:card:${p.id}`).setLabel('Retour à la fiche').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row], files: evo.ready ? img.files : [], attachments: [] };
}

async function doEvolve(i, petId) {
  const r = pets.evolve(i.guildId, i.user.id, petId);
  if (!r.ok) return show(i, ui.notice(`❌ ${r.reason}`));
  const sp = r.species;
  const embed = new EmbedBuilder()
    .setColor(rarityOf(sp.rarity).color)
    .setTitle('🧬 Évolution !')
    .setDescription(`Quoi ? **${r.before.nickname || r.fromName}** évolue !\n<@${i.user.id}>, ton Pet est devenu **${r.toName}** ! ✨`)
    .addFields({ name: 'Nouvelles stats', value: `⚔️ ${r.pet.atk} · 🛡️ ${r.pet.def} · ❤️ ${r.pet.hp} · Niv. ${r.pet.level}` });
  const img = images.attach(i.guildId, sp.forms?.[r.pet.stage]?.image, 'evo.png');
  if (img.url) embed.setImage(img.url);
  await show(i, ui.petCard(i.guild, r.pet, { viewerId: i.user.id }));
  const ch = await announceChannel(i.guild, i.channel);
  if (ch) await ch.send({ embeds: [embed], files: img.files, allowedMentions: { parse: [] } }).catch(() => {});
  return undefined;
}

// ---------- Duels ----------
async function startDuel(i) {
  const cfg = loadConfig(i.guildId);
  // Salon(s) dédié(s) aux duels : un fil compte comme son salon parent
  const allowed = cfg.pvp.channelIds;
  if (allowed.length && !allowed.includes(i.channelId) && !allowed.includes(i.channel?.parentId)) {
    return i.reply(disabled(`⚔️ Les duels se font ${allowed.length > 1 ? 'dans les salons' : 'dans le salon'} ${allowed.map((id) => `<#${id}>`).join(', ')}.`));
  }
  const target = i.options.getUser('membre', true);
  if (target.bot) return i.reply(disabled('🤖 Les bots ne combattent pas.'));
  const problem = arena.duelProblem(i.guildId, i.user.id, target.id)
    || (duel.isBusy(i.user.id) || duel.isBusy(target.id) ? 'Un des deux joueurs est déjà en plein duel.' : null);
  if (problem) return i.reply(disabled(`❌ ${problem}`));
  await i.guild.members.fetch(target.id).catch(() => null);
  const expires = Math.floor(Date.now() / 1000) + cfg.pvp.inviteTimeout;
  await i.reply(ui.duelInvite(i.guild, i.user.id, target.id, expires));
  const msg = await i.fetchReply().catch(() => null);
  setTimeout(() => {
    if (!msg || handledDuels.has(msg.id)) return;
    markDuel(msg.id);
    i.editReply({ content: '', embeds: [ui.notice(`⌛ <@${target.id}> n’a pas répondu au défi de <@${i.user.id}>.`, 0x7a7290).embeds[0]], components: [], allowedMentions: { parse: [] } }).catch(() => {});
  }, cfg.pvp.inviteTimeout * 1000).unref?.();
  return undefined;
}

async function onDuelButton(i, [answer, aId, bId, exp]) {
  const now = Math.floor(Date.now() / 1000);
  if (i.user.id !== bId && !(answer === 'no' && i.user.id === aId)) {
    return i.reply(disabled('Ce défi ne t’est pas adressé. Lance le tien avec `/pet duel` !'));
  }
  if (handledDuels.has(i.message.id) || now > Number(exp)) {
    markDuel(i.message.id);
    return i.update({ content: '', embeds: [ui.notice('⌛ Ce défi a expiré.', 0x7a7290).embeds[0]], components: [] });
  }
  markDuel(i.message.id);
  if (answer === 'no') {
    const who = i.user.id === aId ? `<@${aId}> a annulé son défi.` : `<@${bId}> a refusé le défi de <@${aId}>.`;
    return i.update({ content: '', embeds: [ui.notice(`🚫 ${who}`, 0x7a7290).embeds[0]], components: [], allowedMentions: { parse: [] } });
  }
  if (busy.has(aId) || busy.has(bId) || duel.isBusy(aId) || duel.isBusy(bId)) return i.reply(disabled('⏳ Un des deux joueurs est déjà en plein combat.'));
  if (loadConfig(i.guildId).pvp.mode === 'turn') return startTurnDuel(i, aId, bId);
  busy.add(aId); busy.add(bId);
  try {
    const d = arena.runDuel(i.guildId, aId, bId);
    if (!d.ok) return i.update({ content: '', embeds: [ui.notice(`❌ ${d.reason}`).embeds[0]], components: [] });
    const name = async (id) => (await i.guild.members.fetch(id).catch(() => null))?.displayName || 'Joueur';
    const [na, nb] = [await name(aId), await name(bId)];
    const head = d.result.winner === 'draw'
      ? `🤝 **Match nul** entre <@${aId}> et <@${bId}>${d.result.timeout ? ' (limite de tours atteinte)' : ''} !`
      : `🏆 **${d.result.winner === 'a' ? na : nb}** remporte le duel en ${d.result.rounds} tour(s) !`;
    const lines = [head];
    if (d.rewarded.ok) {
      for (const [side, id] of [['a', aId], ['b', bId]]) {
        const rl = ui.rewardLines(i.guildId, d.rewards[side]);
        if (rl.length) lines.push(`**<@${id}>** · ${rl.join('\n')}`);
      }
    } else {
      lines.push(`-# Combat amical, sans récompense : ${d.rewarded.reason}.`);
    }
    const opts = {
      title: `⚔️ Duel : ${ui.cut(na, 40)} contre ${ui.cut(nb, 40)}`,
      labelA: na, labelB: nb,
      final: { text: lines.join('\n'), color: d.result.winner === 'draw' ? ui.GOLD : ui.GOOD },
    };
    await ui.playBattle((p) => i.update({ ...p, content: '' }), (p) => i.editReply(p), d.result, opts);
  } finally {
    busy.delete(aId); busy.delete(bId);
  }
  return undefined;
}

// ---------- Duel au tour par tour ----------
// Plateau du combat : l'image de la scène est redessinée à chaque fois (PV, K.O., tour en cours).
// Chaque envoi remplace les pièces jointes du message (attachments: []).
async function boardOf(guild, st) {
  let scene = null;
  try {
    scene = new AttachmentBuilder(await renderScene(guild.id, st), { name: 'combat.png' });
  } catch (err) {
    console.error('[pets] image du combat :', err.message);
  }
  const payload = ui.duelBoard(guild, st, { itemsFor: (userId) => duel.listItems(guild.id, userId), scene: scene ? 'attachment://combat.png' : null });
  return { ...payload, files: scene ? [scene] : [], attachments: [] };
}

// Combat terminé : pour un Dresseur, mise à jour de son panneau et annonce publique en cas de victoire
async function onEnded(guild, st, i = null) {
  duel.remove(st.messageId);
  if (st.kind !== 'trainer') return;
  scheduleRefresh(guild, 'trainer', st.trainer.id);
  if (st.result?.winner !== 'a') return;
  const text = { content: `🏅 <@${st.a.userId}> a vaincu le Dresseur **${st.trainer.name}** !`, allowedMentions: { parse: [] } };
  if (i) await i.followUp(text).catch(() => {});
  else if (ui.canPost(st.channel)) await st.channel.send(text).catch(() => {});
}

// Met à jour le message du duel hors d'une interaction (minuteur, objet, abandon depuis un message privé)
async function editBoard(st, payload) {
  try {
    await st.message.edit(payload);
  } catch {
    await st.lastInteraction?.editReply(payload).catch((err) => console.error('[pets] duel :', err.message));
  }
}

// Nouveau tour : nouvelle échéance ; à la fin du temps, attaque automatique
function armTurn(guild, st) {
  clearTimeout(st.timer);
  if (st.ended) return;
  st.deadline = Math.floor(Date.now() / 1000) + st.cfg.pvp.turnTimeout;
  st.timer = setTimeout(async () => {
    duel.timeout(st);
    if (!st.ended) armTurn(guild, st);
    await editBoard(st, await boardOf(guild, st));
    if (st.ended) await onEnded(guild, st);
  }, st.cfg.pvp.turnTimeout * 1000);
  st.timer.unref?.();
}

async function startTurnDuel(i, aId, bId) {
  const name = async (id) => (await i.guild.members.fetch(id).catch(() => null))?.displayName || 'Joueur';
  const r = duel.create(i.guildId, aId, bId, { a: await name(aId), b: await name(bId) });
  if (!r.ok) return i.update({ content: '', embeds: [ui.notice(`❌ ${r.reason}`).embeds[0]], components: [] });
  const st = r.state;
  st.message = i.message;
  st.lastInteraction = i;
  duel.register(i.message.id, st);
  armTurn(i.guild, st);
  return i.update(await boardOf(i.guild, st));
}

// Boutons du duel : pet:td:atk | item | ff (sur le message) ; pet:td:use:<message> | ffok:<message> (en privé)
async function onTurnDuel(i, [action, messageId]) {
  const st = duel.get(messageId || i.message.id);
  if (!st) {
    // Duel inconnu : terminé, ou interrompu par un redémarrage du bot
    return messageId
      ? i.update({ content: '⌛ Ce combat est terminé.', components: [] })
      : i.update({ content: '⌛ Ce combat a été interrompu (le bot a redémarré). Il ne compte pas : relance-le.', components: [] });
  }
  const player = [st.a.userId, st.b.userId].includes(i.user.id);
  if (!player) return i.reply(disabled('👀 Tu regardes ce duel : seuls les deux joueurs peuvent agir.'));

  const after = async (respond) => {
    if (!st.ended) armTurn(i.guild, st);
    await respond(await boardOf(i.guild, st));
    if (st.ended) await onEnded(i.guild, st, i);
  };

  switch (action) {
    case 'atk': {
      const r = duel.act(st, i.user.id, 'attack');
      if (!r.ok) return i.reply(disabled(`❌ ${r.reason}`));
      st.lastInteraction = i; // sert à modifier le message plus tard (minuteur, objets, abandon)
      return after((p) => i.update(p));
    }
    case 'item': {
      if (st[st.turn].userId !== i.user.id) return i.reply(disabled(`❌ Ce n’est pas ton tour : on attend **${st[st.turn].name}**.`));
      const items = duel.listItems(i.guildId, i.user.id).filter((it) => it.qty > 0).slice(0, 25);
      if (!items.length) return i.reply(disabled('🎒 Tu n’as aucun objet utilisable en combat.'));
      const menu = new StringSelectMenuBuilder().setCustomId(`pet:td:use:${st.messageId}`).setPlaceholder('Choisis un objet…')
        .addOptions(items.map((it) => {
          const o = { label: ui.cut(`${it.name} ×${it.qty}`, 100), value: String(it.id), description: ui.cut(effectText(it.effect), 100) };
          const em = ui.componentEmoji(it.emoji);
          if (em) o.emoji = em;
          return o;
        }));
      return i.reply({ content: 'Quel objet utiliser ? Cela prend ton tour.', components: [new ActionRowBuilder().addComponents(menu)], flags: EPH });
    }
    case 'use': {
      const r = duel.act(st, i.user.id, 'item', i.values?.[0]);
      if (!r.ok) return i.update({ content: `❌ ${r.reason}`, components: [] });
      await i.update({ content: '🎒 Objet utilisé !', components: [] });
      return after((p) => editBoard(st, p));
    }
    case 'ff': {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`pet:td:ffok:${st.messageId}`).setLabel('Oui, j’abandonne').setEmoji('🏳️').setStyle(ButtonStyle.Danger),
      );
      const note = st.round < 2 ? ' Avant le 2e tour, personne ne gagne de récompense.' : ' Tu ne gagneras ni EXP ni coins pour ce duel.';
      return i.reply({ content: `Abandonner le duel ? Ton adversaire gagne.${note}`, components: [row], flags: EPH });
    }
    case 'ffok': {
      const r = duel.act(st, i.user.id, 'forfeit');
      if (!r.ok) return i.update({ content: `❌ ${r.reason}`, components: [] });
      await i.update({ content: '🏳️ Tu as abandonné le duel.', components: [] });
      return after((p) => editBoard(st, p));
    }
    default: return undefined;
  }
}

function effectText(e = {}) {
  if (e.kind === 'heal') return e.percent ? `Soigne ${e.percent} % des PV` : `Soigne ${e.amount} PV`;
  if (e.kind === 'atk') return `+${e.percent} % d’ATK pendant ${e.turns} tour(s)`;
  if (e.kind === 'def') return `+${e.percent} % de DEF pendant ${e.turns} tour(s)`;
  return '';
}

// ---------- Potions avant un combat automatique (Boss, Dresseur automatique) ----------
// Le membre choisit les potions qu'il emporte : attaque / défense bues au début, soin bu tout seul quand ses PV sont bas.
// go = identifiant de base des composants : `${go}p` (menu) et `${go}0` (sans potion), suivis de « :<id> »
function potionPicker(i, title, menuId, skipId) {
  const bag = items.list(i.guildId, i.user.id).slice(0, 25);
  if (!bag.length) return null;
  const menu = new StringSelectMenuBuilder().setCustomId(menuId).setPlaceholder('Choisis les potions à emporter…')
    .setMinValues(1).setMaxValues(bag.length)
    .addOptions(bag.map((it) => {
      const o = { label: ui.cut(`${it.name} ×${it.qty}`, 100), value: String(it.id), description: ui.cut(items.effectText(it.effect), 100) };
      const em = ui.componentEmoji(it.emoji);
      if (em) o.emoji = em;
      return o;
    }));
  const skip = new ButtonBuilder().setCustomId(skipId).setLabel('Y aller sans potion').setEmoji('⚔️').setStyle(ButtonStyle.Secondary);
  return i.reply({
    content: `🎒 **${title}** : emporter des potions ? (une de chaque potion choisie)
`
      + '-# Attaque et défense sont bues au début du combat. Le soin est bu tout seul quand ton Pet passe sous 40 % de ses PV. Une potion de soin qui n’a pas servi reste dans ton sac.',
    components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(skip)],
    flags: EPH,
  });
}

// Réponse adaptée : depuis le menu des potions on modifie ce message, sinon on répond
const responder = (i, fromPicker) => ({
  send: (p) => (fromPicker ? i.update({ content: '', components: [], ...p }) : i.reply({ ...p, flags: EPH })),
  fail: (text) => (fromPicker ? i.update({ content: text, components: [], embeds: [] }) : i.reply(disabled(text))),
});

// ---------- Dresseurs ----------
// Combat au tour par tour contre un Dresseur (message visible par le joueur seul)
async function startTrainerTurn(i, trainerId) {
  if (busy.has(i.user.id)) return i.reply(disabled('⏳ Tu es déjà en plein combat.'));
  busy.add(i.user.id); // le temps de créer le combat (évite deux combats sur un double-clic)
  try { return await openTrainerTurn(i, trainerId); } finally { busy.delete(i.user.id); }
}

async function openTrainerTurn(i, trainerId) {
  await i.guild.members.fetch(i.user.id).catch(() => null);
  const r = duel.createTrainerFight(i.guildId, i.user.id, trainerId, i.member?.displayName || i.user.username);
  if (!r.ok) return i.reply(disabled(`❌ ${r.reason}`));
  const st = r.state;
  st.message = null; // message éphémère : modifiable seulement via l'interaction
  st.channel = i.channel;
  st.lastInteraction = i;
  armTurn(i.guild, st);
  await i.reply({ ...(await boardOf(i.guild, st)), flags: EPH });
  const msg = await i.fetchReply().catch(() => null);
  if (!msg) { clearTimeout(st.timer); return undefined; }
  duel.register(msg.id, st);
  if (st.ended) await onEnded(i.guild, st, i); // le Dresseur a commencé et a tout de suite mis l'équipe K.O.
  return undefined;
}

async function onTrainerFight(i, trainerId, { itemIds = null } = {}) {
  if (arena.getTrainer(i.guildId, trainerId)?.mode === 'turn') return startTrainerTurn(i, trainerId);
  const fromPicker = itemIds !== null;
  const r = responder(i, fromPicker);
  if (busy.has(i.user.id)) return r.fail('⏳ Tu es déjà en plein combat.');
  if (!fromPicker) {
    // Avant de proposer les potions, on vérifie que le combat est possible
    const c = arena.trainerCheck(i.guildId, i.user.id, trainerId);
    if (!c.ok) return i.reply(disabled(`❌ ${c.reason}`));
    const picker = potionPicker(i, `Combat contre ${c.trainer.name}`, `pet:trp:${trainerId}`, `pet:tr0:${trainerId}`);
    if (picker) return picker;
  }
  busy.add(i.user.id);
  try {
    await i.guild.members.fetch(i.user.id).catch(() => null);
    const f = arena.fightTrainer(i.guildId, i.user.id, trainerId, itemIds || []);
    if (!f.ok) return r.fail(`❌ ${f.reason}`);
    const t = f.trainer;
    const lines = [
      f.won ? `🏆 **Victoire !** Tu as battu **${t.name}** !` : f.result.winner === 'draw' ? `🤝 **Match nul** contre ${t.name}.` : `💀 **Défaite…** ${t.name} est trop fort cette fois.`,
      ...ui.rewardLines(i.guildId, f.reward),
      f.won ? null : `-# Tentatives restantes : ${f.tries.left}/${t.attempts}`,
    ].filter(Boolean);
    const img = images.attach(i.guildId, t.image, 'trainer.png');
    const opts = {
      title: `🧢 Combat contre ${t.name}`, labelA: i.member?.displayName || 'Toi', labelB: `Dresseur ${t.name}`,
      thumb: img.url, final: { text: lines.join('\n'), color: f.won ? ui.GOOD : ui.BAD },
    };
    await ui.playBattle(r.send, (p) => i.editReply(p), f.result, opts, { files: img.files });
    if (f.won) await i.followUp({ content: `🏅 <@${i.user.id}> a vaincu le Dresseur **${t.name}** !`, allowedMentions: { parse: [] } }).catch(() => {});
    scheduleRefresh(i.guild, 'trainer', t.id);
  } finally {
    busy.delete(i.user.id);
  }
  return undefined;
}

// ---------- Boss ----------
async function onBossAttack(i, eventId, { itemIds = null } = {}) {
  const fromPicker = itemIds !== null;
  const r = responder(i, fromPicker);
  if (busy.has(i.user.id)) return r.fail('⏳ Tu es déjà en plein combat.');
  if (!fromPicker) {
    const ev = arena.getEvent(i.guildId, eventId);
    const picker = ev && ev.status === 'active'
      ? potionPicker(i, `Assaut contre ${ev.name}`, `pet:boss:atkp:${eventId}`, `pet:boss:atk0:${eventId}`)
      : null;
    if (picker) return picker;
  }
  busy.add(i.user.id);
  try {
    await i.guild.members.fetch(i.user.id).catch(() => null);
    const a = arena.attackBoss(i.guildId, i.user.id, eventId, itemIds || []);
    if (!a.ok) return r.fail(`❌ ${a.reason}`);
    const ev = a.event;
    const lines = [
      `💥 Tu as infligé **${ui.fr(a.damage)}** dégâts à **${ev.name}** !`,
      a.defeated ? `🏆 **Coup final !** ${ev.name} est vaincu !` : `PV restants : **${ui.fr(ev.hp)}** / ${ui.fr(ev.hp_max)}`,
      `Ton total : ${ui.fr(a.mine.damage)} dégâts · tentatives restantes : ${a.mine.left}/${ev.attempts}`,
      ...ui.rewardLines(i.guildId, a.reward),
    ];
    const img = images.attach(i.guildId, ev.image, 'boss.png');
    const opts = {
      title: `👹 Assaut contre ${ev.name}`, labelA: i.member?.displayName || 'Toi', labelB: ev.name,
      thumb: img.url, final: { text: lines.join('\n'), color: a.defeated ? ui.GOOD : ui.GOLD },
    };
    await ui.playBattle(r.send, (p) => i.editReply(p), a.result, opts, { files: img.files });
    if (a.defeated) {
      const fin = arena.finishBoss(i.guildId, ev.id, 'won', i.user.id);
      if (fin) await publishBossEnd(i.guild, fin);
    } else {
      scheduleRefresh(i.guild, 'boss', ev.id);
    }
  } finally {
    busy.delete(i.user.id);
  }
  return undefined;
}

// ---------- Panneaux publics ----------
async function fetchMessage(guild, channelId, messageId) {
  if (!channelId || !messageId) return null;
  const ch = await guild.channels.fetch(channelId).catch(() => null);
  return ch?.messages?.fetch(messageId).catch(() => null) ?? null;
}

// Plusieurs combats rapprochés = une seule mise à jour du panneau
function scheduleRefresh(guild, kind, id) {
  const key = `${kind}:${id}`;
  if (refreshTimers.has(key)) return;
  refreshTimers.set(key, setTimeout(async () => {
    refreshTimers.delete(key);
    try {
      const item = kind === 'boss' ? arena.getEvent(guild.id, id) : arena.getTrainer(guild.id, id);
      if (!item) return;
      const msg = await fetchMessage(guild, item.channel_id, item.message_id);
      if (!msg) return;
      const { files, attachments, ...rest } = kind === 'boss' ? ui.bossPanel(guild, item) : ui.trainerPanel(guild, item);
      await msg.edit(rest);
    } catch (err) {
      console.error('[pets] panneau :', err.message);
    }
  }, 2500));
}

async function publishBossEnd(guild, fin) {
  const ev = fin.event;
  const msg = await fetchMessage(guild, ev.channel_id, ev.message_id);
  if (msg) {
    const { files, attachments, ...rest } = ui.bossPanel(guild, ev);
    await msg.edit(rest).catch(() => {});
  }
  const ch = ev.channel_id ? await guild.channels.fetch(ev.channel_id).catch(() => null) : null;
  if (ui.canPost(ch)) await ch.send(ui.bossBoard(guild, ev, { final: true, given: fin.given })).catch(() => {});
}

async function publishTrainerEnd(guild, t) {
  const msg = await fetchMessage(guild, t.channel_id, t.message_id);
  if (msg) {
    const { files, attachments, ...rest } = ui.trainerPanel(guild, t);
    await msg.edit(rest).catch(() => {});
  }
  const ch = t.channel_id ? await guild.channels.fetch(t.channel_id).catch(() => null) : null;
  if (!ui.canPost(ch)) return;
  const s = arena.trainerStats(t);
  const embed = new EmbedBuilder()
    .setColor(0x7a7290)
    .setTitle(`🧢 Le Dresseur ${t.name} est reparti`)
    .setDescription(`${s.players} joueur(s) l’ont affronté, ${s.wins} victoire(s).${s.winners.length ? `\n🏅 Vainqueurs : ${s.winners.slice(0, 30).map((u) => `<@${u}>`).join(', ')}` : ''}`);
  await ch.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
}

// Publie le panneau d'un Dresseur lancé ou d'un Boss invoqué
async function postPanel(guild, kind, item) {
  const ch = item.channel_id ? await guild.channels.fetch(item.channel_id).catch(() => null) : null;
  if (!ui.canPost(ch)) return { ok: false, reason: 'Aiby ne peut pas écrire dans ce salon (voir, écrire, intégrer des liens, joindre des fichiers).' };
  const payload = kind === 'boss' ? ui.bossPanel(guild, item) : ui.trainerPanel(guild, item);
  const intro = kind === 'boss'
    ? `👹 **Un Boss apparaît !** Tout le serveur doit s’unir pour vaincre **${item.name}** avant ${`<t:${item.ends_at}:R>`} !`
    : `🧢 **Un Dresseur vous défie !** Affrontez **${item.name}** avec votre équipe de Pets.`;
  const msg = await ch.send({ content: intro, ...payload });
  if (kind === 'boss') arena.setEventMessage(item.id, msg.id);
  else arena.setTrainerMessage(item.id, msg.id);
  return { ok: true, url: msg.url };
}

// ---------- Minuteur : fin des Dresseurs et Boss expirés ----------
function guildFor(client, guildId) {
  return require('../customBots').guildFor(guildId) || client.guilds.cache.get(guildId) || null;
}

async function tick(client) {
  for (const t of arena.expiredTrainers()) {
    const ended = arena.endTrainer(t.guild_id, t.id);
    const guild = guildFor(client, t.guild_id);
    if (ended && guild) await publishTrainerEnd(guild, ended).catch(() => {});
  }
  for (const ev of arena.expiredEvents()) {
    const fin = arena.finishBoss(ev.guild_id, ev.id, ev.hp <= 0 ? 'won' : 'failed');
    const guild = guildFor(client, ev.guild_id);
    if (fin && guild) await publishBossEnd(guild, fin).catch(() => {});
  }
}

function startScheduler(client) {
  if (client.isCustom || client.petsTimer) return; // un seul minuteur, sur le bot principal
  client.petsTimer = setInterval(() => tick(client).catch((err) => console.error('[pets] minuteur :', err)), 30_000);
  tick(client).catch(() => {});
}

// ---------- Boutons, menus et fenêtres « pet:… » ----------
async function handleComponent(i) {
  const [, action, ...args] = i.customId.split(':');
  if (!loadConfig(i.guildId).enabled) return i.reply(disabled('🐾 Le système de Pets est désactivé.'));
  const guild = i.guild;
  await guild.members.fetch(i.user.id).catch(() => null);

  switch (action) {
    case 'shop': return show(i, ui.shopView(guild, i.user.id));
    case 'egg': return show(i, ui.eggView(guild, i.user.id, i.values?.[0], args[0] === 'shop' ? { back: 'shop:cat:egg:0' } : {}));
    case 'buy': {
      let r;
      try { r = incubator.buyEgg(i.guildId, i.user.id, args[0]); } catch (err) { r = { ok: false, reason: 'Achat impossible pour le moment.' }; console.error('[pets] achat :', err.message); }
      if (!r.ok) return show(i, { ...ui.eggView(guild, i.user.id, args[0]), content: `❌ ${r.reason}` });
      const view = ui.incubatorView(guild, i.user.id);
      view.content = r.status === 'incubating'
        ? `✅ Tu as acheté **${r.egg.name}** ! Il est déjà en incubation : discute pour le faire éclore 🐣`
        : `✅ Tu as acheté **${r.egg.name}** ! Il attend dans ta réserve que l’incubateur se libère.`;
      return show(i, view);
    }
    case 'inc': return show(i, { ...ui.incubatorView(guild, i.user.id), content: '' });
    case 'incstart': {
      const r = incubator.startIncubation(i.guildId, i.user.id, i.values?.[0]);
      return show(i, { ...ui.incubatorView(guild, i.user.id), content: r.ok ? '🐣 Œuf placé dans l’incubateur !' : `❌ ${r.reason}` });
    }
    case 'col': return show(i, ui.collectionView(guild, args[0], i.user.id, args[1]), { owner: invokerOf(i) });
    case 'colsel': {
      const p = pets.getPet(i.guildId, i.values?.[0]);
      if (!p) return i.reply(disabled('❌ Ce Pet n’existe plus.'));
      return show(i, ui.petCard(guild, p, { viewerId: i.user.id, back: `pet:col:${args[0]}:${args[1]}` }), { owner: invokerOf(i) });
    }
    case 'card': {
      const p = pets.getPet(i.guildId, args[0]);
      if (!p) return i.reply(disabled('❌ Ce Pet n’existe plus.'));
      return show(i, ui.petCard(guild, p, { viewerId: i.user.id }));
    }
    case 'active': {
      const r = pets.setTeamSlot(i.guildId, i.user.id, Number(args[0]), 1);
      if (!r.ok) return i.reply(disabled(`❌ ${r.reason}`));
      return show(i, { ...ui.petCard(guild, pets.getPet(i.guildId, args[0]), { viewerId: i.user.id }), content: '⭐ C’est maintenant ton Pet actif !' });
    }
    case 'evo': {
      const p = pets.getPet(i.guildId, args[0]);
      if (!p || p.user_id !== i.user.id) return i.reply(disabled('❌ Ce Pet ne t’appartient pas.'));
      return show(i, evolveConfirm(guild, p));
    }
    case 'evoyes': return doEvolve(i, Number(args[0]));
    case 'ren': {
      const p = pets.getPet(i.guildId, args[0]);
      if (!p || p.user_id !== i.user.id) return i.reply(disabled('❌ Ce Pet ne t’appartient pas.'));
      const modal = new ModalBuilder().setCustomId(`pet:renm:${p.id}`).setTitle('Renommer ton Pet').addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId('name').setLabel('Surnom (vide = nom de l’espèce)').setStyle(TextInputStyle.Short)
            .setMaxLength(32).setRequired(false).setValue(p.nickname || ''),
        ),
      );
      return i.showModal(modal);
    }
    case 'renm': {
      pets.rename(i.guildId, i.user.id, Number(args[0]), i.fields.getTextInputValue('name'));
      const p = pets.getPet(i.guildId, args[0]);
      if (!p) return i.reply(disabled('❌ Ce Pet n’existe plus.'));
      const view = ui.petCard(guild, p, { viewerId: i.user.id });
      return i.isFromMessage() && (isEphemeral(i) || invokerOf(i) === i.user.id) ? i.update(view) : i.reply({ ...view, flags: EPH });
    }
    case 'rel': {
      const p = pets.getPet(i.guildId, args[0]);
      if (!p || p.user_id !== i.user.id) return i.reply(disabled('❌ Ce Pet ne t’appartient pas.'));
      return show(i, ui.releaseConfirm(guild, p));
    }
    case 'relok': {
      if (duel.isBusy(i.user.id) || busy.has(i.user.id)) return i.reply(disabled('⏳ Termine d’abord ton combat en cours.'));
      const r = pets.releasePet(i.guildId, i.user.id, Number(args[0]));
      if (!r.ok) return show(i, ui.notice(`❌ ${r.reason}`));
      const sp = catalog.getSpecies(i.guildId, r.pet.species_id);
      const next = r.newActive ? `\n⭐ **${pets.displayName(catalog.getSpecies(i.guildId, r.newActive.species_id), r.newActive)}** devient ton Pet actif.` : '';
      return show(i, ui.notice(`🕊️ **${pets.displayName(sp, r.pet)}** a été relâché. Bonne route !${next}`, ui.COLOR));
    }
    case 'teamactive': {
      const r = pets.setTeamSlot(i.guildId, i.user.id, Number(i.values?.[0]), 1);
      return show(i, { ...ui.teamView(guild, i.user.id), content: r.ok ? '⭐ Pet actif changé !' : `❌ ${r.reason}` });
    }
    case 'teamset': {
      pets.setTeam(i.guildId, i.user.id, i.values || []);
      return show(i, { ...ui.teamView(guild, i.user.id), content: '🎒 Équipe mise à jour !' });
    }
    case 'lb': return show(i, ui.leaderboardView(guild, i.values?.[0], 0));
    case 'lbp': return show(i, ui.leaderboardView(guild, args[0], args[1]));
    case 'duel': return onDuelButton(i, args);
    case 'td': return onTurnDuel(i, args);
    case 'tr': return onTrainerFight(i, args[0]);
    case 'trp': return onTrainerFight(i, args[0], { itemIds: i.values || [] });
    case 'tr0': return onTrainerFight(i, args[0], { itemIds: [] });
    case 'trv': {
      const t = arena.getTrainer(i.guildId, args[0]);
      if (!t) return i.reply(disabled('❌ Ce Dresseur n’existe plus.'));
      return show(i, ui.trainerPanel(guild, t));
    }
    case 'boss': {
      if (args[0] === 'atk') return onBossAttack(i, args[1]);
      if (args[0] === 'atkp') return onBossAttack(i, args[1], { itemIds: i.values || [] });
      if (args[0] === 'atk0') return onBossAttack(i, args[1], { itemIds: [] });
      const ev = arena.getEvent(i.guildId, args[1]);
      if (!ev) return i.reply(disabled('❌ Cet événement n’existe plus.'));
      return i.reply({ ...ui.bossBoard(guild, ev), flags: EPH });
    }
    default: return undefined;
  }
}

module.exports = {
  runPetCommand, autocomplete, handleComponent, onMessage, startScheduler, tick,
  postPanel, publishBossEnd, publishTrainerEnd, scheduleRefresh, petChoices,
};
