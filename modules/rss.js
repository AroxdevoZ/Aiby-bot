const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');
const { XMLParser } = require('fast-xml-parser');
const { EmbedBuilder, PermissionFlagsBits, ChannelType } = require('discord.js');
const { db } = require('../database');
const customBots = require('./customBots');

const MAX_FEEDS = 25;                       // flux par serveur
const CHECK_EVERY_S = 10 * 60;              // un flux est relu toutes les 10 min
const ERROR_BACKOFF_S = 60 * 60;            // toutes les heures s'il est en erreur depuis longtemps
const MAX_POSTS_PER_CHECK = 5;              // évite d'inonder le salon après une coupure
const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const DEFAULT_COLOR = '#4fc3f7';
const DEFAULT_MESSAGE = '{role} {feed} - {title}';

// ---------- Base de données ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS rss_feeds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id    TEXT NOT NULL,
    url         TEXT NOT NULL,
    channel_id  TEXT NOT NULL,
    role_id     TEXT,
    message     TEXT NOT NULL DEFAULT '${DEFAULT_MESSAGE}',
    color       TEXT NOT NULL DEFAULT '${DEFAULT_COLOR}',
    title       TEXT,
    site_url    TEXT,
    image_url   TEXT,
    enabled     INTEGER NOT NULL DEFAULT 1,
    last_check  INTEGER,
    last_post   INTEGER,
    last_error  TEXT,
    error_count INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS rss_feeds_guild ON rss_feeds (guild_id);
  CREATE TABLE IF NOT EXISTS rss_seen (
    feed_id  INTEGER NOT NULL,
    item_key TEXT NOT NULL,
    seen_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (feed_id, item_key)
  );
`);

const q = {
  list: db.prepare('SELECT * FROM rss_feeds WHERE guild_id = ? ORDER BY id'),
  count: db.prepare('SELECT COUNT(*) AS n FROM rss_feeds WHERE guild_id = ?'),
  get: db.prepare('SELECT * FROM rss_feeds WHERE id = ?'),
  enabled: db.prepare('SELECT * FROM rss_feeds WHERE enabled = 1'),
  insert: db.prepare(`
    INSERT INTO rss_feeds (guild_id, url, channel_id, role_id, message, color, title, site_url, image_url, last_check)
    VALUES (@guild_id, @url, @channel_id, @role_id, @message, @color, @title, @site_url, @image_url, unixepoch())
  `),
  del: db.prepare('DELETE FROM rss_feeds WHERE id = ?'),
  delSeen: db.prepare('DELETE FROM rss_seen WHERE feed_id = ?'),
  isSeen: db.prepare('SELECT 1 FROM rss_seen WHERE feed_id = ? AND item_key = ?'),
  markSeen: db.prepare(`
    INSERT INTO rss_seen (feed_id, item_key) VALUES (?, ?)
    ON CONFLICT(feed_id, item_key) DO UPDATE SET seen_at = unixepoch()
  `),
  pruneSeen: db.prepare('DELETE FROM rss_seen WHERE feed_id = ? AND seen_at < unixepoch() - 60 * 24 * 3600'),
  ok: db.prepare(`
    UPDATE rss_feeds SET last_check = unixepoch(), last_error = NULL, error_count = 0,
      title = @title, site_url = @site_url, image_url = @image_url WHERE id = @id
  `),
  fail: db.prepare(`
    UPDATE rss_feeds SET last_check = unixepoch(), last_error = ?, error_count = error_count + 1 WHERE id = ?
  `),
  postError: db.prepare('UPDATE rss_feeds SET last_error = ? WHERE id = ?'),
  posted: db.prepare('UPDATE rss_feeds SET last_post = unixepoch() WHERE id = ?'),
};

const UPDATABLE = ['url', 'channel_id', 'role_id', 'message', 'color', 'enabled', 'title', 'site_url', 'image_url'];
function updateFeed(id, fields) {
  const keys = Object.keys(fields).filter((k) => UPDATABLE.includes(k));
  if (!keys.length) return;
  db.prepare(`UPDATE rss_feeds SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`)
    .run({ ...Object.fromEntries(keys.map((k) => [k, fields[k]])), id });
}

const listFeeds = (guildId) => q.list.all(guildId);
const countFeeds = (guildId) => q.count.get(guildId).n;
const getFeed = (id) => q.get.get(id) || null;
function deleteFeed(id) {
  q.delSeen.run(id);
  q.del.run(id);
}

// ---------- Téléchargement sécurisé ----------
// Le bot ne doit jamais aller lire une adresse du réseau local (protection SSRF)
const blocked = new net.BlockList();
for (const [ip, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(ip, p, 'ipv4');
for (const [ip, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['64:ff9b::', 96]]) blocked.addSubnet(ip, p, 'ipv6');

function isForbiddenIp(address) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) address = mapped[1];
  const family = net.isIP(address);
  if (!family) return true;
  return blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || addrs.some((a) => isForbiddenIp(a.address))) {
      return cb(Object.assign(new Error('Adresse non autorisée.'), { code: 'EFORBIDDEN' }));
    }
    if (options.all) return cb(null, addrs);
    cb(null, addrs[0].address, addrs[0].family);
  });
}

// Depuis l'Europe, Google (propriétaire de feedburner) renvoie une page de consentement
// aux cookies au lieu du flux : ces cookies indiquent que le choix a déjà été fait
const GOOGLE_RE = /(^|\.)(google\.[a-z.]+|feedburner\.com|googleusercontent\.com)$/i;
const GOOGLE_CONSENT = 'CONSENT=YES+cb; SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVuIAEaBgiA_LyaBg';

function download(rawUrl, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(rawUrl); } catch { return reject(new Error('Lien invalide.')); }
    if (!['http:', 'https:'].includes(url.protocol)) return reject(new Error('Le lien doit commencer par http:// ou https://'));
    if (url.username || url.password) return reject(new Error('Lien invalide.'));
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isForbiddenIp(host)) return reject(new Error('Adresse non autorisée.'));

    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, {
      lookup: safeLookup,
      timeout: TIMEOUT_MS,
      headers: {
        'User-Agent': 'AibyBot/1.0 (lecteur RSS Discord)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5',
        'Accept-Encoding': 'gzip, deflate, br',
        ...(GOOGLE_RE.test(host) ? { Cookie: GOOGLE_CONSENT } : {}),
      },
    }, (res) => {
      const { statusCode, headers } = res;
      if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
        res.resume();
        if (redirects >= 5) return reject(new Error('Trop de redirections.'));
        return resolve(download(new URL(headers.location, url).toString(), redirects + 1));
      }
      if (statusCode < 200 || statusCode >= 300) {
        res.resume();
        return reject(new Error(`Le site a répondu ${statusCode}.`));
      }

      const enc = String(headers['content-encoding'] || '').toLowerCase();
      const stream = enc === 'gzip' ? res.pipe(zlib.createGunzip())
        : enc === 'deflate' ? res.pipe(zlib.createInflate())
          : enc === 'br' ? res.pipe(zlib.createBrotliDecompress())
            : res;

      const chunks = [];
      let size = 0;
      stream.on('data', (c) => {
        size += c.length;
        if (size > MAX_BYTES) {
          req.destroy();
          reject(new Error('Flux trop volumineux.'));
          return;
        }
        chunks.push(c);
      });
      stream.on('end', () => resolve({ body: Buffer.concat(chunks).toString('utf8'), finalUrl: url.toString() }));
      stream.on('error', () => reject(new Error('Réponse illisible.')));
    });
    req.on('timeout', () => req.destroy(new Error('Le site ne répond pas.')));
    req.on('error', (err) => reject(err.code === 'EFORBIDDEN' ? err
      : err.code === 'ENOTFOUND' ? new Error('Site introuvable.')
        : new Error(err.message || 'Connexion impossible.')));
  });
}

// ---------- Lecture du flux (RSS 2.0, RSS 1.0 et Atom) ----------
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: true,
});

const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
function text(v) {
  if (v == null) return '';
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === 'object') return text(v['#text']);
  return String(v).trim();
}
const httpUrl = (v, base) => {
  const s = String(v || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s, base);
    return ['http:', 'https:'].includes(u.protocol) ? u.toString() : null;
  } catch { return null; }
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç' };
function stripHtml(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}
const firstImg = (html) => /<img[^>]+src=["']([^"']+)["']/i.exec(String(html || ''))?.[1] || null;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

function itemImage(it, base) {
  const candidates = [];
  for (const m of [...arr(it['media:group']).flatMap((g) => arr(g['media:content'])), ...arr(it['media:content'])]) {
    if (!m['@_medium'] || m['@_medium'] === 'image' || /^image\//.test(m['@_type'] || '')) candidates.push(m['@_url']);
  }
  for (const t of [...arr(it['media:group']).flatMap((g) => arr(g['media:thumbnail'])), ...arr(it['media:thumbnail'])]) candidates.push(t['@_url']);
  for (const e of arr(it.enclosure)) if (/^image\//.test(e['@_type'] || '') || /\.(jpe?g|png|gif|webp)(\?|$)/i.test(e['@_url'] || '')) candidates.push(e['@_url']);
  for (const l of arr(it.link)) if (l?.['@_rel'] === 'enclosure' && /^image\//.test(l['@_type'] || '')) candidates.push(l['@_href']);
  candidates.push(text(it['itunes:image']?.['@_href']));
  candidates.push(firstImg(text(it['content:encoded'])), firstImg(text(it.description)), firstImg(text(it.content)), firstImg(text(it.summary)));
  for (const c of candidates) {
    const u = httpUrl(c, base);
    if (u) return u;
  }
  return null;
}

function parseDate(v) {
  const t = Date.parse(text(v));
  return Number.isFinite(t) ? new Date(t) : null;
}

function normalizeItem(it, base, atom) {
  let link = null;
  if (atom) {
    const links = arr(it.link);
    const alt = links.find((l) => !l['@_rel'] || l['@_rel'] === 'alternate') || links[0];
    link = httpUrl(alt?.['@_href'], base);
  } else {
    link = httpUrl(text(it.link), base) || httpUrl(arr(it['atom:link'])[0]?.['@_href'], base);
    const guid = it.guid;
    if (!link && guid && (typeof guid !== 'object' || guid['@_isPermaLink'] !== 'false')) link = httpUrl(text(guid), base);
  }

  const title = stripHtml(text(it.title)) || 'Sans titre';
  const rawSummary = atom
    ? text(it.summary) || text(it.content)
    : text(it.description) || text(it['content:encoded']);
  const author = atom
    ? text(arr(it.author)[0]?.name)
    : text(it['dc:creator']) || text(it.author) || text(it['itunes:author']);

  return {
    key: cut(text(atom ? it.id : it.guid) || link || title, 500),
    title,
    link,
    summary: stripHtml(rawSummary),
    image: itemImage(it, base),
    author: stripHtml(author),
    date: parseDate(atom ? it.published || it.updated : it.pubDate || it['dc:date']),
  };
}

function parseFeed(xml, baseUrl) {
  let doc;
  try { doc = parser.parse(xml); } catch { throw new Error('Le contenu n’est pas un flux RSS valide.'); }

  let ch; let items; let atom = false;
  if (doc?.rss?.channel) {
    ch = arr(doc.rss.channel)[0];
    items = arr(ch.item);
  } else if (doc?.['rdf:RDF']) {
    ch = arr(doc['rdf:RDF'].channel)[0] || {};
    items = arr(doc['rdf:RDF'].item);
  } else if (doc?.feed) {
    ch = doc.feed;
    items = arr(ch.entry);
    atom = true;
  } else {
    throw new Error('Ce lien n’est pas un flux RSS ou Atom (c’est peut-être une page web).');
  }

  let siteUrl;
  if (atom) {
    const links = arr(ch.link);
    siteUrl = httpUrl((links.find((l) => !l['@_rel'] || l['@_rel'] === 'alternate') || {})['@_href'], baseUrl);
  } else {
    siteUrl = httpUrl(text(ch.link), baseUrl);
  }
  const image = httpUrl(atom ? text(ch.logo) || text(ch.icon) : text(arr(ch.image)[0]?.url) || ch['itunes:image']?.['@_href'], baseUrl);

  return {
    title: cut(stripHtml(text(ch.title)) || new URL(baseUrl).hostname, 200),
    siteUrl,
    image,
    items: items.map((it) => normalizeItem(it, baseUrl, atom)),
  };
}

// Cherche le lien du flux annoncé par une page web (<link rel="alternate" type="application/rss+xml">)
function discoverFeed(html, baseUrl) {
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const attr = (name) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1] || '';
    if (/alternate/i.test(attr('rel')) && /application\/(rss|atom)\+xml/i.test(attr('type'))) {
      const u = httpUrl(attr('href').replace(/&amp;/g, '&'), baseUrl);
      if (u) return u;
    }
  }
  return null;
}

async function fetchFeed(url, depth = 0) {
  const { body, finalUrl } = await download(url);
  const xml = body.replace(/^\uFEFF/, '').trimStart();
  try {
    return parseFeed(xml, finalUrl);
  } catch (err) {
    if (!/<html[\s>]|<!doctype html/i.test(xml.slice(0, 2000))) throw err;
    // C'est une page web : on essaie de trouver le flux qu'elle annonce
    const alt = depth === 0 ? discoverFeed(xml, finalUrl) : null;
    if (alt && alt !== url && alt !== finalUrl) return fetchFeed(alt, 1);
    const host = new URL(finalUrl).hostname;
    if (/^consent\./i.test(host)) {
      throw new Error(`le site a redirigé vers une page de consentement aux cookies (${host}).`);
    }
    throw new Error(`ce lien mène à une page web (${host}), pas à un flux RSS.`);
  }
}

// Les flux ne sont pas toujours triés : du plus ancien au plus récent
function chronological(items) {
  const withIndex = items.map((it, i) => ({ it, i }));
  const dated = withIndex.every(({ it }) => it.date);
  withIndex.sort((a, b) => (dated ? a.it.date - b.it.date : b.i - a.i));
  return withIndex.map(({ it }) => it);
}

// ---------- Discord ----------
const guildFor = (guildId) => customBots.guildFor(guildId) || mainClient?.guilds.cache.get(guildId) || null;

function postableChannels(guild) {
  return [...guild.channels.cache.values()]
    .filter((c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildAnnouncement)
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((c) => ({ id: c.id, name: c.name }));
}

function mentionableRoles(guild) {
  return [...guild.roles.cache.values()]
    .filter((r) => r.id !== guild.id && !r.managed)
    .sort((a, b) => b.position - a.position)
    .map((r) => ({ id: r.id, name: r.name }));
}

// Problème qui empêcherait l'envoi, ou null
function channelProblem(guild, channel) {
  if (!channel) return 'Le salon est introuvable.';
  const perms = channel.permissionsFor(guild.members.me);
  const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
  if (!perms || !perms.has(needed)) {
    return `Le bot n'a pas les permissions nécessaires dans #${channel.name} (voir le salon, envoyer des messages, intégrer des liens).`;
  }
  return null;
}

// Le rôle ne sera notifié que s'il est mentionnable, ou si le bot peut tout mentionner
function roleProblem(guild, role, channel) {
  if (!role) return null;
  if (role.mentionable) return null;
  const perms = channel ? channel.permissionsFor(guild.members.me) : guild.members.me.permissions;
  if (perms?.has(PermissionFlagsBits.MentionEveryone)) return null;
  return `Le rôle @${role.name} n'est pas mentionnable : active « Permettre à tout le monde de @mentionner ce rôle » dans ses réglages, ou donne au bot la permission « Mentionner @everyone, @here et tous les rôles ».`;
}

function buildMessage(feedRow, feed, item) {
  const role = feedRow.role_id ? `<@&${feedRow.role_id}>` : '';
  const content = (feedRow.message || DEFAULT_MESSAGE)
    .replaceAll('{role}', role)
    .replaceAll('{feed}', feed.title)
    .replaceAll('{title}', item.title)
    .replaceAll('{link}', item.link || '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  const embed = new EmbedBuilder()
    .setColor(/^#[0-9a-f]{6}$/i.test(feedRow.color) ? feedRow.color : DEFAULT_COLOR)
    .setAuthor({ name: cut(feed.title, 256), ...(feed.siteUrl ? { url: feed.siteUrl } : {}) })
    .setTitle(cut(item.title, 256));
  if (item.link) embed.setURL(item.link);
  if (item.summary) embed.setDescription(cut(item.summary, 350));
  const image = item.image || feed.image;
  if (image) embed.setImage(image);
  if (item.author) embed.setFooter({ text: cut(item.author, 256) });
  if (item.date) embed.setTimestamp(item.date);

  return {
    content: cut(content || feed.title, 2000),
    embeds: [embed],
    // Seul le rôle choisi peut être notifié : jamais @everyone, @here ni un membre
    allowedMentions: { parse: [], roles: feedRow.role_id ? [feedRow.role_id] : [] },
  };
}

async function post(guild, feedRow, feed, item) {
  const channel = guild.channels.cache.get(feedRow.channel_id) || null;
  const problem = channelProblem(guild, channel);
  if (problem) throw new Error(problem);
  await channel.send(buildMessage(feedRow, feed, item));
  q.posted.run(feedRow.id);
}

// ---------- Vérification périodique ----------
let mainClient = null;
let timer = null;
let running = false;

const markAll = db.transaction((feedId, items) => {
  for (const it of items) q.markSeen.run(feedId, it.key);
  q.pruneSeen.run(feedId);
});

async function checkFeed(row, cache) {
  const guild = guildFor(row.guild_id);
  if (!guild) return; // le bot n'est pas (encore) sur ce serveur

  let feed;
  try {
    if (!cache.has(row.url)) cache.set(row.url, fetchFeed(row.url));
    feed = await cache.get(row.url);
  } catch (err) {
    q.fail.run(cut(err.message || 'Erreur inconnue', 300), row.id);
    return;
  }
  q.ok.run({ id: row.id, title: feed.title, site_url: feed.siteUrl, image_url: feed.image });

  const fresh = chronological(feed.items.filter((it) => !q.isSeen.get(row.id, it.key)));
  const toPost = fresh.slice(-MAX_POSTS_PER_CHECK);
  markAll(row.id, feed.items); // tout est marqué « vu », même ce qui n'est pas posté

  for (const item of toPost) {
    try {
      await post(guild, row, feed, item);
    } catch (err) {
      q.postError.run(cut(`Envoi impossible : ${err.message}`, 300), row.id);
      break;
    }
  }
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const now = Math.floor(Date.now() / 1000);
    const due = q.enabled.all().filter((r) => {
      const wait = r.error_count >= 5 ? ERROR_BACKOFF_S : CHECK_EVERY_S;
      return !r.last_check || now - r.last_check >= wait;
    });
    const cache = new Map(); // un même lien suivi par plusieurs serveurs n'est téléchargé qu'une fois
    for (const row of due) {
      await checkFeed(row, cache).catch((err) => console.error(`[rss ${row.id}]`, err));
    }
  } finally {
    running = false;
  }
}

function start(client) {
  mainClient = client;
  if (timer) return;
  timer = setInterval(() => tick().catch((err) => console.error('[rss]', err)), 60_000);
  setTimeout(() => tick().catch((err) => console.error('[rss]', err)), 15_000);
  console.log('📰 Suivi des flux RSS démarré');
}

// ---------- Actions du dashboard ----------
// Ajoute un flux : il est lu tout de suite pour vérifier le lien, et ses articles
// actuels sont marqués comme déjà vus (seuls les prochains seront publiés)
async function createFeed(guildId, data) {
  const feed = await fetchFeed(data.url);
  const info = q.insert.run({
    guild_id: guildId,
    url: data.url,
    channel_id: data.channelId,
    role_id: data.roleId || null,
    message: data.message || DEFAULT_MESSAGE,
    color: data.color || DEFAULT_COLOR,
    title: feed.title,
    site_url: feed.siteUrl,
    image_url: feed.image,
  });
  markAll(info.lastInsertRowid, feed.items);
  return { id: Number(info.lastInsertRowid), feed };
}

// Change le lien d'un flux existant (même logique : on repart de zéro)
async function changeUrl(row, url) {
  const feed = await fetchFeed(url);
  q.delSeen.run(row.id);
  updateFeed(row.id, { url, title: feed.title, site_url: feed.siteUrl, image_url: feed.image });
  markAll(row.id, feed.items);
  return feed;
}

// Envoie le dernier article du flux, pour tester le rendu
async function sendTest(guild, row) {
  const feed = await fetchFeed(row.url);
  const items = chronological(feed.items);
  if (!items.length) throw new Error('Le flux ne contient aucun article pour le moment.');
  await post(guild, row, feed, items[items.length - 1]);
}

module.exports = {
  MAX_FEEDS, DEFAULT_COLOR, DEFAULT_MESSAGE,
  start, listFeeds, countFeeds, getFeed, createFeed, changeUrl, updateFeed, deleteFeed, sendTest,
  postableChannels, mentionableRoles, channelProblem, roleProblem,
  // exposés pour les tests
  parseFeed, buildMessage,
};
