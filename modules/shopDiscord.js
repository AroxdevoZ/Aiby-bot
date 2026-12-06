// Boutique directement sur Discord : menus et boutons en message privé (éphémère)
const {
  EmbedBuilder, AttachmentBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, MessageFlags, PermissionFlagsBits, parseEmoji,
} = require('discord.js');
const economy = require('./economy');

const PER_PAGE = 10;
const MAX_EGG_LINES = 10;

// Œufs de Pets en vente (vide si le système de Pets est désactivé)
function petEggs(guildId) {
  const petsCfg = require('./pets/config');
  if (!petsCfg.loadConfig(guildId).enabled) return [];
  const catalog = require('./pets/catalog');
  return catalog.listEggs(guildId).filter((e) => e.enabled && catalog.poolOf(e.id).some((p) => p.enabled));
}

function eggLines(guildId, cfg, eggs) {
  const lines = eggs.slice(0, MAX_EGG_LINES).map(
    (e) => `${e.emoji || '🥚'} **${e.name}** — ${economy.format(cfg, e.price)}\n-# éclot après ${Number(e.messages).toLocaleString('fr-FR')} messages`
  );
  if (eggs.length > MAX_EGG_LINES) lines.push(`*… et ${eggs.length - MAX_EGG_LINES} autre(s) œuf(s)*`);
  return lines;
}

// Bouton qui ouvre la boutique d'œufs du système de Pets (message que seul le membre voit)
const eggButton = () =>
  new ButtonBuilder().setCustomId('pet:shop').setLabel('Œufs de Pets').setEmoji('🥚').setStyle(ButtonStyle.Secondary);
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

const backRow = (page = 0) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`shop:page:${page}`).setLabel('Retour à la boutique').setEmoji('🛒').setStyle(ButtonStyle.Secondary)
  );

// ---------- Vues ----------
function listView(member, cfg, page = 0) {
  const guildId = member.guild.id;
  const items = economy.listItems(guildId).filter((i) => i.enabled);
  const pages = Math.max(1, Math.ceil(items.length / PER_PAGE));
  page = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  const shown = items.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
  const balance = economy.getBalance(guildId, member.id).balance;

  const lines = shown.map((it) => {
    const blocked = economy.whyNot(member, it, balance, cfg);
    const info = [
      it.role_id ? `rôle <@&${it.role_id}>` : null,
      it.stock !== null ? (it.stock > 0 ? `${it.stock} en stock` : 'épuisé') : null,
      blocked ? `🔒 ${blocked}` : null,
    ].filter(Boolean);
    return `${it.emoji || '🎁'} **${it.name}** — ${economy.format(cfg, it.price)}` + (info.length ? `\n-# ${info.join(' · ')}` : '');
  });

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`🛒 ${cfg.shop.title}`)
    .setDescription(
      [cfg.shop.description, lines.join('\n\n') || '*La boutique est vide pour le moment. Reviens bientôt !*'].filter(Boolean).join('\n\n').slice(0, 4000)
    )
    .addFields({ name: 'Ton solde', value: economy.format(cfg, balance) });
  const eggs = petEggs(guildId);
  if (eggs.length) {
    embed.addFields({ name: '🥚 Œufs de Pets', value: `${eggLines(guildId, cfg, eggs).join('\n')}\n-# Bouton « Œufs de Pets » pour les acheter.`.slice(0, 1024) });
  }
  embed.setFooter({ text: pages > 1 ? `Page ${page + 1}/${pages} · Choisis un article dans le menu` : 'Choisis un article dans le menu' });
  const files = withLogo(guildId, embed);

  const components = [];
  if (shown.length) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`shop:select:${page}`)
          .setPlaceholder('Choisis un article…')
          .addOptions(
            shown.map((it) => {
              const opt = {
                label: cut(it.name, 100),
                value: String(it.id),
                description: cut(`${economy.format(cfg, it.price, false)}${it.description ? ` · ${it.description}` : ''}`, 100),
              };
              const emoji = componentEmoji(it.emoji);
              if (emoji) opt.emoji = emoji;
              return opt;
            })
          )
      )
    );
  }
  const nav = new ActionRowBuilder();
  if (pages > 1) {
    nav.addComponents(
      new ButtonBuilder().setCustomId(`shop:page:${page - 1}`).setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(`shop:page:${page + 1}`).setEmoji('▶️').setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1)
    );
  }
  nav.addComponents(new ButtonBuilder().setCustomId(`shop:mine:${page}`).setLabel('Mes achats').setEmoji('🧾').setStyle(ButtonStyle.Secondary));
  if (eggs.length) nav.addComponents(eggButton());
  // Système de Pets : les œufs s'achètent avec la même monnaie
  const petsCfg = require('./pets/config').loadConfig(guildId);
  if (petsCfg.enabled && require('./pets/catalog').listEggs(guildId).some((e) => e.enabled)) {
    nav.addComponents(new ButtonBuilder().setCustomId('pet:shop').setLabel('Œufs de Pets').setEmoji('🥚').setStyle(ButtonStyle.Primary));
  }
  components.push(nav);
  return { embeds: [embed], components, files, attachments: [] };
}

function itemView(member, cfg, itemId, page = 0) {
  const guildId = member.guild.id;
  const it = economy.getItem(guildId, itemId);
  if (!it || !it.enabled) return messageView(member, cfg, '❌ Cet article n’est plus disponible.', 0xf05064, page);
  const balance = economy.getBalance(guildId, member.id).balance;
  const blocked = economy.whyNot(member, it, balance, cfg);

  const embed = new EmbedBuilder()
    .setColor(blocked ? 0x7a7290 : 0x3ecf8e)
    .setTitle(`${it.emoji || '🎁'} ${it.name}`)
    .setDescription(it.description || null)
    .addFields(
      { name: 'Prix', value: economy.format(cfg, it.price), inline: true },
      { name: 'Ton solde', value: economy.format(cfg, balance), inline: true },
      { name: 'Ce que tu reçois', value: it.role_id ? `Le rôle <@&${it.role_id}>, tout de suite` : 'Livré à la main par le staff', inline: false }
    );
  if (it.stock !== null) embed.addFields({ name: 'Stock', value: it.stock > 0 ? String(it.stock) : 'Épuisé', inline: true });
  if (it.per_user !== null) {
    embed.addFields({ name: 'Limite', value: `${economy.purchasedCount(guildId, member.id, it.id)}/${it.per_user} par membre`, inline: true });
  }
  if (blocked) embed.addFields({ name: '🔒 Impossible pour le moment', value: blocked });
  const files = withLogo(guildId, embed);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`shop:buy:${it.id}:${page}`)
      .setLabel(cut(`Acheter pour ${economy.format(cfg, it.price, false)}`, 80))
      .setStyle(ButtonStyle.Success)
      .setDisabled(Boolean(blocked)),
    new ButtonBuilder().setCustomId(`shop:page:${page}`).setLabel('Retour').setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row], files, attachments: [] };
}

function mineView(member, cfg, page = 0) {
  const history = economy.userPurchases(member.guild.id, member.id, 15);
  const lines = history.map(
    (p) => `**${p.item_name}** — ${economy.format(cfg, p.price)} · <t:${p.created_at}:d>\n-# ${STATUS[p.status] || p.status}`
  );
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('🧾 Mes achats')
    .setDescription(lines.join('\n\n') || '*Tu n’as encore rien acheté.*')
    .setFooter({ text: '15 derniers achats' });
  return { embeds: [embed], components: [backRow(page)], files: withLogo(member.guild.id, embed), attachments: [] };
}

function messageView(member, cfg, text, color, page = 0) {
  const balance = economy.getBalance(member.guild.id, member.id).balance;
  const embed = new EmbedBuilder().setColor(color).setDescription(text).addFields({ name: 'Ton solde', value: economy.format(cfg, balance) });
  return { embeds: [embed], components: [backRow(page)], files: withLogo(member.guild.id, embed), attachments: [] };
}

// ---------- Ouverture (commande /boutique ou bouton d'un panneau) ----------
async function openShop(interaction) {
  const cfg = economy.loadConfig(interaction.guildId);
  if (!cfg.enabled || !cfg.shop.enabled) {
    return interaction.reply({ content: '🛒 La boutique n’est pas ouverte sur ce serveur.', flags: MessageFlags.Ephemeral });
  }
  const member = await interaction.guild.members.fetch(interaction.user.id);
  return interaction.reply({ ...listView(member, cfg, 0), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

// ---------- Boutons et menus « shop:… » ----------
async function handleShopInteraction(interaction) {
  const [, action, arg, extra] = interaction.customId.split(':');
  if (action === 'open') return openShop(interaction);

  const cfg = economy.loadConfig(interaction.guildId);
  if (!cfg.enabled || !cfg.shop.enabled) {
    return interaction.update({ content: '🛒 La boutique est fermée.', embeds: [], components: [], attachments: [] });
  }
  const member = await interaction.guild.members.fetch(interaction.user.id);

  switch (action) {
    case 'page':
      return interaction.update(listView(member, cfg, arg));
    case 'mine':
      return interaction.update(mineView(member, cfg, arg));
    case 'select':
      return interaction.update(itemView(member, cfg, interaction.values?.[0], arg));
    case 'buy': {
      const page = Number(extra) || 0;
      await interaction.deferUpdate();
      const result = await economy.buy(member, arg);
      if (!result.ok) return interaction.editReply(messageView(member, cfg, `❌ ${result.reason}`, 0xf05064, page));
      const what = `${result.item.emoji ? `${result.item.emoji} ` : ''}**${result.item.name}**`;
      const text =
        result.status === 'pending'
          ? `✅ Tu as acheté ${what} ! Un membre du staff va te le livrer.`
          : `✅ Tu as acheté ${what} ! Le rôle <@&${result.item.role_id}> t’a été donné.`;
      await interaction.editReply(messageView(member, cfg, text, 0x3ecf8e, page));
      refreshPanel(member.guild).catch(() => {}); // le stock affiché sur le panneau change
      return undefined;
    }
    default:
      return undefined;
  }
}

// ---------- Panneau public dans un salon ----------
function panelPayload(guild, cfg) {
  const items = economy.listItems(guild.id).filter((i) => i.enabled);
  const lines = items.slice(0, 15).map((it) => {
    const out = it.stock !== null && it.stock <= 0 ? ' · ~~épuisé~~' : '';
    return `${it.emoji || '🎁'} **${it.name}** — ${economy.format(cfg, it.price)}${out}`;
  });
  if (items.length > 15) lines.push(`*… et ${items.length - 15} autre(s) article(s)*`);
  const eggs = petEggs(guild.id);

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`🛒 ${cfg.shop.title}`)
    .setDescription(
      [
        cfg.shop.description,
        lines.join('\n') || (eggs.length ? null : '*Aucun article pour le moment.*'),
        eggs.length ? `### 🥚 Œufs de Pets\n${eggLines(guild.id, cfg, eggs).join('\n')}` : null,
        `-# Gagne des ${cfg.currency.name} en discutant sur le serveur.`,
      ]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 4000)
    );
  const files = withLogo(guild.id, embed);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('shop:open').setLabel('Ouvrir la boutique').setEmoji('🛒').setStyle(ButtonStyle.Primary)
  );
  if (eggs.length) row.addComponents(eggButton());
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

module.exports = { openShop, handleShopInteraction, publishPanel, refreshPanel, removePanel };
