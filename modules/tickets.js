// Système de tickets.
//
// Dashboard : catégories de tickets (boutons ou menu déroulant), formulaire facultatif par catégorie,
// catégorie Discord où ranger les tickets ouverts / fermés, rôles du staff.
//
// Sur Discord :
//  1. le membre choisit une catégorie sur le panneau (et remplit le formulaire s'il y en a un) ;
//  2. un salon privé est créé, les rôles du staff sont mentionnés ;
//  3. un membre du staff le revendique (il peut le libérer, le transférer, demander de l'aide à ses supérieurs) ;
//  4. à la fermeture, le membre note le staff (note + commentaire facultatif) puis le salon part dans la
//     catégorie des tickets fermés, sans le membre. Le staff peut alors le réouvrir, en faire un transcript ou le supprimer.
const {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, FileUploadBuilder,
  LabelBuilder, MessageFlags, ModalBuilder, OverwriteType, PermissionFlagsBits: P, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const { db, getModuleConfig, setModuleConfig } = require('../database');
const staffRating = require('./staffRating');
const fs = require('node:fs');
const path = require('node:path');
const { buildTranscript } = require('../utils/transcript');

const MODULE = 'tickets';
const COLOR = 0x4d6bfe;
const MAX_CATEGORIES = 25;    // limite de Discord : 25 boutons ou 25 options de menu
const MAX_QUESTIONS = 5;      // limite de Discord : 5 champs par fenêtre
const MAX_ANSWER = 1000;
const MAX_COMMENT = 500;
const MAX_FILES = 10;         // limite de Discord par champ « fichiers »
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const DEFAULT_TEMPLATE = 'ticket-{number}';
const DEFAULT_WELCOME = 'Merci d’avoir ouvert un ticket, {user} ! Explique ta demande, un membre du staff va te répondre au plus vite.';
const BUTTON_STYLES = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger };

const DEFAULTS = {
  enabled: false,
  staffRoleIds: [],          // rôles qui voient et gèrent les tickets (leur ordre sur Discord définit les « supérieurs »)
  openCategoryId: null,      // catégorie Discord des tickets ouverts (si la catégorie de ticket n'en choisit pas)
  closedCategoryId: null,    // catégorie Discord des tickets fermés
  logChannelId: null,        // salon des logs : ouvertures, fermetures, transferts… (facultatif)
  transcriptChannelId: null, // salon des transcripts (vide = salon des logs)
  nameTemplate: DEFAULT_TEMPLATE,
  maxOpenPerUser: 1,         // tickets ouverts en même temps par membre et par catégorie
  claimLock: true,           // une fois revendiqué, les autres staffs voient le ticket mais n'y écrivent plus
  rating: true,              // note du staff avant la fermeture
  transcriptOnDelete: true,  // transcript automatique dans le salon des transcripts avant une suppression
  panel: {
    channelId: null,
    messageId: null,
    style: 'buttons',        // 'buttons' | 'select'
    title: '🎫 Ouvrir un ticket',
    description: 'Besoin d’aide ? Choisis le type de ticket ci-dessous : un salon privé sera créé avec l’équipe.',
    color: '#4d6bfe',
    placeholder: 'Choisis le type de ticket…',
  },
};

// Permissions dont le bot a besoin sur le serveur
const REQUIRED = [
  { flag: P.ManageChannels, label: 'Gérer les salons', why: 'créer, déplacer et supprimer les tickets' },
  { flag: P.ManageRoles, label: 'Gérer les rôles', why: 'donner ou retirer l’accès aux tickets' },
  { flag: P.ViewChannel, label: 'Voir les salons', why: 'lire les tickets' },
  { flag: P.SendMessages, label: 'Envoyer des messages', why: 'écrire dans les tickets' },
  { flag: P.EmbedLinks, label: 'Intégrer des liens', why: 'afficher les messages du ticket' },
  { flag: P.AttachFiles, label: 'Joindre des fichiers', why: 'envoyer les transcripts' },
  { flag: P.ReadMessageHistory, label: 'Voir l’historique des messages', why: 'faire les transcripts' },
  { flag: P.CreatePrivateThreads, label: 'Créer des fils privés', why: 'demander de l’aide aux supérieurs' },
  { flag: P.SendMessagesInThreads, label: 'Envoyer des messages dans les fils', why: 'écrire dans le fil d’aide' },
  { flag: P.ManageThreads, label: 'Gérer les fils', why: 'ajouter les supérieurs au fil d’aide' },
];

// ---------- Base de données ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS ticket_categories (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id         TEXT NOT NULL,
    name             TEXT NOT NULL,
    emoji            TEXT,
    description      TEXT,
    button_style     TEXT NOT NULL DEFAULT 'primary',
    parent_id        TEXT,
    welcome          TEXT,
    mention_role_ids TEXT NOT NULL DEFAULT '[]',
    form_enabled     INTEGER NOT NULL DEFAULT 0,
    form             TEXT NOT NULL DEFAULT '[]',
    position         INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS ticket_categories_guild ON ticket_categories (guild_id, position);
  CREATE TABLE IF NOT EXISTS tickets (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id           TEXT NOT NULL,
    number             INTEGER NOT NULL,
    category_id        INTEGER,
    category_name      TEXT NOT NULL,
    channel_id         TEXT,
    owner_id           TEXT NOT NULL,
    claimed_by         TEXT,
    status             TEXT NOT NULL DEFAULT 'open',
    answers            TEXT NOT NULL DEFAULT '[]',
    open_parent_id     TEXT,
    control_message_id TEXT,
    closed_message_id  TEXT,
    help_thread_id     TEXT,
    closing_by         TEXT,
    closed_by          TEXT,
    rating_stars       INTEGER,
    rating_comment     TEXT,
    created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
    closed_at          INTEGER,
    UNIQUE (guild_id, number)
  );
  CREATE INDEX IF NOT EXISTS tickets_channel ON tickets (channel_id);
  CREATE INDEX IF NOT EXISTS tickets_owner ON tickets (guild_id, owner_id, status);
`);

const q = {
  cats: db.prepare('SELECT * FROM ticket_categories WHERE guild_id = ? ORDER BY position, id'),
  cat: db.prepare('SELECT * FROM ticket_categories WHERE id = ?'),
  countCats: db.prepare('SELECT COUNT(*) AS n FROM ticket_categories WHERE guild_id = ?'),
  insertCat: db.prepare(`
    INSERT INTO ticket_categories (guild_id, name, emoji, description, button_style, parent_id, welcome, mention_role_ids, form_enabled, form, position)
    VALUES (@guild_id, @name, @emoji, @description, @button_style, @parent_id, @welcome, @mention_role_ids, @form_enabled, @form, @position)
  `),
  updateCat: db.prepare(`
    UPDATE ticket_categories SET name = @name, emoji = @emoji, description = @description, button_style = @button_style,
      parent_id = @parent_id, welcome = @welcome, mention_role_ids = @mention_role_ids, form_enabled = @form_enabled,
      form = @form, position = @position
    WHERE id = @id
  `),
  deleteCat: db.prepare('DELETE FROM ticket_categories WHERE id = ?'),

  ticket: db.prepare('SELECT * FROM tickets WHERE id = ?'),
  byChannel: db.prepare("SELECT * FROM tickets WHERE channel_id = ? AND status != 'deleted'"),
  nextNumber: db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tickets WHERE guild_id = ?'),
  insertTicket: db.prepare(`
    INSERT INTO tickets (guild_id, number, category_id, category_name, owner_id, status, answers)
    VALUES (@guild_id, @number, @category_id, @category_name, @owner_id, 'creating', @answers)
  `),
  dropTicket: db.prepare('DELETE FROM tickets WHERE id = ?'),
  openOf: db.prepare(`
    SELECT * FROM tickets WHERE guild_id = ? AND owner_id = ? AND category_id = ? AND status IN ('creating', 'open', 'closing')
  `),
  recent: db.prepare('SELECT * FROM tickets WHERE guild_id = ? ORDER BY id DESC LIMIT ?'),
  recentBy: db.prepare('SELECT * FROM tickets WHERE guild_id = ? AND status IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT ?'),
  stats: db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(status IN ('open', 'closing')) AS open,
      SUM(status = 'closed') AS closed,
      SUM(status IN ('open', 'closing') AND claimed_by IS NULL) AS waiting
    FROM tickets WHERE guild_id = ? AND status != 'creating'
  `),
  // Notes données à la fermeture des tickets (gardées même si le ticket est réouvert ou supprimé)
  ratings: db.prepare("SELECT AVG(stars) AS avg_rating, COUNT(*) AS ratings FROM staff_ratings WHERE guild_id = ? AND source = 'ticket'"),
};

function setTicket(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  db.prepare(`UPDATE tickets SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...fields, id });
}

// ---------- Journal (page « Logs › Tickets » du dashboard) ----------
const LOG_RETENTION_S = 365 * 24 * 3600; // gardé 1 an, comme les logs des coins
const TRANSCRIPTS_DIR = path.join(__dirname, '..', 'data', 'transcripts');

const LOG_TYPES = {
  open: { label: 'Ouverture', icon: 'ticket', group: 'Ticket' },
  claim: { label: 'Revendiqué', icon: 'check', group: 'Staff' },
  unclaim: { label: 'Libéré', icon: 'undo', group: 'Staff' },
  transfer: { label: 'Transfert', icon: 'arrow-right', group: 'Staff' },
  help: { label: 'Demande d’aide', icon: 'alert', group: 'Staff' },
  close_request: { label: 'Fermeture demandée', icon: 'bell', group: 'Fermeture' },
  close_cancel: { label: 'Fermeture annulée', icon: 'undo', group: 'Fermeture' },
  rating: { label: 'Note', icon: 'star', group: 'Fermeture' },
  close: { label: 'Fermeture', icon: 'x', group: 'Fermeture' },
  reopen: { label: 'Réouverture', icon: 'reset', group: 'Après fermeture' },
  transcript: { label: 'Transcript', icon: 'file-text', group: 'Après fermeture' },
  delete: { label: 'Suppression', icon: 'trash', group: 'Après fermeture' },
  channel_deleted: { label: 'Salon supprimé à la main', icon: 'trash', group: 'Après fermeture' },
};

db.exec(`
  CREATE TABLE IF NOT EXISTS ticket_logs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id      TEXT NOT NULL,
    ticket_id     INTEGER,
    number        INTEGER,
    category_name TEXT,
    owner_id      TEXT,
    type          TEXT NOT NULL,
    actor_id      TEXT,
    target_id     TEXT,
    stars         INTEGER,
    details       TEXT,
    transcript    TEXT,
    created_at    INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS ticket_logs_guild ON ticket_logs (guild_id, created_at);
  CREATE INDEX IF NOT EXISTS ticket_logs_ticket ON ticket_logs (ticket_id);
`);

const lq = {
  insert: db.prepare(`
    INSERT INTO ticket_logs (guild_id, ticket_id, number, category_name, owner_id, type, actor_id, target_id, stars, details, transcript)
    VALUES (@guild_id, @ticket_id, @number, @category_name, @owner_id, @type, @actor_id, @target_id, @stars, @details, @transcript)
  `),
  get: db.prepare('SELECT * FROM ticket_logs WHERE id = ?'),
  old: db.prepare('SELECT id, transcript FROM ticket_logs WHERE created_at < unixepoch() - ?'),
  purge: db.prepare('DELETE FROM ticket_logs WHERE created_at < unixepoch() - ?'),
};

function addLog(ticket, type, { actorId = null, targetId = null, stars = null, details = null, transcript = null } = {}) {
  try {
    lq.insert.run({
      guild_id: ticket.guild_id, ticket_id: ticket.id, number: ticket.number, category_name: ticket.category_name,
      owner_id: ticket.owner_id, type, actor_id: actorId, target_id: targetId, stars,
      details: details ? String(details).slice(0, 2000) : null, transcript,
    });
    if (Math.random() < 0.01) purgeLogs();
  } catch (err) {
    console.error('[tickets] journal :', err.message);
  }
}

function purgeLogs() {
  for (const row of lq.old.all(LOG_RETENTION_S)) if (row.transcript) fs.rm(transcriptPath(row.transcript), { force: true }, () => {});
  lq.purge.run(LOG_RETENTION_S);
}

// Fichier d'un transcript enregistré : « <serveur>/<nom>.html » (jamais de chemin venant de l'extérieur)
const TRANSCRIPT_RE = /^\d{17,20}\/[\w-]{1,80}\.html$/;
function transcriptPath(rel) {
  if (!TRANSCRIPT_RE.test(rel || '')) return null;
  return path.join(TRANSCRIPTS_DIR, rel);
}
function saveTranscript(guildId, tr) {
  try {
    const rel = `${guildId}/${tr.fileName.replace(/\.html$/, '')}-${Date.now()}.html`;
    fs.mkdirSync(path.join(TRANSCRIPTS_DIR, guildId), { recursive: true });
    fs.writeFileSync(path.join(TRANSCRIPTS_DIR, rel), tr.buffer);
    return rel;
  } catch (err) {
    console.error('[tickets] sauvegarde du transcript :', err.message);
    return null;
  }
}

const getLog = (id) => lq.get.get(id);

// Recherche dans le journal. f = { types, ownerIds, actorIds, number, category, from, to, sort }
function searchLogs(guildId, f = {}, { limit = 50, offset = 0 } = {}) {
  const where = ['guild_id = @guild'];
  const p = { guild: guildId };
  const inList = (col, values, key) => {
    if (!values?.length) return;
    where.push(`${col} IN (${values.map((_, i) => `@${key}${i}`).join(', ')})`);
    values.forEach((v, i) => { p[`${key}${i}`] = v; });
  };
  inList('type', f.types, 't');
  inList('owner_id', f.ownerIds, 'o');
  inList('actor_id', f.actorIds, 'a');
  if (f.number) { where.push('number = @number'); p.number = f.number; }
  if (f.category) { where.push('category_name LIKE @cat'); p.cat = `%${f.category.replace(/[%_]/g, '')}%`; }
  if (f.from) { where.push('created_at >= @from'); p.from = f.from; }
  if (f.to) { where.push('created_at < @to'); p.to = f.to; }
  const w = where.join(' AND ');
  const order = f.sort === 'old' ? 'created_at ASC, id ASC' : 'created_at DESC, id DESC';
  const rows = db.prepare(`SELECT * FROM ticket_logs WHERE ${w} ORDER BY ${order} LIMIT @limit OFFSET @offset`).all({ ...p, limit, offset });
  const stats = db.prepare(`
    SELECT COUNT(*) AS total, COUNT(DISTINCT ticket_id) AS tickets,
      SUM(type = 'open') AS opened, SUM(type = 'close') AS closed, AVG(stars) AS avg_stars, COUNT(stars) AS ratings
    FROM ticket_logs WHERE ${w}
  `).get(p);
  return { rows, stats };
}

// ---------- Réglages ----------
const SNOW = /^\d{17,20}$/;
const ids = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && SNOW.test(x)))] : []);
const idOrNull = (v) => (typeof v === 'string' && SNOW.test(v) ? v : null);
const clampInt = (v, min, max, def) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};
const text = (v, max, def = '') => (typeof v === 'string' ? v.trim().slice(0, max) : def);
const HEX = /^#[0-9a-f]{6}$/i;

function normalizeConfig(raw = {}) {
  const p = raw.panel || {};
  const nameTemplate = text(raw.nameTemplate, 90);
  return {
    enabled: Boolean(raw.enabled),
    staffRoleIds: ids(raw.staffRoleIds).slice(0, 25),
    openCategoryId: idOrNull(raw.openCategoryId),
    closedCategoryId: idOrNull(raw.closedCategoryId),
    logChannelId: idOrNull(raw.logChannelId),
    transcriptChannelId: idOrNull(raw.transcriptChannelId),
    nameTemplate: nameTemplate || DEFAULT_TEMPLATE,
    maxOpenPerUser: clampInt(raw.maxOpenPerUser, 1, 10, DEFAULTS.maxOpenPerUser),
    claimLock: raw.claimLock !== false,
    rating: raw.rating !== false,
    transcriptOnDelete: raw.transcriptOnDelete !== false,
    panel: {
      channelId: idOrNull(p.channelId),
      messageId: idOrNull(p.messageId),
      style: p.style === 'select' ? 'select' : 'buttons',
      title: text(p.title, 256, DEFAULTS.panel.title),
      description: text(p.description, 4000, DEFAULTS.panel.description),
      color: HEX.test(p.color || '') ? p.color : DEFAULTS.panel.color,
      placeholder: text(p.placeholder, 150) || DEFAULTS.panel.placeholder,
    },
  };
}

const loadConfig = (guildId) => normalizeConfig(getModuleConfig(guildId, MODULE, DEFAULTS));
const saveConfig = (guildId, cfg) => setModuleConfig(guildId, MODULE, normalizeConfig(cfg));

function missingPermissions(guild) {
  const me = guild.members.me;
  if (!me) return REQUIRED;
  return REQUIRED.filter((p) => !me.permissions.has(p.flag));
}

// ---------- Catégories ----------
const EMOJI_RE = /^(<a?:\w{2,32}:\d{17,20}>|[\p{Extended_Pictographic}\p{Emoji_Component}‍️]{1,16})$/u;

function normalizeQuestion(raw = {}) {
  const label = text(raw.label, 45);
  if (!label) return null;
  if (raw.style === 'file') {
    return {
      label,
      placeholder: text(raw.placeholder, 100), // affiché comme aide sous l'intitulé
      style: 'file',
      required: raw.required !== false,
      maxFiles: clampInt(raw.maxFiles, 1, MAX_FILES, 3),
      accept: raw.accept === 'all' ? 'all' : 'images',
      minLength: 0,
      maxLength: 0,
    };
  }
  const maxLength = clampInt(raw.maxLength, 1, MAX_ANSWER, raw.style === 'paragraph' ? MAX_ANSWER : 200);
  return {
    label,
    placeholder: text(raw.placeholder, 100),
    style: raw.style === 'paragraph' ? 'paragraph' : 'short',
    required: raw.required !== false,
    minLength: Math.min(clampInt(raw.minLength, 0, MAX_ANSWER, 0), maxLength),
    maxLength,
  };
}

function parseCategory(row) {
  if (!row) return null;
  let form = [];
  let mentionRoleIds = [];
  try { form = JSON.parse(row.form).map(normalizeQuestion).filter(Boolean).slice(0, MAX_QUESTIONS); } catch { /* vide */ }
  try { mentionRoleIds = ids(JSON.parse(row.mention_role_ids)); } catch { /* vide */ }
  return {
    id: row.id,
    guildId: row.guild_id,
    name: row.name,
    emoji: row.emoji || null,
    description: row.description || '',
    buttonStyle: BUTTON_STYLES[row.button_style] ? row.button_style : 'primary',
    parentId: row.parent_id || null,
    welcome: row.welcome || '',
    mentionRoleIds,
    formEnabled: Boolean(row.form_enabled) && form.length > 0,
    form,
    position: row.position,
  };
}

const listCategories = (guildId) => q.cats.all(guildId).map(parseCategory);
const getCategory = (id) => parseCategory(q.cat.get(id));
const countCategories = (guildId) => q.countCats.get(guildId).n;

function categoryRow(guildId, data) {
  return {
    guild_id: guildId,
    name: text(data.name, 80),
    emoji: data.emoji && EMOJI_RE.test(data.emoji) ? data.emoji : null,
    description: text(data.description, 100) || null,
    button_style: BUTTON_STYLES[data.buttonStyle] ? data.buttonStyle : 'primary',
    parent_id: idOrNull(data.parentId),
    welcome: text(data.welcome, 2000) || null,
    mention_role_ids: JSON.stringify(ids(data.mentionRoleIds)),
    form_enabled: data.formEnabled ? 1 : 0,
    form: JSON.stringify((data.form || []).map(normalizeQuestion).filter(Boolean).slice(0, MAX_QUESTIONS)),
    position: clampInt(data.position, 0, 999, 0),
  };
}

const createCategory = (guildId, data) => Number(q.insertCat.run(categoryRow(guildId, data)).lastInsertRowid);
function updateCategory(id, guildId, data) {
  const { guild_id: _, ...row } = categoryRow(guildId, data);
  return q.updateCat.run({ ...row, id });
}
const deleteCategory = (id) => q.deleteCat.run(id);

// ---------- Tickets (lecture) ----------
const getTicket = (id) => q.ticket.get(id);
const ticketByChannel = (channelId) => q.byChannel.get(channelId);
const stats = (guildId) => ({ ...q.stats.get(guildId), ...q.ratings.get(guildId) });
function recentTickets(guildId, filter = 'all', limit = 30) {
  if (filter === 'open') return q.recentBy.all(guildId, JSON.stringify(['open', 'closing']), limit);
  if (filter === 'closed') return q.recentBy.all(guildId, JSON.stringify(['closed']), limit);
  if (filter === 'deleted') return q.recentBy.all(guildId, JSON.stringify(['deleted']), limit);
  return q.recentBy.all(guildId, JSON.stringify(['open', 'closing', 'closed', 'deleted']), limit);
}

// Le salon a été supprimé à la main sur Discord
function forgetChannel(channelId) {
  const t = ticketByChannel(channelId);
  if (t) {
    setTicket(t.id, { status: 'deleted', closed_at: t.closed_at || Math.floor(Date.now() / 1000) });
    addLog(t, 'channel_deleted', { details: 'Le salon a été supprimé directement sur Discord (pas de transcript).' });
  }
  return t;
}

// ---------- Rôles ----------
function isStaff(member, cfg) {
  if (!member || member.user?.bot) return false;
  if (member.permissions?.has(P.Administrator)) return true;
  return cfg.staffRoleIds.some((id) => member.roles.cache.has(id));
}
const isAdmin = (member) => Boolean(member?.permissions?.has(P.ManageGuild));

// Rôles staff triés du plus haut au plus bas (ordre des rôles sur Discord)
function staffRoles(guild, cfg) {
  return cfg.staffRoleIds
    .map((id) => guild.roles.cache.get(id))
    .filter(Boolean)
    .sort((a, b) => b.position - a.position);
}

// Rôles staff au-dessus du plus haut rôle staff du membre
function superiorRoles(member, cfg) {
  const roles = staffRoles(member.guild, cfg);
  const mine = roles.filter((r) => member.roles.cache.has(r.id));
  if (!mine.length) return [];
  const top = mine[0].position;
  return roles.filter((r) => r.position > top);
}

// ---------- Affichage ----------
const num = (n) => String(n).padStart(4, '0');
const starText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
const hexToInt = (hex) => Number.parseInt(String(hex).replace('#', ''), 16) || COLOR;

function formatName(template, member, cat, number) {
  const name = String(template || DEFAULT_TEMPLATE)
    .replaceAll('{number}', num(number))
    .replaceAll('{username}', member.user.username)
    .replaceAll('{displayname}', member.displayName)
    .replaceAll('{category}', cat.name)
    .trim();
  return (name || `ticket-${num(number)}`).slice(0, 100);
}

function buildPanel(cfg, cats) {
  const embed = new EmbedBuilder()
    .setColor(hexToInt(cfg.panel.color))
    .setTitle(cfg.panel.title || (cfg.panel.description ? null : DEFAULTS.panel.title))
    .setDescription(cfg.panel.description || null);

  let components = [];
  if (cfg.panel.style === 'select') {
    const menu = new StringSelectMenuBuilder()
      .setCustomId('tk:select')
      .setPlaceholder(cfg.panel.placeholder.slice(0, 150))
      .addOptions(cats.map((c) => {
        const o = { label: c.name.slice(0, 100), value: String(c.id) };
        if (c.description) o.description = c.description.slice(0, 100);
        if (c.emoji) o.emoji = c.emoji;
        return o;
      }));
    components = [new ActionRowBuilder().addComponents(menu)];
  } else {
    for (let i = 0; i < cats.length; i += 5) {
      components.push(new ActionRowBuilder().addComponents(cats.slice(i, i + 5).map((c) => {
        const b = new ButtonBuilder().setCustomId(`tk:open:${c.id}`).setLabel(c.name.slice(0, 80)).setStyle(BUTTON_STYLES[c.buttonStyle]);
        if (c.emoji) b.setEmoji(c.emoji);
        return b;
      })));
    }
  }
  return { embeds: [embed], components };
}

function controlEmbed(guild, ticket, cat) {
  const welcome = (cat?.welcome || DEFAULT_WELCOME).replaceAll('{user}', `<@${ticket.owner_id}>`).replaceAll('{server}', guild.name);
  return new EmbedBuilder()
    .setColor(ticket.claimed_by ? 0x34c38f : COLOR)
    .setTitle(`${cat?.emoji && !cat.emoji.startsWith('<') ? `${cat.emoji} ` : ''}${ticket.category_name} · Ticket n°${num(ticket.number)}`.slice(0, 256))
    .setDescription(welcome.slice(0, 4000))
    .addFields(
      { name: 'Ouvert par', value: `<@${ticket.owner_id}>`, inline: true },
      { name: 'Pris en charge par', value: ticket.claimed_by ? `<@${ticket.claimed_by}>` : '*Personne pour le moment*', inline: true },
    )
    .setTimestamp(ticket.created_at * 1000);
}

function answersEmbed(answers) {
  if (!answers.length) return null;
  return new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle('📝 Réponses au formulaire')
    .addFields(answers.map((a) => ({ name: a.label.slice(0, 256), value: (a.value || '*Pas de réponse*').slice(0, 1024) })));
}

function controlRows(ticket) {
  const id = ticket.id;
  if (!ticket.claimed_by) {
    return [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`tk:claim:${id}`).setLabel('Revendiquer').setEmoji('🙋').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`tk:close:${id}`).setLabel('Fermer le ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger),
    )];
  }
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`tk:transfer:${id}`).setLabel('Transférer').setEmoji('🔁').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tk:help:${id}`).setLabel('Demander de l’aide').setEmoji('🆘').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`tk:unclaim:${id}`).setLabel('Libérer').setEmoji('↩️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tk:close:${id}`).setLabel('Fermer le ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger),
  )];
}

function controlPayload(guild, ticket) {
  const cat = ticket.category_id ? getCategory(ticket.category_id) : null;
  const answers = JSON.parse(ticket.answers || '[]');
  return {
    embeds: [controlEmbed(guild, ticket, cat), answersEmbed(answers)].filter(Boolean),
    components: ticket.status === 'open' ? controlRows(ticket) : [],
  };
}

const closedRow = (id) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`tk:reopen:${id}`).setLabel('Réouvrir').setEmoji('🔓').setStyle(ButtonStyle.Success),
  new ButtonBuilder().setCustomId(`tk:transcript:${id}`).setLabel('Transcript').setEmoji('📄').setStyle(ButtonStyle.Primary),
  new ButtonBuilder().setCustomId(`tk:delete:${id}`).setLabel('Supprimer').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
);

const ratingRows = (id) => [
  new ActionRowBuilder().addComponents([1, 2, 3, 4, 5].map((n) => new ButtonBuilder()
    .setCustomId(`tk:rate:${id}:${n}`)
    .setLabel(`${n} ★`)
    .setStyle(n >= 4 ? ButtonStyle.Success : n === 3 ? ButtonStyle.Primary : ButtonStyle.Secondary))),
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`tk:cancelclose:${id}`).setLabel('Annuler la fermeture').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`tk:forceclose:${id}`).setLabel('Fermer sans note (staff)').setStyle(ButtonStyle.Danger),
  ),
];

// Met à jour le message de contrôle du ticket (en haut du salon)
async function refreshControl(guild, channel, ticket) {
  if (!channel || !ticket.control_message_id) return;
  const msg = await channel.messages.fetch(ticket.control_message_id).catch(() => null);
  if (msg) await msg.edit({ ...controlPayload(guild, ticket), allowedMentions: { parse: [] } }).catch(() => {});
}

// ---------- Logs ----------
async function sendTo(guild, channelId, embed, files = []) {
  const ch = channelId ? guild.channels.cache.get(channelId) : null;
  if (!ch?.isTextBased?.()) return false;
  return ch.send({ embeds: [embed], files, allowedMentions: { parse: [] } }).then(() => true).catch(() => false);
}
const log = (guild, cfg, embed) => sendTo(guild, cfg.logChannelId, embed);

// Salon des transcripts : celui choisi, sinon le salon des logs
const transcriptChannelOf = (cfg) => cfg.transcriptChannelId || cfg.logChannelId;
const sendTranscript = (guild, cfg, embed, files) => sendTo(guild, transcriptChannelOf(cfg), embed, files);

// Catégorie Discord des tickets ouverts : celle de la catégorie de ticket, sinon celle des réglages
function openParentOf(guild, cfg, cat) {
  return [cat?.parentId, cfg.openCategoryId].find((id) => id && guild.channels.cache.get(id)?.type === ChannelType.GuildCategory) || null;
}

const logEmbed = (color, title, ticket, lines = []) => new EmbedBuilder()
  .setColor(color)
  .setTitle(title)
  .setDescription([
    `**Ticket :** n°${num(ticket.number)} · ${ticket.category_name}`,
    `**Membre :** <@${ticket.owner_id}>`,
    ...(ticket.claimed_by ? [`**Staff :** <@${ticket.claimed_by}>`] : []),
    ...lines,
  ].join('\n'))
  .setTimestamp();

// ---------- Panneau ----------
async function publishPanel(guild, channelId = null) {
  const cfg = loadConfig(guild.id);
  const cats = listCategories(guild.id);
  if (!cats.length) return { ok: false, reason: 'Crée au moins une catégorie de ticket avant de publier le panneau.' };
  const targetId = channelId || cfg.panel.channelId;
  const channel = targetId ? await guild.channels.fetch(targetId).catch(() => null) : null;
  if (!channel?.isTextBased?.()) return { ok: false, reason: 'Salon du panneau introuvable.' };
  const perms = channel.permissionsFor(guild.members.me);
  if (!perms?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory])) {
    return { ok: false, reason: 'Aiby ne peut pas écrire dans ce salon (voir, envoyer, intégrer des liens).' };
  }

  const payload = { ...buildPanel(cfg, cats), allowedMentions: { parse: [] } };
  let msg = null;
  if (cfg.panel.messageId && cfg.panel.channelId === channel.id) {
    msg = await channel.messages.fetch(cfg.panel.messageId).catch(() => null);
    if (msg && msg.author.id !== guild.members.me.id) { await msg.delete().catch(() => {}); msg = null; }
  } else if (cfg.panel.messageId && cfg.panel.channelId) {
    // Le panneau change de salon : on retire l'ancien
    const old = await guild.channels.fetch(cfg.panel.channelId).catch(() => null);
    const oldMsg = old?.isTextBased?.() ? await old.messages.fetch(cfg.panel.messageId).catch(() => null) : null;
    if (oldMsg) await oldMsg.delete().catch(() => {});
  }
  try {
    if (msg) await msg.edit(payload);
    else msg = await channel.send(payload);
  } catch (err) {
    return { ok: false, reason: `Discord a refusé le panneau : ${err.message}` };
  }
  saveConfig(guild.id, { ...cfg, panel: { ...cfg.panel, channelId: channel.id, messageId: msg.id } });
  return { ok: true, url: msg.url };
}

// Après une modification de catégorie : met à jour le panneau déjà publié (sans en créer un nouveau)
async function refreshPanel(guild) {
  const cfg = loadConfig(guild.id);
  if (!cfg.panel.messageId || !cfg.panel.channelId) return { ok: false };
  const cats = listCategories(guild.id);
  const ch = await guild.channels.fetch(cfg.panel.channelId).catch(() => null);
  const msg = ch?.isTextBased?.() ? await ch.messages.fetch(cfg.panel.messageId).catch(() => null) : null;
  if (!msg) return { ok: false };
  if (!cats.length) {
    await msg.delete().catch(() => {});
    saveConfig(guild.id, { ...cfg, panel: { ...cfg.panel, messageId: null } });
    return { ok: true, removed: true };
  }
  await msg.edit({ ...buildPanel(cfg, cats), allowedMentions: { parse: [] } }).catch(() => {});
  return { ok: true };
}

async function removePanel(guild) {
  const cfg = loadConfig(guild.id);
  if (cfg.panel.messageId && cfg.panel.channelId) {
    const ch = await guild.channels.fetch(cfg.panel.channelId).catch(() => null);
    const msg = ch?.isTextBased?.() ? await ch.messages.fetch(cfg.panel.messageId).catch(() => null) : null;
    if (msg) await msg.delete().catch(() => {});
  }
  saveConfig(guild.id, { ...cfg, panel: { ...cfg.panel, messageId: null } });
}

// ---------- Ouverture ----------
const opening = new Set(); // anti double-clic : « guildId:userId »
const busy = new Set();    // une action à la fois par ticket

// La fenêtre utilise les « Label » de Discord : ils acceptent les champs texte et les champs fichiers
function formModal(cat) {
  const modal = new ModalBuilder().setCustomId(`tk:form:${cat.id}`).setTitle(cat.name.slice(0, 45));
  cat.form.forEach((f, i) => {
    const label = new LabelBuilder().setLabel(f.label);
    if (f.style === 'file') {
      const kind = f.accept === 'images' ? (f.maxFiles > 1 ? `Jusqu’à ${f.maxFiles} images` : 'Une image') : (f.maxFiles > 1 ? `Jusqu’à ${f.maxFiles} fichiers` : 'Un fichier');
      label.setDescription((f.placeholder || `${kind} (PNG, JPG, GIF, WebP${f.accept === 'all' ? ' ou autre' : ''}).`).slice(0, 100));
      label.setFileUploadComponent(new FileUploadBuilder()
        .setCustomId(`q${i}`)
        .setMinValues(f.required ? 1 : 0)
        .setMaxValues(f.maxFiles)
        .setRequired(f.required));
    } else {
      const input = new TextInputBuilder()
        .setCustomId(`q${i}`)
        .setStyle(f.style === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
        .setRequired(f.required)
        .setMaxLength(f.maxLength);
      if (f.minLength) input.setMinLength(f.minLength);
      if (f.placeholder) input.setPlaceholder(f.placeholder);
      label.setTextInputComponent(input);
    }
    modal.addLabelComponents(label);
  });
  return modal;
}

const isImage = (a) => IMAGE_TYPES.has((a.contentType || '').split(';')[0].trim().toLowerCase()) || (!a.contentType && IMAGE_EXT.test(a.name || ''));
const sizeMb = (b) => `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;
// Taille maximale d'un envoi du bot : dépend du niveau de boost du serveur
const uploadLimit = (guild) => ({ 2: 50, 3: 100 }[guild.premiumTier] || 10) * 1024 * 1024;

// Lit les réponses de la fenêtre. Renvoie { answers, uploads } ou { error }.
function readForm(interaction, cat) {
  const answers = [];
  const uploads = [];
  for (const [i, f] of cat.form.entries()) {
    if (f.style !== 'file') {
      let value = '';
      try { value = interaction.fields.getTextInputValue(`q${i}`) || ''; } catch { /* question modifiée entre-temps */ }
      answers.push({ label: f.label, value: value.trim().slice(0, MAX_ANSWER) });
      continue;
    }
    let files = [];
    try { files = [...(interaction.fields.getUploadedFiles(`q${i}`)?.values() || [])]; } catch { /* question modifiée entre-temps */ }
    const limit = uploadLimit(interaction.guild);
    const refused = [];
    const accepted = [];
    for (const a of files) {
      if (f.accept !== 'all' && !isImage(a)) refused.push(`${a.name} : ce n’est pas une image`);
      else if (a.size > limit) refused.push(`${a.name} : trop lourd (${sizeMb(a.size)}, maximum ${sizeMb(limit)})`);
      else if (accepted.length >= f.maxFiles) refused.push(`${a.name} : trop de fichiers (${f.maxFiles} maximum)`);
      else accepted.push(a);
    }
    if (f.required && !accepted.length) {
      return { error: refused.length
        ? `📎 Aucun fichier valable pour « ${f.label} » :\n${refused.map((x) => `• ${x}`).join('\n')}\nRéessaie${f.accept === 'images' ? ' avec une image (PNG, JPG, GIF, WebP)' : ''}.`
        : `📎 Ajoute au moins un fichier pour « ${f.label} ».` };
    }
    const kind = f.accept === 'images' ? 'image(s)' : 'fichier(s)';
    answers.push({
      label: f.label,
      value: accepted.length ? `📎 ${accepted.length} ${kind} jointe(s) ci-dessous` : '',
      files: accepted.map((a) => a.name),
    });
    if (accepted.length || refused.length) {
      uploads.push({
        label: f.label,
        files: accepted.map((a) => ({ name: a.name, url: a.url, size: a.size })),
        refused,
      });
    }
  }
  return { answers, uploads };
}

// Les fichiers d'une fenêtre sont temporaires : on les re-poste dans le ticket pour qu'ils y restent
async function postUploads(channel, ownerId, uploads) {
  const limit = uploadLimit(channel.guild);
  const problems = [];
  for (const u of uploads) {
    const files = [];
    for (const f of u.files) {
      try {
        const res = await fetch(f.url, { signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        files.push({ name: f.name, buffer: Buffer.from(await res.arrayBuffer()) });
      } catch {
        problems.push(`${f.name} : téléchargement impossible`);
      }
    }
    problems.push(...u.refused);

    // Plusieurs messages si l'ensemble dépasse la taille d'envoi autorisée
    const batches = [];
    for (const f of files) {
      const last = batches.at(-1);
      if (last && last.size + f.buffer.length <= limit && last.files.length < 10) { last.files.push(f); last.size += f.buffer.length; }
      else batches.push({ files: [f], size: f.buffer.length });
    }
    for (const [k, b] of batches.entries()) {
      await channel.send({
        content: k === 0 ? `📎 **${u.label}** · envoyé par <@${ownerId}>` : undefined,
        files: b.files.map((f) => new AttachmentBuilder(f.buffer, { name: f.name })),
        allowedMentions: { parse: [] },
      }).catch((err) => b.files.forEach((f) => problems.push(`${f.name} : envoi refusé par Discord (${err.message})`)));
    }
  }
  if (problems.length) {
    await channel.send({
      embeds: [new EmbedBuilder().setColor(0xe9b44c).setTitle('⚠️ Fichiers non ajoutés').setDescription(problems.map((x) => `• ${x}`).join('\n').slice(0, 4000))],
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }
}

// Vérifications avant d'ouvrir un ticket. Renvoie un message d'erreur, ou null si tout va bien.
function openCheck(interaction, cfg, cat) {
  if (!cfg.enabled) return '⛔ Les tickets sont désactivés sur ce serveur.';
  if (!cat || cat.guildId !== interaction.guildId) return '⌛ Cette catégorie de ticket n’existe plus.';
  if (!cfg.staffRoleIds.length) return '⚙️ Les tickets ne sont pas encore configurés (aucun rôle staff).';
  if (opening.has(`${interaction.guildId}:${interaction.user.id}`)) return '⏳ Ton ticket est déjà en cours de création…';
  const open = q.openOf.all(interaction.guildId, interaction.user.id, cat.id);
  if (open.length >= cfg.maxOpenPerUser) {
    const links = open.filter((t) => t.channel_id).map((t) => `<#${t.channel_id}>`).join(', ');
    return `📌 Tu as déjà ${open.length > 1 ? 'des tickets ouverts' : 'un ticket ouvert'} dans cette catégorie${links ? ` : ${links}` : ''}.`;
  }
  return null;
}

async function startOpen(interaction, catId) {
  const cfg = loadConfig(interaction.guildId);
  const cat = getCategory(catId);
  const error = openCheck(interaction, cfg, cat);
  if (error) return interaction.reply(ephemeral(error));
  if (cat.formEnabled) return interaction.showModal(formModal(cat));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  return createTicket(interaction, cfg, cat, []);
}

async function createTicket(interaction, cfg, cat, answers, uploads = []) {
  const guild = interaction.guild;
  const lock = `${guild.id}:${interaction.user.id}`;
  if (opening.has(lock)) return interaction.editReply('⏳ Ton ticket est déjà en cours de création…');
  opening.add(lock);
  let ticketId = null;
  try {
    const member = interaction.member?.roles?.cache ? interaction.member : await guild.members.fetch(interaction.user.id);
    const me = guild.members.me;

    // Réserve le numéro tout de suite (deux tickets en même temps n'auront jamais le même)
    const number = db.transaction(() => {
      const n = q.nextNumber.get(guild.id).n;
      ticketId = Number(q.insertTicket.run({
        guild_id: guild.id, number: n, category_id: cat.id, category_name: cat.name,
        owner_id: member.id, answers: JSON.stringify(answers),
      }).lastInsertRowid);
      return n;
    })();

    const parent = openParentOf(guild, cfg, cat);
    const roles = staffRoles(guild, cfg);
    const memberAllow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
    const overwrites = [
      { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
      { id: member.id, type: OverwriteType.Member, allow: memberAllow },
      ...roles.map((r) => ({ id: r.id, type: OverwriteType.Role, allow: memberAllow })),
      {
        id: me.id, type: OverwriteType.Member,
        allow: [...memberAllow, P.ManageChannels, P.ManageThreads, P.CreatePrivateThreads, P.SendMessagesInThreads],
      },
    ];

    let channel;
    try {
      channel = await guild.channels.create({
        name: formatName(cfg.nameTemplate, member, cat, number),
        type: ChannelType.GuildText,
        parent,
        topic: `Ticket n°${num(number)} · ${cat.name} · ouvert par ${member.user.username} (${member.id})`,
        permissionOverwrites: overwrites,
        reason: `Ticket n°${num(number)} ouvert par ${member.user.username}`,
      });
    } catch (err) {
      q.dropTicket.run(ticketId);
      ticketId = null;
      console.error('[tickets] création du salon :', err.message);
      const full = err.code === 50035 && parent ? ' La catégorie Discord est peut-être pleine (50 salons max).' : '';
      return interaction.editReply(`❌ Impossible de créer ton ticket. Préviens un administrateur.${full}`);
    }

    setTicket(ticketId, { channel_id: channel.id, open_parent_id: parent, status: 'open' });
    const ticket = getTicket(ticketId);

    const mentionRoles = (cat.mentionRoleIds.length ? cat.mentionRoleIds : cfg.staffRoleIds).filter((id) => guild.roles.cache.has(id));
    const control = await channel.send({
      content: [`<@${member.id}>`, ...mentionRoles.map((id) => `<@&${id}>`)].join(' '),
      ...controlPayload(guild, ticket),
      allowedMentions: { users: [member.id], roles: mentionRoles },
    });
    setTicket(ticketId, { control_message_id: control.id });
    control.pin().catch(() => {});
    if (uploads.length) await postUploads(channel, member.id, uploads);

    await interaction.editReply(`✅ Ton ticket a été créé : ${channel}`);
    log(guild, cfg, logEmbed(0x34c38f, '🎫 Ticket ouvert', ticket, [`**Salon :** ${channel}`]));
    addLog(ticket, 'open', {
      actorId: member.id,
      details: answers.length ? answers.map((a) => `${a.label} : ${a.files ? (a.files.join(', ') || '—') : a.value || '—'}`).join('\n') : null,
    });
    return ticket;
  } catch (err) {
    if (ticketId && getTicket(ticketId)?.status === 'creating') q.dropTicket.run(ticketId);
    throw err;
  } finally {
    opening.delete(lock);
  }
}

// ---------- Revendication ----------
const MEMBER_WRITE = { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true };

// Quand le ticket est revendiqué : les autres staffs le voient toujours mais n'y écrivent plus (si l'option est active)
async function applyClaimPermissions(channel, cfg, claimerId, previousId = null) {
  if (!cfg.claimLock) return;
  const ow = channel.permissionOverwrites;
  for (const role of staffRoles(channel.guild, cfg)) {
    await ow.edit(role.id, { SendMessages: !claimerId }, { type: OverwriteType.Role }).catch(() => {});
  }
  if (previousId && previousId !== claimerId) await ow.delete(previousId).catch(() => {});
  if (claimerId) await ow.edit(claimerId, MEMBER_WRITE, { type: OverwriteType.Member }).catch(() => {});
}

async function claim(interaction, ticket, cfg) {
  const member = interaction.member;
  if (!isStaff(member, cfg)) return interaction.reply(ephemeral('⛔ Seul le staff peut revendiquer un ticket.'));
  if (ticket.claimed_by) return interaction.reply(ephemeral(`📌 Ce ticket est déjà pris en charge par <@${ticket.claimed_by}>.`));
  if (ticket.owner_id === member.id) return interaction.reply(ephemeral('🙃 Tu ne peux pas revendiquer ton propre ticket.'));

  setTicket(ticket.id, { claimed_by: member.id });
  addLog(ticket, 'claim', { actorId: member.id });
  const t = getTicket(ticket.id);
  await interaction.update({ ...controlPayload(interaction.guild, t), allowedMentions: { parse: [] } });
  await applyClaimPermissions(interaction.channel, cfg, member.id);
  await interaction.channel.send({
    embeds: [new EmbedBuilder().setColor(0x34c38f).setDescription(`🙋 ${member} prend en charge ce ticket, <@${t.owner_id}>.`)],
    allowedMentions: { users: [t.owner_id] },
  });
}

async function unclaim(interaction, ticket, cfg) {
  const member = interaction.member;
  if (ticket.claimed_by !== member.id && !isAdmin(member)) {
    return interaction.reply(ephemeral('⛔ Seul le membre du staff qui a revendiqué le ticket peut le libérer.'));
  }
  const previous = ticket.claimed_by;
  setTicket(ticket.id, { claimed_by: null });
  addLog(ticket, 'unclaim', { actorId: member.id, targetId: previous });
  const t = getTicket(ticket.id);
  await interaction.update({ ...controlPayload(interaction.guild, t), allowedMentions: { parse: [] } });
  await applyClaimPermissions(interaction.channel, cfg, null, previous);
  const mentionRoles = cfg.staffRoleIds.filter((id) => interaction.guild.roles.cache.has(id));
  await interaction.channel.send({
    content: mentionRoles.map((id) => `<@&${id}>`).join(' ') || undefined,
    embeds: [new EmbedBuilder().setColor(0xe9b44c).setDescription(`↩️ ${member} a libéré ce ticket : il attend un nouveau membre du staff.`)],
    allowedMentions: { roles: mentionRoles },
  });
}

// ---------- Transfert ----------
async function transferMenu(interaction, ticket, cfg) {
  const member = interaction.member;
  if (ticket.claimed_by !== member.id && !isAdmin(member)) {
    return interaction.reply(ephemeral('⛔ Seul le membre du staff qui a revendiqué le ticket peut le transférer.'));
  }
  if (!isStaff(member, cfg)) return interaction.reply(ephemeral('⛔ Réservé au staff.'));
  const menu = new UserSelectMenuBuilder()
    .setCustomId(`tk:transferto:${ticket.id}`)
    .setPlaceholder('Choisis le membre du staff qui reprend le ticket')
    .setMinValues(1)
    .setMaxValues(1);
  return interaction.reply({
    content: '🔁 À qui veux-tu transférer ce ticket ?',
    components: [new ActionRowBuilder().addComponents(menu)],
    flags: MessageFlags.Ephemeral,
  });
}

async function transferTo(interaction, ticket, cfg) {
  const member = interaction.member;
  if (ticket.claimed_by !== member.id && !isAdmin(member)) {
    return interaction.update({ content: '⛔ Tu ne t’occupes plus de ce ticket.', components: [] });
  }
  const targetId = interaction.values[0];
  const target = await interaction.guild.members.fetch(targetId).catch(() => null);
  if (!target || !isStaff(target, cfg)) return interaction.update({ content: `⛔ <@${targetId}> ne fait pas partie du staff.`, components: [] });
  if (target.id === ticket.claimed_by) return interaction.update({ content: '🙃 Ce membre s’occupe déjà du ticket.', components: [] });
  if (target.id === ticket.owner_id) return interaction.update({ content: '⛔ Impossible de transférer le ticket au membre qui l’a ouvert.', components: [] });

  const previous = ticket.claimed_by;
  setTicket(ticket.id, { claimed_by: target.id });
  addLog(ticket, 'transfer', { actorId: member.id, targetId: target.id, details: previous && previous !== member.id ? `Repris à <@${previous}>` : null });
  const t = getTicket(ticket.id);
  await interaction.update({ content: `✅ Ticket transféré à ${target}.`, components: [] });
  const channel = interaction.channel;
  await applyClaimPermissions(channel, cfg, target.id, previous);
  await refreshControl(interaction.guild, channel, t);
  await channel.send({
    embeds: [new EmbedBuilder().setColor(0x4d6bfe).setDescription(`🔁 ${member} a transféré ce ticket à ${target}. C’est désormais lui qui s’en occupe, <@${t.owner_id}>.`)],
    allowedMentions: { users: [target.id, t.owner_id] },
  });
  log(interaction.guild, cfg, logEmbed(0x4d6bfe, '🔁 Ticket transféré', t, [`**De :** <@${previous}>`, `**Vers :** ${target}`]));
}

// ---------- Aide aux supérieurs ----------
async function helpModal(interaction, ticket, cfg) {
  const member = interaction.member;
  if (ticket.claimed_by !== member.id) return interaction.reply(ephemeral('⛔ Seul le membre du staff qui a revendiqué le ticket peut demander de l’aide.'));
  if (!superiorRoles(member, cfg).length) return interaction.reply(ephemeral('👑 Aucun rôle du staff n’est au-dessus du tien : personne à appeler.'));
  const modal = new ModalBuilder()
    .setCustomId(`tk:helpsend:${ticket.id}`)
    .setTitle('Demander de l’aide')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('Sur quoi as-tu besoin d’aide ?')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000)
        .setRequired(false)
        .setPlaceholder('Facultatif : explique la situation à tes supérieurs.')
    ));
  return interaction.showModal(modal);
}

async function helpSend(interaction, ticket, cfg) {
  const member = interaction.member;
  if (ticket.claimed_by !== member.id) return interaction.reply(ephemeral('⛔ Tu ne t’occupes plus de ce ticket.'));
  const superiors = superiorRoles(member, cfg);
  if (!superiors.length) return interaction.reply(ephemeral('👑 Aucun rôle du staff n’est au-dessus du tien.'));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const channel = interaction.channel;
  const reason = interaction.fields.getTextInputValue('reason')?.trim();
  let thread = ticket.help_thread_id ? await channel.threads.fetch(ticket.help_thread_id).catch(() => null) : null;
  if (thread?.archived) await thread.setArchived(false).catch(() => {});
  if (!thread) {
    try {
      thread = await channel.threads.create({
        name: `aide-ticket-${num(ticket.number)}`,
        type: ChannelType.PrivateThread,
        invitable: false,
        autoArchiveDuration: 10080,
        reason: `Demande d’aide de ${member.user.username}`,
      });
    } catch (err) {
      return interaction.editReply(`❌ Impossible de créer le fil privé : ${err.message}. Il manque peut-être la permission « Créer des fils privés » au bot.`);
    }
    setTicket(ticket.id, { help_thread_id: thread.id });
  }

  // Ajoute le demandeur et les membres des rôles supérieurs (le fil est privé : ils doivent y être invités)
  await thread.members.add(member.id).catch(() => {});
  await interaction.guild.members.fetch({ time: 15_000 }).catch(() => {}); // sinon : membres déjà en cache
  const targets = new Set();
  for (const role of superiors) for (const m of role.members.values()) if (!m.user.bot && m.id !== member.id) targets.add(m.id);
  let added = 0;
  for (const id of [...targets].slice(0, 50)) {
    if (await thread.members.add(id).then(() => true).catch(() => false)) added++;
  }

  await thread.send({
    content: superiors.map((r) => `<@&${r.id}>`).join(' '),
    embeds: [new EmbedBuilder()
      .setColor(0xf06a7a)
      .setTitle(`🆘 Demande d’aide · Ticket n°${num(ticket.number)}`)
      .setDescription(`${member} a besoin d’un coup de main sur ${channel}.${reason ? `\n\n>>> ${reason}` : ''}`)
      .setFooter({ text: 'Fil privé : le membre qui a ouvert le ticket ne le voit pas.' })],
    allowedMentions: { roles: superiors.map((r) => r.id), users: [] },
  });
  addLog(ticket, 'help', { actorId: member.id, details: `Rôles appelés : ${superiors.map((x) => `@${x.name}`).join(', ')}${reason ? `\n${reason}` : ''}` });
  return interaction.editReply(`✅ Tes supérieurs ont été appelés dans ${thread} (${added} membre(s) ajouté(s)).`);
}

// ---------- Fermeture ----------
async function askClose(interaction, ticket, cfg) {
  const member = interaction.member;
  const isOwner = member.id === ticket.owner_id;
  if (!isOwner && !isStaff(member, cfg)) return interaction.reply(ephemeral('⛔ Tu ne peux pas fermer ce ticket.'));

  const ownerHere = await interaction.guild.members.fetch(ticket.owner_id).then(() => true).catch(() => false);
  const needRating = cfg.rating && ticket.claimed_by && ticket.claimed_by !== ticket.owner_id && ownerHere;
  if (!needRating) {
    await interaction.deferUpdate();
    return closeTicket(interaction.guild, ticket.id, member.id, ticket.claimed_by ? 'sans note' : 'personne n’avait revendiqué le ticket');
  }

  setTicket(ticket.id, { status: 'closing', closing_by: member.id });
  addLog(ticket, 'close_request', { actorId: member.id, details: 'En attente de la note du membre' });
  const t = getTicket(ticket.id);
  await refreshControl(interaction.guild, interaction.channel, t);
  const staff = await interaction.guild.members.fetch(ticket.claimed_by).catch(() => null);
  return interaction.reply({
    content: `<@${ticket.owner_id}>`,
    embeds: [new EmbedBuilder()
      .setColor(0xe8c15a)
      .setTitle('⭐ Avant de fermer, note ton ticket')
      .setDescription(
        `${isOwner ? 'Tu as demandé' : `${member} a demandé`} la fermeture de ce ticket.\n` +
        `Il a été pris en charge par **${staff ? staff.displayName : 'un membre du staff'}** : donne-lui une note de 1 à 5 étoiles.\n` +
        'Tu pourras ajouter un commentaire (facultatif). Le ticket se fermera juste après.'
      )
      .setThumbnail(staff ? staff.displayAvatarURL({ size: 128 }) : null)],
    components: ratingRows(ticket.id),
    allowedMentions: { users: [ticket.owner_id] },
  });
}

async function rateModal(interaction, ticket, stars) {
  if (interaction.user.id !== ticket.owner_id) return interaction.reply(ephemeral('⛔ Seul le membre qui a ouvert le ticket peut donner la note.'));
  const modal = new ModalBuilder()
    .setCustomId(`tk:ratesend:${ticket.id}:${stars}`)
    .setTitle(`Ta note : ${starText(stars)}`)
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('comment')
        .setLabel('Un commentaire ? (facultatif)')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(MAX_COMMENT)
        .setRequired(false)
        .setPlaceholder('Qu’est-ce qui t’a plu ou déplu ? Laisse vide et valide pour fermer.')
    ));
  return interaction.showModal(modal);
}

async function rateSend(interaction, ticket, stars, cfg) {
  if (interaction.user.id !== ticket.owner_id) return interaction.reply(ephemeral('⛔ Cette note ne t’est pas destinée.'));
  // Une seule note par fermeture (double validation de la fenêtre, par exemple)
  if (getTicket(ticket.id).rating_stars != null) return interaction.reply(ephemeral('⭐ Ta note est déjà enregistrée.'));
  const comment = interaction.fields.getTextInputValue('comment')?.trim().slice(0, MAX_COMMENT) || null;

  staffRating.addRating({
    guildId: ticket.guild_id, staffId: ticket.claimed_by, raterId: ticket.owner_id, stars, comment,
    source: 'ticket', ticketId: `n°${num(ticket.number)}`, channelId: ticket.channel_id,
  });
  setTicket(ticket.id, { rating_stars: stars, rating_comment: comment });
  addLog(ticket, 'rating', { actorId: ticket.owner_id, targetId: ticket.claimed_by, stars, details: comment });

  const embed = new EmbedBuilder()
    .setColor(0xe8c15a)
    .setTitle('⭐ Merci pour ta note !')
    .setDescription(`Note donnée à <@${ticket.claimed_by}> : **${starText(stars)}**${comment ? `\n> ${comment.replace(/\n/g, '\n> ')}` : ''}`);
  if (interaction.isFromMessage()) await interaction.update({ content: '', embeds: [embed], components: [], allowedMentions: { parse: [] } });
  else await interaction.reply({ embeds: [embed], allowedMentions: { parse: [] } });
  return closeTicket(interaction.guild, ticket.id, ticket.closing_by || ticket.owner_id, 'après la note');
}

async function cancelClose(interaction, ticket, cfg) {
  const member = interaction.member;
  if (member.id !== ticket.owner_id && !isStaff(member, cfg)) return interaction.reply(ephemeral('⛔ Tu ne peux pas faire ça.'));
  setTicket(ticket.id, { status: 'open', closing_by: null });
  addLog(ticket, 'close_cancel', { actorId: member.id });
  await interaction.update({
    content: '',
    embeds: [new EmbedBuilder().setColor(0x8b93a5).setDescription(`↩️ Fermeture annulée par ${member}.`)],
    components: [],
    allowedMentions: { parse: [] },
  });
  await refreshControl(interaction.guild, interaction.channel, getTicket(ticket.id));
}

async function forceClose(interaction, ticket, cfg) {
  if (!isStaff(interaction.member, cfg)) return interaction.reply(ephemeral('⛔ Seul le staff peut fermer le ticket sans note.'));
  await interaction.update({
    content: '',
    embeds: [new EmbedBuilder().setColor(0x8b93a5).setDescription(`🔒 Ticket fermé sans note par ${interaction.member}.`)],
    components: [],
    allowedMentions: { parse: [] },
  });
  return closeTicket(interaction.guild, ticket.id, interaction.user.id, 'sans note (fermeture forcée par le staff)');
}

async function closeTicket(guild, ticketId, closedById, how = null) {
  if (busy.has(ticketId)) return;
  busy.add(ticketId);
  try {
    const cfg = loadConfig(guild.id);
    const ticket = getTicket(ticketId);
    if (!ticket || !['open', 'closing'].includes(ticket.status)) return;
    const channel = await guild.channels.fetch(ticket.channel_id).catch(() => null);
    if (!channel) { forgetChannel(ticket.channel_id); return; }

    const now = Math.floor(Date.now() / 1000);
    setTicket(ticket.id, { status: 'closed', closed_at: now, closed_by: closedById, closing_by: null });
    const t = getTicket(ticket.id);
    addLog(t, 'close', { actorId: closedById, stars: t.rating_stars, details: how ? `Fermé ${how}` : null });

    // Le membre n'a plus accès ; le salon part dans la catégorie des tickets fermés
    await channel.permissionOverwrites.edit(t.owner_id, { ViewChannel: false, SendMessages: false }, { type: OverwriteType.Member }).catch(() => {});
    let note = '';
    const closedCat = cfg.closedCategoryId && guild.channels.cache.get(cfg.closedCategoryId);
    if (closedCat?.type === ChannelType.GuildCategory && channel.parentId !== closedCat.id) {
      await channel.setParent(closedCat.id, { lockPermissions: false, reason: `Ticket n°${num(t.number)} fermé` })
        .catch(() => { note = '\n⚠️ Impossible de déplacer le salon dans la catégorie des tickets fermés (pleine ou permission manquante).'; });
    }
    await refreshControl(guild, channel, t);
    if (t.help_thread_id) {
      const thread = await channel.threads.fetch(t.help_thread_id).catch(() => null);
      if (thread && !thread.archived) await thread.setArchived(true, 'Ticket fermé').catch(() => {});
    }

    const closed = await channel.send({
      embeds: [new EmbedBuilder()
        .setColor(0x8b93a5)
        .setTitle('🔒 Ticket fermé')
        .setDescription(
          `Fermé par <@${closedById}> le <t:${now}:f>.\n<@${t.owner_id}> n’a plus accès à ce salon.` +
          `${t.rating_stars ? `\nNote : **${starText(t.rating_stars)}**` : ''}${note}\n\n` +
          'Staff : **Réouvrir** redonne l’accès au membre, **Transcript** enregistre la conversation, **Supprimer** efface le salon.'
        )],
      components: [closedRow(t.id)],
      allowedMentions: { parse: [] },
    }).catch(() => null);
    if (closed) setTicket(t.id, { closed_message_id: closed.id });

    log(guild, cfg, logEmbed(0x8b93a5, '🔒 Ticket fermé', t, [
      `**Fermé par :** <@${closedById}>`,
      ...(t.rating_stars ? [`**Note :** ${starText(t.rating_stars)}${t.rating_comment ? ` — ${t.rating_comment.slice(0, 300)}` : ''}`] : []),
    ]));
  } finally {
    busy.delete(ticketId);
  }
}

// ---------- Après la fermeture (staff) ----------
async function reopen(interaction, ticket, cfg) {
  if (!isStaff(interaction.member, cfg)) return interaction.reply(ephemeral('⛔ Seul le staff peut réouvrir un ticket.'));
  if (busy.has(ticket.id)) return interaction.reply(ephemeral('⏳ Une action est déjà en cours sur ce ticket.'));
  busy.add(ticket.id);
  try {
    const guild = interaction.guild;
    const channel = interaction.channel;
    await interaction.update({ components: [] });

    await channel.permissionOverwrites.edit(ticket.owner_id, MEMBER_WRITE, { type: OverwriteType.Member }).catch(() => {});
    const cat = ticket.category_id ? getCategory(ticket.category_id) : null;
    const parentId = [ticket.open_parent_id].find((id) => id && guild.channels.cache.get(id)?.type === ChannelType.GuildCategory) || openParentOf(guild, cfg, cat);
    let note = '';
    if (parentId && channel.parentId !== parentId) {
      await channel.setParent(parentId, { lockPermissions: false, reason: `Ticket n°${num(ticket.number)} réouvert` })
        .catch(() => { note = '\n⚠️ Le salon n’a pas pu revenir dans sa catégorie (pleine ?).'; });
    }

    setTicket(ticket.id, { status: 'open', closed_at: null, closed_by: null, closed_message_id: null, rating_stars: null, rating_comment: null });
    const t = getTicket(ticket.id);
    if (t.claimed_by) await applyClaimPermissions(channel, cfg, t.claimed_by);

    // Ancien message de contrôle sans boutons, nouveau message en bas du salon
    await refreshControl(guild, channel, { ...t, status: 'closed' });
    await channel.send({
      content: `<@${t.owner_id}>`,
      embeds: [new EmbedBuilder().setColor(0x34c38f).setDescription(`🔓 Ticket réouvert par ${interaction.member}.${note}`)],
      allowedMentions: { users: [t.owner_id] },
    });
    const control = await channel.send({ ...controlPayload(guild, t), allowedMentions: { parse: [] } });
    setTicket(t.id, { control_message_id: control.id });
    log(guild, cfg, logEmbed(0x34c38f, '🔓 Ticket réouvert', t, [`**Par :** ${interaction.member}`]));
    addLog(t, 'reopen', { actorId: interaction.user.id });
  } finally {
    busy.delete(ticket.id);
  }
}

async function makeTranscript(guild, ticket, channel) {
  const owner = await guild.members.fetch(ticket.owner_id).catch(() => null);
  const claimer = ticket.claimed_by ? await guild.members.fetch(ticket.claimed_by).catch(() => null) : null;
  const helpThread = ticket.help_thread_id ? await channel.threads.fetch(ticket.help_thread_id).catch(() => null) : null;
  const tr = await buildTranscript({
    guild, channel, ticket, helpThread,
    categoryName: ticket.category_name,
    ownerName: owner ? `${owner.displayName} (${owner.user.username})` : ticket.owner_id,
    claimerName: claimer ? `${claimer.displayName} (${claimer.user.username})` : ticket.claimed_by,
  });
  return { ...tr, attachment: () => new AttachmentBuilder(tr.buffer, { name: tr.fileName }) };
}

async function transcript(interaction, ticket, cfg) {
  if (!isStaff(interaction.member, cfg)) return interaction.reply(ephemeral('⛔ Seul le staff peut faire un transcript.'));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const guild = interaction.guild;
  const tr = await makeTranscript(guild, ticket, interaction.channel);
  addLog(ticket, 'transcript', { actorId: interaction.user.id, details: `${tr.count} message(s)`, transcript: saveTranscript(guild.id, tr) });
  await interaction.channel.send({
    embeds: [new EmbedBuilder().setColor(0x4d6bfe).setDescription(`📄 Transcript généré par ${interaction.member} (${tr.count} message(s)).`)],
    files: [tr.attachment()],
    allowedMentions: { parse: [] },
  });
  const target = transcriptChannelOf(cfg);
  const copied = target && target !== interaction.channelId
    && await sendTranscript(guild, cfg, logEmbed(0x4d6bfe, '📄 Transcript', ticket, [`**Par :** ${interaction.member}`]), [tr.attachment()]);
  return interaction.editReply(`✅ Transcript envoyé dans ce salon${copied ? ` et dans <#${target}>` : ''}.`);
}

async function askDelete(interaction, ticket, cfg) {
  if (!isStaff(interaction.member, cfg)) return interaction.reply(ephemeral('⛔ Seul le staff peut supprimer un ticket.'));
  const auto = cfg.transcriptOnDelete && transcriptChannelOf(cfg);
  return interaction.reply({
    content: `🗑️ Supprimer définitivement ce ticket ? Le salon sera effacé.${auto ? ` Un transcript sera envoyé dans <#${auto}> avant.` : ' Pense à faire un transcript avant si besoin.'}`,
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`tk:deleteok:${ticket.id}`).setLabel('Oui, supprimer').setStyle(ButtonStyle.Danger),
    )],
    flags: MessageFlags.Ephemeral,
  });
}

async function doDelete(interaction, ticket, cfg) {
  if (!isStaff(interaction.member, cfg)) return interaction.reply(ephemeral('⛔ Réservé au staff.'));
  if (busy.has(ticket.id)) return interaction.reply(ephemeral('⏳ Une action est déjà en cours sur ce ticket.'));
  busy.add(ticket.id);
  try {
    await interaction.update({ content: '🗑️ Suppression du ticket…', components: [] });
    const guild = interaction.guild;
    const channel = interaction.channel;
    const lines = [`**Supprimé par :** ${interaction.member}`];
    // Le transcript est toujours gardé dans le dashboard ; envoyé sur Discord si l'option est active
    const tr = await makeTranscript(guild, ticket, channel).catch(() => null);
    if (tr && cfg.transcriptOnDelete && transcriptChannelOf(cfg)) {
      await sendTranscript(guild, cfg, logEmbed(0x4d6bfe, '📄 Transcript (avant suppression)', ticket, lines), [tr.attachment()]);
    }
    addLog(ticket, 'delete', { actorId: interaction.user.id, details: tr ? `${tr.count} message(s)` : null, transcript: tr ? saveTranscript(guild.id, tr) : null });
    await log(guild, cfg, logEmbed(0xf06a7a, '🗑️ Ticket supprimé', ticket, lines));
    setTicket(ticket.id, { status: 'deleted', closed_at: ticket.closed_at || Math.floor(Date.now() / 1000) });
    await channel.delete(`Ticket n°${num(ticket.number)} supprimé par ${interaction.user.username}`).catch(async (err) => {
      setTicket(ticket.id, { status: ticket.status });
      await interaction.followUp(ephemeral(`❌ Impossible de supprimer le salon : ${err.message}`)).catch(() => {});
    });
  } finally {
    busy.delete(ticket.id);
  }
}

// ---------- Aiguillage des interactions « tk:… » ----------
async function handleComponent(interaction) {
  if (!interaction.inGuild()) return;
  const [, action, rawId, extra] = interaction.customId.split(':');

  // Panneau : bouton d'une catégorie ou menu déroulant
  if (action === 'open' && interaction.isButton()) return startOpen(interaction, Number(rawId));
  if (action === 'select' && interaction.isStringSelectMenu()) {
    // Remet le menu à zéro pour pouvoir rechoisir la même catégorie plus tard
    const cfg = loadConfig(interaction.guildId);
    const reset = () => interaction.message.edit(buildPanel(cfg, listCategories(interaction.guildId))).catch(() => {});
    await startOpen(interaction, Number(interaction.values[0]));
    if (listCategories(interaction.guildId).length) reset();
    return;
  }
  if (action === 'form' && interaction.isModalSubmit()) {
    const cfg = loadConfig(interaction.guildId);
    const cat = getCategory(Number(rawId));
    const error = openCheck(interaction, cfg, cat);
    if (error) return interaction.reply(ephemeral(error));
    const form = readForm(interaction, cat);
    if (form.error) return interaction.reply(ephemeral(form.error));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return createTicket(interaction, cfg, cat, form.answers, form.uploads);
  }

  // Actions sur un ticket existant
  const ticket = /^\d{1,12}$/.test(rawId || '') ? getTicket(Number(rawId)) : null;
  if (!ticket || ticket.guild_id !== interaction.guildId || ticket.channel_id !== interaction.channelId) {
    return interaction.reply(ephemeral('⌛ Ce ticket n’existe plus.'));
  }
  const cfg = loadConfig(interaction.guildId);
  const isOpen = ticket.status === 'open';
  const notOpen = () => interaction.reply(ephemeral('⌛ Ce ticket n’est plus ouvert.'));

  switch (action) {
    case 'claim': return isOpen ? claim(interaction, ticket, cfg) : notOpen();
    case 'unclaim': return isOpen ? unclaim(interaction, ticket, cfg) : notOpen();
    case 'transfer': return isOpen ? transferMenu(interaction, ticket, cfg) : notOpen();
    case 'transferto': return isOpen ? transferTo(interaction, ticket, cfg) : interaction.update({ content: '⌛ Ce ticket n’est plus ouvert.', components: [] });
    case 'help': return isOpen ? helpModal(interaction, ticket, cfg) : notOpen();
    case 'helpsend': return isOpen ? helpSend(interaction, ticket, cfg) : notOpen();
    case 'close':
      if (ticket.status === 'closing') return interaction.reply(ephemeral('⭐ La fermeture est déjà demandée : on attend la note du membre.'));
      return isOpen ? askClose(interaction, ticket, cfg) : notOpen();
    case 'rate':
    case 'ratesend': {
      const stars = Number(extra);
      if (ticket.status !== 'closing' || ![1, 2, 3, 4, 5].includes(stars)) return interaction.reply(ephemeral('⌛ Cette demande de note a expiré.'));
      return action === 'rate' ? rateModal(interaction, ticket, stars) : rateSend(interaction, ticket, stars, cfg);
    }
    case 'cancelclose':
      if (ticket.status !== 'closing') return interaction.reply(ephemeral('⌛ Ce ticket n’attend plus de fermeture.'));
      return cancelClose(interaction, ticket, cfg);
    case 'forceclose':
      if (ticket.status !== 'closing') return interaction.reply(ephemeral('⌛ Ce ticket n’attend plus de fermeture.'));
      return forceClose(interaction, ticket, cfg);
    case 'reopen': return ticket.status === 'closed' ? reopen(interaction, ticket, cfg) : interaction.reply(ephemeral('⌛ Ce ticket n’est pas fermé.'));
    case 'transcript': return transcript(interaction, ticket, cfg);
    case 'delete': return askDelete(interaction, ticket, cfg);
    case 'deleteok': return doDelete(interaction, ticket, cfg);
    default: return undefined;
  }
}

module.exports = {
  MODULE, DEFAULTS, MAX_CATEGORIES, MAX_QUESTIONS, MAX_ANSWER, MAX_FILES, DEFAULT_TEMPLATE, DEFAULT_WELCOME, BUTTON_STYLES, EMOJI_RE,
  loadConfig, saveConfig, normalizeConfig, missingPermissions,
  listCategories, getCategory, countCategories, createCategory, updateCategory, deleteCategory, normalizeQuestion,
  getTicket, ticketByChannel, recentTickets, stats, forgetChannel,
  LOG_TYPES, searchLogs, getLog, transcriptPath, purgeLogs,
  isStaff, staffRoles, superiorRoles,
  publishPanel, refreshPanel, removePanel, buildPanel,
  closeTicket, handleComponent,
};
