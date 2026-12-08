// Notation du staff : les membres donnent une note de 1 à 5 étoiles à un membre du staff,
// avec la commande /staff noter (dans les salons choisis sur le dashboard) ou
// automatiquement à la fermeture d'un ticket (voir requestTicketRating plus bas).
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
  ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { db, getModuleConfig, setModuleConfig } = require('../database');

const MODULE = 'staffrating';
const COLOR = 0xe8c15a;
const MAX_COMMENT = 500;
const MAX_COOLDOWN_HOURS = 24 * 30;
const REQUEST_TTL_S = 7 * 24 * 3600; // une demande de note après un ticket reste valable 7 jours

const DEFAULTS = {
  enabled: false,
  staffRoleIds: [],    // rôles qui font de quelqu'un un membre du staff
  channelIds: [],      // salons / catégories où /staff noter est autorisée (vide = partout)
  cooldownHours: 24,   // délai entre deux notes d'un même membre au même staff (0 = aucun)
  comments: true,      // commentaire facultatif avec la note
  minVotes: 1,         // nombre de notes minimum pour apparaître dans le classement
  ticket: { enabled: true }, // demande de note automatique à la fermeture d'un ticket
};

// ---------- Base de données ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS staff_ratings (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    staff_id   TEXT NOT NULL,
    rater_id   TEXT NOT NULL,
    stars      INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment    TEXT,
    source     TEXT NOT NULL DEFAULT 'command',
    ticket_id  TEXT,
    channel_id TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS staff_ratings_staff ON staff_ratings (guild_id, staff_id, created_at);
  CREATE INDEX IF NOT EXISTS staff_ratings_pair ON staff_ratings (guild_id, rater_id, staff_id, created_at);
  CREATE TABLE IF NOT EXISTS staff_rating_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id   TEXT NOT NULL,
    staff_id   TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    ticket_id  TEXT,
    rating_id  INTEGER,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
`);

const q = {
  insert: db.prepare(`
    INSERT INTO staff_ratings (guild_id, staff_id, rater_id, stars, comment, source, ticket_id, channel_id)
    VALUES (@guild_id, @staff_id, @rater_id, @stars, @comment, @source, @ticket_id, @channel_id)
  `),
  get: db.prepare('SELECT * FROM staff_ratings WHERE id = ?'),
  setStars: db.prepare('UPDATE staff_ratings SET stars = ?, created_at = unixepoch() WHERE id = ?'),
  setComment: db.prepare('UPDATE staff_ratings SET comment = ? WHERE id = ?'),
  remove: db.prepare('DELETE FROM staff_ratings WHERE id = ? AND guild_id = ?'),
  lastPair: db.prepare(`
    SELECT created_at FROM staff_ratings
    WHERE guild_id = ? AND rater_id = ? AND staff_id = ? AND source = 'command'
    ORDER BY created_at DESC LIMIT 1
  `),
  summary: db.prepare(`
    SELECT COUNT(*) AS count, AVG(stars) AS avg,
      SUM(stars = 1) AS s1, SUM(stars = 2) AS s2, SUM(stars = 3) AS s3, SUM(stars = 4) AS s4, SUM(stars = 5) AS s5,
      COUNT(DISTINCT rater_id) AS raters, MAX(created_at) AS last_at
    FROM staff_ratings WHERE guild_id = ? AND staff_id = ?
  `),
  board: db.prepare(`
    SELECT staff_id, COUNT(*) AS count, AVG(stars) AS avg, MAX(created_at) AS last_at
    FROM staff_ratings WHERE guild_id = ?
    GROUP BY staff_id HAVING COUNT(*) >= ?
    ORDER BY avg DESC, count DESC, last_at DESC
  `),
  list: db.prepare(`
    SELECT * FROM staff_ratings WHERE guild_id = ? AND staff_id = ?
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
  `),
  recent: db.prepare('SELECT * FROM staff_ratings WHERE guild_id = ? ORDER BY created_at DESC, id DESC LIMIT ?'),
  totals: db.prepare('SELECT COUNT(*) AS count, AVG(stars) AS avg, COUNT(DISTINCT staff_id) AS staff FROM staff_ratings WHERE guild_id = ?'),
  insertRequest: db.prepare('INSERT INTO staff_rating_requests (guild_id, staff_id, user_id, ticket_id) VALUES (?, ?, ?, ?)'),
  request: db.prepare('SELECT * FROM staff_rating_requests WHERE id = ?'),
  linkRequest: db.prepare('UPDATE staff_rating_requests SET rating_id = ? WHERE id = ?'),
  purgeRequests: db.prepare('DELETE FROM staff_rating_requests WHERE created_at < unixepoch() - ?'),
};

// ---------- Réglages ----------
const ids = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && /^\d{17,20}$/.test(x)) : []);
const clampInt = (v, min, max, def) => {
  const n = Number(v);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : def;
};

function normalizeConfig(raw = {}) {
  return {
    enabled: Boolean(raw.enabled),
    staffRoleIds: ids(raw.staffRoleIds),
    channelIds: ids(raw.channelIds),
    cooldownHours: clampInt(raw.cooldownHours, 0, MAX_COOLDOWN_HOURS, DEFAULTS.cooldownHours),
    comments: raw.comments !== false,
    minVotes: clampInt(raw.minVotes, 1, 100, DEFAULTS.minVotes),
    ticket: { enabled: raw.ticket?.enabled !== false },
  };
}

const loadConfig = (guildId) => normalizeConfig(getModuleConfig(guildId, MODULE, DEFAULTS));
const saveConfig = (guildId, cfg) => setModuleConfig(guildId, MODULE, normalizeConfig(cfg));

// ---------- Règles ----------
function isStaff(member, cfg) {
  if (!member || member.user?.bot) return false;
  return cfg.staffRoleIds.some((id) => member.roles.cache.has(id));
}

// Le salon, sa catégorie, ou (pour un fil / un post de forum) le salon parent et sa catégorie
function canRateHere(channel, cfg) {
  if (!cfg.channelIds.length) return true;
  const chain = [];
  let c = channel;
  for (let i = 0; c && i < 3; i++, c = c.parent) chain.push(c.id);
  return chain.some((id) => cfg.channelIds.includes(id));
}

// Secondes restantes avant de pouvoir renoter ce staff (0 = c'est possible)
function cooldownLeft(guildId, raterId, staffId, cfg) {
  if (!cfg.cooldownHours) return 0;
  const last = q.lastPair.get(guildId, raterId, staffId);
  if (!last) return 0;
  const left = last.created_at + cfg.cooldownHours * 3600 - Math.floor(Date.now() / 1000);
  return Math.max(0, left);
}

const cleanComment = (text) => {
  const t = typeof text === 'string' ? text.trim().slice(0, MAX_COMMENT) : '';
  return t || null;
};

function addRating({ guildId, staffId, raterId, stars, comment = null, source = 'command', ticketId = null, channelId = null }) {
  const info = q.insert.run({
    guild_id: guildId, staff_id: staffId, rater_id: raterId, stars,
    comment: cleanComment(comment), source, ticket_id: ticketId ? String(ticketId).slice(0, 100) : null, channel_id: channelId,
  });
  return Number(info.lastInsertRowid);
}

// ---------- Lecture ----------
function summary(guildId, staffId) {
  const r = q.summary.get(guildId, staffId);
  return {
    count: r.count,
    avg: r.count ? r.avg : 0,
    raters: r.raters,
    lastAt: r.last_at,
    dist: [r.s1 || 0, r.s2 || 0, r.s3 || 0, r.s4 || 0, r.s5 || 0],
  };
}

function leaderboard(guildId, minVotes = 1) {
  return q.board.all(guildId, minVotes).map((r, i) => ({ ...r, rank: i + 1 }));
}

const listRatings = (guildId, staffId, limit = 25, offset = 0) => q.list.all(guildId, staffId, limit, offset);
const recentRatings = (guildId, limit = 10) => q.recent.all(guildId, limit);
const totals = (guildId) => q.totals.get(guildId);
const getRating = (id) => q.get.get(id);
const deleteRating = (guildId, id) => q.remove.run(id, guildId).changes > 0;

// ---------- Affichage ----------
const starText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
const avgText = (avg) => avg.toFixed(2).replace('.', ',');

function starsFromAvg(avg) {
  const full = Math.round(avg);
  return starText(Math.min(5, Math.max(0, full)));
}

function summaryEmbed(member, s) {
  const total = s.count || 1;
  const bars = [5, 4, 3, 2, 1].map((n) => {
    const c = s.dist[n - 1];
    const width = Math.round((c / total) * 12);
    return `\`${n}★\` ${'▰'.repeat(width)}${'▱'.repeat(12 - width)} ${c}`;
  });
  return new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: `Notes de ${member.displayName}`, iconURL: member.displayAvatarURL({ size: 64 }) })
    .setDescription(
      s.count
        ? `## ${starsFromAvg(s.avg)}  ${avgText(s.avg)} / 5\nSur **${s.count}** note(s) de **${s.raters}** membre(s).\n\n${bars.join('\n')}`
        : `${member} n'a encore reçu aucune note.`
    );
}

// ---------- Ticket fermé : demande de note ----------
const starButtons = (requestId) => new ActionRowBuilder().addComponents(
  [1, 2, 3, 4, 5].map((n) => new ButtonBuilder()
    .setCustomId(`srate:r:${requestId}:${n}`)
    .setLabel(`${n} ★`)
    .setStyle(n >= 4 ? ButtonStyle.Success : n === 3 ? ButtonStyle.Primary : ButtonStyle.Secondary))
);

/**
 * À appeler par le futur système de tickets, au moment de la fermeture :
 *
 *   const staffRating = require('../modules/staffRating');
 *   await staffRating.requestTicketRating(interaction.client, {
 *     guildId: guild.id,
 *     staffId: ticket.claimedBy,      // le staff qui a pris en charge le ticket
 *     userId: ticket.ownerId,         // le membre qui a ouvert le ticket
 *     ticketId: ticket.id,            // facultatif, affiché dans le dashboard
 *     fallbackChannel: ticketChannel, // facultatif : utilisé si les MP du membre sont fermés
 *   });
 *
 * Envoie au membre (en MP) un message avec 5 boutons d'étoiles.
 * Renvoie { sent: true, where: 'dm' | 'channel' } ou { sent: false, reason }.
 */
async function requestTicketRating(client, { guildId, staffId, userId, ticketId = null, fallbackChannel = null }) {
  const cfg = loadConfig(guildId);
  if (!cfg.enabled) return { sent: false, reason: 'module désactivé' };
  if (!cfg.ticket.enabled) return { sent: false, reason: 'notation après ticket désactivée' };
  if (!staffId || !userId || staffId === userId) return { sent: false, reason: 'staff ou membre invalide' };

  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { sent: false, reason: 'serveur introuvable' };
  const staff = await guild.members.fetch(staffId).catch(() => null);
  if (!staff) return { sent: false, reason: 'staff introuvable' };

  q.purgeRequests.run(REQUEST_TTL_S);
  const requestId = Number(q.insertRequest.run(guildId, staffId, userId, ticketId ? String(ticketId).slice(0, 100) : null).lastInsertRowid);

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle('⭐ Comment s’est passé ton ticket ?')
    .setDescription(
      `Ton ticket sur **${guild.name}** a été fermé. Il a été pris en charge par **${staff.displayName}**.\n` +
      'Donne-lui une note de 1 à 5 étoiles : ça aide l’équipe à s’améliorer.'
    )
    .setThumbnail(staff.displayAvatarURL({ size: 128 }))
    .setFooter({ text: 'Tu pourras ajouter un commentaire après avoir choisi ta note.' });
  const payload = { embeds: [embed], components: [starButtons(requestId)] };

  const user = await client.users.fetch(userId).catch(() => null);
  if (user) {
    const ok = await user.send(payload).then(() => true).catch(() => false);
    if (ok) return { sent: true, where: 'dm', requestId };
  }
  if (fallbackChannel?.isTextBased?.()) {
    const ok = await fallbackChannel.send({ content: `<@${userId}>`, ...payload, allowedMentions: { users: [userId] } })
      .then(() => true).catch(() => false);
    if (ok) return { sent: true, where: 'channel', requestId };
  }
  return { sent: false, reason: 'MP fermés et aucun salon de secours' };
}

// ---------- Boutons et fenêtres « srate:… » ----------
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

function commentModal(ratingId) {
  return new ModalBuilder()
    .setCustomId(`srate:m:${ratingId}`)
    .setTitle('Ton commentaire')
    .addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('comment')
        .setLabel('Qu’est-ce qui t’a plu ou déplu ?')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(MAX_COMMENT)
        .setRequired(true)
    ));
}

async function handleComponent(interaction) {
  const [, kind, rawId, rawStars] = interaction.customId.split(':');
  const id = Number(rawId);
  if (!Number.isInteger(id) || id < 1) return;

  // Étoile cliquée sous une demande de note (ticket fermé)
  if (kind === 'r' && interaction.isButton()) {
    const req = q.request.get(id);
    const stars = Number(rawStars);
    if (!req || ![1, 2, 3, 4, 5].includes(stars)) return interaction.reply(ephemeral('⌛ Cette demande de note a expiré.'));
    if (req.user_id !== interaction.user.id) return interaction.reply(ephemeral('⛔ Cette demande de note ne t’est pas destinée.'));
    const cfg = loadConfig(req.guild_id);
    if (!cfg.enabled) return interaction.reply(ephemeral('⛔ La notation du staff est désactivée sur ce serveur.'));

    // Changer d'avis reste possible : on met à jour la note déjà donnée
    let ratingId = req.rating_id && q.get.get(req.rating_id) ? req.rating_id : null;
    if (ratingId) q.setStars.run(stars, ratingId);
    else {
      ratingId = addRating({
        guildId: req.guild_id, staffId: req.staff_id, raterId: req.user_id, stars,
        source: 'ticket', ticketId: req.ticket_id, channelId: interaction.inGuild() ? interaction.channelId : null,
      });
      q.linkRequest.run(ratingId, req.id);
    }

    const row = new ActionRowBuilder().addComponents(
      ...starButtons(req.id).components.map((b, i) => (i + 1 === stars ? b.setStyle(ButtonStyle.Success) : b.setStyle(ButtonStyle.Secondary))),
    );
    const rows = [row];
    if (cfg.comments) {
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`srate:c:${ratingId}`).setLabel('Ajouter un commentaire').setEmoji('💬').setStyle(ButtonStyle.Primary)
      ));
    }
    const embed = EmbedBuilder.from(interaction.message.embeds[0] ?? {})
      .setFooter({ text: `Merci ! Ta note : ${starText(stars)} — tu peux encore la changer.` });
    return interaction.update({ embeds: [embed], components: rows });
  }

  // Bouton « Ajouter un commentaire »
  if (kind === 'c' && interaction.isButton()) {
    const rating = q.get.get(id);
    if (!rating || rating.rater_id !== interaction.user.id) return interaction.reply(ephemeral('⌛ Cette note n’existe plus.'));
    return interaction.showModal(commentModal(id));
  }

  // Fenêtre du commentaire envoyée
  if (kind === 'm' && interaction.isModalSubmit()) {
    const rating = q.get.get(id);
    if (!rating || rating.rater_id !== interaction.user.id) return interaction.reply(ephemeral('⌛ Cette note n’existe plus.'));
    q.setComment.run(cleanComment(interaction.fields.getTextInputValue('comment')), id);
    return interaction.reply(ephemeral('💬 Merci, ton commentaire a bien été enregistré.'));
  }
}

module.exports = {
  MODULE, DEFAULTS, MAX_COMMENT, MAX_COOLDOWN_HOURS,
  loadConfig, saveConfig, normalizeConfig,
  isStaff, canRateHere, cooldownLeft, addRating,
  summary, leaderboard, listRatings, recentRatings, totals, getRating, deleteRating,
  starText, avgText, starsFromAvg, summaryEmbed,
  requestTicketRating, handleComponent,
};
