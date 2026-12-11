// Pages du dashboard pour la notation du staff : réglages, classement et détail des notes.
// Tout ce qui arrive du formulaire est revérifié ici avant d'être enregistré.
const sr = require('../modules/staffRating');

const PER_PAGE = 25;

module.exports = function registerStaffRatingRoutes(app, h) {
  const { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, nameOf, avatarOf, channelPicker } = h;
  const base = (gid) => `/guild/${gid}/staff`;
  const memberUrl = (gid, uid) => `${base(gid)}/member/${uid}`;
  const dateFr = (s) => new Date(s * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });

  // Récupère d'un coup les membres absents du cache (noms et avatars à jour)
  async function warm(guild, userIds) {
    const missing = [...new Set(userIds)].filter((id) => !guild.members.cache.has(id));
    for (let i = 0; i < missing.length; i += 100) {
      await guild.members.fetch({ user: missing.slice(i, i + 100) }).catch(() => {});
    }
  }

  const person = (guild, id) => ({ id, name: nameOf(guild, id), avatar: avatarOf(guild, id) });

  const ratingView = (guild, r) => ({
    id: r.id,
    stars: r.stars,
    comment: r.comment,
    source: r.source,
    ticketId: r.ticket_id,
    channel: r.channel_id ? guild.channels.cache.get(r.channel_id)?.name || null : null,
    date: dateFr(r.created_at),
    rater: person(guild, r.rater_id),
    staff: person(guild, r.staff_id),
  });

  // ---------- Page principale ----------
  app.get('/guild/:guildId/staff', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const cfg = sr.loadConfig(guild.id);
      const board = sr.leaderboard(guild.id, cfg.minVotes);
      const recent = sr.recentRatings(guild.id, 10);
      await warm(guild, [...board.map((r) => r.staff_id), ...recent.flatMap((r) => [r.staff_id, r.rater_id])]);

      const isStaffNow = (id) => sr.isStaff(guild.members.cache.get(id), cfg);
      const t = sr.totals(guild.id);

      res.render('staff', {
        guild: guildView(guild),
        active: 'staff',
        base: base(guild.id),
        cfg,
        maxCooldown: sr.MAX_COOLDOWN_HOURS,
        roles: [...guild.roles.cache.values()]
          .filter((r) => r.id !== guild.id && !r.managed)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name })),
        channels: channelPicker(guild),
        board: board.map((r) => ({
          ...person(guild, r.staff_id),
          rank: r.rank,
          count: r.count,
          avg: r.avg,
          avgText: sr.avgText(r.avg),
          stillStaff: isStaffNow(r.staff_id),
          href: memberUrl(guild.id, r.staff_id),
        })),
        recent: recent.map((r) => ({ ...ratingView(guild, r), href: memberUrl(guild.id, r.staff_id) })),
        totals: { count: t.count, staff: t.staff, avgText: t.count ? sr.avgText(t.avg) : '—' },
      });
    } catch (err) {
      next(err);
    }
  });

  // Interrupteur « Actif » du module
  app.post('/guild/:guildId/staff/toggle', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const cfg = sr.loadConfig(req.guild.id);
    const on = req.body.enabled === 'on';
    sr.saveConfig(req.guild.id, { ...cfg, enabled: on });
    setFlash(req, 'success', on ? 'Notation du staff activée ✅' : 'Notation du staff désactivée.');
    res.redirect(base(req.guild.id));
  });

  // Réglages
  app.post('/guild/:guildId/staff', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const b = req.body;
    const back = `${base(guild.id)}#reglages`;
    const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };
    const cfg = sr.loadConfig(guild.id);

    const staffRoleIds = list(b.staffRoleIds).filter((id) => SNOWFLAKE.test(id) && id !== guild.id && guild.roles.cache.has(id));
    const allowedChannels = new Set(channelPicker(guild).map((c) => c.id));
    const channelIds = list(b.channelIds).filter((id) => SNOWFLAKE.test(id) && allowedChannels.has(id));
    if (staffRoleIds.length > 25) return fail('25 rôles staff maximum.');
    if (channelIds.length > 100) return fail('100 salons maximum.');

    const cooldownHours = str(b.cooldownHours) === '' ? 0 : Number(str(b.cooldownHours));
    if (!Number.isInteger(cooldownHours) || cooldownHours < 0 || cooldownHours > sr.MAX_COOLDOWN_HOURS) {
      return fail(`Le délai entre deux notes doit être entre 0 et ${sr.MAX_COOLDOWN_HOURS} heures.`);
    }
    const minVotes = Number(str(b.minVotes) || 1);
    if (!Number.isInteger(minVotes) || minVotes < 1 || minVotes > 100) return fail('Le nombre de notes minimum doit être entre 1 et 100.');

    sr.saveConfig(guild.id, {
      ...cfg,
      staffRoleIds,
      channelIds,
      cooldownHours,
      minVotes,
      comments: b.comments === 'on',
      ticket: cfg.ticket, // réglé dans la page Tickets
    });
    setFlash(req, 'success', staffRoleIds.length ? 'Réglages enregistrés ✅' : 'Réglages enregistrés. Choisis au moins un rôle staff pour que les membres puissent noter.');
    res.redirect(back);
  });

  // ---------- Détail d'un membre du staff ----------
  app.get('/guild/:guildId/staff/member/:userId', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const uid = req.params.userId;
      if (!SNOWFLAKE.test(uid)) return res.status(404).render('error', { message: 'Membre introuvable.' });

      const cfg = sr.loadConfig(guild.id);
      const s = sr.summary(guild.id, uid);
      const pages = Math.max(1, Math.ceil(s.count / PER_PAGE));
      const page = Math.min(Math.max(1, Number.parseInt(req.query.page, 10) || 1), pages);
      const rows = sr.listRatings(guild.id, uid, PER_PAGE, (page - 1) * PER_PAGE);
      await warm(guild, [uid, ...rows.map((r) => r.rater_id)]);

      const member = guild.members.cache.get(uid);
      if (!member && !s.count) return res.status(404).render('error', { message: 'Ce membre n’a aucune note sur ce serveur.' });

      const board = sr.leaderboard(guild.id, cfg.minVotes);
      const pos = board.find((r) => r.staff_id === uid);
      const url = (p) => `${memberUrl(guild.id, uid)}?page=${p}`;

      res.render('staff-member', {
        guild: guildView(guild),
        active: 'staff',
        base: base(guild.id),
        staff: { ...person(guild, uid), stillStaff: sr.isStaff(member, cfg) },
        s: { ...s, avgText: s.count ? sr.avgText(s.avg) : '—', stars: sr.starsFromAvg(s.avg) },
        rank: pos ? pos.rank : null,
        rankTotal: board.length,
        rows: rows.map((r) => ratingView(guild, r)),
        page,
        pages,
        prevUrl: page > 1 ? url(page - 1) : null,
        nextUrl: page < pages ? url(page + 1) : null,
      });
    } catch (err) {
      next(err);
    }
  });

  // Supprimer une note (abus, erreur…)
  app.post('/guild/:guildId/staff/rating/:id/delete', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const id = /^\d{1,12}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const rating = id ? sr.getRating(id) : null;
    if (!rating || rating.guild_id !== guild.id) {
      setFlash(req, 'error', 'Note introuvable.');
      return res.redirect(base(guild.id));
    }
    sr.deleteRating(guild.id, id);
    setFlash(req, 'success', 'Note supprimée ✅');
    res.redirect(memberUrl(guild.id, rating.staff_id));
  });
};
