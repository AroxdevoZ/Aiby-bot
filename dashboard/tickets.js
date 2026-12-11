// Pages du dashboard pour les tickets : réglages, panneau d'ouverture, catégories (avec formulaire) et derniers tickets.
// Tout ce qui arrive du formulaire est revérifié ici avant d'être enregistré.
const fs = require('node:fs');
const { ChannelType } = require('discord.js');
const tk = require('../modules/tickets');

const FILTERS = ['all', 'open', 'closed', 'deleted'];
const STATUS = {
  open: { label: 'Ouvert', cls: 'on' },
  closing: { label: 'Fermeture…', cls: 'soon' },
  closed: { label: 'Fermé', cls: 'off' },
  deleted: { label: 'Supprimé', cls: 'err' },
};

module.exports = function registerTicketRoutes(app, h) {
  const { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, nameOf, avatarOf, findUserIds } = h;
  const base = (gid) => `/guild/${gid}/tickets`;
  const catUrl = (gid, id) => `${base(gid)}/categories/${id}`;
  const dateFr = (s) => new Date(s * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });

  const sorted = (guild, types) => [...guild.channels.cache.values()]
    .filter((c) => types.includes(c.type))
    .sort((a, b) => a.rawPosition - b.rawPosition);
  const discordCategories = (guild) => sorted(guild, [ChannelType.GuildCategory]).map((c) => ({ id: c.id, name: c.name, count: c.children.cache.size }));
  const textChannels = (guild) => sorted(guild, [ChannelType.GuildText, ChannelType.GuildAnnouncement]).map((c) => ({ id: c.id, name: c.name }));
  const allRoles = (guild) => [...guild.roles.cache.values()]
    .filter((r) => r.id !== guild.id && !r.managed)
    .sort((a, b) => b.position - a.position)
    .map((r) => ({ id: r.id, name: r.name, color: r.hexColor !== '#000000' ? r.hexColor : null }));

  function loadCat(req, res, next) {
    const id = req.params.catId;
    const cat = /^\d{1,9}$/.test(id) ? tk.getCategory(Number(id)) : null;
    if (!cat || cat.guildId !== req.guild.id) return res.status(404).render('error', { message: 'Catégorie de ticket introuvable.' });
    req.cat = cat;
    next();
  }

  async function warm(guild, userIds) {
    const missing = [...new Set(userIds.filter(Boolean))].filter((id) => !guild.members.cache.has(id));
    for (let i = 0; i < missing.length; i += 100) await guild.members.fetch({ user: missing.slice(i, i + 100) }).catch(() => {});
  }

  // ---------- Page principale ----------
  app.get('/guild/:guildId/tickets', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const cfg = tk.loadConfig(guild.id);
      const filter = FILTERS.includes(req.query.filter) ? req.query.filter : 'all';
      const rows = tk.recentTickets(guild.id, filter, 30);
      await warm(guild, rows.flatMap((t) => [t.owner_id, t.claimed_by]));
      const chName = (id) => (id ? guild.channels.cache.get(id)?.name || null : null);
      const s = tk.stats(guild.id);
      const panelCh = cfg.panel.channelId ? guild.channels.cache.get(cfg.panel.channelId) : null;

      const categories = tk.listCategories(guild.id).map((c) => ({
        ...c,
        parentName: chName(c.parentId) || (chName(cfg.openCategoryId) ? `${chName(cfg.openCategoryId)} (par défaut)` : null),
        parentMissing: Boolean(c.parentId && !guild.channels.cache.has(c.parentId)),
      }));

      res.render('tickets', {
        guild: guildView(guild),
        active: 'tickets',
        base: base(guild.id),
        cfg,
        max: tk.MAX_CATEGORIES,
        categories,
        previewCats: categories.map((c) => ({ name: c.name, emoji: c.emoji && !c.emoji.startsWith('<') ? c.emoji : '', style: c.buttonStyle, description: c.description })),
        roles: allRoles(guild),
        staffOrder: tk.staffRoles(guild, cfg).map((r) => ({ id: r.id, name: r.name })),
        channels: textChannels(guild),
        dCategories: discordCategories(guild),
        panel: {
          published: Boolean(cfg.panel.messageId && panelCh),
          channelName: panelCh ? panelCh.name : null,
          url: cfg.panel.messageId && panelCh ? `https://discord.com/channels/${guild.id}/${panelCh.id}/${cfg.panel.messageId}` : null,
        },
        stats: {
          open: s.open || 0,
          waiting: s.waiting || 0,
          closed: s.closed || 0,
          total: s.total || 0,
          rating: s.ratings ? s.avg_rating.toFixed(2).replace('.', ',') : '—',
          ratings: s.ratings || 0,
        },
        filter,
        tickets: rows.map((t) => ({
          number: String(t.number).padStart(4, '0'),
          category: t.category_name,
          status: STATUS[t.status] || { label: t.status, cls: 'off' },
          owner: { name: nameOf(guild, t.owner_id), avatar: avatarOf(guild, t.owner_id) },
          claimer: t.claimed_by ? nameOf(guild, t.claimed_by) : null,
          channel: t.status !== 'deleted' ? chName(t.channel_id) : null,
          url: t.channel_id && t.status !== 'deleted' ? `https://discord.com/channels/${guild.id}/${t.channel_id}` : null,
          date: dateFr(t.created_at),
          stars: t.rating_stars,
        })),
        missing: tk.missingPermissions(guild),
        DEFAULT_TEMPLATE: tk.DEFAULT_TEMPLATE,
      });
    } catch (err) {
      next(err);
    }
  });

  // Interrupteur « Actif » du module
  app.post('/guild/:guildId/tickets/toggle', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const cfg = tk.loadConfig(req.guild.id);
    const on = req.body.enabled === 'on';
    tk.saveConfig(req.guild.id, { ...cfg, enabled: on });
    setFlash(req, 'success', on ? 'Tickets activés ✅' : 'Tickets désactivés : le panneau reste affiché mais n’ouvre plus de ticket.');
    res.redirect(base(req.guild.id));
  });

  // Réglages généraux
  app.post('/guild/:guildId/tickets/settings', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const b = req.body;
    const back = `${base(guild.id)}#reglages`;
    const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };
    const cfg = tk.loadConfig(guild.id);

    const staffRoleIds = list(b.staffRoleIds).filter((id) => SNOWFLAKE.test(id) && id !== guild.id && guild.roles.cache.has(id));
    if (staffRoleIds.length > 25) return fail('25 rôles staff maximum.');
    const catIds = new Set(discordCategories(guild).map((c) => c.id));
    const openCategoryId = str(b.openCategoryId);
    if (openCategoryId && !catIds.has(openCategoryId)) return fail('Catégorie des tickets ouverts invalide.');
    const closedCategoryId = str(b.closedCategoryId);
    if (closedCategoryId && !catIds.has(closedCategoryId)) return fail('Catégorie des tickets fermés invalide.');
    const textIds = new Set(textChannels(guild).map((c) => c.id));
    const logChannelId = str(b.logChannelId);
    if (logChannelId && !textIds.has(logChannelId)) return fail('Salon de logs invalide.');
    const transcriptChannelId = str(b.transcriptChannelId);
    if (transcriptChannelId && !textIds.has(transcriptChannelId)) return fail('Salon des transcripts invalide.');
    const nameTemplate = str(b.nameTemplate);
    if (nameTemplate.length > 90) return fail('Le nom des salons est limité à 90 caractères.');
    const maxOpen = Number(str(b.maxOpenPerUser) || 1);
    if (!Number.isInteger(maxOpen) || maxOpen < 1 || maxOpen > 10) return fail('Le nombre de tickets ouverts par membre doit être entre 1 et 10.');

    tk.saveConfig(guild.id, {
      ...cfg,
      staffRoleIds,
      openCategoryId: openCategoryId || null,
      closedCategoryId: closedCategoryId || null,
      logChannelId: logChannelId || null,
      transcriptChannelId: transcriptChannelId || null,
      nameTemplate: nameTemplate || tk.DEFAULT_TEMPLATE,
      maxOpenPerUser: maxOpen,
      claimLock: b.claimLock === 'on',
      rating: b.rating === 'on',
      transcriptOnDelete: b.transcriptOnDelete === 'on',
    });
    setFlash(req, staffRoleIds.length ? 'success' : 'warning',
      staffRoleIds.length ? 'Réglages enregistrés ✅' : 'Réglages enregistrés. Choisis au moins un rôle staff : sans lui, personne ne peut ouvrir de ticket.');
    res.redirect(back);
  });

  // Panneau d'ouverture : réglages, puis publication si demandé
  app.post('/guild/:guildId/tickets/panel', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const b = req.body;
      const back = `${base(guild.id)}#panneau`;
      const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };
      const cfg = tk.loadConfig(guild.id);

      const channelId = str(b.channelId);
      if (channelId && !textChannels(guild).some((c) => c.id === channelId)) return fail('Salon du panneau invalide.');
      const title = str(b.title);
      const description = str(b.description);
      if (title.length > 256) return fail('Le titre est limité à 256 caractères.');
      if (description.length > 4000) return fail('La description est limitée à 4000 caractères.');
      if (!title && !description) return fail('Donne au moins un titre ou une description au panneau.');
      const color = str(b.color);
      if (!/^#[0-9a-f]{6}$/i.test(color)) return fail('Couleur invalide.');
      const placeholder = str(b.placeholder);
      if (placeholder.length > 150) return fail('Le texte du menu est limité à 150 caractères.');

      tk.saveConfig(guild.id, {
        ...cfg,
        panel: {
          ...cfg.panel,
          channelId: channelId || null,
          style: b.style === 'select' ? 'select' : 'buttons',
          title, description, color,
          placeholder: placeholder || tk.DEFAULTS.panel.placeholder,
        },
      });

      if (b.action !== 'publish') {
        const r = await tk.refreshPanel(guild);
        setFlash(req, 'success', r.ok ? 'Panneau enregistré et mis à jour sur Discord ✅' : 'Panneau enregistré ✅ Clique sur « Publier » pour l’envoyer sur Discord.');
        return res.redirect(back);
      }
      if (!channelId) return fail('Choisis le salon où publier le panneau.');
      const r = await tk.publishPanel(guild, channelId);
      setFlash(req, r.ok ? 'success' : 'error', r.ok ? 'Panneau publié sur Discord ✅' : r.reason);
      res.redirect(back);
    } catch (err) {
      next(err);
    }
  });

  app.post('/guild/:guildId/tickets/panel/remove', requireLogin, writeLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      await tk.removePanel(req.guild);
      setFlash(req, 'success', 'Panneau retiré de Discord ✅ Les tickets déjà ouverts ne sont pas touchés.');
      res.redirect(`${base(req.guild.id)}#panneau`);
    } catch (err) {
      next(err);
    }
  });

  // ---------- Formulaire d'une catégorie ----------
  const QUESTION_SLOTS = Array.from({ length: tk.MAX_QUESTIONS }, (_, i) => i);

  function readCategoryForm(req) {
    const guild = req.guild;
    const b = req.body;
    const cfg = tk.loadConfig(guild.id);
    const values = {
      name: str(b.name),
      emoji: str(b.emoji),
      description: str(b.description),
      buttonStyle: str(b.buttonStyle),
      parentId: str(b.parentId),
      welcome: str(b.welcome),
      mentionRoleIds: list(b.mentionRoleIds),
      position: str(b.position),
      formEnabled: b.formEnabled === 'on',
      form: QUESTION_SLOTS.map((i) => ({
        label: str(b[`q${i}_label`]),
        placeholder: str(b[`q${i}_placeholder`]),
        style: ['paragraph', 'file'].includes(str(b[`q${i}_style`])) ? str(b[`q${i}_style`]) : 'short',
        required: b[`q${i}_required`] === 'on',
        minLength: str(b[`q${i}_min`]),
        maxLength: str(b[`q${i}_max`]),
        maxFiles: str(b[`q${i}_files`]),
        accept: str(b[`q${i}_accept`]) === 'all' ? 'all' : 'images',
      })),
    };
    const fail = (error) => ({ values, error });

    if (!values.name) return fail('Donne un nom à la catégorie.');
    if (values.name.length > 80) return fail('Le nom est limité à 80 caractères.');
    if (values.emoji && !tk.EMOJI_RE.test(values.emoji)) return fail('Emoji invalide : colle un emoji (😀) ou un emoji du serveur (<:nom:123…>).');
    if (values.description.length > 100) return fail('La description est limitée à 100 caractères.');
    if (!tk.BUTTON_STYLES[values.buttonStyle]) return fail('Couleur du bouton invalide.');
    if (values.parentId && !discordCategories(guild).some((c) => c.id === values.parentId)) return fail('Catégorie Discord invalide.');
    if (values.welcome.length > 2000) return fail('Le message d’accueil est limité à 2000 caractères.');
    const mentionRoleIds = values.mentionRoleIds.filter((id) => SNOWFLAKE.test(id) && cfg.staffRoleIds.includes(id));
    const position = values.position === '' ? 0 : Number(values.position);
    if (!Number.isInteger(position) || position < 0 || position > 999) return fail('L’ordre doit être un nombre entre 0 et 999.');

    const form = [];
    for (const [i, q] of values.form.entries()) {
      const filled = q.label || q.placeholder;
      if (!filled) continue;
      const n = i + 1;
      if (!q.label) return fail(`Question ${n} : écris l’intitulé.`);
      if (q.label.length > 45) return fail(`Question ${n} : l’intitulé est limité à 45 caractères (limite de Discord).`);
      if (q.placeholder.length > 100) return fail(`Question ${n} : le texte d’exemple est limité à 100 caractères.`);
      if (q.style === 'file') {
        const files = q.maxFiles === '' ? 3 : Number(q.maxFiles);
        if (!Number.isInteger(files) || files < 1 || files > tk.MAX_FILES) return fail(`Question ${n} : le nombre de fichiers doit être entre 1 et ${tk.MAX_FILES}.`);
        form.push({ label: q.label, placeholder: q.placeholder, style: 'file', required: q.required, maxFiles: files, accept: q.accept });
        continue;
      }
      const max = q.maxLength === '' ? (q.style === 'paragraph' ? tk.MAX_ANSWER : 200) : Number(q.maxLength);
      const min = q.minLength === '' ? 0 : Number(q.minLength);
      if (!Number.isInteger(max) || max < 1 || max > tk.MAX_ANSWER) return fail(`Question ${n} : la longueur maximum doit être entre 1 et ${tk.MAX_ANSWER}.`);
      if (!Number.isInteger(min) || min < 0 || min > max) return fail(`Question ${n} : la longueur minimum doit être entre 0 et la longueur maximum.`);
      form.push({ label: q.label, placeholder: q.placeholder, style: q.style, required: q.required, minLength: min, maxLength: max });
    }
    if (values.formEnabled && !form.length) return fail('Le formulaire est activé : ajoute au moins une question (ou désactive-le).');

    return {
      values,
      data: {
        name: values.name,
        emoji: values.emoji || null,
        description: values.description,
        buttonStyle: values.buttonStyle,
        parentId: values.parentId || null,
        welcome: values.welcome,
        mentionRoleIds,
        position,
        formEnabled: values.formEnabled,
        form,
      },
    };
  }

  function renderCategoryForm(req, res, { cat = null, values, status = 200, flash } = {}) {
    const guild = req.guild;
    const cfg = tk.loadConfig(guild.id);
    if (flash) res.locals.flash = flash;
    const staffIds = new Set(cfg.staffRoleIds);
    res.status(status).render('ticket-category', {
      guild: guildView(guild),
      active: 'tickets',
      base: base(guild.id),
      cat: cat ? { id: cat.id, name: cat.name } : null,
      values,
      slots: QUESTION_SLOTS,
      maxAnswer: tk.MAX_ANSWER,
      maxFiles: tk.MAX_FILES,
      dCategories: discordCategories(guild),
      staffRoles: allRoles(guild).filter((r) => staffIds.has(r.id)),
      DEFAULT_WELCOME: tk.DEFAULT_WELCOME,
    });
  }

  const emptyQuestion = () => ({ label: '', placeholder: '', style: 'short', required: true, minLength: '', maxLength: '', maxFiles: '3', accept: 'images' });
  const formValues = (form) => [...form.map((q) => ({
    ...emptyQuestion(), ...q,
    minLength: q.minLength ? String(q.minLength) : '',
    maxLength: q.style === 'file' ? '' : String(q.maxLength),
    maxFiles: String(q.maxFiles || 3),
  })),
    ...Array.from({ length: tk.MAX_QUESTIONS - form.length }, emptyQuestion)];

  app.get('/guild/:guildId/tickets/categories/new', requireLogin, requireGuildAdmin, (req, res) => {
    if (tk.countCategories(req.guild.id) >= tk.MAX_CATEGORIES) {
      setFlash(req, 'error', `Limite de ${tk.MAX_CATEGORIES} catégories atteinte (limite de Discord pour un panneau).`);
      return res.redirect(base(req.guild.id));
    }
    renderCategoryForm(req, res, {
      values: {
        name: '', emoji: '🎫', description: '', buttonStyle: 'primary', parentId: '', welcome: '',
        mentionRoleIds: [], position: String(tk.countCategories(req.guild.id)), formEnabled: false, form: formValues([]),
      },
    });
  });

  app.post('/guild/:guildId/tickets/categories/new', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const form = readCategoryForm(req);
      if (form.error) return renderCategoryForm(req, res, { values: form.values, status: 400, flash: { type: 'error', text: form.error } });
      if (tk.countCategories(guild.id) >= tk.MAX_CATEGORIES) {
        return renderCategoryForm(req, res, { values: form.values, status: 400, flash: { type: 'error', text: `Limite de ${tk.MAX_CATEGORIES} catégories atteinte.` } });
      }
      tk.createCategory(guild.id, form.data);
      const r = await tk.refreshPanel(guild);
      setFlash(req, 'success', `Catégorie « ${form.data.name} » créée ✅${r.ok ? ' Le panneau sur Discord a été mis à jour.' : ''}`);
      res.redirect(base(guild.id));
    } catch (err) {
      next(err);
    }
  });

  app.get('/guild/:guildId/tickets/categories/:catId', requireLogin, requireGuildAdmin, loadCat, (req, res) => {
    const c = req.cat;
    renderCategoryForm(req, res, {
      cat: c,
      values: {
        name: c.name, emoji: c.emoji || '', description: c.description, buttonStyle: c.buttonStyle, parentId: c.parentId || '',
        welcome: c.welcome, mentionRoleIds: c.mentionRoleIds, position: String(c.position), formEnabled: c.formEnabled, form: formValues(c.form),
      },
    });
  });

  app.post('/guild/:guildId/tickets/categories/:catId', requireLogin, strictLimiter, requireGuildAdmin, loadCat, async (req, res, next) => {
    try {
      const guild = req.guild;
      const form = readCategoryForm(req);
      if (form.error) return renderCategoryForm(req, res, { cat: req.cat, values: form.values, status: 400, flash: { type: 'error', text: form.error } });
      tk.updateCategory(req.cat.id, guild.id, form.data);
      const r = await tk.refreshPanel(guild);
      setFlash(req, 'success', `Modifications enregistrées ✅${r.ok ? ' Le panneau sur Discord a été mis à jour.' : ''}`);
      res.redirect(catUrl(guild.id, req.cat.id));
    } catch (err) {
      next(err);
    }
  });

  app.post('/guild/:guildId/tickets/categories/:catId/delete', requireLogin, writeLimiter, requireGuildAdmin, loadCat, async (req, res, next) => {
    try {
      const guild = req.guild;
      tk.deleteCategory(req.cat.id);
      const r = await tk.refreshPanel(guild);
      setFlash(req, 'success', `Catégorie « ${req.cat.name} » supprimée ✅ Les tickets déjà ouverts restent accessibles.${r.removed ? ' Plus aucune catégorie : le panneau a été retiré de Discord.' : ''}`);
      res.redirect(base(guild.id));
    } catch (err) {
      next(err);
    }
  });

  // ---------- Logs › Tickets ----------
  const logsUrl = (gid) => `/guild/${gid}/tickets/logs`;
  const LOGS_PER_PAGE = 50;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  async function logFilters(guild, query) {
    const q = (k, max = 100) => (typeof query[k] === 'string' ? query[k].trim().slice(0, max) : '');
    const day = (v) => (DATE_RE.test(v) ? Math.floor(new Date(`${v}T00:00:00`).getTime() / 1000) : null);
    const ticketRaw = q('ticket', 12).replace(/^n°|^#/i, '');
    const form = {
      member: q('member'),
      by: q('by'),
      ticket: /^\d{1,9}$/.test(ticketRaw) ? String(Number(ticketRaw)) : '',
      category: q('category', 80),
      types: list(query.type).filter((t) => tk.LOG_TYPES[t]),
      from: DATE_RE.test(q('from')) ? q('from') : '',
      to: DATE_RE.test(q('to')) ? q('to') : '',
      sort: q('sort') === 'old' ? 'old' : 'recent',
    };
    const filters = {
      types: form.types,
      number: form.ticket ? Number(form.ticket) : null,
      category: form.category,
      from: day(form.from),
      to: form.to ? day(form.to) + 86400 : null,
      sort: form.sort,
    };
    if (form.member) filters.ownerIds = (await findUserIds(guild, form.member)).concat('0'); // '0' : aucun résultat si personne ne correspond
    if (form.by) filters.actorIds = (await findUserIds(guild, form.by)).concat('0');
    return { form, filters };
  }

  app.get('/guild/:guildId/tickets/logs', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const { form, filters } = await logFilters(guild, req.query);
      const who = (id) => (id ? nameOf(guild, id) : '');

      if (req.query.format === 'csv') {
        const { rows } = tk.searchLogs(guild.id, filters, { limit: 10000 });
        const cell = (v) => {
          let x = v === null || v === undefined ? '' : String(v);
          if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; // un tableur exécuterait ces cellules
          return `"${x.replace(/"/g, '""')}"`;
        };
        const lines = [['Date', 'Ticket', 'Catégorie', 'Action', 'Membre (ticket)', 'Fait par', 'Cible', 'Note', 'Détails']];
        for (const r of rows) {
          lines.push([cell(dateFr(r.created_at)), cell(`n°${String(r.number).padStart(4, '0')}`), cell(r.category_name),
            cell(tk.LOG_TYPES[r.type]?.label || r.type), cell(who(r.owner_id)), cell(r.actor_id ? who(r.actor_id) : 'Automatique'),
            cell(who(r.target_id)), r.stars ?? '', cell((r.details || '').replace(/<@!?(\d+)>/g, (_, id) => `@${who(id)}`))]);
        }
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="logs-tickets-${guild.id}.csv"` });
        return res.send('﻿' + lines.map((l) => l.join(';')).join('\r\n'));
      }

      const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
      const { rows, stats } = tk.searchLogs(guild.id, filters, { limit: LOGS_PER_PAGE, offset: (page - 1) * LOGS_PER_PAGE });
      await warm(guild, rows.flatMap((r) => [r.owner_id, r.actor_id, r.target_id]));
      const pages = Math.max(1, Math.ceil(stats.total / LOGS_PER_PAGE));

      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) {
        if (k === 'types') v.forEach((t) => params.append('type', t));
        else if (v && !(k === 'sort' && v === 'recent')) params.set(k, v);
      }
      const withParams = (extra) => {
        const p = new URLSearchParams(params);
        for (const [k, v] of Object.entries(extra)) { if (v === null) p.delete(k); else p.set(k, v); }
        const x = p.toString();
        return `${logsUrl(guild.id)}${x ? `?${x}` : ''}`;
      };
      const person = (id) => (id ? { id, name: nameOf(guild, id), avatar: avatarOf(guild, id) } : null);
      const mentions = (t) => (t || '').replace(/<@!?(\d{17,20})>/g, (_, id) => `@${nameOf(guild, id)}`);

      const groups = {};
      for (const [key, t] of Object.entries(tk.LOG_TYPES)) (groups[t.group] = groups[t.group] || []).push([key, t]);

      res.render('ticket-logs', {
        guild: guildView(guild),
        active: 'ticketlogs',
        base: logsUrl(guild.id),
        ticketsUrl: base(guild.id),
        form,
        groups,
        rows: rows.map((r) => ({
          id: r.id,
          type: r.type,
          t: tk.LOG_TYPES[r.type] || { label: r.type, icon: 'hash' },
          date: dateFr(r.created_at),
          number: String(r.number).padStart(4, '0'),
          ticketLink: withParams({ ticket: String(r.number), page: null }),
          category: r.category_name,
          owner: person(r.owner_id),
          ownerLink: r.owner_id ? withParams({ member: r.owner_id, page: null }) : null,
          actor: person(r.actor_id),
          actorSelf: Boolean(r.actor_id && r.actor_id === r.owner_id),
          actorLink: r.actor_id ? withParams({ by: r.actor_id, page: null }) : null,
          target: person(r.target_id),
          stars: r.stars,
          details: mentions(r.details),
          transcript: r.transcript && fs.existsSync(tk.transcriptPath(r.transcript) || '') ? `${logsUrl(guild.id)}/${r.id}/transcript` : null,
        })),
        stats: {
          total: stats.total || 0,
          tickets: stats.tickets || 0,
          opened: stats.opened || 0,
          closed: stats.closed || 0,
          avg: stats.ratings ? stats.avg_stars.toFixed(2).replace('.', ',') : '—',
        },
        page,
        pages,
        prevUrl: page > 1 ? withParams({ page: String(page - 1) }) : null,
        nextUrl: page < pages ? withParams({ page: String(page + 1) }) : null,
        csvUrl: withParams({ format: 'csv', page: null }),
        filtered: params.toString() !== '',
        presets: [
          { label: '🎫 Ouvertures', url: `${logsUrl(guild.id)}?type=open` },
          { label: '⭐ Notes', url: `${logsUrl(guild.id)}?type=rating` },
          { label: '🆘 Demandes d’aide', url: `${logsUrl(guild.id)}?type=help` },
          { label: '🔁 Transferts', url: `${logsUrl(guild.id)}?type=transfer` },
          { label: '📄 Transcripts', url: `${logsUrl(guild.id)}?type=transcript&type=delete` },
        ],
      });
    } catch (err) {
      next(err);
    }
  });

  // Transcript enregistré : affiché dans un bac à sable (aucun script, aucun accès au dashboard)
  app.get('/guild/:guildId/tickets/logs/:logId/transcript', requireLogin, requireGuildAdmin, (req, res) => {
    const id = /^\d{1,12}$/.test(req.params.logId) ? Number(req.params.logId) : 0;
    const row = id ? tk.getLog(id) : null;
    const file = row && row.guild_id === req.guild.id ? tk.transcriptPath(row.transcript) : null;
    if (!file || !fs.existsSync(file)) return res.status(404).render('error', { message: 'Transcript introuvable (supprimé ou plus vieux d’un an).' });
    const name = `transcript-ticket-${String(row.number).padStart(4, '0')}.html`;
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src https: data:; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `${req.query.download ? 'attachment' : 'inline'}; filename="${name}"`,
    });
    res.sendFile(file);
  });
};
