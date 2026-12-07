// Annonce des épisodes VF du jour, à partir de l'API du site Bureau des Otakus
// (index.php?api=bot&action=today&kind=episode — voir app/docs/API_BOT.md côté site).
//
// Deux types d'annonces, réglables par serveur avec /episodes :
//  - le récap : un message chaque jour à l'heure choisie avec tous les épisodes de la journée ;
//  - les alertes (optionnel) : un message par épisode, au moment où il sort.

const { EmbedBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const { db, getModuleConfig, setModuleConfig } = require('../database');
const customBots = require('./customBots');

const MODULE = 'episodes';
const TZ = 'Europe/Paris';
const API_URL = (process.env.BUREAU_API_URL || 'https://bureau-des-otakus.fr/index.php').trim();
const API_KEY = (process.env.BUREAU_API_KEY || '').trim();
const CACHE_MS = 5 * 60 * 1000;          // la liste du jour est relue au plus toutes les 5 min
const TIMEOUT_MS = 15_000;
const ALERT_WINDOW_S = 2 * 3600;         // après une coupure, on n'alerte pas pour un épisode sorti il y a plus de 2 h
const DEFAULT_COLOR = '#f47521';

const DEFAULTS = {
  enabled: false,
  channelId: null,
  roleId: null,
  recap: true,          // récap quotidien
  recapTime: '09:00',   // heure de Paris
  alerts: false,        // un message à la sortie de chaque épisode
  color: DEFAULT_COLOR,
};

// ---------- Base de données ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS episode_posts (
    guild_id  TEXT NOT NULL,
    kind      TEXT NOT NULL,           -- 'recap' (ref = date) ou 'alert' (ref = id de la sortie)
    ref       TEXT NOT NULL,
    posted_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (guild_id, kind, ref)
  )
`);

const q = {
  configured: db.prepare('SELECT guild_id FROM module_settings WHERE module = ?'),
  isPosted: db.prepare('SELECT 1 FROM episode_posts WHERE guild_id = ? AND kind = ? AND ref = ?'),
  markPosted: db.prepare('INSERT OR IGNORE INTO episode_posts (guild_id, kind, ref) VALUES (?, ?, ?)'),
  prune: db.prepare('DELETE FROM episode_posts WHERE posted_at < unixepoch() - 30 * 24 * 3600'),
};

const getConfig = (guildId) => getModuleConfig(guildId, MODULE, DEFAULTS);
function saveConfig(guildId, changes) {
  const config = { ...getConfig(guildId), ...changes };
  setModuleConfig(guildId, MODULE, config);
  return config;
}

// ---------- Dates à l'heure de Paris ----------
function parisNow(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('fr-FR', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

const longDate = (isoDate) => new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long',
}).format(new Date(`${isoDate}T12:00:00Z`));

const TIME_RE = /^([01]?\d|2[0-3])[:hH]([0-5]\d)$/;
function normalizeTime(value) {
  const m = TIME_RE.exec(String(value || '').trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

// ---------- API du site ----------
let cache = { date: null, at: 0, data: null };
let lastError = null;

async function apiGet(params) {
  if (!API_KEY) throw new Error('BUREAU_API_KEY manquante dans le fichier .env du bot.');
  const url = new URL(API_URL);
  url.searchParams.set('api', 'bot');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));

  let res;
  try {
    res = await fetch(url, {
      headers: { 'X-Api-Key': API_KEY, Accept: 'application/json', 'User-Agent': 'AibyBot/1.0' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(err.name === 'TimeoutError' ? 'Le site ne répond pas.' : `Connexion impossible (${err.message}).`);
  }
  let body = null;
  try { body = await res.json(); } catch { /* réponse non JSON */ }
  if (!res.ok || !body?.ok) {
    throw new Error(body?.error ? `${body.error} (HTTP ${res.status})` : `Le site a répondu ${res.status}.`);
  }
  return body;
}

// Épisodes du jour (heure de Paris), triés par heure de sortie
async function todayEpisodes({ force = false } = {}) {
  const { date } = parisNow();
  if (!force && cache.date === date && Date.now() - cache.at < CACHE_MS) return cache.data;
  try {
    const body = await apiGet({ action: 'calendar', from: date, to: date, kind: 'episode', limit: 250 });
    const releases = (body.days || []).flatMap((d) => d.releases || []);
    cache = { date, at: Date.now(), data: { date, releases, planningUrl: body.planning_url || null } };
    lastError = null;
    return cache.data;
  } catch (err) {
    lastError = { message: err.message, at: Date.now() };
    throw err;
  }
}

// ---------- Mise en forme ----------
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const colorOf = (config) => (/^#[0-9a-f]{6}$/i.test(config.color || '') ? config.color : DEFAULT_COLOR);
const escapeMd = (s) => String(s).replace(/([\\*_`~|[\]])/g, '\\$1');
const isPlaceholder = (title) => !title || /^(non disponible|aucune information|tba|à venir)/i.test(title.trim());

// Le nom de l'anime, et le titre de l'épisode s'il est différent et connu
function names(release) {
  const anime = release.work?.title || release.title;
  const episodeTitle = release.work && !isPlaceholder(release.title) && release.title !== anime ? release.title : null;
  return { anime, episodeTitle };
}

const when = (r) => (r.timestamp ? `<t:${r.timestamp}:t>` : r.time ? r.time.replace(':', 'h') : 'Heure inconnue');

// « S2 · Ép. 34 », ou « Ép. 10 » pour une saison 1
function shortLabel(r) {
  if (r.number == null) return r.label;
  const ep = `Ép. ${r.number}`;
  return r.season && r.season > 1 ? `S${r.season} · ${ep}` : ep;
}

// Une seule ligne par épisode : heure, anime (lien), épisode, plateforme
function recapLine(r) {
  const { anime } = names(r);
  const link = r.work?.url || r.url;
  const title = escapeMd(cut(anime, 45));
  const name = link ? `**[${title}](${link})**` : `**${title}**`;
  const platform = r.platform ? ` · *${escapeMd(r.platform)}*` : '';
  return `\`${r.time || '--:--'}\` ${name}\n-# ${shortLabel(r)}${platform}`;
}

function buildRecap(config, data) {
  const color = colorOf(config);
  const title = `📺 Épisodes VF du ${longDate(data.date)}`;
  const embeds = [];
  let current = [];
  let size = 0;
  for (const line of data.releases.map(recapLine)) {
    if (size + line.length + 2 > 3900 && current.length) {
      embeds.push(current.join('\n'));
      current = [];
      size = 0;
    }
    current.push(line);
    size += line.length + 2;
  }
  if (current.length) embeds.push(current.join('\n'));

  const out = embeds.slice(0, 10).map((description, i) => {
    const e = new EmbedBuilder().setColor(color).setDescription(description);
    if (i === 0) {
      e.setTitle(title);
      if (data.planningUrl) e.setURL(data.planningUrl);
      const thumb = data.releases.find((r) => r.image_url)?.image_url;
      if (thumb) e.setThumbnail(thumb);
    }
    return e;
  });
  const n = data.releases.length;
  out[out.length - 1]
    .setFooter({ text: `${n} épisode${n > 1 ? 's' : ''} · heures de Paris · Bureau des Otakus` });

  const role = config.roleId ? `<@&${config.roleId}> ` : '';
  return {
    content: `${role}Voici les épisodes VF qui sortent aujourd’hui !`.trim(),
    embeds: out,
    allowedMentions: { parse: [], roles: config.roleId ? [config.roleId] : [] },
  };
}

function buildAlert(config, r) {
  const { anime, episodeTitle } = names(r);
  const e = new EmbedBuilder()
    .setColor(colorOf(config))
    .setAuthor({ name: '🔔 Nouvel épisode VF disponible' })
    .setTitle(cut(`${anime} — ${r.label}`, 256));
  const link = r.url || r.work?.url;
  if (link) e.setURL(link);
  const desc = [];
  if (episodeTitle) desc.push(`**${escapeMd(cut(episodeTitle, 200))}**`);
  if (r.details && !/^aucune information/i.test(r.details)) desc.push(cut(r.details, 300));
  if (desc.length) e.setDescription(desc.join('\n'));
  if (r.platform) e.addFields({ name: 'Où regarder', value: cut(r.platform, 1024), inline: true });
  if (r.timestamp) {
    e.addFields({ name: 'Sortie', value: `<t:${r.timestamp}:t>`, inline: true });
    e.setTimestamp(r.timestamp * 1000);
  }
  if (r.image_url) e.setImage(r.image_url);
  e.setFooter({ text: 'Bureau des Otakus' });

  const role = config.roleId ? `<@&${config.roleId}> ` : '';
  return {
    content: `${role}**${cut(anime, 150)}** — ${r.label} est disponible en VF${r.platform ? ` sur ${r.platform}` : ''} !`.trim(),
    embeds: [e],
    allowedMentions: { parse: [], roles: config.roleId ? [config.roleId] : [] },
  };
}

// ---------- Discord ----------
let mainClient = null;
const guildFor = (guildId) => customBots.guildFor(guildId) || mainClient?.guilds.cache.get(guildId) || null;

function channelProblem(guild, channel) {
  if (!channel) return 'Le salon des annonces est introuvable (configure-le avec /episodes config).';
  const perms = channel.permissionsFor(guild.members.me);
  const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
  if (!perms?.has(needed)) {
    return `Le bot n'a pas les permissions nécessaires dans #${channel.name} (voir le salon, envoyer des messages, intégrer des liens).`;
  }
  return null;
}

async function send(guild, config, payload) {
  const channel = config.channelId ? guild.channels.cache.get(config.channelId) : null;
  const problem = channelProblem(guild, channel);
  if (problem) throw new Error(problem);
  const message = await channel.send(payload);
  // Dans un salon d'annonces, on publie aussi vers les serveurs abonnés
  if (channel.type === ChannelType.GuildAnnouncement && message.crosspostable) await message.crosspost().catch(() => {});
  return message;
}

// ---------- Boucle ----------
const sendErrors = new Map(); // guildId -> dernier problème d'envoi
let timer = null;
let running = false;

async function checkGuild(guildId, data, now) {
  const config = getConfig(guildId);
  if (!config.enabled || !config.channelId) return;
  const guild = guildFor(guildId);
  if (!guild) return;

  try {
    // Récap du jour
    if (config.recap && now.time >= (normalizeTime(config.recapTime) || DEFAULTS.recapTime)
        && !q.isPosted.get(guildId, 'recap', data.date)) {
      q.markPosted.run(guildId, 'recap', data.date); // marqué avant l'envoi : jamais de doublon
      if (data.releases.length) await send(guild, config, buildRecap(config, data));
    }

    // Alertes à la sortie
    if (config.alerts) {
      const nowS = Math.floor(Date.now() / 1000);
      for (const r of data.releases) {
        if (!r.timestamp || r.timestamp > nowS || nowS - r.timestamp > ALERT_WINDOW_S) continue;
        if (q.isPosted.get(guildId, 'alert', String(r.id))) continue;
        q.markPosted.run(guildId, 'alert', String(r.id));
        await send(guild, config, buildAlert(config, r));
      }
    }
    sendErrors.delete(guildId);
  } catch (err) {
    sendErrors.set(guildId, { message: err.message, at: Date.now() });
    console.error(`[episodes ${guildId}]`, err.message);
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const guildIds = q.configured.all(MODULE).map((r) => r.guild_id)
      .filter((id) => getConfig(id).enabled);
    if (!guildIds.length) return;

    const now = parisNow();
    let data;
    try {
      data = await todayEpisodes();
    } catch (err) {
      console.error('[episodes] API :', err.message);
      return;
    }
    for (const id of guildIds) await checkGuild(id, data, now);
    q.prune.run();
  } finally {
    running = false;
  }
}

function start(client) {
  mainClient = client;
  if (timer) return;
  if (!API_KEY) console.warn('⚠️ BUREAU_API_KEY absente du .env : annonces des épisodes VF désactivées.');
  timer = setInterval(() => tick().catch((err) => console.error('[episodes]', err)), 60_000);
  setTimeout(() => tick().catch((err) => console.error('[episodes]', err)), 20_000);
  console.log('📺 Annonces des épisodes VF démarrées');
}

// Envoie le récap du jour tout de suite (commande de test) — ne compte pas comme le récap quotidien
async function sendRecapNow(guild) {
  const config = getConfig(guild.id);
  const data = await todayEpisodes({ force: true });
  if (!data.releases.length) return { count: 0 };
  await send(guild, { ...config, roleId: null }, buildRecap({ ...config, roleId: null }, data));
  return { count: data.releases.length };
}

function status(guildId) {
  const { date } = parisNow();
  return {
    config: getConfig(guildId),
    recapSentToday: !!q.isPosted.get(guildId, 'recap', date),
    apiError: lastError,
    sendError: sendErrors.get(guildId) || null,
    hasKey: !!API_KEY,
  };
}

module.exports = {
  DEFAULTS, start, getConfig, saveConfig, status, todayEpisodes, sendRecapNow,
  normalizeTime, channelProblem, guildFor,
  // exposés pour les tests
  longDate, parisNow,
  buildRecap, buildAlert, apiGet,
};
