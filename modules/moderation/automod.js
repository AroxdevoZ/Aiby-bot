// Auto-modération : passe chaque message dans les règles actives et les salons restreints.
const { RULES, RULE, loadConfig, handles, canReadContent, inChannels, isImmune } = require('./config');
const { CHECKS, hasPing, inviteCodes, fold } = require('./checks');
const sanctions = require('./sanctions');
const logs = require('./logs');
const journal = require('./journal');

const NOTICE_MS = 8000; // les rappels dans le salon s'effacent tout seuls

const isPrefixCommand = (text) => /^[!?.$%&+>;=~-]{1,2}[a-z]\w*/i.test(text);
const MEDIA = {
  images: { type: 'image/', ext: /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i },
  videos: { type: 'video/', ext: /\.(?:mp4|webm|mov|mkv|avi)$/i },
};
function hasMedia(message, kind) {
  const m = MEDIA[kind];
  const files = [...message.attachments.values(), ...[...(message.messageSnapshots?.values?.() || [])].flatMap((s) => [...(s.attachments?.values?.() || [])])];
  return files.some((a) => (a.contentType ? a.contentType.startsWith(m.type) : m.ext.test(a.name || '')));
}

// Texte complet : le message et, s'il est transféré, le message d'origine
const textOf = (message) => [message.content, ...[...(message.messageSnapshots?.values?.() || [])].map((s) => s.content)].filter(Boolean).join('\n');

// ---------- Invitations : ce serveur et les serveurs autorisés passent ----------
const inviteCache = new Map(); // code -> { guildId, at }
async function isForeignInvite(client, guild, code, partners = []) {
  if (guild.vanityURLCode && guild.vanityURLCode === code) return false;
  let hit = inviteCache.get(code);
  if (!hit || Date.now() - hit.at > 10 * 60_000) {
    try {
      const invite = await client.fetchInvite(code);
      hit = { guildId: invite.guild?.id ?? null, at: Date.now() };
    } catch (err) {
      if (err.code !== 10006) { // Discord injoignable : dans le doute, on laisse le message
        console.warn('[modération] invitation illisible :', err.message);
        return false;
      }
      hit = { guildId: null, at: Date.now() }; // invitation inconnue ou expirée
    }
    if (inviteCache.size > 500) inviteCache.clear();
    inviteCache.set(code, hit);
  }
  return hit.guildId !== guild.id && !partners.some((g) => g.id === hit.guildId);
}

// ---------- Derniers messages de chaque membre (spam, messages identiques) ----------
const recent = new Map(); // serveur:membre -> [{ message, at, text }]
const KEEP_MS = 60_000;
setInterval(() => {
  const limit = Date.now() - KEEP_MS;
  for (const [k, list] of recent) if (!list.length || list[list.length - 1].at < limit) recent.delete(k);
}, KEEP_MS).unref?.();

function history(message, text) {
  const key = `${message.guildId}:${message.author.id}`;
  const at = Date.now();
  const list = (recent.get(key) || []).filter((x) => at - x.at < KEEP_MS).slice(-40);
  list.push({ message, at, text: fold(text).trim() });
  recent.set(key, list);
  return list;
}
const drop = (message) => recent.delete(`${message.guildId}:${message.author.id}`);

// Cherche la règle enfreinte. Retourne { key, messages } (messages à supprimer) ou null.
async function detect(message, member, text, cfg, { edited = false } = {}) {
  const { rules } = cfg.automod;
  const on = (k) => rules[k].action !== 'off';
  const past = edited ? [] : history(message, text);

  if (on('spam') && !edited) {
    const burst = past.filter((x) => Date.now() - x.at <= rules.spam.seconds * 1000);
    if (burst.length >= rules.spam.max) { drop(message); return { key: 'spam', messages: burst.map((x) => x.message) }; }
  }
  if (!text) return null;
  if (on('repeated') && !edited) {
    const me = past[past.length - 1].text;
    let same = 0;
    for (let i = past.length - 1; i >= 0 && me && past[i].text === me; i -= 1) same += 1;
    if (same >= rules.repeated.messages) { drop(message); return { key: 'repeated', messages: past.slice(-same).map((x) => x.message) }; }
  }
  for (const { key } of RULES) {
    if (!on(key)) continue;
    if (key === 'pings') {
      // Une modification ou un message transféré ne prévient personne : seul le texte d'origine compte
      const allowed = rules.pings.roleIds.some((id) => member.roles.cache.has(id));
      if (!edited && !allowed && hasPing(message.content || '', rules.pings, message.author.id)) return { key, messages: [message] };
    } else if (key === 'invites') {
      for (const code of inviteCodes(text).slice(0, 5)) {
        if (await isForeignInvite(message.client, message.guild, code, rules.invites.guilds)) return { key, messages: [message] };
      }
    } else if (CHECKS[key]?.(text, rules[key])) return { key, messages: [message] };
  }
  return null;
}

async function remove(messages) {
  logs.markDeleted(messages.map((m) => m.id));
  const done = await Promise.all(messages.map((m) => m.delete().then(() => true, (err) => err.code === 10008))); // 10008 : déjà supprimé
  return done.some(Boolean);
}

async function notice(channel, content, userId) {
  const sent = await channel.send({ content, allowedMentions: { users: [userId] } }).catch(() => null);
  if (sent) setTimeout(() => sent.delete().catch(() => {}), NOTICE_MS).unref?.();
}

// ---------- Salons restreints ----------
async function checkRestricted(message, cfg) {
  const rule = cfg.restricted.find((r) => r.channelId === message.channelId);
  if (!rule) return false;
  if (rule.commands && isPrefixCommand(message.content)) return false;
  if (rule.images && hasMedia(message, 'images')) return false;
  if (rule.videos && hasMedia(message, 'videos')) return false;
  if (!(await remove([message]))) return false;

  const allowed = [rule.commands && 'aux commandes', rule.images && 'aux images', rule.videos && 'aux vidéos'].filter(Boolean).join(' et ');
  if (cfg.restrictedNotify.dm) {
    await message.author.send({ content: `🗑️ Ton message dans <#${message.channelId}> (**${message.guild.name}**) a été supprimé : ce salon est réservé ${allowed}.` }).catch(() => {});
  }
  if (cfg.restrictedNotify.reply) await notice(message.channel, `<@${message.author.id}>, ce salon est réservé ${allowed}.`, message.author.id);
  journal.record(message.guild, 'automod', { userId: message.author.id, moderatorId: message.client.user.id, reason: 'Salon restreint', channelId: message.channelId, content: message.content });
  await logs.mod(message.guild, 'mod_automod', {
    color: 'danger', title: 'Message supprimé (salon restreint)', user: message.author,
    fields: [['Membre', logs.who(message.author.id), true], ['Salon', `<#${message.channelId}>`, true], ['Contenu', message.content]],
  });
  return true;
}

// ---------- Point d'entrée ----------
// Retourne true si le message a été supprimé : il ne doit alors rapporter ni XP ni coins
async function onMessage(message, { edited = false } = {}) {
  const { guild, author, client } = message;
  if (!guild || !author || message.system || message.webhookId || author.id === client.user.id) return false;
  if (!handles(client, guild.id) || !canReadContent(client)) return false;
  const cfg = loadConfig(guild.id);
  if (!cfg.enabled) return false;
  if (author.bot && cfg.automod.ignoreBots) return false;

  const member = message.member ?? (await guild.members.fetch(author.id).catch(() => null));
  if (!member || isImmune(member, cfg)) return false;

  // Les réponses des bots aux commandes ne sont jamais effacées d'un salon restreint
  if (!author.bot && !edited && (await checkRestricted(message, cfg))) return true;
  if (inChannels(message.channel, cfg.automod.ignoredChannelIds)) return false;

  const text = textOf(message);
  const hit = await detect(message, member, text, cfg, { edited });
  if (!hit) return false;

  const { action } = cfg.automod.rules[hit.key];
  const { reason } = RULE[hit.key];
  const removed = action === 'warn' ? false : await remove(hit.messages);
  if (removed) {
    journal.record(guild, 'automod', { userId: author.id, moderatorId: client.user.id, reason, channelId: message.channelId, amount: hit.messages.length, content: text });
    await logs.mod(guild, 'mod_automod', {
      color: 'danger', title: hit.messages.length > 1 ? `${hit.messages.length} messages supprimés` : 'Message supprimé', user: author,
      fields: [['Membre', logs.who(author.id), true], ['Salon', `<#${message.channelId}>`, true], ['Règle', reason, true], ['Contenu', text]],
    });
  }
  // Un bot qui enfreint une règle : message supprimé, mais pas d'infraction
  if (action !== 'delete' && !author.bot) {
    const { auto } = await sanctions.warn(guild, member, { moderator: client.user, reason, rule: hit.key });
    await notice(message.channel, `⚠️ <@${author.id}>, attention : ${reason.toLowerCase()}.${auto ? ` Tu as été ${auto}.` : ''}`, author.id);
  }
  return removed;
}

// Message modifié : sinon il suffirait d'écrire « salut » puis de le remplacer par un lien
async function onEdit(oldMessage, message) {
  if (message.partial || !message.guild) return;
  // Discord envoie aussi cet événement quand l'aperçu d'un lien se charge : le texte n'a alors pas changé
  if (!message.editedTimestamp || Date.now() - message.editedTimestamp > 60_000) return;
  if (!oldMessage.partial && oldMessage.content === message.content) return;
  await logs.messageUpdate(oldMessage, message);
  await onMessage(message, { edited: true });
}

module.exports = { onMessage, onEdit, detect };
