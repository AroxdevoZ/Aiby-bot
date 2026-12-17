// Page « Modération » du dashboard : auto-modération, rôles immunisés, salon de logs, commandes.
// Chaque onglet enregistre seulement sa partie ; tout est revérifié ici puis par normalizeConfig().
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const m = require('../modules/moderation/config');
const embeds = require('../modules/moderation/embeds');
const sanctions = require('../modules/moderation/sanctions');
const journal = require('../modules/moderation/journal');
const modLogs = require('../modules/moderation/logs');
const { inviteCodes } = require('../modules/moderation/checks');
const customBots = require('../modules/customBots');

const TABS = [
  { key: 'automod', slug: '', label: 'Auto-modération' },
  { key: 'admin', slug: '/admin', label: 'Administrateur' },
  { key: 'logs', slug: '/logs', label: 'Enregistrement des logs' },
  { key: 'commands', slug: '/commands', label: 'Commandes' },
];
const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const SEND = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
const RESTRICTED_TYPES = [...TEXT_TYPES, ChannelType.GuildVoice];

module.exports = function registerModerationRoutes(app, h) {
  const { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, channelPicker, findUserIds, nameOf, avatarOf, fmtDate } = h;
  const base = (gid) => `/guild/${gid}/moderation`;
  const on = (v) => v === 'on';
  const channelsOf = (guild, types) => [...guild.channels.cache.values()]
    .filter((c) => types.includes(c.type))
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((c) => ({ id: c.id, name: c.name }));
  const knownChannels = (guild, v) => list(v).filter((id) => SNOWFLAKE.test(id) && guild.channels.cache.has(id));

  // ---------- Autres serveurs pour le salon de logs ----------
  const botGuild = (id) => customBots.guildFor(id) || app.locals.client.guilds.cache.get(id) || null;

  // Seulement les serveurs que la personne connectée gère AUSSI : sinon n'importe qui pourrait écrire chez les autres.
  // La permission est vérifiée en direct auprès du bot, pas d'après la session.
  async function canManage(guild, userId) {
    if (guild.ownerId === userId) return true;
    const member = await guild.members.fetch(userId).catch(() => null);
    return Boolean(member?.permissions.has(PermissionFlagsBits.ManageGuild));
  }
  async function otherGuilds(req) {
    const userId = req.session.user.id;
    const ids = new Set((req.session.guilds || []).map((g) => g.id));
    for (const g of app.locals.client.guilds.cache.values()) if (g.ownerId === userId || g.members.cache.has(userId)) ids.add(g.id);
    ids.delete(req.guild.id);
    const guilds = [...ids].map(botGuild).filter(Boolean);
    const ok = await Promise.all(guilds.map((g) => canManage(g, userId)));
    return guilds.filter((_, i) => ok[i]).sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  }

  // Salons proposés, par serveur. Un réglage actuel introuvable reste dans la liste pour ne pas être perdu en enregistrant.
  async function logChoices(req, logs) {
    const { guild } = req;
    const current = logs.guildId || guild.id;
    const groups = [guild, ...(await otherGuilds(req))].map((g) => ({
      id: g.id, name: g.id === guild.id ? `${g.name} (ce serveur)` : g.name, channels: channelsOf(g, TEXT_TYPES).map((c) => ({ id: c.id, name: `#${c.name}` })),
    }));
    let group = groups.find((g) => g.id === current);
    const hidden = !group;
    // Serveur choisi par un autre admin et que cette personne ne gère pas : on ne donne ni son nom, ni ceux de ses salons
    if (hidden) {
      group = { id: 'other', name: botGuild(current) ? 'Un serveur que tu ne gères pas' : 'Serveur introuvable', channels: [] };
      groups.unshift(group);
    }
    for (const id of new Set([logs.channelId, ...Object.values(logs.channels)])) {
      if (id && !group.channels.some((c) => c.id === id)) group.channels.push({ id, name: hidden ? `Salon actuel (…${id.slice(-4)})` : 'Salon introuvable' });
    }
    return { groups, selected: group.id };
  }

  // ---------- Affichage ----------
  for (const tab of TABS) {
    app.get(`/guild/:guildId/moderation${tab.slug}`, requireLogin, requireGuildAdmin, async (req, res) => {
      const { guild } = req;
      const cfg = m.loadConfig(guild.id);
      const { groups: logGroups, selected: logGuildId } = tab.key === 'logs' ? await logChoices(req, cfg.logs) : { groups: [], selected: null };
      res.render('moderation', {
        guild: guildView(guild),
        active: 'moderation',
        base: base(guild.id),
        tab: tab.key,
        tabs: TABS,
        cfg,
        m,
        channels: channelPicker(guild),
        logGroups,
        logGuildId,
        logRealGuildId: cfg.logs.guildId || guild.id,
        logChannelName: (id) => logGroups.flatMap((g) => g.channels).find((c) => c.id === id)?.name || 'Salon introuvable',
        restrictedChannels: channelsOf(guild, RESTRICTED_TYPES),
        roles: [...guild.roles.cache.values()]
          .filter((r) => r.id !== guild.id)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name, admin: r.permissions.has(PermissionFlagsBits.Administrator) || r.permissions.has(PermissionFlagsBits.ManageGuild) })),
        missing: m.missingPermissions(guild),
        canRead: m.canReadContent(guild.client),
      });
    });
  }

  const save = (req, res, slug, part, warnings = []) => {
    m.saveConfig(req.guild.id, { ...m.loadConfig(req.guild.id), ...part });
    setFlash(req, warnings.length ? 'warning' : 'success', warnings.length ? `Enregistré, mais : ${warnings.join(' ')}` : 'Modifications enregistrées ✅');
    res.redirect(base(req.guild.id) + slug);
  };

  // Interrupteur « Actif » du module
  app.post('/guild/:guildId/moderation/toggle', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const enabled = on(req.body.enabled);
    m.saveConfig(req.guild.id, { ...m.loadConfig(req.guild.id), enabled });
    setFlash(req, 'success', enabled ? 'Modération activée ✅' : 'Modération désactivée.');
    const tab = TABS.find((t) => t.key === req.body.tab) || TABS[0];
    res.redirect(base(req.guild.id) + tab.slug);
  });

  // Liens d'invitation ou identifiants -> serveurs. On garde l'identifiant du serveur :
  // toutes ses invitations passeront, même si le lien collé ici expire.
  const MAX_LOOKUPS = 10;
  async function findGuilds(guild, text) {
    const { client } = guild;
    const items = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
    const errors = items.length > MAX_LOOKUPS ? [`seuls les ${MAX_LOOKUPS} premiers serveurs ont été ajoutés, recommence pour les suivants.`] : [];
    const found = await Promise.all(items.slice(0, MAX_LOOKUPS).map(async (item) => {
      if (SNOWFLAKE.test(item)) return { id: item, name: client.guilds.cache.get(item)?.name };
      const [code] = inviteCodes(item);
      const invite = code && (await client.fetchInvite(code).catch(() => null));
      if (invite?.guild) return { id: invite.guild.id, name: invite.guild.name };
      errors.push(`« ${item.slice(0, 60)} » n’est pas une invitation valide (elle a peut-être expiré).`);
      return null;
    }));
    return { guilds: found.filter((g) => g && g.id !== guild.id), errors };
  }

  // ---------- Auto-modération ----------
  app.post('/guild/:guildId/moderation', requireLogin, strictLimiter, requireGuildAdmin, async (req, res) => {
    const { guild, body: b } = req;
    const fail = (text) => { setFlash(req, 'error', `Rien n’a été enregistré : ${text}`); res.redirect(base(guild.id)); };
    const warnings = [];

    const rules = {};
    for (const r of m.RULES) {
      const out = { action: str(b[`${r.key}_action`]) };
      for (const p of r.params || []) out[p.key] = str(b[`${r.key}_${p.key}`]);
      if (r.words) {
        out.words = str(b[`${r.key}_words`]).split(/[\n,;]+/).map((w) => w.trim()).filter(Boolean);
        if (out.words.length > m.MAX_WORDS) return fail(`${m.MAX_WORDS} mots interdits au maximum.`);
        if (out.action !== 'off' && !out.words.length) warnings.push('la règle « Mots interdits » est active mais sa liste est vide.');
      }
      if (r.domains) out.allowed = str(b[`${r.key}_allowed`]).split(/[\s,;]+/).filter(Boolean);
      if (r.pings) {
        for (const k of Object.keys(m.PING_KINDS)) out[k] = on(b[`${r.key}_${k}`]);
        out.roleIds = list(b[`${r.key}_roleIds`]).filter((id) => SNOWFLAKE.test(id) && guild.roles.cache.has(id));
        if (out.action !== 'off' && !Object.keys(m.PING_KINDS).some((k) => out[k])) warnings.push('la règle « Pings interdits » est active mais aucun type de ping n’est coché.');
      }
      if (r.guilds) {
        // Cases décochées = serveurs retirés ; nouveaux = liens d'invitation ou identifiants collés
        const keep = new Set(list(b[`${r.key}_guilds`]));
        const current = m.loadConfig(guild.id).automod.rules[r.key].guilds.filter((g) => keep.has(g.id));
        const { guilds, errors } = await findGuilds(guild, str(b[`${r.key}_add`]));
        out.guilds = [...current, ...guilds];
        if (new Set(out.guilds.map((g) => g.id)).size > m.MAX_PARTNERS) return fail(`${m.MAX_PARTNERS} serveurs autorisés au maximum.`);
        warnings.push(...errors);
      }
      rules[r.key] = out;
    }

    // Actions automatiques : listes alignées, une valeur par ligne du formulaire
    const col = Object.fromEntries(['autoAction', 'autoCount', 'autoWindow', 'autoWindowUnit', 'autoDuration', 'autoDurationUnit'].map((k) => [k, list(b[k])]));
    if (col.autoAction.length > m.MAX_AUTO_ACTIONS) return fail(`${m.MAX_AUTO_ACTIONS} actions automatiques au maximum.`);
    const seconds = (n, unit) => {
      const s = Number(n) * (Object.hasOwn(m.UNITS, unit) ? m.UNITS[unit][1] : NaN);
      return Number.isInteger(s) && s >= 10 && s <= m.MAX_DURATION_S ? s : null;
    };
    const autoActions = [];
    for (let i = 0; i < col.autoAction.length; i += 1) {
      const action = col.autoAction[i];
      if (!Object.hasOwn(m.AUTO_ACTIONS, action)) return fail('action automatique invalide.');
      const count = Number(col.autoCount[i]);
      if (!Number.isInteger(count) || count < 1 || count > 50) return fail('le nombre d’infractions doit être entre 1 et 50.');
      const window = seconds(col.autoWindow[i], col.autoWindowUnit[i]);
      if (!window) return fail('la période d’une action automatique doit être entre 10 secondes et 365 jours.');
      let duration = null;
      if (m.AUTO_ACTIONS[action].timed) {
        duration = seconds(col.autoDuration[i], col.autoDurationUnit[i]);
        if (!duration) return fail('la durée d’une sanction temporaire doit être entre 10 secondes et 365 jours.');
      }
      autoActions.push({ action, count, window, duration });
    }

    // Salons restreints
    const channelIds = list(b.restrictedChannel);
    const allow = list(b.restrictedAllow);
    if (channelIds.length > m.MAX_RESTRICTED) return fail(`${m.MAX_RESTRICTED} salons restreints au maximum.`);
    const restricted = [];
    for (let i = 0; i < channelIds.length; i += 1) {
      const id = channelIds[i];
      if (!id) continue; // ligne vide
      const ch = SNOWFLAKE.test(id) ? guild.channels.cache.get(id) : null;
      if (!ch || !RESTRICTED_TYPES.includes(ch.type)) return fail('un salon restreint n’existe plus. Retire-le ou choisis-en un autre.');
      if (restricted.some((r) => r.channelId === id)) return fail(`#${ch.name} est présent deux fois dans les salons restreints.`);
      const kinds = (allow[i] || '').split(',');
      const row = { channelId: id, commands: kinds.includes('commands'), images: kinds.includes('images'), videos: kinds.includes('videos') };
      if (!row.commands && !row.images && !row.videos) return fail(`coche au moins Commandes, Images ou Vidéos pour #${ch.name}, sinon tous ses messages seraient supprimés.`);
      restricted.push(row);
    }

    return save(req, res, '', {
      automod: { ignoreBots: on(b.ignoreBots), ignoredChannelIds: knownChannels(guild, b.ignoredChannelIds), rules },
      autoActions,
      restricted,
      restrictedNotify: { dm: on(b.restrictedDm), reply: on(b.restrictedReply) },
    }, warnings);
  });

  // ---------- Administrateur ----------
  app.post('/guild/:guildId/moderation/admin', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    save(req, res, '/admin', {
      immuneRoleIds: list(req.body.immuneRoleIds).filter((id) => SNOWFLAKE.test(id) && req.guild.roles.cache.has(id)),
      dmSanctions: on(req.body.dmSanctions),
    });
  });

  // ---------- Logs ----------
  app.post('/guild/:guildId/moderation/logs', requireLogin, strictLimiter, requireGuildAdmin, async (req, res) => {
    const { guild, body: b } = req;
    const fail = (text) => { setFlash(req, 'error', text); res.redirect(`${base(guild.id)}/logs`); };
    const cur = m.loadConfig(guild.id).logs;
    const curGuild = cur.guildId || guild.id;
    const value = str(b.logChannel); // « serveur:salon », ou vide
    const [vGuild, vChannel = ''] = value ? value.split(':') : [str(b.logGuild) === 'other' ? curGuild : str(b.logGuild) || guild.id];
    if (!SNOWFLAKE.test(vGuild)) return fail('Serveur des logs invalide.');

    const dest = vGuild === guild.id ? guild : botGuild(vGuild);
    const same = vGuild === curGuild;
    const manages = dest === guild || Boolean(dest && (await canManage(dest, req.session.user.id)));
    if (!manages && !same) return fail('Tu dois aussi gérer l’autre serveur pour y envoyer les logs.');
    // Un salon inchangé est gardé, même si cette personne ne gère pas l'autre serveur
    const allowed = (id, before) => !id || (same && id === before)
      || (manages && SNOWFLAKE.test(id) && TEXT_TYPES.includes(dest.channels.cache.get(id)?.type));
    if (!allowed(vChannel, cur.channelId)) return fail('Salon de logs invalide.');

    const channels = {};
    for (const k of m.LOG_KEYS) {
      const id = str(b[`ch_${k}`]);
      if (!allowed(id, cur.channels[k])) return fail('Un des salons choisis n’est pas sur le serveur des logs. Rien n’a été enregistré.');
      if (id) channels[k] = id;
    }
    const events = Object.fromEntries(m.LOG_KEYS.map((k) => [k, on(b[`log_${k}`])]));
    const next = { guildId: dest === guild ? null : vGuild, channelId: vChannel || null, advanced: on(b.logAdvanced), channels };

    // Avertissements : logs cochés qui n'arriveront nulle part
    const warnings = [];
    const used = m.LOG_KEYS.filter((k) => events[k]).map((k) => m.logChannelId(next, k));
    const lost = used.filter((id) => !id).length;
    if (lost) warnings.push(next.advanced && lost < used.length ? `${lost} log(s) coché(s) n’ont pas de salon et ne seront pas envoyés.` : 'aucun salon n’est choisi, rien ne sera envoyé.');
    const bad = [...new Set(used.filter(Boolean))].filter((id) => !dest?.channels.cache.get(id)?.permissionsFor(dest.members.me)?.has(SEND));
    if (bad.length) {
      const names = manages ? bad.map((id) => (dest.channels.cache.has(id) ? `#${dest.channels.cache.get(id).name}` : 'un salon supprimé')).join(', ') : `${bad.length} salon(s)`;
      warnings.push(`le bot ne peut pas écrire (ou intégrer des liens) dans : ${names}.`);
    }
    return save(req, res, '/logs', {
      logs: {
        ...next,
        events,
        embeds: cur.embeds,
        ignoredChannelIds: knownChannels(guild, b.logIgnoredIds),
        ignoreBots: on(b.logIgnoreBots),
        hideAvatars: on(b.logHideAvatars),
      },
    }, warnings);
  });

  // ---------- Logs > Modération : historique ----------
  const PER_PAGE = 50;
  const historyUrl = (guild) => `${base(guild.id)}/history`;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const nextDay = (d) => new Date(Date.parse(`${d}T12:00:00Z`) + 86400_000).toISOString().slice(0, 10);
  // Minuit à Paris pour ce jour, en secondes (heure d'été comprise)
  function midnight(day) {
    const utc = Date.parse(`${day}T00:00:00Z`);
    if (Number.isNaN(utc)) return null;
    const local = Date.parse(`${new Date(utc).toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).replace(' ', 'T')}Z`);
    return (utc - (local - utc)) / 1000;
  }

  // Le détail d'une ligne, en texte (page et export CSV)
  function detailsOf(guild, r) {
    const out = [];
    if (r.action === 'mute' || r.action === 'ban') out.push(r.duration ? `Durée : ${m.formatDuration(r.duration)}` : 'Sans fin');
    if (r.channel_id) out.push(`Salon : #${guild.channels.cache.get(r.channel_id)?.name || 'supprimé'}`);
    if (r.amount && (r.action !== 'automod' || r.amount > 1)) out.push(r.action === 'reset' ? `${r.amount} infraction(s)` : `${r.amount} message(s)`);
    return out;
  }

  app.get('/guild/:guildId/moderation/history', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const { guild, query } = req;
      const q = (k, max = 100) => str(query[k]).trim().slice(0, max);
      const pick = (k, allowed) => (allowed.includes(q(k)) ? q(k) : '');
      const day = (k) => (DATE_RE.test(q(k)) && midnight(q(k)) !== null ? q(k) : '');
      const form = {
        member: q('member'), by: q('by'), text: q('text'), origin: pick('origin', ['manual', 'auto']), from: day('from'), to: day('to'),
        sort: pick('sort', ['old']), types: list(query.type).filter((t) => Object.hasOwn(journal.ACTIONS, t)),
      };
      const [userIds, moderatorIds] = await Promise.all([form.member ? findUserIds(guild, form.member) : null, form.by ? findUserIds(guild, form.by) : null]);
      const filters = {
        userIds, moderatorIds, actions: form.types, origin: form.origin, text: form.text, sort: form.sort,
        from: form.from ? midnight(form.from) : null, to: form.to ? midnight(nextDay(form.to)) : null, // « au » inclut toute la journée
      };

      if (query.format === 'csv') {
        const { rows } = journal.search(guild.id, filters, { limit: 10000 });
        // Un tableur exécute les cellules qui commencent par = + - @ : on les neutralise
        const cell = (v) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
        const lines = [['Date', 'Action', 'Membre', 'ID membre', 'Fait par', 'ID auteur', 'Origine', 'Raison', 'Détails', 'Message', 'Avertissement actif'].join(';')];
        for (const r of rows) {
          lines.push([
            fmtDate(r.created_at), journal.ACTIONS[r.action]?.label || r.action, r.user_id ? nameOf(guild, r.user_id) : '', r.user_id,
            r.moderator_id ? nameOf(guild, r.moderator_id) : '', r.moderator_id, r.auto ? 'Automatique' : 'Manuelle', r.reason, detailsOf(guild, r).join(' | '), r.content,
            r.action === 'warn' ? (r.active ? 'oui' : 'non') : '',
          ].map(cell).join(';'));
        }
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="logs-moderation-${guild.id}.csv"` });
        return res.send(`\ufeff${lines.join('\r\n')}`);
      }

      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) {
        if (k === 'types') v.forEach((t) => params.append('type', t));
        else if (v) params.set(k, v);
      }
      const url = (extra = {}) => {
        const p = new URLSearchParams(params);
        for (const [k, v] of Object.entries(extra)) p.set(k, v);
        const s = p.toString();
        return `${historyUrl(guild)}${s ? `?${s}` : ''}`;
      };

      const { stats } = journal.search(guild.id, filters, { limit: 0 });
      const pages = Math.max(1, Math.ceil(stats.total / PER_PAGE));
      const page = Math.min(pages, Math.max(1, Number.parseInt(query.page, 10) || 1));
      const { rows } = journal.search(guild.id, filters, { limit: PER_PAGE, offset: (page - 1) * PER_PAGE });
      const person = (id, key) => (id ? { name: nameOf(guild, id), avatar: avatarOf(guild, id), url: url({ [key]: id }) } : null);

      return res.render('mod-history', {
        guild: guildView(guild), active: 'modlogs', base: historyUrl(guild), settingsUrl: base(guild.id), enabled: m.loadConfig(guild.id).enabled,
        form, actions: journal.ACTIONS, stats,
        rows: rows.map((r) => ({
          id: r.infraction_id, a: journal.ACTIONS[r.action] || { label: r.action, icon: 'file-text' }, date: fmtDate(r.created_at), auto: Boolean(r.auto),
          member: person(r.user_id, 'member'), by: person(r.moderator_id, 'by'), reason: r.reason, details: detailsOf(guild, r), content: r.content,
          isWarn: r.action === 'warn', active: Boolean(r.active), userId: r.user_id,
        })),
        page, pages, query: new URLSearchParams([...params, ['page', String(page)]]).toString(),
        prevUrl: page > 1 ? url({ page: page - 1 }) : null, nextUrl: page < pages ? url({ page: page + 1 }) : null,
        csvUrl: url({ format: 'csv' }), filtered: params.size > 0,
        presets: [
          { label: 'Sanctions', url: `${historyUrl(guild)}?type=warn&type=mute&type=kick&type=ban` },
          { label: 'Avertissements', url: `${historyUrl(guild)}?type=warn` },
          { label: 'Auto-modération', url: `${historyUrl(guild)}?origin=auto` },
          { label: 'Fait par le staff', url: `${historyUrl(guild)}?origin=manual` },
        ],
      });
    } catch (err) {
      return next(err);
    }
  });

  // Retirer un avertissement depuis l'historique
  app.post('/guild/:guildId/moderation/history/unwarn', requireLogin, writeLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const { guild, body: b } = req;
      const id = Number(str(b.id));
      const userId = str(b.userId);
      const row = Number.isSafeInteger(id) && SNOWFLAKE.test(userId)
        ? await sanctions.unwarn(guild, userId, id, { moderator: { id: req.session.user.id } }) : null;
      setFlash(req, row ? 'success' : 'warning', row ? `Avertissement retiré à ${nameOf(guild, userId)} ✅` : 'Cet avertissement a déjà été retiré.');
      const back = new URLSearchParams(str(b.back).slice(0, 2000)).toString(); // retour à la même recherche
      res.redirect(`${historyUrl(guild)}${back ? `?${back}` : ''}`);
    } catch (err) {
      next(err);
    }
  });

  // ---------- Embed d'un log (mode avancé) ----------
  const embedUrl = (guild, key) => `${base(guild.id)}/logs/embed/${key}`;
  const labelOf = (key) => m.LOG_EVENTS.map((g) => g.events[key]).find(Boolean);
  const withKey = (req, res, next) => (m.LOG_KEYS.includes(req.params.key) ? next() : res.status(404).render('error', { message: 'Ce log n’existe pas.' }));

  app.get('/guild/:guildId/moderation/logs/embed/:key', requireLogin, requireGuildAdmin, withKey, (req, res) => {
    const { guild, params: { key } } = req;
    const cfg = m.loadConfig(guild.id);
    const custom = cfg.logs.embeds[key];
    res.render('mod-embed', {
      guild: guildView(guild), active: 'moderation', base: base(guild.id), url: embedUrl(guild, key), label: labelOf(key),
      embed: custom || embeds.defaultEmbed(key), custom: Boolean(custom), advanced: cfg.logs.advanced, limits: embeds.LIMITS,
      vars: embeds.varsOf(key).map((v) => ({ key: v, label: embeds.VARS[v].label })),
      samples: { ...embeds.sampleOf(key), serveur: guild.name },
      botName: guild.client.user.username,
    });
  });

  app.post('/guild/:guildId/moderation/logs/embed/:key', requireLogin, writeLimiter, requireGuildAdmin, withKey, async (req, res) => {
    const { guild, body: b, params: { key } } = req;
    const done = (type, text) => { setFlash(req, type, text); res.redirect(embedUrl(guild, key)); };
    const cfg = m.loadConfig(guild.id);
    if (b.do === 'reset') {
      delete cfg.logs.embeds[key];
      m.saveConfig(guild.id, cfg);
      return done('success', 'Embed par défaut rétabli.');
    }
    const [names, values, inline] = ['fieldName', 'fieldValue', 'fieldInline'].map((k) => list(b[k]));
    const embed = embeds.normalizeEmbed({
      title: str(b.title), color: str(b.color), description: str(b.description), footer: str(b.footer), header: on(b.header), thumbnail: on(b.thumbnail),
      fields: names.map((name, i) => ({ name, value: values[i], inline: inline[i] === '1' })),
    });
    if (!embed) return done('error', 'L’embed est vide : ajoute au moins un titre, un texte ou un champ.');
    cfg.logs.embeds[key] = embed;
    m.saveConfig(guild.id, cfg);
    if (b.do !== 'test') return done('success', 'Embed enregistré ✅');
    const user = await guild.client.users.fetch(req.session.user.id).catch(() => null);
    const sent = await modLogs.sendSample(guild, key, user);
    return sent.ok ? done('success', 'Embed enregistré et exemple envoyé dans le salon de ce log ✅') : done('warning', `Embed enregistré, mais l’exemple n’a pas été envoyé : ${sent.reason}`);
  });

  // ---------- Commandes ----------
  app.post('/guild/:guildId/moderation/commands', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    save(req, res, '/commands', { commands: Object.fromEntries(m.COMMAND_KEYS.map((k) => [k, on(req.body[`cmd_${k}`])])) });
  });
};
