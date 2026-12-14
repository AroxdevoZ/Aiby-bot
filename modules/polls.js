// Sondages : choix unique ou multiple, 2 à 20 réponses, résultats en direct (pourcentages
// sur l'ensemble des votes), fin automatique après une durée et/ou un nombre de participants,
// message de résultats. Apparence, emojis, rôles autorisés et commandes se règlent sur le dashboard.
// Boutons « poll:v:<id>:<n> » (voter), « poll:me:<id> » (mes votes), « poll:end:<id> » (clôturer).
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const { db, getModuleConfig, setModuleConfig } = require('../database');

const MODULE = 'polls';
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 20;
const MAX_OPTION_LENGTH = 80;
const MAX_VOTERS_LIMIT = 10000;
const COLOR_ENDED = 0x5b5f66;
const BAR_SIZE = 12;
const DEFAULT_EMOJIS = ['🇦', '🇧', '🇨', '🇩', '🇪', '🇫', '🇬', '🇭', '🇮', '🇯',
  '🇰', '🇱', '🇲', '🇳', '🇴', '🇵', '🇶', '🇷', '🇸', '🇹'];
const COMMANDS = {
  sondage: 'Créer un sondage dans le salon actuel',
  'sondage-fin': 'Choisir un sondage du salon actuel et le terminer',
};
const LIMITS = { content: 1000, title: 200, description: 1000, footer: 200 };
const MAX_QUESTION_LENGTH = 240;
// Durées proposées (en minutes) dans /sondage et sur le dashboard
const DURATIONS = [
  { name: '10 minutes', value: 10 },
  { name: '30 minutes', value: 30 },
  { name: '1 heure', value: 60 },
  { name: '6 heures', value: 360 },
  { name: '12 heures', value: 720 },
  { name: '1 jour', value: 1440 },
  { name: '3 jours', value: 4320 },
  { name: '7 jours', value: 10080 },
  { name: '14 jours', value: 20160 },
  { name: '30 jours', value: 43200 },
];

const DEFAULTS = {
  enabled: true,
  commands: { sondage: true, 'sondage-fin': true },
  roleMode: 'deny', // 'allow' : seuls ces rôles votent · 'deny' : ces rôles ne votent pas
  roleIds: [],
  message: {
    content: '',
    title: '📊 {question}',
    color: '#8b4fd0',
    showAuthor: true,
    footer: '',
  },
  emojis: DEFAULT_EMOJIS,
  results: {
    enabled: true,
    content: '',
    title: '🏁 Résultats : {question}',
    description: '',
    color: '#e8c15a',
  },
};

// ---------- Base de données ----------

db.exec(`
  CREATE TABLE IF NOT EXISTS polls (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT NOT NULL,
    channel_id  TEXT NOT NULL,
    message_id  TEXT,
    author_id   TEXT NOT NULL,
    bot_id      TEXT NOT NULL,
    question    TEXT NOT NULL,
    options     TEXT NOT NULL,
    multiple    INTEGER NOT NULL DEFAULT 0,
    ends_at     INTEGER,
    ended       INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS poll_votes (
    poll_id      INTEGER NOT NULL,
    user_id      TEXT NOT NULL,
    option_index INTEGER NOT NULL,
    PRIMARY KEY (poll_id, user_id, option_index)
  );
  CREATE INDEX IF NOT EXISTS idx_polls_open ON polls (ended, ends_at);
  CREATE INDEX IF NOT EXISTS idx_polls_guild ON polls (guild_id, created_at);
`);

// Colonnes ajoutées après la première version (les sondages déjà créés sont conservés)
function addColumn(table, column, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}
addColumn('polls', 'max_voters', 'INTEGER');
addColumn('polls', 'closed_at', 'INTEGER');
addColumn('polls', 'closed_by', 'TEXT');
addColumn('poll_votes', 'voted_at', 'INTEGER');
addColumn('polls', 'emojis', 'TEXT'); // emojis propres au sondage (créé depuis le dashboard)

const stmt = {
  insert: db.prepare(`INSERT INTO polls (guild_id, channel_id, author_id, bot_id, question, options, multiple, ends_at, max_voters, emojis)
                      VALUES (@guildId, @channelId, @authorId, @botId, @question, @options, @multiple, @endsAt, @maxVoters, @emojis)`),
  setMessage: db.prepare('UPDATE polls SET message_id = ? WHERE id = ?'),
  get: db.prepare('SELECT * FROM polls WHERE id = ?'),
  remove: db.prepare('DELETE FROM polls WHERE id = ?'),
  removeVotes: db.prepare('DELETE FROM poll_votes WHERE poll_id = ?'),
  end: db.prepare('UPDATE polls SET ended = 1, closed_at = unixepoch(), closed_by = ? WHERE id = ? AND ended = 0'),
  due: db.prepare('SELECT id FROM polls WHERE ended = 0 AND ends_at IS NOT NULL AND ends_at <= ? AND bot_id = ?'),
  openInChannel: db.prepare(`SELECT * FROM polls WHERE guild_id = ? AND channel_id = ? AND ended = 0 AND message_id IS NOT NULL
                             ORDER BY created_at DESC LIMIT 25`),
  userVotes: db.prepare('SELECT option_index FROM poll_votes WHERE poll_id = ? AND user_id = ? ORDER BY option_index'),
  addVote: db.prepare('INSERT OR IGNORE INTO poll_votes (poll_id, user_id, option_index, voted_at) VALUES (?, ?, ?, unixepoch())'),
  delVote: db.prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ? AND option_index = ?'),
  delUserVotes: db.prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?'),
  counts: db.prepare('SELECT option_index, COUNT(*) AS n FROM poll_votes WHERE poll_id = ? GROUP BY option_index'),
  voters: db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM poll_votes WHERE poll_id = ?'),
  allVotes: db.prepare('SELECT user_id, option_index, voted_at FROM poll_votes WHERE poll_id = ? ORDER BY voted_at, user_id'),
  totals: db.prepare('SELECT COUNT(*) AS polls, SUM(ended = 0) AS open FROM polls WHERE guild_id = ?'),
  participations: db.prepare(`SELECT COUNT(*) AS n FROM (SELECT DISTINCT v.poll_id, v.user_id FROM poll_votes v
                              JOIN polls p ON p.id = v.poll_id WHERE p.guild_id = ?)`),
};

// ---------- Réglages (dashboard) ----------

const HEX_RE = /^#[0-9a-f]{6}$/i;
const CUSTOM_EMOJI_RE = /^<(a?):([\w~]{2,32}):(\d{17,20})>$/;
const UNICODE_EMOJI_RE = /^(?:\p{Regional_Indicator}|\p{Extended_Pictographic}|[#*0-9]️?⃣)(?:[\p{Emoji_Modifier}️‍]|\p{Extended_Pictographic}|\p{Regional_Indicator})*$/u;

const text = (v, max, fallback = '') => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : fallback);
const color = (v, fallback) => (typeof v === 'string' && HEX_RE.test(v.trim()) ? v.trim().toLowerCase() : fallback);

// Un emoji valable pour un bouton : emoji Unicode, ou emoji personnalisé de ce serveur
function validEmoji(value, guild) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v || v.length > 64) return false;
  const custom = v.match(CUSTOM_EMOJI_RE);
  if (custom) return !guild || guild.emojis.cache.has(custom[3]);
  return UNICODE_EMOJI_RE.test(v);
}

function normalizeConfig(raw = {}, guild = null) {
  const m = raw.message || {};
  const r = raw.results || {};
  const emojis = DEFAULT_EMOJIS.map((def, i) => (validEmoji(raw.emojis?.[i], guild) ? raw.emojis[i].trim() : def));
  return {
    enabled: raw.enabled !== false,
    commands: Object.fromEntries(Object.keys(COMMANDS).map((k) => [k, raw.commands?.[k] !== false])),
    roleMode: raw.roleMode === 'allow' ? 'allow' : 'deny',
    roleIds: Array.isArray(raw.roleIds) ? raw.roleIds.filter((id) => /^\d{17,20}$/.test(id)).slice(0, 50) : [],
    message: {
      content: text(m.content, LIMITS.content, DEFAULTS.message.content),
      title: text(m.title, LIMITS.title, DEFAULTS.message.title),
      color: color(m.color, DEFAULTS.message.color),
      showAuthor: m.showAuthor !== false,
      footer: text(m.footer, LIMITS.footer, DEFAULTS.message.footer),
    },
    emojis,
    results: {
      enabled: r.enabled !== false,
      content: text(r.content, LIMITS.content, DEFAULTS.results.content),
      title: text(r.title, LIMITS.title, DEFAULTS.results.title),
      description: text(r.description, LIMITS.description, DEFAULTS.results.description),
      color: color(r.color, DEFAULTS.results.color),
    },
  };
}

const loadConfig = (guildId) => normalizeConfig(getModuleConfig(guildId, MODULE, DEFAULTS));
const saveConfig = (guildId, cfg, guild = null) => setModuleConfig(guildId, MODULE, normalizeConfig(cfg, guild));

// Le membre a-t-il le droit de voter d'après les rôles choisis ?
function canVote(member, cfg) {
  if (!cfg.roleIds.length) return true;
  const roles = member?.roles?.cache ? [...member.roles.cache.keys()] : Array.isArray(member?.roles) ? member.roles : [];
  const has = roles.some((id) => cfg.roleIds.includes(id));
  return cfg.roleMode === 'allow' ? has : !has;
}

// ---------- Création ----------

// « Pizza ; Burger | Sushi » → ['Pizza', 'Burger', 'Sushi'] (sans doublons ni vides)
function parseOptions(raw) {
  if (!raw || !raw.trim()) return ['Oui', 'Non'];
  const seen = new Set();
  const out = [];
  for (const part of raw.split(/[;|\n]/)) {
    const t = part.trim();
    const key = t.toLowerCase();
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

function validateOptions(options) {
  if (options.length < MIN_OPTIONS) return `Il faut au moins ${MIN_OPTIONS} réponses différentes (sépare-les par des « ; »).`;
  if (options.length > MAX_OPTIONS) return `${MAX_OPTIONS} réponses maximum (tu en as mis ${options.length}).`;
  const long = options.find((o) => o.length > MAX_OPTION_LENGTH);
  if (long) return `Une réponse est trop longue (${MAX_OPTION_LENGTH} caractères max) : « ${long.slice(0, 40)}… »`;
  return null;
}

function createPoll({ guildId, channelId, authorId, botId, question, options, multiple, durationMinutes, maxVoters, emojis = null }) {
  const info = stmt.insert.run({
    guildId, channelId, authorId, botId, question,
    options: JSON.stringify(options),
    multiple: multiple ? 1 : 0,
    endsAt: durationMinutes ? Date.now() + durationMinutes * 60_000 : null,
    maxVoters: maxVoters || null,
    emojis: Array.isArray(emojis) && emojis.length ? JSON.stringify(emojis.slice(0, options.length)) : null,
  });
  return getPoll(info.lastInsertRowid);
}

const parseJson = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
const parseRow = (row) => (row ? {
  ...row, options: JSON.parse(row.options), emojis: parseJson(row.emojis), multiple: Boolean(row.multiple), ended: Boolean(row.ended),
} : null);
const getPoll = (id) => parseRow(stmt.get.get(id));
const setMessageId = (id, messageId) => stmt.setMessage.run(messageId, id);
const deletePoll = db.transaction((id) => { stmt.removeVotes.run(id); stmt.remove.run(id); });
const openPollsInChannel = (guildId, channelId) => stmt.openInChannel.all(guildId, channelId).map(parseRow);

// ---------- Résultats ----------

function results(poll) {
  const counts = new Array(poll.options.length).fill(0);
  for (const { option_index: i, n } of stmt.counts.all(poll.id)) if (i < counts.length) counts[i] = n;
  const totalVotes = counts.reduce((a, b) => a + b, 0);
  const voters = stmt.voters.get(poll.id).n;
  // Part de chaque réponse sur l'ensemble des votes (le total fait toujours 100 %)
  const percents = counts.map((n) => (totalVotes ? (n / totalVotes) * 100 : 0));
  const max = Math.max(0, ...counts);
  return { counts, percents, totalVotes, voters, max };
}

const bar = (pct) => {
  const full = Math.round((pct / 100) * BAR_SIZE);
  return '█'.repeat(full) + '░'.repeat(BAR_SIZE - full);
};
const fmtPct = (pct) => `${String(Math.round(pct * 10) / 10).replace('.', ',')} %`;
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
// Emoji d'une réponse : celui choisi pour ce sondage, sinon celui des réglages, sinon la lettre
const emojiFor = (poll, cfg, i) => poll.emojis?.[i] || cfg.emojis[i] || DEFAULT_EMOJIS[i];

function fmtDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60_000));
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  return [d && `${d} j`, h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ');
}

// Variables des textes : {question} {author} {server} {participants} {votes} {winner}
function fill(tpl, vars) {
  return String(tpl || '').replace(/\{(question|author|server|participants|votes|winner)\}/g, (_, k) => vars[k] ?? '');
}

function varsOf(poll, guild, r) {
  const winners = r.max > 0 ? poll.options.filter((_, i) => r.counts[i] === r.max) : [];
  return {
    question: poll.question,
    author: `<@${poll.author_id}>`,
    server: guild?.name ?? '',
    participants: String(r.voters),
    votes: String(r.totalVotes),
    winner: winners.length ? winners.join(', ') : 'aucune réponse',
  };
}

const endLine = (poll) => {
  const parts = [];
  if (poll.ends_at) parts.push(`<t:${Math.floor(poll.ends_at / 1000)}:R>`);
  if (poll.max_voters) parts.push(`à ${plural(poll.max_voters, 'participant')}`);
  return parts.length ? `⏳ Se termine ${parts.join(' ou ')}` : '🟢 Sondage ouvert';
};
// La question est toujours visible : si ni le titre ni le texte du modèle ne la contiennent,
// elle s'affiche en gros au début du message.
const questionLine = (poll, tpl) => (`${tpl.title} ${tpl.description || ''}`.includes('{question}') ? '' : `### ${poll.question}`);

const modeText = (poll) => (poll.multiple ? '☑️ Choix multiple' : '🔘 Choix unique');

// ---------- Affichage du sondage ----------

function buildEmbed(poll, author, guild, cfg) {
  const r = results(poll);
  const vars = varsOf(poll, guild, r);
  const lines = poll.options.map((opt, i) => {
    const winner = poll.ended && r.max > 0 && r.counts[i] === r.max;
    return `${emojiFor(poll, cfg, i)} ${winner ? '🏆 ' : ''}**${opt}**\n\`${bar(r.percents[i])}\` **${fmtPct(r.percents[i])}** · ${plural(r.counts[i], 'vote')}`;
  });
  const status = poll.ended ? '🏁 **Sondage terminé**' : endLine(poll);

  const embed = new EmbedBuilder()
    .setColor(poll.ended ? COLOR_ENDED : parseInt(cfg.message.color.slice(1), 16))
    .setDescription([questionLine(poll, cfg.message), lines.join('\n\n'), status].filter(Boolean).join('\n\n').slice(0, 4096));
  const title = fill(cfg.message.title, vars).trim();
  if (title) embed.setTitle(title.slice(0, 256));
  const footer = [modeText(poll), plural(r.voters, 'participant'), plural(r.totalVotes, 'vote'), fill(cfg.message.footer, vars).trim()]
    .filter(Boolean).join(' · ');
  embed.setFooter({ text: footer.slice(0, 2048) });
  if (author && cfg.message.showAuthor) {
    embed.setAuthor({ name: `Sondage de ${author.displayName ?? author.username}`.slice(0, 256), iconURL: author.displayAvatarURL?.() });
  }
  return embed;
}

function buildComponents(poll, cfg) {
  if (poll.ended) return [];
  const rows = [];
  for (let start = 0; start < poll.options.length; start += 5) {
    const row = new ActionRowBuilder();
    poll.options.slice(start, start + 5).forEach((opt, k) => {
      const i = start + k;
      row.addComponents(new ButtonBuilder()
        .setCustomId(`poll:v:${poll.id}:${i}`)
        .setEmoji(emojiFor(poll, cfg, i))
        .setLabel(opt.slice(0, MAX_OPTION_LENGTH))
        .setStyle(ButtonStyle.Primary));
    });
    rows.push(row);
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`poll:me:${poll.id}`).setEmoji('📋').setLabel('Mes votes').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`poll:end:${poll.id}`).setEmoji('🏁').setLabel('Clôturer').setStyle(ButtonStyle.Danger),
  ));
  return rows;
}

const fetchAuthor = (guild, poll) => (guild ? guild.members.fetch(poll.author_id).catch(() => null) : null);

// Message complet du sondage. `withContent` : le texte au-dessus de l'embed (seulement à l'envoi)
async function render(poll, guild, { withContent = false } = {}) {
  const cfg = loadConfig(poll.guild_id);
  const author = await fetchAuthor(guild, poll);
  const payload = { embeds: [buildEmbed(poll, author, guild, cfg)], components: buildComponents(poll, cfg), allowedMentions: { parse: [] } };
  if (withContent) {
    const content = fill(cfg.message.content, varsOf(poll, guild, results(poll))).trim();
    if (content) payload.content = content.slice(0, 2000);
  }
  return payload;
}

// ---------- Message de résultats ----------

function resultsPayload(poll, guild) {
  const cfg = loadConfig(poll.guild_id);
  const r = results(poll);
  const vars = varsOf(poll, guild, r);
  const order = poll.options.map((_, i) => i).sort((a, b) => r.counts[b] - r.counts[a] || a - b);
  const lines = order.map((i) => {
    const winner = r.max > 0 && r.counts[i] === r.max;
    return `${emojiFor(poll, cfg, i)} ${winner ? '🏆 ' : ''}**${fmtPct(r.percents[i])}** (${plural(r.counts[i], 'vote')}) — ${poll.options[i]}`;
  });
  const intro = fill(cfg.results.description, vars).trim();
  const link = poll.message_id ? `https://discord.com/channels/${poll.guild_id}/${poll.channel_id}/${poll.message_id}` : null;
  const openedFor = (poll.closed_at ? poll.closed_at * 1000 : Date.now()) - poll.created_at * 1000;

  const embed = new EmbedBuilder()
    .setColor(parseInt(cfg.results.color.slice(1), 16))
    .setDescription([questionLine(poll, cfg.results), intro, lines.join('\n'), link ? `[Voir le sondage](${link})` : ''].filter(Boolean).join('\n\n').slice(0, 4096))
    .addFields(
      { name: 'Total', value: `${plural(r.totalVotes, 'vote')} · ${plural(r.voters, 'participant')}`, inline: true },
      { name: 'Terminé', value: `Après ${fmtDuration(openedFor)}`, inline: true },
      { name: 'Mode', value: modeText(poll), inline: true },
    );
  const title = fill(cfg.results.title, vars).trim();
  if (title) embed.setTitle(title.slice(0, 256));

  const payload = { embeds: [embed], allowedMentions: { parse: [] } };
  const content = fill(cfg.results.content, vars).trim();
  if (content) payload.content = content.slice(0, 2000);
  if (poll.message_id) payload.reply = { messageReference: poll.message_id, failIfNotExists: false };
  return payload;
}

async function sendResults(poll, channel, guild) {
  if (!channel || !loadConfig(poll.guild_id).results.enabled) return;
  await channel.send(resultsPayload(poll, guild)).catch((err) => console.error('[sondages] résultats :', err.message));
}

// Ferme le sondage : base, message du sondage (si fourni) et message de résultats (si salon fourni)
async function closePoll(pollId, { guild, channel = null, message = null, closedBy = null }) {
  if (!stmt.end.run(closedBy, pollId).changes) return null; // introuvable ou déjà terminé
  const ended = getPoll(pollId);
  if (message) await message.edit(await render(ended, guild)).catch(() => {});
  await sendResults(ended, channel, guild);
  return ended;
}

// ---------- Votes ----------

const vote = db.transaction((poll, userId, index) => {
  const mine = stmt.userVotes.all(poll.id, userId).map((v) => v.option_index);
  if (mine.includes(index)) {
    stmt.delVote.run(poll.id, userId, index); // re-cliquer retire le vote
    return 'removed';
  }
  if (!poll.multiple && mine.length) {
    stmt.delUserVotes.run(poll.id, userId); // choix unique : on remplace l'ancien vote
    stmt.addVote.run(poll.id, userId, index);
    return 'changed';
  }
  stmt.addVote.run(poll.id, userId, index);
  return 'added';
});

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

function canClose(interaction, poll) {
  return interaction.user.id === poll.author_id
    || Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages));
}

// Ferme le sondage depuis un bouton : met à jour le message cliqué puis envoie les résultats
async function closeFromButton(interaction, poll, closedBy, followUp = null) {
  const ended = await closePoll(poll.id, { guild: interaction.guild, closedBy });
  await interaction.update(await render(ended || getPoll(poll.id), interaction.guild));
  if (followUp) await interaction.followUp(ephemeral(followUp)).catch(() => {});
  if (ended) await sendResults(ended, interaction.channel, interaction.guild);
}

async function handleComponent(interaction) {
  const [, action, idRaw, indexRaw] = interaction.customId.split(':');
  const poll = getPoll(Number(idRaw));
  if (!poll) return interaction.reply(ephemeral('❓ Ce sondage n’existe plus.'));

  // Un sondage arrivé à échéance mais pas encore fermé par le minuteur
  if (!poll.ended && poll.ends_at && poll.ends_at <= Date.now()) return closeFromButton(interaction, poll, null);

  if (action === 'me') {
    const cfg = loadConfig(poll.guild_id);
    const mine = stmt.userVotes.all(poll.id, interaction.user.id).map((v) => v.option_index);
    if (!mine.length) return interaction.reply(ephemeral('Tu n’as pas encore voté à ce sondage.'));
    const list = mine.map((i) => `${emojiFor(poll, cfg, i)} ${poll.options[i]}`).join('\n');
    return interaction.reply(ephemeral(`📋 **Tes votes :**\n${list}\n-# Re-clique sur une réponse pour retirer ton vote.`));
  }

  if (action === 'end') {
    if (!canClose(interaction, poll)) {
      return interaction.reply(ephemeral('⛔ Seul l’auteur du sondage ou un modérateur peut le clôturer.'));
    }
    return closeFromButton(interaction, poll, interaction.user.id);
  }

  if (action === 'v') {
    if (poll.ended) return interaction.reply(ephemeral('🏁 Ce sondage est terminé.'));
    const cfg = loadConfig(poll.guild_id);
    if (!canVote(interaction.member, cfg)) return interaction.reply(ephemeral('⛔ Tes rôles ne te permettent pas de voter aux sondages.'));
    const index = Number(indexRaw);
    if (!Number.isInteger(index) || index < 0 || index >= poll.options.length) return interaction.deferUpdate();

    const result = vote(poll, interaction.user.id, index);
    const label = `${emojiFor(poll, cfg, index)} **${poll.options[index]}**`;
    const msg = {
      added: `✅ Vote enregistré pour ${label}.`,
      changed: `🔁 Ton vote va maintenant à ${label}.`,
      removed: `↩️ Vote retiré pour ${label}.`,
    }[result];

    // Nombre de participants atteint : le sondage se ferme
    if (poll.max_voters && result !== 'removed' && results(poll).voters >= poll.max_voters) {
      return closeFromButton(interaction, poll, null, `${msg}\n🏁 Le sondage a atteint ${plural(poll.max_voters, 'participant')} : il est terminé.`);
    }

    await interaction.update(await render(poll, interaction.guild));
    return interaction.followUp(ephemeral(msg)).catch(() => {});
  }

  return interaction.deferUpdate();
}

// Fermeture depuis /sondage-fin
async function endFromCommand(pollId, interaction) {
  const poll = getPoll(pollId);
  if (!poll || poll.guild_id !== interaction.guildId || poll.channel_id !== interaction.channelId) return { error: 'Sondage introuvable dans ce salon.' };
  if (poll.ended) return { error: 'Ce sondage est déjà terminé.' };
  if (!canClose(interaction, poll)) return { error: 'Seul l’auteur du sondage ou un modérateur peut le terminer.' };
  const channel = interaction.channel;
  const message = poll.message_id ? await channel.messages.fetch(poll.message_id).catch(() => null) : null;
  const ended = await closePoll(poll.id, { guild: interaction.guild, channel, message, closedBy: interaction.user.id });
  return ended ? { poll: ended } : { error: 'Ce sondage est déjà terminé.' };
}

// ---------- Fin automatique ----------

async function closeDue(client) {
  for (const { id } of stmt.due.all(Date.now(), client.user.id)) {
    const poll = getPoll(id);
    const guild = client.guilds.cache.get(poll.guild_id);
    if (!guild) { stmt.end.run(null, id); continue; }
    const channel = await client.channels.fetch(poll.channel_id).catch(() => null);
    const message = channel && poll.message_id ? await channel.messages.fetch(poll.message_id).catch(() => null) : null;
    await closePoll(id, { guild, channel, message });
  }
}

function start(client) {
  const tick = () => closeDue(client).catch((err) => console.error('[sondages]', err));
  tick();
  setInterval(tick, 30_000).unref?.();
}

// ---------- Gestion depuis le dashboard ----------

const updateRow = db.prepare(`UPDATE polls SET question = @question, options = @options, emojis = @emojis, multiple = @multiple,
                                ends_at = @endsAt, max_voters = @maxVoters WHERE id = @id AND ended = 0`);
const insertVoteAt = db.prepare('INSERT OR IGNORE INTO poll_votes (poll_id, user_id, option_index, voted_at) VALUES (?, ?, ?, ?)');

// Modifie un sondage en cours. `sources[i]` = ancien numéro de la réponse i (null pour une nouvelle réponse).
// Les votes suivent leur réponse ; ceux des réponses supprimées disparaissent.
// Passage en choix unique : chaque membre garde seulement son premier vote.
const updatePoll = db.transaction((pollId, { question, options, emojis, sources, multiple, endsAt, maxVoters }) => {
  const poll = getPoll(pollId);
  if (!poll || poll.ended) return null;
  const newIndex = new Map();
  sources.forEach((old, i) => { if (Number.isInteger(old)) newIndex.set(old, i); });

  const votes = stmt.allVotes.all(pollId);
  let removed = 0;
  let trimmed = 0;
  const kept = [];
  const firstByUser = new Map();
  for (const v of votes) {
    if (!newIndex.has(v.option_index)) { removed += 1; continue; }
    const vote = { ...v, option_index: newIndex.get(v.option_index) };
    if (!multiple) {
      const prev = firstByUser.get(v.user_id);
      const earlier = !prev || (v.voted_at ?? 0) < (prev.voted_at ?? 0)
        || ((v.voted_at ?? 0) === (prev.voted_at ?? 0) && vote.option_index < prev.option_index);
      if (prev) trimmed += 1;
      if (earlier) firstByUser.set(v.user_id, vote);
      continue;
    }
    kept.push(vote);
  }
  if (!multiple) kept.push(...firstByUser.values());

  stmt.removeVotes.run(pollId);
  for (const v of kept) insertVoteAt.run(pollId, v.user_id, v.option_index, v.voted_at);
  updateRow.run({
    id: pollId,
    question,
    options: JSON.stringify(options),
    emojis: JSON.stringify(emojis.slice(0, options.length)),
    multiple: multiple ? 1 : 0,
    endsAt: endsAt || null,
    maxVoters: maxVoters || null,
  });
  return { poll: getPoll(pollId), removed, trimmed };
});

async function fetchPollMessage(guild, poll) {
  const channel = guild.channels.cache.get(poll.channel_id) || await guild.channels.fetch(poll.channel_id).catch(() => null);
  const message = channel && poll.message_id ? await channel.messages.fetch(poll.message_id).catch(() => null) : null;
  return { channel, message };
}

// Met à jour le message Discord du sondage (et le ferme si le nombre de participants est déjà atteint)
async function refreshMessage(pollId, guild) {
  const poll = getPoll(pollId);
  if (!poll) return { ok: false };
  const { channel, message } = await fetchPollMessage(guild, poll);
  if (!poll.ended && poll.max_voters && results(poll).voters >= poll.max_voters) {
    await closePoll(pollId, { guild, channel, message });
    return { ok: Boolean(message), closed: true };
  }
  if (!message) return { ok: false };
  await message.edit(await render(poll, guild));
  return { ok: true };
}

// Clôture depuis le dashboard (met à jour le message et annonce les résultats)
async function closeFromDashboard(pollId, guild, userId) {
  const poll = getPoll(pollId);
  if (!poll || poll.ended) return null;
  const { channel, message } = await fetchPollMessage(guild, poll);
  return closePoll(pollId, { guild, channel, message, closedBy: userId });
}

// Supprime le sondage : message Discord, votes et historique
async function deleteFromDashboard(pollId, guild) {
  const poll = getPoll(pollId);
  if (!poll) return false;
  const { message } = await fetchPollMessage(guild, poll);
  if (message) await message.delete().catch(() => {});
  deletePoll(pollId);
  return true;
}

const listOpen = (guildId) => db.prepare('SELECT * FROM polls WHERE guild_id = ? AND ended = 0 AND message_id IS NOT NULL ORDER BY created_at DESC, id DESC')
  .all(guildId).map(parseRow);

// ---------- Historique (dashboard) ----------

function listPolls(guildId, { search = '', status = 'all', authorIds = null, limit = 20, offset = 0 } = {}) {
  const where = ['guild_id = ?', 'message_id IS NOT NULL'];
  const params = [guildId];
  if (search) { where.push("question LIKE ? ESCAPE '\\'"); params.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`); }
  if (status === 'open') where.push('ended = 0');
  if (status === 'ended') where.push('ended = 1');
  if (authorIds) {
    if (!authorIds.length) return { rows: [], total: 0 };
    where.push(`author_id IN (${authorIds.map(() => '?').join(',')})`);
    params.push(...authorIds);
  }
  const sql = `FROM polls WHERE ${where.join(' AND ')}`;
  const total = db.prepare(`SELECT COUNT(*) AS n ${sql}`).get(...params).n;
  const rows = db.prepare(`SELECT * ${sql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset).map(parseRow);
  return { rows, total };
}

// Qui a voté quoi : une liste de votants par réponse
function pollDetails(poll) {
  const r = results(poll);
  const byOption = poll.options.map(() => []);
  for (const v of stmt.allVotes.all(poll.id)) {
    if (byOption[v.option_index]) byOption[v.option_index].push({ userId: v.user_id, votedAt: v.voted_at });
  }
  return { ...r, byOption };
}

function totals(guildId) {
  const t = stmt.totals.get(guildId);
  return { polls: t.polls || 0, open: t.open || 0, participations: stmt.participations.get(guildId).n || 0 };
}

module.exports = {
  MODULE,
  MAX_OPTIONS,
  MAX_OPTION_LENGTH,
  MAX_VOTERS_LIMIT,
  MAX_QUESTION_LENGTH,
  DURATIONS,
  COMMANDS,
  DEFAULTS,
  DEFAULT_EMOJIS,
  LIMITS,
  loadConfig,
  saveConfig,
  normalizeConfig,
  validEmoji,
  canVote,
  parseOptions,
  validateOptions,
  createPoll,
  getPoll,
  setMessageId,
  deletePoll,
  openPollsInChannel,
  render,
  handleComponent,
  endFromCommand,
  start,
  listPolls,
  pollDetails,
  totals,
  fmtPct,
  emojiFor,
  results,
  updatePoll,
  refreshMessage,
  closeFromDashboard,
  deleteFromDashboard,
  listOpen,
};
