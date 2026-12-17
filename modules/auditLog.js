// Logs du serveur Discord (journal d'audit), copiés dans la base du bot.
//
// Pourquoi les copier ?
// - Discord efface ses logs au bout de 45 jours : ici ils sont gardés 1 an, comme les logs des coins ;
// - la recherche se fait en SQL, sans appeler Discord à chaque page.
//
// Deux sources :
// - l'événement « guildAuditLogEntryCreate » (en direct, intent GuildModeration) ;
// - une synchronisation qui relit le journal (au démarrage, à l'ouverture de la page, ou via le bouton).
// L'identifiant d'une entrée est celui de Discord : une entrée vue deux fois n'est stockée qu'une fois.
const { AuditLogEvent, PermissionFlagsBits, PermissionsBitField } = require('discord.js');
const { db } = require('../database');

const RETENTION_S = 365 * 24 * 60 * 60;
const QUICK_SYNC_EVERY_MS = 30_000;   // à l'ouverture de la page : au plus une synchro toutes les 30 s
const FULL_SYNC_PAGES = 50;           // 50 × 100 = 5 000 entrées au maximum par synchro complète
const MAX_JSON = 6000;                // une entrée énorme (ex. réglages AutoMod) est tronquée

// ---------- Types d'actions ----------
// clé -> numéros Discord, libellé, groupe, icône (dashboard/icons.js), style de l'étiquette
const ACTIONS = {
  guild_update: { events: [AuditLogEvent.GuildUpdate], label: 'Serveur modifié', group: 'Serveur', icon: 'settings' },
  onboarding: { events: [163, 164, 165, 166, 167], label: 'Processus d’accueil', group: 'Serveur', icon: 'user-plus' },
  home_settings: { events: [190, 191], label: 'Guide du serveur', group: 'Serveur', icon: 'dashboard' },
  integration: { events: [AuditLogEvent.IntegrationCreate, AuditLogEvent.IntegrationUpdate, AuditLogEvent.IntegrationDelete], label: 'Intégration', group: 'Serveur', icon: 'bot' },
  bot_add: { events: [AuditLogEvent.BotAdd], label: 'Bot ajouté', group: 'Serveur', icon: 'bot' },
  app_command_perms: { events: [AuditLogEvent.ApplicationCommandPermissionUpdate], label: 'Permissions de commande', group: 'Serveur', icon: 'shield' },

  channel_create: { events: [AuditLogEvent.ChannelCreate], label: 'Salon créé', group: 'Salons', icon: 'hash', tone: 'ok' },
  channel_update: { events: [AuditLogEvent.ChannelUpdate], label: 'Salon modifié', group: 'Salons', icon: 'hash' },
  channel_delete: { events: [AuditLogEvent.ChannelDelete], label: 'Salon supprimé', group: 'Salons', icon: 'hash', tone: 'danger' },
  channel_overwrite: { events: [AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete], label: 'Dérogation de salon', group: 'Salons', icon: 'shield' },
  thread: { events: [AuditLogEvent.ThreadCreate, AuditLogEvent.ThreadUpdate], label: 'Fil créé / modifié', group: 'Salons', icon: 'message' },
  thread_delete: { events: [AuditLogEvent.ThreadDelete], label: 'Fil supprimé', group: 'Salons', icon: 'message', tone: 'danger' },
  stage: { events: [AuditLogEvent.StageInstanceCreate, AuditLogEvent.StageInstanceUpdate, AuditLogEvent.StageInstanceDelete], label: 'Conférence', group: 'Salons', icon: 'mic' },
  voice_status: { events: [192, 193], label: 'Statut de salon vocal', group: 'Salons', icon: 'volume' },

  member_role: { events: [AuditLogEvent.MemberRoleUpdate], label: 'Rôles d’un membre', group: 'Membres', icon: 'list-checks', tone: 'accent' },
  member_update: { events: [AuditLogEvent.MemberUpdate], label: 'Membre modifié', group: 'Membres', icon: 'pencil' },
  member_move: { events: [AuditLogEvent.MemberMove], label: 'Déplacé en vocal', group: 'Membres', icon: 'volume' },
  member_disconnect: { events: [AuditLogEvent.MemberDisconnect], label: 'Déconnecté du vocal', group: 'Membres', icon: 'volume' },

  member_timeout: { events: [], label: 'Exclusion temporaire', group: 'Sanctions', icon: 'alert', tone: 'danger' },
  member_kick: { events: [AuditLogEvent.MemberKick], label: 'Expulsion', group: 'Sanctions', icon: 'user-minus', tone: 'danger' },
  member_ban: { events: [AuditLogEvent.MemberBanAdd], label: 'Bannissement', group: 'Sanctions', icon: 'x', tone: 'danger' },
  member_unban: { events: [AuditLogEvent.MemberBanRemove], label: 'Débannissement', group: 'Sanctions', icon: 'undo', tone: 'ok' },
  member_prune: { events: [AuditLogEvent.MemberPrune], label: 'Membres inactifs retirés', group: 'Sanctions', icon: 'trash', tone: 'danger' },
  automod: { events: [143, 144, 145, 146], label: 'Action d’AutoMod', group: 'Sanctions', icon: 'shield', tone: 'danger' },
  automod_rule: { events: [140, 141, 142], label: 'Règle d’AutoMod', group: 'Sanctions', icon: 'settings' },

  role_create: { events: [AuditLogEvent.RoleCreate], label: 'Rôle créé', group: 'Rôles', icon: 'award', tone: 'ok' },
  role_update: { events: [AuditLogEvent.RoleUpdate], label: 'Rôle modifié', group: 'Rôles', icon: 'award' },
  role_delete: { events: [AuditLogEvent.RoleDelete], label: 'Rôle supprimé', group: 'Rôles', icon: 'award', tone: 'danger' },

  message_delete: { events: [AuditLogEvent.MessageDelete], label: 'Message supprimé', group: 'Messages', icon: 'trash', tone: 'danger' },
  message_bulk_delete: { events: [AuditLogEvent.MessageBulkDelete], label: 'Purge de messages', group: 'Messages', icon: 'trash', tone: 'danger' },
  message_pin: { events: [AuditLogEvent.MessagePin, AuditLogEvent.MessageUnpin], label: 'Message épinglé / désépinglé', group: 'Messages', icon: 'message' },

  invite: { events: [AuditLogEvent.InviteCreate, AuditLogEvent.InviteUpdate, AuditLogEvent.InviteDelete], label: 'Invitation', group: 'Divers', icon: 'user-plus' },
  webhook: { events: [AuditLogEvent.WebhookCreate, AuditLogEvent.WebhookUpdate, AuditLogEvent.WebhookDelete], label: 'Webhook', group: 'Divers', icon: 'external' },
  emoji_sticker: { events: [AuditLogEvent.EmojiCreate, AuditLogEvent.EmojiUpdate, AuditLogEvent.EmojiDelete, AuditLogEvent.StickerCreate, AuditLogEvent.StickerUpdate, AuditLogEvent.StickerDelete], label: 'Émoji / autocollant', group: 'Divers', icon: 'smile' },
  soundboard: { events: [130, 131, 132], label: 'Soundboard', group: 'Divers', icon: 'volume' },
  scheduled_event: { events: [AuditLogEvent.GuildScheduledEventCreate, AuditLogEvent.GuildScheduledEventUpdate, AuditLogEvent.GuildScheduledEventDelete], label: 'Événement', group: 'Divers', icon: 'bell' },
  other: { events: [], label: 'Autre', group: 'Divers', icon: 'hash' },
};
const KIND_OF_EVENT = new Map();
for (const [key, a] of Object.entries(ACTIONS)) a.events.forEach((n) => KIND_OF_EVENT.set(n, key));

// Verbe précis pour les numéros regroupés sous un même type
const VERBS = {
  [AuditLogEvent.ChannelOverwriteCreate]: 'créée', [AuditLogEvent.ChannelOverwriteUpdate]: 'modifiée', [AuditLogEvent.ChannelOverwriteDelete]: 'supprimée',
  [AuditLogEvent.ThreadCreate]: 'créé', [AuditLogEvent.ThreadUpdate]: 'modifié',
  [AuditLogEvent.InviteCreate]: 'créée', [AuditLogEvent.InviteUpdate]: 'modifiée', [AuditLogEvent.InviteDelete]: 'supprimée',
  [AuditLogEvent.WebhookCreate]: 'créé', [AuditLogEvent.WebhookUpdate]: 'modifié', [AuditLogEvent.WebhookDelete]: 'supprimé',
  [AuditLogEvent.EmojiCreate]: 'émoji ajouté', [AuditLogEvent.EmojiUpdate]: 'émoji modifié', [AuditLogEvent.EmojiDelete]: 'émoji supprimé',
  [AuditLogEvent.StickerCreate]: 'autocollant ajouté', [AuditLogEvent.StickerUpdate]: 'autocollant modifié', [AuditLogEvent.StickerDelete]: 'autocollant supprimé',
  [AuditLogEvent.IntegrationCreate]: 'ajoutée', [AuditLogEvent.IntegrationUpdate]: 'modifiée', [AuditLogEvent.IntegrationDelete]: 'retirée',
  [AuditLogEvent.StageInstanceCreate]: 'lancée', [AuditLogEvent.StageInstanceUpdate]: 'modifiée', [AuditLogEvent.StageInstanceDelete]: 'terminée',
  [AuditLogEvent.GuildScheduledEventCreate]: 'créé', [AuditLogEvent.GuildScheduledEventUpdate]: 'modifié', [AuditLogEvent.GuildScheduledEventDelete]: 'supprimé',
  [AuditLogEvent.MessagePin]: 'épinglé', [AuditLogEvent.MessageUnpin]: 'désépinglé',
  130: 'son ajouté', 131: 'son modifié', 132: 'son supprimé',
  140: 'créée', 141: 'modifiée', 142: 'supprimée',
  143: 'message bloqué', 144: 'message signalé', 145: 'membre exclu temporairement', 146: 'membre mis en quarantaine',
  192: 'modifié', 193: 'retiré',
};

function kindOf(action, changes) {
  if (action === AuditLogEvent.MemberUpdate && changes.some((c) => c.key === 'communication_disabled_until')) return 'member_timeout';
  return KIND_OF_EVENT.get(action) || 'other';
}

// ---------- Base de données ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS discord_audit_logs (
    id            TEXT PRIMARY KEY,
    guild_id      TEXT NOT NULL,
    action        INTEGER NOT NULL,
    kind          TEXT NOT NULL,
    executor_id   TEXT,
    executor_name TEXT,
    executor_bot  INTEGER NOT NULL DEFAULT 0,
    target_id     TEXT,
    target_type   TEXT,
    target_name   TEXT,
    reason        TEXT,
    changes       TEXT NOT NULL DEFAULT '[]',
    extra         TEXT,
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS discord_audit_guild ON discord_audit_logs (guild_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS discord_audit_executor ON discord_audit_logs (guild_id, executor_id);
  CREATE INDEX IF NOT EXISTS discord_audit_target ON discord_audit_logs (guild_id, target_id);
  CREATE INDEX IF NOT EXISTS discord_audit_age ON discord_audit_logs (created_at);
`);

const stmts = {
  // Une entrée déjà connue : seul le compteur (« extra ») peut avoir bougé, ex. suppressions regroupées
  upsert: db.prepare(`
    INSERT INTO discord_audit_logs (id, guild_id, action, kind, executor_id, executor_name, executor_bot, target_id, target_type, target_name, reason, changes, extra, created_at)
    VALUES (@id, @guild_id, @action, @kind, @executor_id, @executor_name, @executor_bot, @target_id, @target_type, @target_name, @reason, @changes, @extra, @created_at)
    ON CONFLICT(id) DO UPDATE SET extra = excluded.extra,
      executor_name = COALESCE(excluded.executor_name, executor_name),
      target_name = COALESCE(target_name, excluded.target_name)
  `),
  has: db.prepare('SELECT 1 FROM discord_audit_logs WHERE id = ?'),
  prune: db.prepare('DELETE FROM discord_audit_logs WHERE created_at < ?'),
};

// ---------- Conversion d'une entrée discord.js en ligne SQL ----------
const toJson = (v) => {
  const s = JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x));
  return s && s.length > MAX_JSON ? `${s.slice(0, MAX_JSON)}…` : s;
};

// Ne garde que ce qui sert à l'affichage (un objet discord.js complet est énorme et circulaire)
function slim(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(slim);
  if (v.id || v.code) {
    const name = v.name ?? v.globalName ?? v.username ?? v.user?.username ?? v.code ?? null;
    return { id: v.id ?? null, name, ...(v.user || v.username ? { user: true } : {}) };
  }
  const out = {};
  for (const [k, x] of Object.entries(v)) if (typeof x !== 'function') out[k] = slim(x);
  return out;
}

function slimChanges(changes) {
  return (changes || []).map((c) => ({ key: c.key, old: c.old === undefined ? undefined : slim(c.old), new: c.new === undefined ? undefined : slim(c.new) }));
}

function targetName(guild, entry) {
  const t = entry.target;
  const cached = entry.targetId && (guild.channels.cache.get(entry.targetId) || guild.roles.cache.get(entry.targetId));
  if (cached) return cached.name;
  if (t) {
    if (t.id === guild.id) return guild.name;
    const n = t.name ?? t.username ?? t.user?.username ?? t.code ?? t.title ?? null;
    if (n) return String(n);
  }
  // Élément supprimé : son nom est dans les changements
  const nameChange = (entry.changes || []).find((c) => c.key === 'name' || c.key === 'code');
  return nameChange ? String(nameChange.old ?? nameChange.new ?? '') || null : null;
}

function rowFromEntry(guild, entry, executor) {
  const changes = slimChanges(entry.changes);
  const ex = executor || entry.executor || null;
  return {
    id: entry.id,
    guild_id: guild.id,
    action: entry.action,
    kind: kindOf(entry.action, changes),
    executor_id: entry.executorId ?? ex?.id ?? null,
    executor_name: ex ? (ex.globalName || ex.username || null) : null,
    executor_bot: ex?.bot ? 1 : 0,
    target_id: entry.targetId ?? entry.target?.id ?? null,
    target_type: entry.targetType ?? null,
    target_name: targetName(guild, entry),
    reason: entry.reason ? String(entry.reason).slice(0, 512) : null,
    changes: toJson(changes) || '[]',
    extra: entry.extra ? toJson(slim(entry.extra)) : null,
    created_at: Math.floor(entry.createdTimestamp / 1000),
  };
}

const canRead = (guild) => Boolean(guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog));

// Événement en direct
async function record(guild, entry) {
  // L'événement ne contient que l'ID de l'auteur : on récupère son nom (et s'il s'agit d'un bot)
  const executor = entry.executor || (entry.executorId ? await guild.client.users.fetch(entry.executorId).catch(() => null) : null);
  const row = rowFromEntry(guild, entry, executor);
  stmts.upsert.run(row);
  return row; // réutilisée par le salon de logs de la modération
}

// ---------- Synchronisation ----------
const lastSync = new Map();   // guildId -> date de la dernière synchro rapide
const running = new Map();    // guildId -> Promise (une seule synchro à la fois par serveur)

// full = false : s'arrête dès qu'on retombe sur des entrées connues (rapide)
// full = true : relit tout ce que Discord garde encore (45 jours), dans la limite de FULL_SYNC_PAGES
function sync(guild, { full = false } = {}) {
  if (!canRead(guild)) return Promise.resolve({ ok: false, added: 0 });
  if (running.has(guild.id)) return running.get(guild.id);
  const job = (async () => {
    let before;
    let added = 0;
    for (let page = 0; page < (full ? FULL_SYNC_PAGES : 5); page += 1) {
      const logs = await guild.fetchAuditLogs({ limit: 100, ...(before ? { before } : {}) });
      const entries = [...logs.entries.values()];
      if (!entries.length) break;
      let known = 0;
      db.transaction(() => {
        for (const e of entries) {
          if (stmts.has.get(e.id)) known += 1; else added += 1;
          stmts.upsert.run(rowFromEntry(guild, e));
        }
      })();
      before = entries[entries.length - 1].id;
      if (entries.length < 100 || (!full && known > 0)) break;
    }
    lastSync.set(guild.id, Date.now());
    return { ok: true, added };
  })().finally(() => running.delete(guild.id));
  running.set(guild.id, job);
  return job;
}

// À l'ouverture de la page : rattrape ce qui a pu être manqué (bot hors ligne…), sans trop solliciter Discord
async function quickSync(guild) {
  if (Date.now() - (lastSync.get(guild.id) || 0) < QUICK_SYNC_EVERY_MS) return;
  await sync(guild).catch((err) => console.error('[auditLog] synchro :', err.message));
}

const prune = () => stmts.prune.run(Math.floor(Date.now() / 1000) - RETENTION_S).changes;

// Au démarrage d'un bot : synchro complète de ses serveurs, puis ménage toutes les heures (bot principal)
async function start(client) {
  const customBots = require('./customBots');
  if (!client.isCustom && !client.auditPrune) {
    prune();
    client.auditPrune = setInterval(() => { try { prune(); } catch (err) { console.error('[auditLog] ménage :', err.message); } }, 60 * 60 * 1000);
  }
  for (const guild of client.guilds.cache.values()) {
    if (client.isCustom ? client.customGuildId !== guild.id : customBots.isActive(guild.id)) continue;
    await sync(guild, { full: true }).catch((err) => console.error(`[auditLog] synchro ${guild.id} :`, err.message));
  }
}

// ---------- Recherche ----------
const SORTS = { recent: 'created_at DESC, id DESC', old: 'created_at ASC, id ASC' };
const like = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Filtres déjà validés par l'appelant
function buildQuery(guildId, f) {
  const where = ['guild_id = ?'];
  const args = [guildId];
  const inList = (col, list) => `${col} IN (${list.map(() => '?').join(',')})`;
  if (f.targetIds || f.targetText) {
    const or = [];
    if (f.targetIds?.length) { or.push(inList('target_id', f.targetIds)); args.push(...f.targetIds); }
    if (f.targetText) { or.push("target_name LIKE ? ESCAPE '\\'"); args.push(like(f.targetText)); }
    where.push(or.length ? `(${or.join(' OR ')})` : '0');
  }
  if (f.executorIds) {
    if (!f.executorIds.length) where.push('0');
    else { where.push(inList('executor_id', f.executorIds)); args.push(...f.executorIds); }
  }
  if (f.origin === 'human') where.push('executor_bot = 0');
  else if (f.origin === 'bot') where.push('executor_bot = 1');
  if (f.reason === 'with') where.push("reason IS NOT NULL AND reason <> ''");
  else if (f.reason === 'without') where.push("(reason IS NULL OR reason = '')");
  if (f.kinds?.length) { where.push(inList('kind', f.kinds)); args.push(...f.kinds); }
  if (f.text) {
    where.push("(target_name LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR changes LIKE ? ESCAPE '\\' OR extra LIKE ? ESCAPE '\\' OR executor_name LIKE ? ESCAPE '\\')");
    const l = like(f.text);
    args.push(l, l, l, l, l);
  }
  if (f.from) { where.push('created_at >= ?'); args.push(f.from); }
  if (f.to) { where.push('created_at < ?'); args.push(f.to); }
  return { sql: `FROM discord_audit_logs WHERE ${where.join(' AND ')}`, args };
}

const SANCTIONS = ['member_timeout', 'member_kick', 'member_ban', 'member_prune', 'automod'];

function search(guildId, f, { limit = 50, offset = 0 } = {}) {
  const { sql, args } = buildQuery(guildId, f);
  const order = SORTS[f.sort] || SORTS.recent;
  const rows = db.prepare(`SELECT * ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
  const stats = db.prepare(`
    SELECT COUNT(*) AS total,
      COUNT(DISTINCT executor_id) AS executors,
      COUNT(DISTINCT target_id) AS targets,
      COALESCE(SUM(CASE WHEN kind IN (${SANCTIONS.map(() => '?').join(',')}) THEN 1 END), 0) AS sanctions
    ${sql}`).get(...SANCTIONS, ...args);
  const oldest = db.prepare('SELECT MIN(created_at) AS t FROM discord_audit_logs WHERE guild_id = ?').get(guildId).t;
  return { rows, stats, oldest };
}

// ---------- Mise en forme des détails ----------
const KEY_LABELS = {
  name: 'Nom', topic: 'Sujet', nick: 'Pseudo', $add: 'Rôles ajoutés', $remove: 'Rôles retirés',
  permissions: 'Permissions', allow: 'Autorisé', deny: 'Refusé', color: 'Couleur', colors: 'Couleurs', hoist: 'Affiché séparément',
  mentionable: 'Mentionnable', position: 'Position', nsfw: 'Contenu sensible', rate_limit_per_user: 'Mode lent (s)',
  bitrate: 'Débit audio', user_limit: 'Limite d’utilisateurs', parent_id: 'Catégorie', archived: 'Archivé', locked: 'Verrouillé',
  auto_archive_duration: 'Archivage auto (min)', communication_disabled_until: 'Exclu jusqu’au', deaf: 'Casque coupé',
  mute: 'Micro coupé', code: 'Code', max_uses: 'Utilisations max', max_age: 'Durée (s)', uses: 'Utilisations',
  temporary: 'Temporaire', channel_id: 'Salon', inviter_id: 'Créée par', type: 'Type', description: 'Description',
  icon_hash: 'Icône', avatar_hash: 'Avatar', banner_hash: 'Bannière', splash_hash: 'Image d’invitation',
  verification_level: 'Niveau de vérification', explicit_content_filter: 'Filtre de contenu',
  default_message_notifications: 'Notifications par défaut', vanity_url_code: 'Lien personnalisé', afk_channel_id: 'Salon AFK',
  afk_timeout: 'Délai AFK (s)', system_channel_id: 'Salon système', rules_channel_id: 'Salon des règles',
  public_updates_channel_id: 'Salon des mises à jour', owner_id: 'Propriétaire', mfa_level: 'Double authentification',
  premium_progress_bar_enabled: 'Barre de boosts', widget_enabled: 'Widget', emoji: 'Émoji', unicode_emoji: 'Émoji',
  tags: 'Tags', available: 'Disponible', status: 'Statut', location: 'Lieu', entity_type: 'Type d’événement',
  scheduled_start_time: 'Début', scheduled_end_time: 'Fin', privacy_level: 'Confidentialité', enabled: 'Activé',
  flags: 'Options', default_auto_archive_duration: 'Archivage auto par défaut', invitable: 'Invitations au fil',
  applied_tags: 'Tags appliqués', video_quality_mode: 'Qualité vidéo', rtc_region: 'Région vocale', id: 'ID', volume: 'Volume',
  trigger_type: 'Déclencheur', event_type: 'Événement', actions: 'Actions', trigger_metadata: 'Paramètres', exempt_roles: 'Rôles exemptés',
  exempt_channels: 'Salons exemptés', prompts: 'Questions', default_channel_ids: 'Salons par défaut', mode: 'Mode',
};
const HIDDEN_KEYS = new Set(['id', 'guild_id', 'channel_id_was', 'permission_overwrites']);
const ISO_RE = /^\d{4}-\d{2}-\d{2}T/;

const fmtDate = (t) => new Date(t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
const cut = (s, n = 90) => (s.length > n ? `${s.slice(0, n)}…` : s);

function permDiff(oldV, newV) {
  try {
    const a = new Set(new PermissionsBitField(BigInt(oldV ?? 0)).toArray());
    const b = new Set(new PermissionsBitField(BigInt(newV ?? 0)).toArray());
    const plus = [...b].filter((p) => !a.has(p)).map((p) => `+${p}`);
    const minus = [...a].filter((p) => !b.has(p)).map((p) => `−${p}`);
    return [...plus, ...minus].join(' ') || 'aucune';
  } catch {
    return null;
  }
}

// guild sert à retrouver le nom actuel d'un salon / rôle / membre à partir de son ID
function fmtValue(guild, key, v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'boolean') return v ? 'Oui' : 'Non';
  if (Array.isArray(v)) return cut(v.map((x) => (x && typeof x === 'object' ? (key === '$add' || key === '$remove' ? `@${x.name}` : x.name ?? x.id ?? '?') : String(x))).join(', ') || '—', 160);
  if (typeof v === 'object') return cut(v.name ?? JSON.stringify(v));
  if (key === 'color' && typeof v === 'number') return `#${v.toString(16).padStart(6, '0')}`;
  if (typeof v === 'string' && ISO_RE.test(v)) return fmtDate(v);
  if (typeof v === 'string' && /_id$/.test(key) && /^\d{17,20}$/.test(v)) {
    const c = guild.channels.cache.get(v);
    if (c) return `#${c.name}`;
    const m = guild.members.cache.get(v);
    if (m) return m.displayName;
    return v;
  }
  return cut(String(v));
}

// Liste lisible des changements : [{ label, text }]
function describeChanges(guild, row) {
  let changes;
  try { changes = JSON.parse(row.changes || '[]'); } catch { changes = []; }
  const out = [];
  for (const c of changes) {
    if (HIDDEN_KEYS.has(c.key)) continue;
    const label = KEY_LABELS[c.key] || c.key;
    if (c.key === '$add' || c.key === '$remove') { out.push({ label, text: fmtValue(guild, c.key, c.new) }); continue; }
    if (['permissions', 'allow', 'deny'].includes(c.key)) {
      const d = permDiff(c.old, c.new);
      if (d) { out.push({ label, text: d }); continue; }
    }
    if (c.old === undefined) out.push({ label, text: fmtValue(guild, c.key, c.new) });
    else if (c.new === undefined) out.push({ label, text: fmtValue(guild, c.key, c.old) });
    else out.push({ label, text: `${fmtValue(guild, c.key, c.old)} → ${fmtValue(guild, c.key, c.new)}` });
  }
  return out;
}

// Informations supplémentaires (compteurs, salon concerné…)
function describeExtra(guild, row) {
  let e;
  try { e = row.extra ? JSON.parse(row.extra) : null; } catch { e = null; }
  const parts = [];
  if (VERBS[row.action]) parts.push(VERBS[row.action]);
  if (!e) return parts;
  const chan = e.channel ? `#${guild.channels.cache.get(e.channel.id)?.name || e.channel.name || e.channel.id}` : null;
  switch (row.action) {
    case AuditLogEvent.MessageDelete: parts.push(`${e.count ?? 1} message(s)${chan ? ` dans ${chan}` : ''}`); break;
    case AuditLogEvent.MessageBulkDelete: parts.push(`${e.count ?? '?'} message(s)`); break;
    case AuditLogEvent.MemberPrune: parts.push(`${e.removed ?? '?'} membre(s) inactif(s) depuis ${e.days ?? '?'} jour(s)`); break;
    case AuditLogEvent.MemberMove: parts.push(`${e.count ?? 1} membre(s)${chan ? ` vers ${chan}` : ''}`); break;
    case AuditLogEvent.MemberDisconnect: parts.push(`${e.count ?? 1} membre(s)`); break;
    case AuditLogEvent.ChannelOverwriteCreate:
    case AuditLogEvent.ChannelOverwriteUpdate:
    case AuditLogEvent.ChannelOverwriteDelete:
      if (e.id) parts.push(`pour ${e.user ? '' : '@'}${guild.roles.cache.get(e.id)?.name || guild.members.cache.get(e.id)?.displayName || e.name || e.id}`);
      break;
    default:
      if (chan) parts.push(`dans ${chan}`);
      if (e.autoModerationRuleName) parts.push(`règle « ${e.autoModerationRuleName} »`);
  }
  return parts;
}

module.exports = { ACTIONS, SORTS, canRead, record, sync, quickSync, start, search, describeChanges, describeExtra, prune };
