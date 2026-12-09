// Interfaces Discord du système de Pets : embeds, boutons et menus (aucune logique de jeu ici)
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, PermissionFlagsBits, parseEmoji,
} = require('discord.js');
const { loadConfig, rarityOf, STAGES, expToNext } = require('./config');
const catalog = require('./catalog');
const pets = require('./pets');
const incubator = require('./incubator');
const arena = require('./arena');
const images = require('./images');
const battle = require('./battle');

const COLOR = 0x8b4fd0;
const GOOD = 0x3ecf8e;
const BAD = 0xf05064;
const GOLD = 0xf5c542;
const PER_PAGE = 10;
const MEDALS = ['🥇', '🥈', '🥉'];
const STAR = (n) => '★'.repeat(n) + '☆'.repeat(Math.max(0, 5 - n));

const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const fr = (n) => Number(n || 0).toLocaleString('fr-FR');
const ts = (s, style = 'R') => `<t:${s}:${style}>`;

// ▰▰▰▱▱▱ 50 %
function bar(cur, max, size = 12) {
  const r = max > 0 ? Math.min(1, Math.max(0, cur / max)) : 0;
  const full = Math.round(r * size);
  return `${'▰'.repeat(full)}${'▱'.repeat(size - full)}`;
}
function hpBar(cur, max, size = 10) {
  const r = max > 0 ? Math.max(0, cur / max) : 0;
  const full = cur > 0 ? Math.max(1, Math.round(r * size)) : 0;
  const sq = r > 0.5 ? '🟩' : r > 0.2 ? '🟨' : '🟥';
  return `${sq.repeat(full)}${'⬛'.repeat(size - full)}`;
}

function componentEmoji(e) {
  if (!e) return null;
  if (/^<a?:\w{2,32}:\d{17,20}>$/.test(e)) return parseEmoji(e);
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(e) ? { name: e } : null;
}

function money(guildId, n, withEmoji = true) {
  const economy = require('../economy');
  return economy.format(economy.loadConfig(guildId), n, withEmoji);
}

const notice = (text, color = BAD) => ({ embeds: [new EmbedBuilder().setColor(color).setDescription(text)], components: [], files: [], attachments: [] });

function canPost(channel) {
  if (!channel?.isTextBased?.()) return false;
  const me = channel.guild?.members?.me;
  return Boolean(me && channel.permissionsFor(me)?.has([
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles,
  ]));
}

// ---------- Récompenses : texte commun ----------
function rewardLines(guildId, reward, { showZero = false } = {}) {
  if (!reward) return [];
  const lines = [];
  const parts = [];
  if (reward.coins > 0 || showZero) parts.push(`+${money(guildId, reward.coins)}`);
  if (reward.exp > 0) parts.push(`+${fr(reward.exp)} EXP`);
  if (parts.length) lines.push(`🎁 ${parts.join(' · ')}`);
  for (const r of reward.pets || []) {
    if (r.levelsUp > 0) {
      const sp = catalog.getSpecies(guildId, r.pet.species_id);
      lines.push(`⬆️ **${pets.displayName(sp, r.pet)}** passe au niveau **${r.pet.level}** !`);
      if (r.evolution?.ready) lines.push(`🧬 **${pets.displayName(sp, r.pet)}** peut évoluer en **${r.evolution.name}** ! (\`/pet evoluer\`)`);
    }
  }
  return lines;
}

// ---------- Fiche d'un Pet ----------
function petCard(guild, pet, { viewerId = null, back = null } = {}) {
  const cfg = loadConfig(guild.id);
  const sp = catalog.getSpecies(guild.id, pet.species_id);
  const rar = rarityOf(sp?.rarity);
  const evo = pets.evolutionStatus(cfg, sp, pet);
  const maxed = pet.level >= cfg.levels.maxLevel;
  const need = expToNext(cfg, pet.level);
  const member = guild.members.cache.get(pet.user_id);

  const evoText = !evo.possible
    ? '🏁 Forme finale'
    : evo.ready ? `🧬 **Prêt à évoluer** en **${evo.name}** !` : `Évolue en **${evo.name}** au niveau **${evo.level}**`;

  const embed = new EmbedBuilder()
    .setColor(rar.color)
    .setAuthor({ name: member ? `Pet de ${member.displayName}` : 'Pet', iconURL: member?.displayAvatarURL({ size: 64 }) })
    .setTitle(`${rar.emoji} ${pets.displayName(sp, pet)}${pet.team_slot === 1 ? ' ⭐' : ''}`)
    .setDescription(cut(sp?.description || '*Une créature mystérieuse.*', 1000))
    .addFields(
      { name: 'Espèce', value: `${sp?.name || '?'} · ${rar.label}`, inline: true },
      { name: 'Forme', value: `${catalog.formName(sp, pet.stage)}\n-# ${STAGES[pet.stage]}`, inline: true },
      { name: 'Type', value: catalog.typeLabel(sp?.type), inline: true },
      {
        name: `Niveau ${pet.level}${maxed ? ' (max)' : ''}`,
        value: maxed ? `${bar(1, 1)} MAX` : `${bar(pet.exp, need)} ${fr(pet.exp)} / ${fr(need)} EXP\n-# encore ${fr(need - pet.exp)} EXP pour le niveau ${pet.level + 1}`,
      },
      { name: '⚔️ ATK', value: fr(pet.atk), inline: true },
      { name: '🛡️ DEF', value: fr(pet.def), inline: true },
      { name: '❤️ PV', value: fr(pet.hp), inline: true },
      { name: 'Combats', value: `${pet.wins} V · ${pet.losses} D · ${pet.draws} N`, inline: true },
      { name: 'Équipe', value: pet.team_slot === 1 ? '⭐ Pet actif' : pet.team_slot ? `Place ${pet.team_slot}` : '—', inline: true },
      { name: 'Évolution', value: evoText, inline: true },
    )
    .setFooter({ text: `Pet #${pet.id} · obtenu le ${new Date(pet.created_at * 1000).toLocaleDateString('fr-FR')}` });

  const img = images.attach(guild.id, sp?.forms?.[pet.stage]?.image, 'pet.png');
  if (img.url) embed.setImage(img.url);

  const rows = [];
  const owner = viewerId === pet.user_id;
  const row = new ActionRowBuilder();
  if (owner) {
    row.addComponents(
      new ButtonBuilder().setCustomId(`pet:active:${pet.id}`).setLabel('Pet actif').setEmoji('⭐').setStyle(ButtonStyle.Secondary).setDisabled(pet.team_slot === 1),
      new ButtonBuilder().setCustomId(`pet:evo:${pet.id}`).setLabel('Évoluer').setEmoji('🧬').setStyle(ButtonStyle.Success).setDisabled(!evo.ready),
      new ButtonBuilder().setCustomId(`pet:ren:${pet.id}`).setLabel('Renommer').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`pet:rel:${pet.id}`).setLabel('Relâcher').setEmoji('🕊️').setStyle(ButtonStyle.Secondary),
    );
  }
  if (back) row.addComponents(new ButtonBuilder().setCustomId(back).setLabel('Collection').setEmoji('📚').setStyle(ButtonStyle.Secondary));
  if (row.components.length) rows.push(row);
  return { embeds: [embed], components: rows, files: img.files, attachments: [], allowedMentions: { parse: [] } };
}

// Confirmation avant de relâcher un Pet (suppression définitive)
function releaseConfirm(guild, pet) {
  const sp = catalog.getSpecies(guild.id, pet.species_id);
  const rar = rarityOf(sp?.rarity);
  const embed = new EmbedBuilder()
    .setColor(BAD)
    .setTitle(`🕊️ Relâcher ${pets.displayName(sp, pet)} ?`)
    .setDescription([
      `${rar.emoji} **${pets.displayName(sp, pet)}** · Niv. ${pet.level} · Pet #${pet.id}`,
      'Il retournera à la nature et **disparaîtra définitivement** de ta collection, avec son niveau et son EXP. Impossible de revenir en arrière.',
      pet.team_slot === 1 ? '⭐ C’est ton **Pet actif** : ton Pet de plus haut niveau prendra sa place.' : null,
    ].filter(Boolean).join('\n\n'));
  const img = images.attach(guild.id, sp?.forms?.[pet.stage]?.image, 'pet.png');
  if (img.url) embed.setThumbnail(img.url);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`pet:relok:${pet.id}`).setLabel('Oui, le relâcher').setEmoji('🕊️').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`pet:card:${pet.id}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
  );
  return { content: '', embeds: [embed], components: [row], files: img.files, attachments: [], allowedMentions: { parse: [] } };
}

// ---------- Collection ----------
function collectionView(guild, ownerId, viewerId, page = 0) {
  const cfg = loadConfig(guild.id);
  const list = pets.listPets(guild.id, ownerId);
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  page = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  const shown = list.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
  const stats = pets.userStats(guild.id, ownerId);
  const member = guild.members.cache.get(ownerId);
  const self = ownerId === viewerId;

  const lines = shown.map((p) => {
    const sp = catalog.getSpecies(guild.id, p.species_id);
    const rar = rarityOf(p.rarity);
    const evo = pets.evolutionStatus(cfg, sp, p);
    const slot = p.team_slot === 1 ? '⭐ ' : p.team_slot ? `${p.team_slot}️⃣ ` : '';
    return `${slot}${rar.emoji} **${pets.displayName(sp, p)}** — Niv. **${p.level}**${evo.ready ? ' 🧬' : ''}\n-# #${p.id} · ${catalog.typeLabel(p.type)} · ⚔️ ${p.atk} · 🛡️ ${p.def} · ❤️ ${p.hp}`;
  });

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: `Collection de ${member?.displayName || 'ce membre'}`, iconURL: member?.displayAvatarURL({ size: 64 }) })
    .setDescription(lines.join('\n\n') || (self ? '*Tu n’as encore aucun Pet. Achète un œuf avec `/pet boutique` !*' : '*Aucun Pet pour le moment.*'))
    .addFields(
      { name: 'Pets', value: fr(stats.pets), inline: true },
      { name: 'Espèces', value: `${stats.species} / ${stats.totalSpecies}`, inline: true },
      { name: 'Meilleur niveau', value: String(stats.best || '—'), inline: true },
    )
    .setFooter({ text: `${pages > 1 ? `Page ${page + 1}/${pages} · ` : ''}⭐ Pet actif · 🧬 prêt à évoluer` });

  const components = [];
  if (shown.length) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`pet:colsel:${ownerId}:${page}`)
        .setPlaceholder('Voir la fiche d’un Pet…')
        .addOptions(shown.map((p) => {
          const sp = catalog.getSpecies(guild.id, p.species_id);
          return { label: cut(pets.displayName(sp, p), 100), value: String(p.id), description: cut(`Niv. ${p.level} · ${rarityOf(p.rarity).label} · #${p.id}`, 100), emoji: { name: rarityOf(p.rarity).emoji } };
        })),
    ));
  }
  if (pages > 1) {
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`pet:col:${ownerId}:${page - 1}`).setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(`pet:col:${ownerId}:${page + 1}`).setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1),
    ));
  }
  return { embeds: [embed], components, files: [], attachments: [], allowedMentions: { parse: [] } };
}

// ---------- Équipe ----------
function teamView(guild, userId) {
  const cfg = loadConfig(guild.id);
  const list = pets.listPets(guild.id, userId);
  const team = list.filter((p) => p.team_slot).sort((a, b) => a.team_slot - b.team_slot);
  const lines = [];
  for (let slot = 1; slot <= cfg.teamSize; slot += 1) {
    const p = team.find((x) => x.team_slot === slot);
    const sp = p ? catalog.getSpecies(guild.id, p.species_id) : null;
    lines.push(p
      ? `${slot === 1 ? '⭐' : `${slot}️⃣`} **${pets.displayName(sp, p)}** — Niv. ${p.level} · ⚔️ ${p.atk} · 🛡️ ${p.def} · ❤️ ${p.hp}`
      : `${slot === 1 ? '⭐' : `${slot}️⃣`} *Place libre*`);
  }
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🎒 Mon équipe')
    .setDescription(lines.join('\n'))
    .addFields({ name: 'Comment ça marche ?', value: '⭐ Le **Pet actif** combat en duel (PvP).\nToute l’équipe affronte les **Dresseurs** et les **Boss**, dans l’ordre : quand un Pet est K.O., le suivant prend le relais.' });

  const top = list.slice().sort((a, b) => b.level - a.level || b.exp - a.exp).slice(0, 25);
  const components = [];
  if (top.length) {
    const opts = (exclude) => top.filter((p) => !exclude(p)).map((p) => {
      const sp = catalog.getSpecies(guild.id, p.species_id);
      return { label: cut(pets.displayName(sp, p), 100), value: String(p.id), description: cut(`Niv. ${p.level} · #${p.id}`, 100), emoji: { name: rarityOf(p.rarity).emoji } };
    });
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('pet:teamactive').setPlaceholder('⭐ Choisir le Pet actif…').addOptions(opts(() => false)),
    ));
    const others = opts((p) => p.team_slot === 1);
    if (cfg.teamSize > 1 && others.length) {
      components.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId('pet:teamset').setPlaceholder(`Choisir les autres membres de l’équipe (${cfg.teamSize - 1} max)…`)
          .setMinValues(0).setMaxValues(Math.min(cfg.teamSize - 1, others.length)).addOptions(others),
      ));
    }
  } else {
    embed.setFooter({ text: 'Tu n’as encore aucun Pet. Achète un œuf avec /pet boutique !' });
  }
  return { embeds: [embed], components, files: [], attachments: [] };
}

// ---------- Boutique d'œufs ----------
function shopView(guild, userId) {
  const eggs = catalog.listEggs(guild.id).filter((e) => e.enabled);
  const economy = require('../economy');
  const balance = economy.getBalance(guild.id, userId).balance;
  const c = incubator.counts(guild.id, userId);
  const cfg = loadConfig(guild.id);
  const lines = eggs.map((e) => {
    const pool = catalog.poolOf(e.id).filter((p) => p.enabled);
    const top = pool.slice(0, 4).map((p) => `${p.name} ${p.percent < 1 ? '<1' : Math.round(p.percent)} %`).join(', ');
    return `${e.emoji || '🥚'} **${e.name}** — ${money(guild.id, e.price)}\n-# ${fr(e.messages)} messages pour éclore${top ? ` · ${top}${pool.length > 4 ? '…' : ''}` : ' · *vide pour le moment*'}`;
  });
  const embed = new EmbedBuilder()
    .setColor(GOLD)
    .setTitle('🥚 Boutique d’œufs')
    .setDescription([
      'Achète un œuf, mets-le en incubation et discute sur le serveur : **chaque message le fait avancer** jusqu’à l’éclosion !',
      lines.join('\n\n') || '*Aucun œuf en vente pour le moment.*',
    ].join('\n\n').slice(0, 4000))
    .addFields(
      { name: 'Ton solde', value: money(guild.id, balance), inline: true },
      { name: 'Incubateur', value: `${c.incubating}/${cfg.incubation.maxIncubating} · réserve ${c.stored}/${cfg.incubation.maxStored}`, inline: true },
    );
  const components = [];
  if (eggs.length) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('pet:egg').setPlaceholder('Choisis un œuf…').addOptions(eggs.slice(0, 25).map((e) => {
        const o = { label: cut(e.name, 100), value: String(e.id), description: cut(`${money(guild.id, e.price, false)} · ${e.messages} messages`, 100) };
        const em = componentEmoji(e.emoji || '🥚');
        if (em) o.emoji = em;
        return o;
      })),
    ));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('pet:inc').setLabel('Mon incubateur').setEmoji('🐣').setStyle(ButtonStyle.Secondary),
  ));
  return { embeds: [embed], components, files: [], attachments: [] };
}

// back : bouton Retour (par défaut : boutique d'œufs ; depuis /boutique : la catégorie Œufs)
function eggView(guild, userId, eggId, { back = 'pet:shop' } = {}) {
  const egg = catalog.getEgg(guild.id, eggId);
  if (!egg || !egg.enabled) return notice('❌ Cet œuf n’est plus en vente.');
  const economy = require('../economy');
  const balance = economy.getBalance(guild.id, userId).balance;
  const pool = catalog.poolOf(egg.id).filter((p) => p.enabled);
  const lines = pool.map((p) => `${rarityOf(p.rarity).emoji} **${p.name}** — ${p.percent < 0.1 ? '<0,1' : p.percent.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`);
  const embed = new EmbedBuilder()
    .setColor(parseInt(egg.color.slice(1), 16) || GOLD)
    .setTitle(`${egg.emoji || '🥚'} ${egg.name}`)
    .setDescription([egg.description, `**Contenu possible :**\n${lines.join('\n') || '*Aucune créature pour le moment.*'}`].filter(Boolean).join('\n\n').slice(0, 4000))
    .addFields(
      { name: 'Prix', value: money(guild.id, egg.price), inline: true },
      { name: 'Éclosion', value: `${fr(egg.messages)} messages`, inline: true },
      { name: 'Ton solde', value: money(guild.id, balance), inline: true },
    );
  const img = images.attach(guild.id, egg.image, 'egg.png');
  if (img.url) embed.setThumbnail(img.url);
  const missing = egg.price - balance;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`pet:buy:${egg.id}`).setLabel(missing > 0 ? `Il manque ${money(guild.id, missing, false)}` : `Acheter pour ${money(guild.id, egg.price, false)}`)
      .setStyle(ButtonStyle.Success).setDisabled(missing > 0 || !pool.length),
    new ButtonBuilder().setCustomId(back).setLabel('Retour').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row], files: img.files, attachments: [] };
}

// ---------- Incubateur ----------
function incubatorView(guild, userId) {
  const cfg = loadConfig(guild.id);
  const eggs = incubator.listUserEggs(guild.id, userId);
  const inc = eggs.filter((e) => e.status === 'incubating');
  const stored = eggs.filter((e) => e.status === 'stored');
  const embed = new EmbedBuilder().setColor(GOLD).setTitle('🐣 Incubateur');

  if (!eggs.length) {
    embed.setDescription('Ton incubateur est vide. Achète un œuf dans la boutique, puis discute sur le serveur pour le faire éclore !');
  } else {
    embed.setDescription(inc.map((e) => {
      const done = Math.min(e.progress, e.required);
      const pct = Math.floor((done / e.required) * 100);
      const left = e.required - done;
      return `🥚 **${e.egg_name}**\n${bar(done, e.required, 16)} **${pct} %**\n-# ${fr(done)} / ${fr(e.required)} messages · ${left > 0 ? `encore ${fr(left)}` : '**prêt : il éclot à ton prochain message !**'}`;
    }).join('\n\n') || '*Aucun œuf en incubation. Choisis-en un dans ta réserve ci-dessous.*');
    if (stored.length) embed.addFields({ name: `Réserve (${stored.length}/${cfg.incubation.maxStored})`, value: stored.slice(0, 15).map((e) => `🥚 ${e.egg_name}`).join('\n') });
  }
  const rules = [`un message compté toutes les ${cfg.incubation.cooldown} s maximum`];
  if (cfg.incubation.minLength) rules.push(`${cfg.incubation.minLength} caractères minimum`);
  rules.push('pas de spam ni de messages répétés');
  embed.addFields({ name: 'Règles', value: `-# ${rules.join(' · ')}` });

  const first = inc[0] ? catalog.getEgg(guild.id, inc[0].egg_id) : null;
  const img = images.attach(guild.id, first?.image, 'egg.png');
  if (img.url) embed.setThumbnail(img.url);

  const components = [];
  if (stored.length && inc.length < cfg.incubation.maxIncubating) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('pet:incstart').setPlaceholder('Mettre un œuf en incubation…')
        .addOptions(stored.slice(0, 25).map((e) => ({ label: cut(e.egg_name, 100), value: String(e.id), description: `${e.required} messages`, emoji: { name: '🥚' } }))),
    ));
  }
  components.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('pet:inc').setLabel('Actualiser').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('pet:shop').setLabel('Boutique d’œufs').setEmoji('🛒').setStyle(ButtonStyle.Secondary),
  ));
  return { embeds: [embed], components, files: img.files, attachments: [] };
}

function hatchAnnounce(guild, userId, hatch) {
  const { pet, species: sp } = hatch;
  const rar = rarityOf(sp.rarity);
  const embed = new EmbedBuilder()
    .setColor(rar.color)
    .setTitle('🐣 Un œuf vient d’éclore !')
    .setDescription(`<@${userId}>, ton **${hatch.userEgg.egg_name}** a éclos… c’est **${catalog.formName(sp, 1)}** ! ${rar.emoji} *${rar.label}*`)
    .addFields(
      { name: 'Type', value: catalog.typeLabel(sp.type), inline: true },
      { name: 'Stats', value: `⚔️ ${pet.atk} · 🛡️ ${pet.def} · ❤️ ${pet.hp}`, inline: true },
      { name: 'Pet', value: `#${pet.id}${pet.team_slot === 1 ? ' · ⭐ actif' : ''}`, inline: true },
    );
  if (hatch.nextEgg) embed.setFooter({ text: `Œuf suivant en incubation : ${hatch.nextEgg.egg_name}` });
  const img = images.attach(guild.id, sp.forms?.[1]?.image, 'pet.png');
  if (img.url) embed.setImage(img.url);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`pet:card:${pet.id}`).setLabel('Voir la fiche').setEmoji('📄').setStyle(ButtonStyle.Secondary),
  );
  return { content: `<@${userId}>`, embeds: [embed], components: [row], files: img.files, allowedMentions: { users: [userId] } };
}

// ---------- Combat ----------
// Image de fond : rien ; on affiche l'état des équipes au fil du journal
function battleFrame(result, upto) {
  const hp = { a: [...result.start.a], b: [...result.start.b] };
  const cur = { a: 0, b: 0 };
  for (const e of result.log.slice(0, upto)) {
    if (e.item) { hp[e.side][e.ai] = e.hp; continue; } // potion : ses propres PV changent
    const foe = e.side === 'a' ? 'b' : 'a';
    hp[foe][e.ti] = e.hp;
    if (e.ko) cur[foe] = e.ti + 1;
  }
  return { hp, cur };
}

function teamField(team, hp, cur, label) {
  const lines = team.slice(0, 6).map((f, i) => {
    const mark = hp[i] <= 0 ? '💀' : i === cur ? '▶️' : '⏸️';
    return `${mark} **${cut(f.name, 40)}**${f.level ? ` · Niv. ${f.level}` : ''}\n${hpBar(hp[i], f.maxHp)} ${fr(Math.max(0, hp[i]))}/${fr(f.maxHp)}`;
  });
  return { name: cut(label, 256), value: lines.join('\n').slice(0, 1024) || '—', inline: true };
}

// opts : { title, labelA, labelB, color, thumb, final: { text, color } }
function battleEmbed(result, upto, opts) {
  const { hp, cur } = battleFrame(result, upto);
  const log = result.log.slice(Math.max(0, upto - 6), upto).map((e) => `\`T${e.round}\` ${battle.describe(e)}`);
  const embed = new EmbedBuilder()
    .setColor(opts.final && upto >= result.log.length ? opts.final.color : opts.color || COLOR)
    .setTitle(opts.title)
    .addFields(
      teamField(result.teams.a, hp.a, cur.a, opts.labelA),
      teamField(result.teams.b, hp.b, cur.b, opts.labelB),
      { name: `Journal · tour ${result.log[upto - 1]?.round || 0}`, value: log.join('\n').slice(0, 1024) || '*Le combat commence…*' },
    );
  if (opts.thumb) embed.setThumbnail(opts.thumb);
  if (opts.final && upto >= result.log.length) embed.setDescription(opts.final.text.slice(0, 4000));
  return embed;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Rejoue le combat en 4 étapes en modifiant le message (send = première réponse, edit = modifications suivantes)
async function playBattle(send, edit, result, opts, { files = [], components = [] } = {}) {
  const n = result.log.length;
  const cuts = n <= 3 ? [n] : [Math.ceil(n / 4), Math.ceil(n / 2), Math.ceil((3 * n) / 4), n];
  await send({ embeds: [battleEmbed(result, cuts[0], opts)], files, attachments: [], components: cuts.length === 1 ? components : [], allowedMentions: { parse: [] } });
  for (let i = 1; i < cuts.length; i += 1) {
    await sleep(1400);
    const last = i === cuts.length - 1;
    await edit({ embeds: [battleEmbed(result, cuts[i], opts)], components: last ? components : [] }).catch(() => {});
  }
}

// ---------- Duel ----------
function duelInvite(guild, aId, bId, expires) {
  const cfg = loadConfig(guild.id);
  const line = (uid) => {
    const p = pets.activePet(guild.id, uid);
    const sp = p ? catalog.getSpecies(guild.id, p.species_id) : null;
    return p ? `${rarityOf(sp?.rarity).emoji} **${pets.displayName(sp, p)}** — Niv. ${p.level}\n⚔️ ${p.atk} · 🛡️ ${p.def} · ❤️ ${p.hp}` : '—';
  };
  const rewarded = arena.duelRewarded(guild.id, aId, bId, cfg);
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('⚔️ Défi lancé !')
    .setDescription(`<@${aId}> défie <@${bId}> en duel de Pets !\n${ts(expires)} : l’invitation expire.`)
    .addFields({ name: 'Challenger', value: line(aId), inline: true }, { name: 'Adversaire', value: line(bId), inline: true })
    .setFooter({ text: (cfg.pvp.mode === 'turn' ? 'Tour par tour · ' : '') + (rewarded.ok ? `Victoire : +${cfg.pvp.exp.win} EXP · Défaite : +${cfg.pvp.exp.lose} EXP · Nul : +${cfg.pvp.exp.draw} EXP` : `Combat amical (sans récompense) : ${rewarded.reason.replace(/<@\d+>/g, 'un joueur')}`) });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`pet:duel:yes:${aId}:${bId}:${expires}`).setLabel('Accepter').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`pet:duel:no:${aId}:${bId}:${expires}`).setLabel('Refuser').setStyle(ButtonStyle.Secondary),
  );
  return { content: `<@${bId}>`, embeds: [embed], components: [row], allowedMentions: { users: [bId] } };
}

// ---------- Duel au tour par tour ----------
function duelSide(st, side) {
  const d = st[side];
  const f = d.fighter;
  const eff = (stat) => battle.effStat(f, stat);
  const buffs = (f.mods || []).map((m) => `${m.stat === 'atk' ? '🗡️' : '🛡️'} +${m.percent} % (${m.turns} tour${m.turns > 1 ? 's' : ''})`);
  const mark = st.ended ? (f.hp <= 0 ? '💀' : '') : st.turn === side ? '▶️' : '⏸️';
  return {
    name: cut(`${mark} ${d.name}`.trim(), 256),
    value: [
      `**${cut(f.name, 60)}**${f.level ? ` · Niv. ${f.level}` : ''}`,
      `${hpBar(f.hp, f.maxHp)} ${fr(Math.max(0, f.hp))}/${fr(f.maxHp)}`,
      `⚔️ ${eff('atk')} · 🛡️ ${eff('def')}${f.type ? ` · ${catalog.typeEmoji(f.type)}` : ''}`,
      buffs.length ? buffs.join(' · ') : null,
      d.team.length > 1 ? `-# ${d.team.map((m, i) => `${m.fighter.hp <= 0 ? '💀' : i === d.idx ? '▶️' : '⏳'} ${cut(m.fighter.name, 20)}`).join(' · ')}` : null,
    ].filter(Boolean).join('\n').slice(0, 1024),
    inline: true,
  };
}

// scene : 'attachment://…' de l'image de la scène (Pets + barres de vie) ; sans elle, les barres sont en texte
function duelBoard(guild, st, { itemsFor = () => [], scene = null } = {}) {
  const trainer = st.kind === 'trainer';
  const head = new EmbedBuilder().setTitle(cut(trainer ? `🧢 Combat contre ${st.b.name}` : `⚔️ Duel : ${st.a.name} contre ${st.b.name}`, 256));
  const journal = {
    name: st.ended ? 'Journal' : `Journal · tour ${st.round}`,
    value: st.log.slice(-6).map((l) => (l.round ? `\`T${l.round}\` ${l.text}` : l.text)).join('\n').slice(-1024) || '—',
  };
  // Avec l'image : en-tête + scène en haut, journal en dessous ; sans : tout dans un seul embed
  let body = head;
  if (scene) {
    head.setImage(scene);
    body = new EmbedBuilder().addFields(journal);
  } else {
    head.addFields(duelSide(st, 'a'), duelSide(st, 'b'), journal);
  }
  const embeds = scene ? [head, body] : [head];
  const color = (c) => embeds.forEach((e) => e.setColor(c));

  if (!st.ended) {
    const cur = st[st.turn];
    color(COLOR);
    head.setDescription(`🎯 **Tour ${st.round}** · à **${cur.name}** de jouer avec **${cut(cur.fighter.name, 60)}** — fin du tour ${ts(st.deadline)}`);
    body.setFooter({ text: 'Sans action à temps : attaque automatique. 3 tours manqués d’affilée = abandon.' });
    const hasItems = itemsFor(cur.userId).length > 0;
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('pet:td:atk').setLabel('Attaquer').setEmoji('⚔️').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('pet:td:item').setLabel('Objet').setEmoji('🎒').setStyle(ButtonStyle.Primary).setDisabled(!hasItems),
      new ButtonBuilder().setCustomId('pet:td:ff').setLabel('Abandonner').setEmoji('🏳️').setStyle(ButtonStyle.Secondary),
    );
    if (trainer) return { content: '', embeds, components: [row], allowedMentions: { parse: [] } };
    return { content: `<@${cur.userId}>, à toi de jouer !`, embeds, components: [row], allowedMentions: { users: [cur.userId] } };
  }

  const r = st.result;
  if (trainer) {
    const t = st.trainer;
    const top = r.forfeit ? `🏳️ Tu as abandonné face à **${t.name}**.`
      : r.winner === 'a' ? `🏆 **Victoire !** Tu as battu **${t.name}** !`
        : r.winner === 'draw' ? `🤝 **Match nul** contre ${t.name} (limite de ${st.cfg.battle.maxRounds} tours).`
          : `💀 **Défaite…** ${t.name} est trop fort cette fois.`;
    const lines = [top, ...rewardLines(guild.id, r.reward), r.winner === 'a' ? null : `-# Tentatives restantes : ${r.tries.left}/${t.attempts}`].filter(Boolean);
    color(r.winner === 'a' ? GOOD : BAD);
    head.setDescription(lines.join('\n').slice(0, 4000));
    return { content: '', embeds, components: [], allowedMentions: { parse: [] } };
  }
  const winName = r.winner === 'draw' ? null : st[r.winner].name;
  const top = {
    ko: `🏆 **${winName}** remporte le duel en ${st.round} tour(s) !`,
    forfeit: `🏳️ **${r.forfeit ? st[r.forfeit].name : ''}** abandonne : victoire de **${winName}** !`,
    rounds: `🤝 **Match nul** : limite de ${st.cfg.battle.maxRounds} tours atteinte.`,
  }[r.reason];
  const lines = [top];
  if (r.rewarded.ok) {
    for (const side of ['a', 'b']) {
      const rl = rewardLines(guild.id, r.rewards[side]);
      if (rl.length) lines.push(`**<@${st[side].userId}>** · ${rl.join('\n')}`);
    }
  } else {
    lines.push(`-# Combat amical, sans récompense : ${r.rewarded.reason.replace(/<@\d+>/g, 'un joueur')}.`);
  }
  color(r.winner === 'draw' ? GOLD : GOOD);
  head.setDescription(lines.join('\n').slice(0, 4000));
  return { content: '', embeds, components: [], allowedMentions: { parse: [] } };
}

// ---------- Dresseurs ----------
function trainerEmbed(guild, t, { compact = false } = {}) {
  const stats = arena.trainerStats(t);
  const team = t.team.map((m) => `${m.type ? catalog.typeEmoji(m.type) : '🔹'} **${m.name}** — Niv. ${m.level}\n-# ⚔️ ${m.atk} · 🛡️ ${m.def} · ❤️ ${fr(m.hp)}`);
  const w = t.rewards.win || {};
  const l = t.rewards.lose || {};
  const rw = (r) => [r.coins ? money(guild.id, r.coins) : null, r.exp ? `${fr(r.exp)} EXP` : null].filter(Boolean).join(' + ') || '—';
  const active = t.status === 'active' && t.ends_at > Math.floor(Date.now() / 1000);
  const embed = new EmbedBuilder()
    .setColor(active ? 0xe67e22 : 0x7a7290)
    .setTitle(`🧢 Dresseur ${t.name}`)
    .setDescription([t.description, active ? `Disponible jusqu’à ${ts(t.ends_at, 'f')} (${ts(t.ends_at)})` : '**Ce Dresseur est reparti.**'].filter(Boolean).join('\n\n'))
    .addFields(
      { name: 'Difficulté', value: STAR(t.difficulty), inline: true },
      { name: 'Tentatives', value: `${t.attempts} par membre · ${t.mode === 'turn' ? 'tour par tour' : 'combat auto'}`, inline: true },
      { name: 'Bilan', value: `${stats.wins} victoire(s) · ${stats.players} joueur(s)`, inline: true },
    );
  if (!compact) embed.addFields({ name: `Équipe (${t.team.length})`, value: team.join('\n').slice(0, 1024) });
  embed.addFields({ name: 'Récompenses', value: `🏆 Victoire : ${rw(w)}\n🎗️ Défaite : ${rw(l)}` });
  const img = images.attach(guild.id, t.image, `trainer${t.id}.png`);
  // Discord place toujours la grande image en bas d'un embed : pour l'avoir en grand AU-DESSUS,
  // elle a son propre embed, affiché juste avant la fiche
  const banner = img.url ? new EmbedBuilder().setColor(embed.data.color).setImage(img.url) : null;
  return { embed, banner, files: img.files, active };
}

function trainerPanel(guild, t) {
  const { embed, banner, files, active } = trainerEmbed(guild, t);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`pet:tr:${t.id}`).setLabel(active ? 'Affronter' : 'Terminé').setEmoji('⚔️').setStyle(ButtonStyle.Danger).setDisabled(!active),
  );
  return { embeds: banner ? [banner, embed] : [embed], components: [row], files, attachments: [], allowedMentions: { parse: [] } };
}

// ---------- Boss ----------
function bossPanel(guild, ev) {
  const board = arena.contributions(ev.id);
  const now = Math.floor(Date.now() / 1000);
  const active = ev.status === 'active' && ev.ends_at > now;
  const pct = ev.hp_max ? (ev.hp / ev.hp_max) * 100 : 0;
  const status = {
    active: active ? `⏳ Fin ${ts(ev.ends_at)}` : '⏳ Temps écoulé…',
    won: `🏆 **Vaincu !**${ev.killer_id ? ` Coup final : <@${ev.killer_id}>` : ''}`,
    failed: '💨 **Le Boss s’est enfui…** Le temps est écoulé.',
    cancelled: '⛔ Événement annulé par le staff.',
  }[ev.status];
  const top = board.slice(0, 5).map((c, i) => `${MEDALS[i] || `**#${i + 1}**`} <@${c.user_id}> — ${fr(c.damage)} dégâts`);
  const part = ev.rewards.participation || {};
  const rewards = [
    (part.coins || part.exp) ? `🎗️ Participation (si vaincu) : ${[part.coins ? money(guild.id, part.coins) : null, part.exp ? `${fr(part.exp)} EXP` : null].filter(Boolean).join(' + ')}` : null,
    ...(ev.rewards.top || []).slice(0, 3).map((r, i) => `${MEDALS[i]} Bonus : ${[r.coins ? money(guild.id, r.coins) : null, r.exp ? `${fr(r.exp)} EXP` : null].filter(Boolean).join(' + ') || '—'}`),
    ev.rewards.attemptExp ? `⚔️ Chaque attaque : +${fr(ev.rewards.attemptExp)} EXP` : null,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setColor(ev.status === 'won' ? GOOD : ev.status === 'active' ? BAD : 0x7a7290)
    .setTitle(`👹 BOSS : ${ev.name}`)
    .setDescription([
      `**PV : ${fr(ev.hp)} / ${fr(ev.hp_max)}** (${pct.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %)`,
      hpBar(ev.hp, ev.hp_max, 14),
      status,
    ].join('\n'))
    .addFields(
      { name: 'Stats', value: `⚔️ ${fr(ev.atk)} · 🛡️ ${fr(ev.def)}${ev.type ? ` · ${catalog.typeLabel(ev.type)}` : ''}`, inline: true },
      { name: 'Tentatives', value: `${ev.attempts} par membre · ${ev.rounds} tours`, inline: true },
      { name: 'Participants', value: fr(board.length), inline: true },
      { name: 'Meilleurs contributeurs', value: top.join('\n') || '*Personne n’a encore attaqué. À vous !*' },
    );
  if (rewards.length) embed.addFields({ name: 'Récompenses', value: rewards.join('\n').slice(0, 1024) });
  const img = images.attach(guild.id, ev.image, `boss${ev.id}.png`);
  if (img.url) embed.setImage(img.url);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`pet:boss:atk:${ev.id}`).setLabel('Attaquer').setEmoji('⚔️').setStyle(ButtonStyle.Danger).setDisabled(!active),
    new ButtonBuilder().setCustomId(`pet:boss:top:${ev.id}`).setLabel('Classement').setEmoji('🏆').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row], files: img.files, attachments: [], allowedMentions: { parse: [] } };
}

function bossBoard(guild, ev, { final = false, given = [] } = {}) {
  const board = arena.contributions(ev.id);
  const gift = new Map(given.map((g) => [g.userId, g]));
  const lines = board.slice(0, 20).map((c, i) => {
    const g = gift.get(c.user_id);
    const extra = g ? ` · 🎁 ${[g.coins ? money(guild.id, g.coins) : null, g.exp ? `${fr(g.exp)} EXP` : null].filter(Boolean).join(' + ')}` : '';
    return `${MEDALS[i] || `**#${i + 1}**`} <@${c.user_id}> — **${fr(c.damage)}** dégâts (${c.attempts} essai(s))${extra}`;
  });
  const total = board.reduce((s, c) => s + c.damage, 0);
  const title = final
    ? ev.status === 'won' ? `🏆 ${ev.name} est vaincu !` : `💨 ${ev.name} s’est enfui…`
    : `🏆 Classement — ${ev.name}`;
  const embed = new EmbedBuilder()
    .setColor(ev.status === 'won' ? GOOD : final ? 0x7a7290 : COLOR)
    .setTitle(title)
    .setDescription([
      final && ev.status === 'won' ? `Bravo à tous ! ${board.length} participant(s), ${fr(total)} dégâts au total. Chaque participant reçoit sa récompense.` : null,
      final && ev.status !== 'won' ? `Il restait **${fr(ev.hp)}** PV. Aucune récompense cette fois, retentez votre chance au prochain !` : null,
      lines.join('\n') || '*Aucun participant.*',
      board.length > 20 ? `*… et ${board.length - 20} autre(s) participant(s).*` : null,
    ].filter(Boolean).join('\n\n').slice(0, 4000));
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

// ---------- Classements ----------
const BOARDS = {
  level: { label: 'Niveaux', emoji: '📈' },
  collection: { label: 'Collection', emoji: '📚' },
  pvp: { label: 'Duels', emoji: '⚔️' },
  boss: { label: 'Boss', emoji: '👹' },
};
function leaderboardView(guild, kind = 'level', page = 0) {
  if (!BOARDS[kind]) kind = 'level';
  page = Math.max(0, Number(page) || 0);
  const rows = pets.leaderboard(guild.id, kind, PER_PAGE + 1, page * PER_PAGE);
  const more = rows.length > PER_PAGE;
  const shown = rows.slice(0, PER_PAGE);
  const lines = shown.map((r, i) => {
    const rank = page * PER_PAGE + i + 1;
    const pos = MEDALS[rank - 1] || `**#${rank}**`;
    switch (kind) {
      case 'collection': return `${pos} <@${r.user_id}> — **${r.species}** espèce(s) · ${r.pets} Pet(s)`;
      case 'pvp': return `${pos} <@${r.user_id}> — **${r.wins}** victoire(s) · ${r.losses} défaite(s)`;
      case 'boss': return `${pos} <@${r.user_id}> — **${fr(r.damage)}** dégâts sur ${r.events} Boss`;
      default: {
        const sp = catalog.getSpecies(guild.id, r.species_id);
        return `${pos} ${rarityOf(r.rarity).emoji} **${pets.displayName(sp, r)}** — Niv. **${r.level}** · <@${r.user_id}>`;
      }
    }
  });
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`${BOARDS[kind].emoji} Classement Pets — ${BOARDS[kind].label}`)
    .setDescription(lines.join('\n') || '*Personne pour le moment. À vous de jouer !*')
    .setFooter({ text: `Page ${page + 1}` });
  const components = [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('pet:lb').setPlaceholder('Changer de classement').addOptions(
        Object.entries(BOARDS).map(([k, b]) => ({ label: b.label, value: k, emoji: { name: b.emoji }, default: k === kind })),
      ),
    ),
  ];
  if (page > 0 || more) {
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`pet:lbp:${kind}:${page - 1}`).setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(`pet:lbp:${kind}:${page + 1}`).setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(!more),
    ));
  }
  return { embeds: [embed], components, allowedMentions: { parse: [] } };
}

// ---------- Statistiques d'un membre ----------
function statsView(guild, userId) {
  const s = pets.userStats(guild.id, userId);
  const member = guild.members.cache.get(userId);
  const active = pets.activePet(guild.id, userId);
  const sp = active ? catalog.getSpecies(guild.id, active.species_id) : null;
  const c = incubator.counts(guild.id, userId);
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: `Statistiques de ${member?.displayName || 'ce membre'}`, iconURL: member?.displayAvatarURL({ size: 64 }) })
    .addFields(
      { name: '📚 Collection', value: `${s.pets} Pet(s)\n${s.species}/${s.totalSpecies} espèce(s)`, inline: true },
      { name: '🐣 Œufs', value: `${s.hatched} éclos\n${c.incubating} en incubation · ${c.stored} en réserve`, inline: true },
      { name: '📈 Meilleur niveau', value: String(s.best || '—'), inline: true },
      { name: '⚔️ Duels', value: `${s.pvp.wins} V · ${s.pvp.losses} D · ${s.pvp.draws} N`, inline: true },
      { name: '🎯 Tous les combats', value: `${s.wins} V · ${s.losses} D · ${s.draws} N`, inline: true },
      { name: '👹 Boss', value: `${fr(s.bossDamage)} dégâts\n${s.bossEvents} participation(s)`, inline: true },
      { name: '⭐ Pet actif', value: active ? `${pets.displayName(sp, active)} — Niv. ${active.level}` : '—', inline: true },
      { name: '🎁 Gagné en combat', value: money(guild.id, s.coins), inline: true },
    );
  return { embeds: [embed], allowedMentions: { parse: [] } };
}

module.exports = {
  COLOR, GOOD, BAD, GOLD, BOARDS,
  cut, fr, bar, hpBar, money, notice, canPost, rewardLines, componentEmoji,
  petCard, releaseConfirm, collectionView, teamView, shopView, eggView, incubatorView, hatchAnnounce,
  battleEmbed, playBattle, duelInvite, duelBoard, trainerEmbed, trainerPanel, bossPanel, bossBoard, leaderboardView, statsView, STAR,
};
