// Boutique directement sur Discord : menus et boutons en message privé (éphémère)
const {
  EmbedBuilder, AttachmentBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, MessageFlags, PermissionFlagsBits, parseEmoji,
} = require('discord.js');
const economy = require('./economy');
const petItems = require('./pets/items');

// Les 3 potions de Pets sont ajoutées à la boutique la première fois (si les Pets sont activés)
function seedPotions(guildId) {
  try { return petItems.ensurePotions(guildId); } catch (err) { console.error('[shop] potions :', err.message); return false; }
}
const potionText = (it) => (it.pet_item ? petItems.effectText(it.pet_item) : '');

// ---------- Sections de la boutique ----------
// Chaque article est rangé dans une section ; les œufs de Pets ont la leur (achat via le bouton « Œufs de Pets »)
const SECTIONS = [
  { key: 'role', title: '🎭 Rôles' },
  { key: 'pet', title: '🐾 Objets pour Pets' },
  { key: 'egg', title: '🥚 Œufs de Pets' },
  { key: 'other', title: '🎁 Autres articles' },
];
const sectionOf = (it) => (it.pet_item ? 'pet' : it.role_id ? 'role' : 'other');
const ORDER = Object.fromEntries(SECTIONS.map((sec, i) => [sec.key, i]));
const sortBySection = (items) => [...items].sort((a, b) => ORDER[sectionOf(a)] - ORDER[sectionOf(b)]);

// Œufs en vente (seulement si les Pets sont activés)
function eggsOnSale(guildId) {
  if (!require('./pets/config').loadConfig(guildId).enabled) return [];
  return require('./pets/catalog').listEggs(guildId).filter((e) => e.enabled);
}

// Ligne d'un article : nom et prix, puis en petit (une seule ligne) l'effet de la potion ou la description
const oneLine = (t) => String(t || '').replace(/\s+/g, ' ').trim();
// Prix court dans les listes : « 60 🪙 » (le nom de la monnaie seulement s'il n'y a pas d'emoji)
const price = (cfg, n) => (cfg.currency.emoji ? `${Number(n || 0).toLocaleString('fr-FR')} ${cfg.currency.emoji}` : economy.format(cfg, n));
function itemLine(cfg, it, extra = []) {
  const detail = [it.pet_item ? potionText(it) : cut(oneLine(it.description), 70), ...extra].filter(Boolean);
  return `${it.emoji || '🎁'} **${it.name}** · ${price(cfg, it.price)}` + (detail.length ? `\n-# ${detail.join(' · ')}` : '');
}
function eggLine(cfg, e) {
  const msgs = `${e.messages} message${e.messages > 1 ? 's' : ''} pour éclore`;
  const detail = [cut(oneLine(e.description), 50), msgs].filter(Boolean).join(' · ');
  return `${e.emoji || '🥚'} **${e.name}** · ${price(cfg, e.price)}\n-# ${detail}`;
}

// Texte de la boutique : un vrai titre par section non vide, les articles serrés en dessous.
// budget = place disponible dans la description de l'embed (4096 max) ; au-delà, « … et N autre(s) »
function sectionText(groups, budget = 3800) {
  const blocks = [];
  let used = 0;
  for (const sec of SECTIONS) {
    const lines = groups[sec.key] || [];
    if (!lines.length) continue;
    const head = `### ${sec.title}`;
    let body = '';
    let shown = 0;
    for (const line of lines) {
      if (used + head.length + body.length + line.length + 40 > budget) break;
      body += (body ? '\n' : '') + line;
      shown += 1;
    }
    if (shown < lines.length) body += `${body ? '\n' : ''}-# *… et ${lines.length - shown} autre(s)*`;
    const block = `${head}\n${body}`;
    used += block.length + 2;
    blocks.push(block);
  }
  return blocks.join('\n\n');
}

const PER_PAGE = 10;
const COLOR = 0x8b4fd0;
const STATUS = { done: '✅ Livré', pending: '⏳ À livrer par le staff', refunded: '↩️ Remboursé' };

// Discord refuse tout le message si un emoji de composant est invalide : on ne garde que les sûrs
function componentEmoji(e) {
  if (!e) return null;
  if (/^<a?:\w{2,32}:\d{17,20}>$/.test(e)) return parseEmoji(e);
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(e) ? { name: e } : null;
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// Logo de la monnaie en vignette (renvoyé à chaque affichage)
function withLogo(guildId, embed) {
  if (!economy.hasLogo(guildId)) return [];
  embed.setThumbnail('attachment://coin.png');
  return [new AttachmentBuilder(economy.logoPath(guildId), { name: 'coin.png' })];
}

// ---------- Navigation ----------
// Accueil : un bouton par catégorie ; catégorie : liste + menu de choix ; fiche : achat.
// Identifiants : shop:home · shop:cat:<cat>:<page> · shop:select:<cat>:<page> · shop:buy:<id>:<cat>:<page> · shop:mine
const CATEGORIES = {
  role: { label: 'Rôles', emoji: '🎭', title: '🎭 Rôles', empty: 'Aucun rôle en vente pour le moment.' },
  pet: { label: 'Potions', emoji: '🧪', title: '🐾 Objets pour Pets', empty: 'Aucune potion en vente pour le moment.' },
  egg: { label: 'Œufs', emoji: '🥚', title: '🥚 Œufs de Pets', empty: 'Aucun œuf en vente pour le moment.' },
  other: { label: 'Autres', emoji: '🎁', title: '🎁 Autres articles', empty: 'Aucun autre article pour le moment.' },
};
// Couleurs choisies dans le dashboard (Boutique → Réglages)
const STYLES = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };
const styleOf = (cfg, key) => STYLES[cfg.shop.buttons?.[key]] ?? ButtonStyle.Primary;
const CAT_ORDER = ['role', 'pet', 'egg', 'other'];
const catOf = (c) => (CATEGORIES[c] ? c : 'role');

const homeButton = () =>
  new ButtonBuilder().setCustomId('shop:home').setLabel('Accueil').setEmoji('🛒').setStyle(ButtonStyle.Secondary);
// Retour : vers la catégorie d'où l'on vient, sinon vers l'accueil
const backRow = (cat = null, page = 0) =>
  new ActionRowBuilder().addComponents(
    cat
      ? new ButtonBuilder().setCustomId(`shop:cat:${cat}:${page}`).setLabel('Retour').setEmoji('↩️').setStyle(ButtonStyle.Secondary)
      : homeButton()
  );

// Contenu d'une catégorie (articles de la boutique, ou œufs)
function catalogOf(guildId, cat) {
  if (cat === 'egg') return eggsOnSale(guildId);
  return economy.listItems(guildId).filter((i) => i.enabled && sectionOf(i) === cat);
}

// ---------- Vues ----------
// Accueil : aperçu de toute la boutique + 4 boutons de catégorie
function homeView(member, cfg) {
  const guildId = member.guild.id;
  if (seedPotions(guildId)) refreshPanel(member.guild).catch(() => {});
  const balance = economy.getBalance(guildId, member.id).balance;
  const counts = Object.fromEntries(CAT_ORDER.map((c) => [c, catalogOf(guildId, c).length]));

  const groups = {};
  for (const it of sortBySection(economy.listItems(guildId).filter((i) => i.enabled))) {
    (groups[sectionOf(it)] ||= []).push(itemLine(cfg, it));
  }
  const eggs = eggsOnSale(guildId);
  if (eggs.length) groups.egg = eggs.map((e) => eggLine(cfg, e));
  const intro = cfg.shop.description ? cut(cfg.shop.description, 500) : '';
  const body = sectionText(groups, 3900 - intro.length) || '*La boutique est vide pour le moment. Reviens bientôt !*';

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`🛒 ${cfg.shop.title}`)
    .setDescription([intro, body].filter(Boolean).join('\n\n'))
    .addFields({ name: '💰 Ton solde', value: economy.format(cfg, balance) })
    .setFooter({ text: 'Choisis une catégorie pour acheter' });
  const files = withLogo(guildId, embed);

  const cats = new ActionRowBuilder().addComponents(
    CAT_ORDER.map((c) => {
      const k = CATEGORIES[c];
      return new ButtonBuilder().setCustomId(`shop:cat:${c}:0`).setLabel(`${k.label} (${counts[c]})`).setEmoji(k.emoji)
        .setStyle(styleOf(cfg, c)).setDisabled(counts[c] === 0);
    })
  );
  const extra = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('shop:mine').setLabel('Mes achats').setEmoji('🧾').setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [cats, extra], files, attachments: [] };
}

// Une catégorie : ses articles en détail, et le menu pour en choisir un
function categoryView(member, cfg, cat, page = 0) {
  cat = catOf(cat);
  const k = CATEGORIES[cat];
  const guildId = member.guild.id;
  const list = catalogOf(guildId, cat);
  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  page = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  const shown = list.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
  const balance = economy.getBalance(guildId, member.id).balance;

  const lines = shown.map((x) => {
    if (cat === 'egg') return eggLine(cfg, x);
    const blocked = economy.whyNot(member, x, balance, cfg);
    return itemLine(cfg, x, [
      x.role_id ? `rôle <@&${x.role_id}>` : null,
      x.stock !== null ? (x.stock > 0 ? `${x.stock} en stock` : 'épuisé') : null,
      blocked ? `🔒 ${blocked}` : null,
    ]);
  });

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(k.title)
    .setDescription((lines.join('\n\n') || `*${k.empty}*`).slice(0, 4000))
    .addFields({ name: '💰 Ton solde', value: economy.format(cfg, balance) })
    .setFooter({ text: `${pages > 1 ? `Page ${page + 1}/${pages} · ` : ''}Choisis ${cat === 'egg' ? 'un œuf' : 'un article'} dans le menu` });
  const files = withLogo(guildId, embed);

  const components = [];
  if (shown.length) {
    // Les œufs passent par le système de Pets (fiche de l'œuf, achat, incubation)
    const menu = new StringSelectMenuBuilder()
      .setCustomId(cat === 'egg' ? 'pet:egg:shop' : `shop:select:${cat}:${page}`)
      .setPlaceholder(cat === 'egg' ? 'Choisis un œuf…' : 'Choisis un article…')
      .addOptions(shown.map((x) => {
        const detail = cat === 'egg' ? `${x.messages} messages pour éclore` : x.pet_item ? potionText(x) : oneLine(x.description);
        const opt = {
          label: cut(x.name, 100),
          value: String(x.id),
          description: cut(`${economy.format(cfg, x.price, false)}${detail ? ` · ${detail}` : ''}`, 100),
        };
        const emoji = componentEmoji(x.emoji || (cat === 'egg' ? '🥚' : null));
        if (emoji) opt.emoji = emoji;
        return opt;
      }));
    components.push(new ActionRowBuilder().addComponents(menu));
  }
  const nav = new ActionRowBuilder();
  if (pages > 1) {
    nav.addComponents(
      new ButtonBuilder().setCustomId(`shop:cat:${cat}:${page - 1}`).setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(`shop:cat:${cat}:${page + 1}`).setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
    );
  }
  nav.addComponents(homeButton());
  components.push(nav);
  return { embeds: [embed], components, files, attachments: [] };
}

function itemView(member, cfg, itemId, cat = null, page = 0) {
  const guildId = member.guild.id;
  const it = economy.getItem(guildId, itemId);
  if (!it || !it.enabled) return messageView(member, cfg, '❌ Cet article n’est plus disponible.', 0xf05064, cat, page);
  cat = cat ? catOf(cat) : sectionOf(it);
  const balance = economy.getBalance(guildId, member.id).balance;
  const blocked = economy.whyNot(member, it, balance, cfg);

  const embed = new EmbedBuilder()
    .setColor(blocked ? 0x7a7290 : 0x3ecf8e)
    .setTitle(`${it.emoji || '🎁'} ${it.name}`)
    .setDescription(it.description || null)
    .addFields(
      { name: 'Prix', value: economy.format(cfg, it.price), inline: true },
      { name: 'Ton solde', value: economy.format(cfg, balance), inline: true },
      {
        name: 'Ce que tu reçois',
        value: it.pet_item
          ? `Une potion dans ton sac (\`/pet sac\`), à utiliser en combat : ${potionText(it)}`
          : it.role_id ? `Le rôle <@&${it.role_id}>, tout de suite` : 'Livré à la main par le staff',
        inline: false,
      }
    );
  if (it.stock !== null) embed.addFields({ name: 'Stock', value: it.stock > 0 ? String(it.stock) : 'Épuisé', inline: true });
  if (it.per_user !== null) {
    embed.addFields({ name: 'Limite', value: `${economy.purchasedCount(guildId, member.id, it.id)}/${it.per_user} par membre`, inline: true });
  }
  if (blocked) embed.addFields({ name: '🔒 Impossible pour le moment', value: blocked });
  const files = withLogo(guildId, embed);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`shop:buy:${it.id}:${cat}:${page}`)
      .setLabel(cut(`Acheter pour ${economy.format(cfg, it.price, false)}`, 80))
      .setStyle(ButtonStyle.Success)
      .setDisabled(Boolean(blocked)),
    new ButtonBuilder().setCustomId(`shop:cat:${cat}:${page}`).setLabel('Retour').setEmoji('↩️').setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row], files, attachments: [] };
}

function mineView(member, cfg) {
  const history = economy.userPurchases(member.guild.id, member.id, 15);
  const lines = history.map(
    (p) => `**${p.item_name}** — ${economy.format(cfg, p.price)} · <t:${p.created_at}:d>\n-# ${STATUS[p.status] || p.status}`
  );
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🧾 Mes achats')
    .setDescription(lines.join('\n\n') || '*Tu n’as encore rien acheté.*')
    .setFooter({ text: '15 derniers achats' });
  return { embeds: [embed], components: [backRow()], files: withLogo(member.guild.id, embed), attachments: [] };
}

function messageView(member, cfg, text, color, cat = null, page = 0) {
  const balance = economy.getBalance(member.guild.id, member.id).balance;
  const embed = new EmbedBuilder().setColor(color).setDescription(text).addFields({ name: 'Ton solde', value: economy.format(cfg, balance) });
  const row = backRow(cat, page);
  if (cat) row.addComponents(homeButton());
  return { embeds: [embed], components: [row], files: withLogo(member.guild.id, embed), attachments: [] };
}

// ---------- Ouverture (commande /boutique ou bouton d'un panneau) ----------
async function openShop(interaction) {
  const cfg = economy.loadConfig(interaction.guildId);
  if (!cfg.enabled || !cfg.shop.enabled) {
    return interaction.reply({ content: '🛒 La boutique n’est pas ouverte sur ce serveur.', flags: MessageFlags.Ephemeral });
  }
  const member = await interaction.guild.members.fetch(interaction.user.id);
  return interaction.reply({ ...homeView(member, cfg), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

// ---------- Boutons et menus « shop:… » ----------
async function handleShopInteraction(interaction) {
  const [, action, ...args] = interaction.customId.split(':');
  if (action === 'open') return openShop(interaction);

  const cfg = economy.loadConfig(interaction.guildId);
  if (!cfg.enabled || !cfg.shop.enabled) {
    return interaction.update({ content: '🛒 La boutique est fermée.', embeds: [], components: [], attachments: [] });
  }
  const member = await interaction.guild.members.fetch(interaction.user.id);

  switch (action) {
    case 'home':
    case 'page': // anciens messages (avant les catégories)
      return interaction.update(homeView(member, cfg));
    case 'cat':
      return interaction.update(categoryView(member, cfg, args[0], args[1]));
    case 'mine':
      return interaction.update(mineView(member, cfg));
    case 'select': {
      // Nouveau format : select:<cat>:<page> ; ancien : select:<page>
      const [cat, page] = args.length >= 2 ? args : [null, 0];
      return interaction.update(itemView(member, cfg, interaction.values?.[0], cat, page));
    }
    case 'buy': {
      const [itemId, cat, page] = args.length >= 3 ? args : [args[0], null, 0];
      await interaction.deferUpdate();
      const result = await economy.buy(member, itemId);
      if (!result.ok) return interaction.editReply(messageView(member, cfg, `❌ ${result.reason}`, 0xf05064, cat, page));
      const what = `${result.item.emoji ? `${result.item.emoji} ` : ''}**${result.item.name}**`;
      const text =
        result.item.pet_item
          ? `✅ Tu as acheté ${what} ! Elle est dans ton sac 🎒 : utilise-la pendant un duel, contre un Dresseur ou un Boss.`
          : result.status === 'pending'
            ? `✅ Tu as acheté ${what} ! Un membre du staff va te le livrer.`
            : `✅ Tu as acheté ${what} ! Le rôle <@&${result.item.role_id}> t’a été donné.`;
      await interaction.editReply(messageView(member, cfg, text, 0x3ecf8e, cat || sectionOf(result.item), page));
      // Reçu privé : seul l'acheteur le voit, avec « Rejeter ce message »
      if (result.privateReceipt) {
        await interaction.followUp({ embeds: [result.privateReceipt], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => {});
      }
      refreshPanel(member.guild).catch(() => {}); // le stock affiché sur le panneau change
      return undefined;
    }
    default:
      return undefined;
  }
}

// ---------- Panneau public dans un salon ----------
function panelPayload(guild, cfg) {
  seedPotions(guild.id);
  const groups = {};
  for (const it of sortBySection(economy.listItems(guild.id).filter((i) => i.enabled))) {
    const out = it.stock !== null && it.stock <= 0 ? ['~~épuisé~~'] : [];
    (groups[sectionOf(it)] ||= []).push(itemLine(cfg, it, out));
  }
  const eggs = eggsOnSale(guild.id);
  if (eggs.length) groups.egg = eggs.map((e) => eggLine(cfg, e));
  const intro = cfg.shop.description ? cut(cfg.shop.description, 500) : '';
  const body = sectionText(groups, 3900 - intro.length) || '*Aucun article pour le moment.*';

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`🛒 ${cfg.shop.title}`)
    .setDescription([intro, body].filter(Boolean).join('\n\n'))
    .setFooter({ text: `Gagne des ${cfg.currency.name} en discutant sur le serveur.` });
  const files = withLogo(guild.id, embed);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('shop:open').setLabel('Ouvrir la boutique').setEmoji('🛒').setStyle(styleOf(cfg, 'open'))
  );
  return { embeds: [embed], components: [row], files, attachments: [], allowedMentions: { parse: [] } };
}

// Publie le panneau, ou met à jour celui qui existe déjà
async function publishPanel(guild, channelId) {
  const cfg = economy.loadConfig(guild.id);
  const channel = channelId ? await guild.channels.fetch(channelId).catch(() => null) : null;
  if (!channel?.isTextBased()) return { ok: false, reason: 'Choisis un salon pour le panneau.' };
  const needed = [
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles,
  ];
  if (!channel.permissionsFor(guild.members.me)?.has(needed)) {
    return { ok: false, reason: 'Aiby doit pouvoir voir le salon, y écrire, intégrer des liens et joindre des fichiers.' };
  }

  const payload = panelPayload(guild, cfg);
  const old = cfg.shop.panel;
  let message = null;
  // Même salon : on modifie le message existant ; autre salon : on supprime l'ancien
  if (old.messageId && old.channelId === channel.id) {
    message = await channel.messages.fetch(old.messageId).catch(() => null);
    if (message) await message.edit(payload);
  } else if (old.messageId && old.channelId) {
    const oldChannel = await guild.channels.fetch(old.channelId).catch(() => null);
    await oldChannel?.messages?.delete(old.messageId).catch(() => {});
  }
  if (!message) message = await channel.send(payload);

  cfg.shop.panel = { channelId: channel.id, messageId: message.id };
  economy.saveConfig(guild.id, cfg);
  return { ok: true, url: message.url };
}

// Démarrage du bot : ajoute les potions là où les Pets sont activés, et met le panneau à jour
async function seedAll(client) {
  for (const guild of client.guilds.cache.values()) {
    if (seedPotions(guild.id)) await refreshPanel(guild).catch(() => {});
  }
}

// Après une modification : met à jour le panneau s'il est publié (sans rien créer)
async function refreshPanel(guild) {
  const { panel } = economy.loadConfig(guild.id).shop;
  if (!panel.messageId) return { ok: true };
  return publishPanel(guild, panel.channelId).catch((err) => ({ ok: false, reason: err.message }));
}

async function removePanel(guild) {
  const cfg = economy.loadConfig(guild.id);
  const { channelId, messageId } = cfg.shop.panel;
  if (channelId && messageId) {
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    await channel?.messages?.delete(messageId).catch(() => {});
  }
  cfg.shop.panel = { channelId, messageId: null };
  economy.saveConfig(guild.id, cfg);
}

module.exports = { openShop, handleShopInteraction, publishPanel, refreshPanel, removePanel, seedAll };
