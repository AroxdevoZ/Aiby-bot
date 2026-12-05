// Recherche d'animes / mangas sur le site Bureau des Otakus (commande /recherche).
// - autocomplétion des titres pendant la frappe ;
// - fiche détaillée d'une œuvre (résumé, notes, plateforme, prochaines sorties…) ;
// - menu de choix quand plusieurs œuvres correspondent (customId « search:pick:<userId> »).

const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags,
} = require('discord.js');
const api = require('../utils/bureauApi');

const SITE_NAME = 'Bureau des Otakus';
const TYPE_STYLE = {
  Anime: { color: 0xf47521, icon: '📺', label: 'Anime' },
  Manga: { color: 0x3b82f6, icon: '📚', label: 'Manga' },
  'Anime/Manga': { color: 0x9b59b6, icon: '📺📚', label: 'Anime & Manga' },
};
const styleOf = (type) => TYPE_STYLE[type] || { color: 0x95a5a6, icon: '🎌', label: type || 'Œuvre' };

// ---------- Petits outils ----------
const cut = (s, n) => {
  const str = String(s ?? '');
  return str.length > n ? `${str.slice(0, n - 1).trimEnd()}…` : str;
};
const escapeMd = (s) => String(s ?? '').replace(/([\\*_`~|[\]>])/g, '\\$1');
const normalize = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const year = (date) => (/^\d{4}/.test(date || '') ? date.slice(0, 4) : null);

function frDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return date || null;
  return new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
    .format(new Date(`${date}T12:00:00Z`));
}

const score = (n) => (n == null ? null : `${Number(n).toFixed(1).replace('.', ',')}/10`);

function contentLine(counts = {}) {
  const parts = [];
  if (counts.seasons > 1) parts.push(`${counts.seasons} saisons`);
  if (counts.episodes) parts.push(`${counts.episodes} épisode${counts.episodes > 1 ? 's' : ''}`);
  if (counts.tomes) parts.push(`${counts.tomes} tome${counts.tomes > 1 ? 's' : ''}`);
  if (!parts.length && counts.total_units > 0) parts.push(`${counts.total_units} ${counts.unit_label || ''}`.trim());
  return parts.join(' · ') || null;
}

function releaseLine(r) {
  const when = r.timestamp ? `<t:${r.timestamp}:d> (<t:${r.timestamp}:R>)` : frDate(r.date);
  const extra = r.platform ? ` · *${escapeMd(r.platform)}*` : '';
  return `• **${r.label}** — ${when}${extra}`;
}

// ---------- Mise en forme ----------
function buildWorkEmbed(w) {
  const st = styleOf(w.type);
  const e = new EmbedBuilder()
    .setColor(st.color)
    .setAuthor({ name: `${st.icon} ${st.label}` })
    .setTitle(cut(w.title, 256))
    .setDescription(cut(w.synopsis || '*Pas encore de résumé sur le site.*', 4000))
    .setFooter({ text: SITE_NAME });
  if (w.url) e.setURL(w.url);
  if (w.image_url) e.setThumbnail(w.image_url);

  const fields = [];
  if (w.tag) fields.push({ name: 'Genres', value: cut(w.tag, 1024), inline: false });
  if (w.score?.bureau != null) fields.push({ name: 'Note du Bureau', value: `⭐ ${score(w.score.bureau)}`, inline: true });
  if (w.score?.community != null) {
    const v = w.score.community_votes;
    fields.push({ name: 'Note des membres', value: `⭐ ${score(w.score.community)} (${v} vote${v > 1 ? 's' : ''})`, inline: true });
  }
  if (w.platform) fields.push({ name: w.type === 'Manga' ? 'Éditeur / lecture' : 'Où regarder', value: cut(w.platform, 1024), inline: true });
  if (w.author) fields.push({ name: 'Auteur', value: cut(w.author, 1024), inline: true });
  if (w.release_date) fields.push({ name: 'Sortie', value: frDate(w.release_date), inline: true });
  const content = contentLine(w.counts);
  if (content) fields.push({ name: 'Sur le site', value: content, inline: true });

  if (w.upcoming_releases?.length) {
    fields.push({ name: '📅 Prochaines sorties', value: cut(w.upcoming_releases.map(releaseLine).join('\n'), 1024) });
  }
  if (w.latest_news) fields.push({ name: '📰 Dernière actu', value: cut(w.latest_news, 1024) });

  e.addFields(fields.slice(0, 25));
  return e;
}

function linkRow(w) {
  if (!w.url) return null;
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Voir la fiche sur le site').setURL(w.url),
  );
}

function optionFor(w, selectedId = null) {
  const st = styleOf(w.type);
  const desc = [st.label, year(w.release_date), w.tag].filter(Boolean).join(' · ');
  return {
    label: cut(w.title, 100),
    value: String(w.id),
    description: desc ? cut(desc, 100) : undefined,
    emoji: st.icon.length <= 2 ? st.icon : undefined,
    default: selectedId != null && String(w.id) === String(selectedId),
  };
}

function pickRow(userId, options) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`search:pick:${userId}`)
      .setPlaceholder('Choisis une œuvre pour voir sa fiche')
      .addOptions(options.slice(0, 25)),
  );
}

function buildResultsList(query, results) {
  const lines = results.map((w, i) => {
    const st = styleOf(w.type);
    const y = year(w.release_date);
    const name = w.url ? `[${escapeMd(cut(w.title, 80))}](${w.url})` : `**${escapeMd(cut(w.title, 80))}**`;
    return `**${i + 1}.** ${st.icon} ${name}${y ? ` (${y})` : ''}`;
  });
  return new EmbedBuilder()
    .setColor(0xf47521)
    .setTitle(cut(`🔎 Résultats pour « ${query} »`, 256))
    .setDescription(lines.join('\n'))
    .setFooter({ text: `${results.length} œuvre${results.length > 1 ? 's' : ''} trouvée${results.length > 1 ? 's' : ''} · ${SITE_NAME}` });
}

// ---------- Autocomplétion ----------
const acCache = new Map(); // `${type}|${q}` -> { at, results }
const AC_TTL = 60_000;

async function autocompleteChoices(rawQuery, type = 'all') {
  const query = String(rawQuery || '').trim();
  if (query.length < 2 || !api.hasKey()) return [];
  const key = `${type}|${normalize(query)}`;
  const hit = acCache.get(key);
  let results;
  if (hit && Date.now() - hit.at < AC_TTL) {
    results = hit.results;
  } else {
    // Discord laisse 3 secondes pour répondre : on n'attend pas plus de 2,5 s le site
    results = await api.search(query.slice(0, 100), { type, limit: 25, timeout: 2500 });
    acCache.set(key, { at: Date.now(), results });
    if (acCache.size > 300) acCache.delete(acCache.keys().next().value);
  }
  return results.slice(0, 25).map((w) => {
    const meta = [styleOf(w.type).label, year(w.release_date)].filter(Boolean).join(', ');
    return { name: cut(`${w.title}${meta ? ` (${meta})` : ''}`, 100), value: `id:${w.id}` };
  });
}

// ---------- Recherche ----------
// Renvoie le message à envoyer (fiche, liste avec menu, ou message d'erreur)
async function searchPayload(rawQuery, { type = 'all', userId }) {
  const query = String(rawQuery || '').trim();
  if (!api.hasKey()) return { content: '⚠️ La recherche n’est pas configurée : `BUREAU_API_KEY` manque dans le `.env` du bot.' };

  // Choix venu de l'autocomplétion : on va directement à la fiche
  const picked = /^id:(\d+)$/.exec(query);
  if (picked) {
    const w = await api.work({ id: picked[1] });
    if (!w) return { content: '❌ Cette œuvre n’existe plus sur le site.' };
    return workPayload(w);
  }

  if (query.length < 2) return { content: '❌ Tape au moins 2 caractères.' };
  const results = await api.search(query.slice(0, 100), { type, limit: 25 });
  if (!results.length) {
    const what = type === 'anime' ? 'aucun anime' : type === 'manga' ? 'aucun manga' : 'aucune œuvre';
    return { content: `🔎 Je n’ai trouvé ${what} pour « ${escapeMd(cut(query, 100))} » sur le Bureau des Otakus.` };
  }

  // Un seul résultat, ou un titre exact : fiche directe
  const exact = results.find((w) => normalize(w.title) === normalize(query));
  if (results.length === 1 || exact) {
    const w = await api.work({ id: (exact || results[0]).id });
    if (w) return workPayload(w);
  }

  const shown = results.slice(0, 10);
  return {
    embeds: [buildResultsList(query, shown)],
    components: [pickRow(userId, results.map((w) => optionFor(w)))],
  };
}

function workPayload(w, extraRows = []) {
  const rows = [...extraRows];
  const link = linkRow(w);
  if (link) rows.push(link);
  return { content: '', embeds: [buildWorkEmbed(w)], components: rows };
}

// ---------- Menu « search:pick:<userId> » ----------
async function handleComponent(interaction) {
  const [, action, ownerId] = interaction.customId.split(':');
  if (action !== 'pick' || !interaction.isStringSelectMenu()) return;

  if (ownerId && interaction.user.id !== ownerId) {
    return interaction.reply({
      content: 'Ce menu appartient à la personne qui a lancé la recherche. Lance ta propre recherche avec `/recherche` !',
      flags: MessageFlags.Ephemeral,
    });
  }

  const id = interaction.values[0];
  await interaction.deferUpdate();
  const w = await api.work({ id });
  if (!w) {
    return interaction.followUp({ content: '❌ Cette œuvre n’existe plus sur le site.', flags: MessageFlags.Ephemeral });
  }

  // On garde le menu sous la fiche pour pouvoir passer d'une œuvre à l'autre
  const previous = interaction.component.options.map((o) => ({
    label: o.label, value: o.value, description: o.description || undefined, emoji: o.emoji || undefined,
    default: o.value === String(id),
  }));
  return interaction.editReply(workPayload(w, [pickRow(ownerId, previous)]));
}

module.exports = {
  autocompleteChoices, searchPayload, handleComponent,
  // exposés pour les tests
  buildWorkEmbed, buildResultsList, normalize,
};
