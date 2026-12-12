const {
  EmbedBuilder,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  MessageFlags,
  parseEmoji,
} = require('discord.js');
const { db } = require('../database');

const STYLES = {
  select:    { label: 'Menu déroulant', icon: '📋', hint: 'Idéal pour beaucoup de rôles (25 max).', max: 25 },
  buttons:   { label: 'Boutons', icon: '🔘', hint: 'Un clic par rôle (25 max).', max: 25 },
  reactions: { label: 'Réactions emoji', icon: '😀', hint: 'Les membres réagissent à un emoji (20 max).', max: 20 },
};
const MAX_PANELS = 20;
const MAX_ITEMS = 25;
const COOLDOWN_MS = 2000;
const ALL_ID = 'all'; // identifiant de l'entrée spéciale « Tous les rôles »

// ---------- Base de données ----------
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS rr_panels (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT NOT NULL,
    name        TEXT NOT NULL COLLATE NOCASE,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    style       TEXT NOT NULL DEFAULT 'select',
    mode        TEXT NOT NULL DEFAULT 'multiple',
    channel_id  TEXT,
    message_id  TEXT,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE (guild_id, name)
  );
  CREATE TABLE IF NOT EXISTS rr_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    panel_id    INTEGER NOT NULL REFERENCES rr_panels(id) ON DELETE CASCADE,
    role_id     TEXT NOT NULL,
    label       TEXT NOT NULL,
    emoji       TEXT,
    description TEXT,
    position    INTEGER NOT NULL DEFAULT 0,
    UNIQUE (panel_id, role_id)
  );
`);

// Mise à jour automatique de la base (sans perdre les panneaux existants)
const existingCols = db.prepare('PRAGMA table_info(rr_panels)').all().map((c) => c.name);
const extraCols = {
  color: 'TEXT',
  placeholder: 'TEXT',
  image_url: 'TEXT',
  all_enabled: 'INTEGER NOT NULL DEFAULT 0',
  all_label: 'TEXT',
  all_emoji: 'TEXT',
  all_position: "TEXT NOT NULL DEFAULT 'end'", // « Tous les rôles » au début ('start') ou à la fin ('end')
  remove_role_id: 'TEXT', // rôle optionnel retiré quand le membre prend un rôle du panneau
};
for (const [col, type] of Object.entries(extraCols)) {
  if (!existingCols.includes(col)) db.exec(`ALTER TABLE rr_panels ADD COLUMN ${col} ${type}`);
}

// Requêtes paramétrées uniquement
const q = {
  getPanel: db.prepare('SELECT * FROM rr_panels WHERE guild_id = ? AND name = ?'),
  getPanelById: db.prepare('SELECT * FROM rr_panels WHERE id = ?'),
  getByMessage: db.prepare('SELECT * FROM rr_panels WHERE message_id = ?'),
  listPanels: db.prepare('SELECT * FROM rr_panels WHERE guild_id = ? ORDER BY name'),
  createPanel: db.prepare(
    'INSERT INTO rr_panels (guild_id, name, title, description, mode) VALUES (?, ?, ?, ?, ?)'
  ),
  updatePanel: db.prepare(
    `UPDATE rr_panels SET title = ?, description = ?, style = ?, mode = ?, color = ?, placeholder = ?,
       image_url = ?, all_enabled = ?, all_label = ?, all_emoji = ?, all_position = ?, remove_role_id = ? WHERE id = ?`
  ),
  deletePanel: db.prepare('DELETE FROM rr_panels WHERE id = ?'),
  setMessage: db.prepare('UPDATE rr_panels SET channel_id = ?, message_id = ? WHERE id = ?'),
  getItems: db.prepare('SELECT * FROM rr_items WHERE panel_id = ? ORDER BY position, id'),
  nextPos: db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM rr_items WHERE panel_id = ?'),
  addItem: db.prepare(
    'INSERT INTO rr_items (panel_id, role_id, label, emoji, description, position) VALUES (?, ?, ?, ?, ?, ?)'
  ),
  updateItem: db.prepare(
    'UPDATE rr_items SET label = ?, emoji = ?, description = ? WHERE panel_id = ? AND role_id = ?'
  ),
  removeItem: db.prepare('DELETE FROM rr_items WHERE panel_id = ? AND role_id = ?'),
  setPosition: db.prepare('UPDATE rr_items SET position = ? WHERE id = ?'),
};

const getPanel = (guildId, name) => q.getPanel.get(guildId, name);
const getPanelById = (id) => q.getPanelById.get(id);
const listPanels = (guildId) => q.listPanels.all(guildId);
const getItems = (panelId) => q.getItems.all(panelId);
const createPanel = ({ guildId, name, title, description, mode }) =>
  q.createPanel.run(guildId, name, title, description ?? '', mode);
const deletePanel = (panelId) => q.deletePanel.run(panelId);
const removeItem = (panelId, roleId) => q.removeItem.run(panelId, roleId);

function updatePanel(panelId, fields) {
  const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  const n = { ...q.getPanelById.get(panelId), ...clean };
  q.updatePanel.run(
    n.title, n.description ?? '', n.style, n.mode,
    n.color ?? null, n.placeholder ?? null, n.image_url ?? null,
    n.all_enabled ? 1 : 0, n.all_label ?? null, n.all_emoji ?? null,
    n.all_position === 'start' ? 'start' : 'end', n.remove_role_id ?? null,
    panelId
  );
}

function addItem(panelId, { roleId, label, emoji, description }) {
  const { n } = q.nextPos.get(panelId);
  return q.addItem.run(panelId, roleId, label, emoji ?? null, description ?? null, n);
}

const updateItem = (panelId, roleId, { label, emoji, description }) =>
  q.updateItem.run(label, emoji ?? null, description ?? null, panelId, roleId);

const reorder = db.transaction((ids) => ids.forEach((id, i) => q.setPosition.run(i, id)));
function moveItem(panelId, roleId, dir) {
  const items = getItems(panelId);
  const i = items.findIndex((it) => it.role_id === roleId);
  const j = dir === 'up' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= items.length) return false;
  [items[i], items[j]] = [items[j], items[i]];
  reorder(items.map((it) => it.id));
  return true;
}

// Les rôles du panneau + l'entrée « Tous les rôles » si elle est activée
// Modes : 'multiple' (plusieurs rôles), 'unique' (un seul à la fois), 'remove' (réagir / cliquer retire le rôle)
const MODES = {
  multiple: 'Plusieurs rôles possibles',
  unique: 'Un seul rôle à la fois',
  remove: 'Retirer le rôle (réagir = retrait)',
};
const allIsActive = (panel) => Boolean(panel.all_enabled) && panel.mode === 'multiple';
function getEntries(panel) {
  const entries = getItems(panel.id);
  if (allIsActive(panel)) {
    entries[panel.all_position === 'start' ? 'unshift' : 'push']({
      role_id: ALL_ID,
      label: panel.all_label || 'Tous les rôles',
      emoji: panel.all_emoji || null,
      description: 'Obtenir (ou retirer) tous les rôles du panneau',
      isAll: true,
    });
  }
  return entries;
}

// ---------- Emojis ----------
const EMOJI_RE =
  /^(<a?:\w{2,32}:\d{17,20}>|[\p{Extended_Pictographic}\p{Regional_Indicator}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]+)$/u;
const isValidEmoji = (s) => typeof s === 'string' && s.length <= 64 && EMOJI_RE.test(s);
const stripVS = (s) => s.replaceAll('\ufe0f', '');

// Compare l'emoji enregistré avec celui d'une réaction Discord
function sameEmoji(stored, reactionEmoji) {
  if (!stored) return false;
  const custom = stored.match(/^<a?:\w+:(\d+)>$/);
  if (custom) return reactionEmoji.id === custom[1];
  return !reactionEmoji.id && stripVS(reactionEmoji.name ?? '') === stripVS(stored);
}

// ---------- Sécurité des rôles ----------
const DANGEROUS_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ManageNicknames,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.MentionEveryone,
];

// Retourne un message d'erreur, ou null si le rôle est utilisable
function checkRoleAssignable(guild, role, invokerMember = null) {
  if (role.id === guild.id) return 'Le rôle @everyone ne peut pas être utilisé.';
  if (role.managed) return 'Ce rôle est géré par une intégration (bot, boost...).';
  if (role.comparePositionTo(guild.members.me.roles.highest) >= 0) {
    return "Ce rôle est au-dessus (ou au même niveau) que celui d'Aiby. Place le rôle d'Aiby plus haut dans les paramètres du serveur.";
  }
  if (role.permissions.any(DANGEROUS_PERMISSIONS)) {
    return 'Ce rôle possède des permissions sensibles : il ne peut pas être attribué via un panneau.';
  }
  if (
    invokerMember &&
    guild.ownerId !== invokerMember.id &&
    role.comparePositionTo(invokerMember.roles.highest) >= 0
  ) {
    return 'Tu ne peux pas utiliser un rôle supérieur ou égal au tien.';
  }
  return null;
}

// Rôle à retirer quand le membre prend un rôle du panneau (optionnel).
// Retourne le rôle seulement si le membre l'a et qu'Aiby peut le gérer.
function getRoleToDrop(guild, panel, member) {
  if (!panel.remove_role_id) return null;
  const role = guild.roles.cache.get(panel.remove_role_id);
  if (!role || !member.roles.cache.has(role.id)) return null;
  if (getItems(panel.id).some((it) => it.role_id === role.id)) return null; // rôle aussi dans le panneau
  if (checkRoleAssignable(guild, role)) return null;
  return role;
}

// ---------- Rendu : un rendu par style ----------
const renderers = {
  select(panel, entries) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(`rr:select:${panel.id}`)
      .setPlaceholder(panel.placeholder || 'Choisis tes rôles…')
      .setMinValues(1)
      .setMaxValues(panel.mode === 'unique' ? 1 : entries.length)
      .addOptions(
        entries.map((it) => {
          const opt = { label: it.label.slice(0, 100), value: it.role_id };
          if (it.description) opt.description = it.description.slice(0, 100);
          if (it.emoji) opt.emoji = parseEmoji(it.emoji);
          return opt;
        })
      );
    return [new ActionRowBuilder().addComponents(menu)];
  },

  buttons(panel, entries) {
    const rows = [];
    for (let i = 0; i < entries.length; i += 5) {
      const row = new ActionRowBuilder();
      for (const it of entries.slice(i, i + 5)) {
        const btn = new ButtonBuilder()
          .setCustomId(`rr:btn:${panel.id}:${it.role_id}`)
          .setLabel(it.label.slice(0, 80))
          .setStyle(it.isAll ? ButtonStyle.Primary : ButtonStyle.Secondary);
        if (it.emoji) btn.setEmoji(parseEmoji(it.emoji));
        row.addComponents(btn);
      }
      rows.push(row);
    }
    return rows;
  },

  reactions() {
    return []; // les réactions sont ajoutées sous le message (voir syncReactions)
  },
};

function buildPanelMessage(panel, entries) {
  const render = renderers[panel.style];
  if (!render) throw new Error(`Style de panneau inconnu : ${panel.style}`);

  const color = panel.color ? parseInt(panel.color.replace('#', ''), 16) : 0x5b2a86;
  let description = panel.description || '';
  if (panel.style === 'reactions') {
    const lines = entries.map((it) => `${it.emoji} · ${it.label}`).join('\n');
    description += (description ? '\n\n' : '') + lines;
  }

  const embed = new EmbedBuilder().setTitle(panel.title).setColor(color);
  if (description) embed.setDescription(description.slice(0, 4000));
  if (panel.image_url) embed.setImage(panel.image_url);
  return { embeds: [embed], components: render(panel, entries) };
}

// ---------- Publication ----------
async function removePublished(guild, panel) {
  if (!panel.channel_id || !panel.message_id) return;
  const channel = await guild.channels.fetch(panel.channel_id).catch(() => null);
  const msg = await channel?.messages?.fetch(panel.message_id).catch(() => null);
  await msg?.delete().catch(() => {});
}

// Met les réactions du message en accord avec le panneau. Retourne un avertissement éventuel.
async function syncReactions(msg, panel, entries) {
  try {
    if (panel.style !== 'reactions') {
      if (msg.reactions.cache.size) await msg.reactions.removeAll().catch(() => {});
      return null;
    }
    for (const reaction of msg.reactions.cache.values()) {
      if (!entries.some((it) => sameEmoji(it.emoji, reaction.emoji))) await reaction.remove().catch(() => {});
    }
    for (const it of entries) {
      const present = msg.reactions.cache.some((r) => r.me && sameEmoji(it.emoji, r.emoji));
      if (!present) await msg.react(it.emoji);
    }
    return null;
  } catch (err) {
    console.error('[rr] réactions :', err);
    return "Certaines réactions n'ont pas pu être ajoutées (emoji introuvable ou inaccessible ?).";
  }
}

async function publishPanel(guild, panel, targetChannel = null) {
  if (getItems(panel.id).length === 0) return { ok: false, reason: 'Ce panneau ne contient aucun rôle.' };
  const entries = getEntries(panel);

  const style = STYLES[panel.style];
  if (!style) return { ok: false, reason: 'Style de panneau inconnu.' };
  if (entries.length > style.max) {
    return { ok: false, reason: `Le style « ${style.label} » accepte ${style.max} entrées maximum.` };
  }
  if (panel.style === 'reactions' && entries.some((it) => !it.emoji)) {
    return { ok: false, reason: 'En mode réactions, chaque rôle (et « Tous les rôles ») doit avoir un emoji.' };
  }

  let channel = targetChannel;
  if (!channel && panel.channel_id) {
    channel = await guild.channels.fetch(panel.channel_id).catch(() => null);
  }
  if (!channel || !channel.isTextBased()) return { ok: false, reason: 'Salon introuvable.' };

  const needed = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.ReadMessageHistory,
  ];
  if (panel.style === 'reactions') needed.push(PermissionFlagsBits.AddReactions);
  const perms = channel.permissionsFor(guild.members.me);
  if (!perms?.has(needed)) {
    return { ok: false, reason: "Aiby n'a pas les permissions nécessaires dans ce salon." };
  }

  const payload = { ...buildPanelMessage(panel, entries), allowedMentions: { parse: [] } };

  let msg = null;
   if (panel.message_id && panel.channel_id === channel.id) {
    msg = await channel.messages.fetch(panel.message_id).catch(() => null);
    if (msg && msg.author.id !== guild.members.me.id) {
      await msg.delete().catch(() => {}); // publié par un autre bot : on le remplace
      msg = null;
    }
    if (msg) await msg.edit(payload);
  }
  const updated = Boolean(msg);
  if (!msg) {
    if (panel.message_id) await removePublished(guild, panel);
    msg = await channel.send(payload);
    q.setMessage.run(channel.id, msg.id, panel.id);
  }

  const warning = await syncReactions(msg, panel, entries);
  return { ok: true, message: msg, updated, warning };
}

// Met à jour discrètement un panneau déjà publié
async function refreshPublished(guild, panelId) {
  const panel = q.getPanelById.get(panelId);
  if (!panel?.message_id) return null;
  return publishPanel(guild, panel).catch((err) => {
    console.error('[rr] refresh :', err);
    return null;
  });
}

// ---------- Clics (menu et boutons) ----------
const cooldowns = new Map();
function onCooldown(userId) {
  const now = Date.now();
  if ((cooldowns.get(userId) ?? 0) > now) return true;
  cooldowns.set(userId, now + COOLDOWN_MS);
  setTimeout(() => cooldowns.delete(userId), COOLDOWN_MS);
  return false;
}

async function handleChoice(interaction, expectedStyle, selectedIds, panelId) {
  const flags = MessageFlags.Ephemeral;
  const panel = Number.isInteger(panelId) ? q.getPanelById.get(panelId) : null;

  // Le panneau doit exister, appartenir à ce serveur et avoir encore ce style
  if (!panel || panel.guild_id !== interaction.guildId || panel.style !== expectedStyle) {
    return interaction.reply({ content: "❌ Ce panneau n'existe plus ou a été modifié.", flags });
  }
  if (onCooldown(interaction.user.id)) {
    return interaction.reply({ content: '⏳ Doucement, réessaie dans un instant.', flags });
  }

  await interaction.deferReply({ flags });

  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id);
  const items = getItems(panel.id);
  const allowedIds = new Set(items.map((i) => i.role_id));

  const toAdd = [];
  const toRemove = [];
  const refused = [];

  if (panel.mode === 'remove') {
    // Mode retrait : on retire seulement les rôles choisis que le membre possède
    for (const roleId of selectedIds.filter((id) => allowedIds.has(id))) {
      const role = guild.roles.cache.get(roleId);
      if (!role || !member.roles.cache.has(roleId)) continue;
      if (checkRoleAssignable(guild, role)) refused.push(role);
      else toRemove.push(role);
    }
  } else if (allIsActive(panel) && selectedIds.includes(ALL_ID)) {
    // « Tous les rôles » : on donne ce qui manque, ou on retire tout si le membre a déjà tout
    const assignable = [];
    for (const id of allowedIds) {
      const role = guild.roles.cache.get(id);
      if (!role) continue;
      if (checkRoleAssignable(guild, role)) refused.push(role);
      else assignable.push(role);
    }
    const missing = assignable.filter((r) => !member.roles.cache.has(r.id));
    if (missing.length) toAdd.push(...missing);
    else toRemove.push(...assignable);
  } else {
    // On ignore tout ce qui n'est pas réellement dans le panneau
    const selected = selectedIds.filter((id) => allowedIds.has(id));

    for (const roleId of selected) {
      const role = guild.roles.cache.get(roleId);
      if (!role) continue;
      if (member.roles.cache.has(roleId)) toRemove.push(role);
      else if (checkRoleAssignable(guild, role)) refused.push(role);
      else toAdd.push(role);
    }

    // Mode unique : on retire les autres rôles du panneau
    if (panel.mode === 'unique' && toAdd.length > 0) {
      for (const id of allowedIds) {
        const role = guild.roles.cache.get(id);
        if (role && member.roles.cache.has(id) && !toAdd.some((r) => r.id === id)) toRemove.push(role);
      }
    }
  }

  // Rôle optionnel à retirer dès qu'un rôle du panneau est pris
  if (toAdd.length) {
    const drop = getRoleToDrop(guild, panel, member);
    if (drop && !toRemove.some((r) => r.id === drop.id)) toRemove.push(drop);
  }

  try {
    if (toAdd.length) await member.roles.add(toAdd, 'Rôles par panneau');
    if (toRemove.length) await member.roles.remove(toRemove, 'Rôles par panneau');
  } catch (err) {
    console.error('[rr] attribution :', err);
    return interaction.editReply("❌ Je n'ai pas pu modifier tes rôles. Préviens un membre du staff.");
  }

  const fmt = (roles) => roles.map((r) => `<@&${r.id}>`).join(', ');
  const lines = [];
  if (toAdd.length) lines.push(`✅ Ajouté : ${fmt(toAdd)}`);
  if (toRemove.length) lines.push(`➖ Retiré : ${fmt(toRemove)}`);
  if (refused.length) lines.push(`⚠️ Indisponible : ${fmt(refused)}`);
  if (!lines.length) lines.push('Aucun changement.');

  return interaction.editReply({ content: lines.join('\n'), allowedMentions: { parse: [] } });
}

// ---------- Fenêtre de saisie (description via /panneau description) ----------
async function handleModal(interaction) {
  const flags = MessageFlags.Ephemeral;
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return interaction.reply({ content: "⛔ Tu n'as pas la permission.", flags });
  }
  const panelId = Number(interaction.customId.split(':')[2]);
  const panel = Number.isInteger(panelId) ? q.getPanelById.get(panelId) : null;
  if (!panel || panel.guild_id !== interaction.guildId) {
    return interaction.reply({ content: "❌ Ce panneau n'existe plus.", flags });
  }
  await interaction.deferReply({ flags });
  updatePanel(panel.id, { description: interaction.fields.getTextInputValue('description').trim() });
  await refreshPublished(interaction.guild, panel.id);
  return interaction.editReply('✅ Description mise à jour.');
}

// Point d'entrée : customId = rr:<style>:<panelId>[:<roleId>]
async function handleReactionRoleComponent(interaction) {
  const parts = interaction.customId.split(':');
  const style = parts[1];

  if (style === 'select' && interaction.isStringSelectMenu()) {
    return handleChoice(interaction, 'select', interaction.values, Number(parts[2]));
  }
  if (style === 'btn' && interaction.isButton()) {
    const roleId = parts[3];
    if (!/^(\d{17,20}|all)$/.test(roleId ?? '')) return;
    return handleChoice(interaction, 'buttons', [roleId], Number(parts[2]));
  }
  if (style === 'modal' && interaction.isModalSubmit()) return handleModal(interaction);
}

// ---------- Réactions emoji ----------
async function handleReaction(reaction, user, added) {
  if (user.partial) user = await user.fetch().catch(() => null);
  if (!user || user.bot) return;
  if (reaction.partial) reaction = await reaction.fetch().catch(() => null);
  if (!reaction) return;
  const message = reaction.message.partial
    ? await reaction.message.fetch().catch(() => null)
    : reaction.message;
  if (!message?.guildId) return;

  const panel = q.getByMessage.get(message.id);
  if (!panel || panel.style !== 'reactions' || panel.guild_id !== message.guildId) return;

  const items = getItems(panel.id);
  const isAll = allIsActive(panel) && sameEmoji(panel.all_emoji, reaction.emoji);
  const item = isAll ? null : items.find((it) => sameEmoji(it.emoji, reaction.emoji));

  if (!isAll && !item) {
    // Emoji qui n'appartient à aucun rôle : on le retire si on peut
    if (added) await reaction.users.remove(user.id).catch(() => {});
    return;
  }

  const guild = message.client.guilds.cache.get(message.guildId);
  const member = guild ? await guild.members.fetch(user.id).catch(() => null) : null;
  if (!guild || !member) return;

  try {
    if (isAll) {
      const roles = items
        .map((it) => guild.roles.cache.get(it.role_id))
        .filter((r) => r && !checkRoleAssignable(guild, r));
      if (added) {
        const missing = roles.filter((r) => !member.roles.cache.has(r.id));
        if (missing.length) {
          await member.roles.add(missing, 'Rôles par réaction (tous)');
          const drop = getRoleToDrop(guild, panel, member);
          if (drop) await member.roles.remove(drop, 'Rôles par réaction (rôle à retirer)');
        }
      } else {
        const owned = roles.filter((r) => member.roles.cache.has(r.id));
        if (owned.length) await member.roles.remove(owned, 'Rôles par réaction (tous)');
      }
      return;
    }

    const role = guild.roles.cache.get(item.role_id);
    if (!role) return;

    // Mode retrait : réagir retire le rôle, enlever sa réaction ne fait rien
    if (panel.mode === 'remove') {
      if (!added) return;
      if (member.roles.cache.has(role.id) && !checkRoleAssignable(guild, role)) {
        await member.roles.remove(role, 'Rôles par réaction (retrait)');
      }
      // On enlève la réaction du membre pour garder le message propre (nécessite « Gérer les messages »)
      await reaction.users.remove(user.id).catch(() => {});
      return;
    }

    if (added) {
      if (checkRoleAssignable(guild, role)) return;
      const toRemove = [];
      if (panel.mode === 'unique') {
        for (const it of items) {
          if (it.role_id !== role.id && member.roles.cache.has(it.role_id)) toRemove.push(it.role_id);
        }
        // Retire aussi ses autres réactions (nécessite « Gérer les messages », sinon ignoré)
        for (const r of message.reactions.cache.values()) {
          if (!sameEmoji(item.emoji, r.emoji)) await r.users.remove(user.id).catch(() => {});
        }
      }
      await member.roles.add(role, 'Rôles par réaction');
      const drop = getRoleToDrop(guild, panel, member);
      if (drop) toRemove.push(drop.id);
      if (toRemove.length) await member.roles.remove(toRemove, 'Rôles par réaction (choix unique)');
    } else if (member.roles.cache.has(role.id)) {
      await member.roles.remove(role, 'Rôles par réaction');
    }
  } catch (err) {
    console.error('[rr] réaction :', err);
  }
}

module.exports = {
  STYLES,
  MODES,
  ALL_ID,
  MAX_PANELS,
  MAX_ITEMS,
  getPanel,
  getPanelById,
  listPanels,
  getItems,
  getEntries,
  createPanel,
  updatePanel,
  deletePanel,
  addItem,
  updateItem,
  removeItem,
  moveItem,
  isValidEmoji,
  checkRoleAssignable,
  publishPanel,
  removePublished,
  refreshPublished,
  handleReactionRoleComponent,
  handleReaction,
};