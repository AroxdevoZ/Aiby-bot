// Pages du dashboard pour les sondages : réglages (commandes, rôles, apparence, résultats)
// et logs (chaque sondage avec qui a voté pour quelle réponse).
// Tout ce qui arrive du formulaire est revérifié ici avant d'être enregistré.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const polls = require('../modules/polls');

const PER_PAGE = 15;

module.exports = function registerPollRoutes(app, h) {
  const { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, nameOf, avatarOf, findUserIds } = h;
  const base = (gid) => `/guild/${gid}/polls`;
  const logsUrl = (gid) => `${base(gid)}/logs`;
  const dateFr = (s) => (s ? new Date(s * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }) : '');

  async function warm(guild, userIds) {
    const missing = [...new Set(userIds)].filter((id) => id && !guild.members.cache.has(id));
    for (let i = 0; i < missing.length; i += 100) {
      await guild.members.fetch({ user: missing.slice(i, i + 100) }).catch(() => {});
    }
  }

  const person = (guild, id) => ({ id, name: nameOf(guild, id), avatar: avatarOf(guild, id) });

  // Les emojis personnalisés s'affichent en image dans l'aperçu et les logs
  const emojiView = (e) => {
    const m = typeof e === 'string' && e.match(/^<(a?):([\w~]{2,32}):(\d{17,20})>$/);
    return m
      ? { raw: e, img: `https://cdn.discordapp.com/emojis/${m[3]}.${m[1] ? 'gif' : 'png'}?size=64`, name: m[2] }
      : { raw: e, text: e };
  };

  // Emojis personnalisés du serveur proposés dans le sélecteur
  const serverEmojis = (guild) => [...guild.emojis.cache.values()]
    .filter((e) => e.available !== false)
    .slice(0, 200)
    .map((e) => ({ raw: `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`, img: e.imageURL({ size: 64 }), name: e.name }));

  // ---------- Réglages ----------
  app.get('/guild/:guildId/polls', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const cfg = polls.loadConfig(guild.id);
    res.render('polls', {
      guild: guildView(guild),
      active: 'polls',
      base: base(guild.id),
      logsUrl: logsUrl(guild.id),
      newUrl: `${base(guild.id)}/new`,
      cfg,
      commands: Object.entries(polls.COMMANDS).map(([name, description]) => ({ name, description, on: cfg.commands[name] })),
      roles: [...guild.roles.cache.values()]
        .filter((r) => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name, color: r.hexColor !== '#000000' ? r.hexColor : null })),
      emojis: cfg.emojis.map(emojiView),
      defaultEmojis: polls.DEFAULT_EMOJIS,
      serverEmojis: serverEmojis(guild),
      limits: polls.LIMITS,
      totals: polls.totals(guild.id),
      openPolls: polls.listOpen(guild.id).map((p) => {
        const r = polls.results(p);
        const channel = guild.channels.cache.get(p.channel_id);
        return {
          id: p.id,
          question: p.question,
          url: `${base(guild.id)}/${p.id}`,
          channel: channel ? channel.name : null,
          options: p.options.length,
          multiple: p.multiple,
          voters: r.voters,
          votes: r.totalVotes,
          leader: r.max > 0 ? p.options[r.counts.indexOf(r.max)] : null,
          leaderPct: r.max > 0 ? polls.fmtPct(r.percents[r.counts.indexOf(r.max)]) : null,
          endsAt: p.ends_at ? dateFr(Math.floor(p.ends_at / 1000)) : '',
          maxVoters: p.max_voters,
        };
      }),
      botName: guild.members.me?.displayName || 'Aiby',
      botAvatar: guild.members.me?.displayAvatarURL({ extension: 'png', size: 64 }) || null,
    });
  });

  // Interrupteur « Actif » du module
  app.post('/guild/:guildId/polls/toggle', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const cfg = polls.loadConfig(req.guild.id);
    const on = req.body.enabled === 'on';
    polls.saveConfig(req.guild.id, { ...cfg, enabled: on }, req.guild);
    setFlash(req, 'success', on ? 'Sondages activés ✅' : 'Sondages désactivés : /sondage et /sondage-fin ne répondent plus.');
    res.redirect(base(req.guild.id));
  });

  app.post('/guild/:guildId/polls', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const b = req.body;
    const fail = (text, anchor = '') => { setFlash(req, 'error', text); return res.redirect(`${base(guild.id)}${anchor}`); };
    const cfg = polls.loadConfig(guild.id);
    const L = polls.LIMITS;

    // Commandes
    const commands = Object.fromEntries(Object.keys(polls.COMMANDS).map((name) => [name, b[`cmd_${name}`] === 'on']));

    // Rôles
    const roleMode = b.roleMode === 'allow' ? 'allow' : 'deny';
    const roleIds = [...new Set(list(b.roleIds))].filter((id) => SNOWFLAKE.test(id) && id !== guild.id && guild.roles.cache.has(id));
    if (roleIds.length > 50) return fail('50 rôles maximum.', '#roles');

    // Textes et couleurs
    const field = (name, max, label, anchor) => {
      const v = typeof b[name] === 'string' ? b[name].replace(/\r\n/g, '\n').trim() : '';
      if (v.length > max) throw Object.assign(new Error(`« ${label} » : ${max} caractères maximum.`), { anchor });
      return v;
    };
    const hex = (name, fallback) => (/^#[0-9a-f]{6}$/i.test(str(b[name])) ? str(b[name]).toLowerCase() : fallback);

    // Emojis : un par réponse, Unicode ou emoji de ce serveur
    const emojis = [];
    const badEmojis = [];
    for (let i = 0; i < polls.DEFAULT_EMOJIS.length; i += 1) {
      const v = str(b[`emoji${i}`]);
      if (!v) emojis.push(polls.DEFAULT_EMOJIS[i]);
      else if (polls.validEmoji(v, guild)) emojis.push(v);
      else { emojis.push(polls.DEFAULT_EMOJIS[i]); badEmojis.push(i + 1); }
    }
    if (new Set(emojis).size !== emojis.length) return fail('Chaque réponse doit avoir un emoji différent.', '#message');

    let message;
    let results;
    try {
      message = {
        content: field('msgContent', L.content, 'Texte au-dessus du sondage', '#message'),
        title: field('msgTitle', L.title, 'Titre du sondage', '#message'),
        color: hex('msgColor', cfg.message.color),
        showAuthor: b.msgShowAuthor === 'on',
        footer: field('msgFooter', L.footer, 'Pied du sondage', '#message'),
      };
      results = {
        enabled: b.resEnabled === 'on',
        content: field('resContent', L.content, 'Texte au-dessus des résultats', '#resultats'),
        title: field('resTitle', L.title, 'Titre des résultats', '#resultats'),
        description: field('resDescription', L.description, 'Texte des résultats', '#resultats'),
        color: hex('resColor', cfg.results.color),
      };
    } catch (err) {
      return fail(err.message, err.anchor);
    }

    polls.saveConfig(guild.id, { ...cfg, commands, roleMode, roleIds, message, results, emojis }, guild);

    if (badEmojis.length) {
      setFlash(req, 'warning', `Réglages enregistrés, mais ces emojis n’étaient pas valables et ont été remis par défaut : réponse(s) ${badEmojis.join(', ')}. Utilise un emoji Unicode ou un emoji de ce serveur.`);
    } else if (roleMode === 'allow' && !roleIds.length) {
      setFlash(req, 'success', 'Réglages enregistrés ✅ (aucun rôle choisi : tout le monde peut voter).');
    } else {
      setFlash(req, 'success', 'Réglages enregistrés ✅');
    }
    res.redirect(base(guild.id));
  });

  // ---------- Créer / modifier un sondage depuis le dashboard ----------
  const POSTABLE = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
  const NEEDED = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
  const pollUrl = (gid, id) => `${base(gid)}/${id}`;

  // Salons où le bot peut publier
  function postableChannels(guild) {
    const me = guild.members.me;
    return [...guild.channels.cache.values()]
      .filter((c) => POSTABLE.includes(c.type) && me && c.permissionsFor(me)?.has(NEEDED))
      .sort((a, b) => (a.parent?.rawPosition ?? -1) - (b.parent?.rawPosition ?? -1) || a.rawPosition - b.rawPosition)
      .map((c) => ({ id: c.id, name: c.name, category: c.parent?.name || null }));
  }

  // Sondage en cours de ce serveur (null sinon)
  function findPoll(guild, raw) {
    if (!/^\d{1,12}$/.test(String(raw))) return null;
    const poll = polls.getPoll(Number(raw));
    return poll && poll.guild_id === guild.id ? poll : null;
  }

  // Valeurs du formulaire à partir d'un sondage existant
  function valuesFromPoll(poll, cfg) {
    const counts = polls.results(poll).counts;
    return {
      channelId: poll.channel_id,
      question: poll.question,
      answers: poll.options.map((text, i) => ({ id: String(i), text, emoji: polls.emojiFor(poll, cfg, i), votes: counts[i] })),
      mode: poll.multiple ? 'multiple' : 'unique',
      duration: poll.ends_at ? 'keep' : '',
      participants: poll.max_voters ? String(poll.max_voters) : '',
    };
  }

  function renderForm(req, res, { poll = null, values = null, status = 200, flash = null } = {}) {
    const guild = req.guild;
    const cfg = polls.loadConfig(guild.id);
    if (flash) res.locals.flash = flash;
    const channels = postableChannels(guild);
    const v = values || (poll ? valuesFromPoll(poll, cfg) : {
      channelId: '',
      question: '',
      answers: [{ id: '', text: '', emoji: cfg.emojis[0] }, { id: '', text: '', emoji: cfg.emojis[1] }],
      mode: 'unique',
      duration: '',
      participants: '',
    });
    let pollInfo = null;
    if (poll) {
      const r = polls.results(poll);
      const channel = guild.channels.cache.get(poll.channel_id);
      pollInfo = {
        id: poll.id,
        channel: channel ? channel.name : null,
        url: poll.message_id ? `https://discord.com/channels/${guild.id}/${poll.channel_id}/${poll.message_id}` : null,
        author: nameOf(guild, poll.author_id),
        created: dateFr(poll.created_at),
        endsAt: poll.ends_at ? dateFr(Math.floor(poll.ends_at / 1000)) : '',
        voters: r.voters,
        votes: r.totalVotes,
        closeUrl: `${pollUrl(guild.id, poll.id)}/close`,
        deleteUrl: `${pollUrl(guild.id, poll.id)}/delete`,
        logsUrl: `${logsUrl(guild.id)}?q=${encodeURIComponent(poll.question.slice(0, 60))}`,
      };
    }
    res.status(status).render('poll-create', {
      guild: guildView(guild),
      active: 'polls',
      base: base(guild.id),
      action: poll ? pollUrl(guild.id, poll.id) : `${base(guild.id)}/new`,
      logsUrl: logsUrl(guild.id),
      editing: Boolean(poll),
      poll: pollInfo,
      cfg,
      values: { ...v, answers: v.answers.map((a) => ({ ...a, view: emojiView(a.emoji) })) },
      channels,
      channelGroups: channels.reduce((groups, c) => {
        const last = groups[groups.length - 1];
        if (last && last.category === c.category) last.channels.push(c);
        else groups.push({ category: c.category, channels: [c] });
        return groups;
      }, []),
      durations: polls.DURATIONS,
      defaultEmojis: cfg.emojis,
      serverEmojis: serverEmojis(guild),
      maxOptions: polls.MAX_OPTIONS,
      maxOption: polls.MAX_OPTION_LENGTH,
      maxQuestion: polls.MAX_QUESTION_LENGTH,
      maxVoters: polls.MAX_VOTERS_LIMIT,
      botName: guild.members.me?.displayName || 'Aiby',
      preview: {
        content: cfg.message.content, title: cfg.message.title,
        color: cfg.message.color, footer: cfg.message.footer, showAuthor: cfg.message.showAuthor,
      },
    });
  }

  // Lit et vérifie le formulaire. Retourne { values, error } ou { values, data }.
  function readForm(req, guild, poll) {
    const b = req.body;
    const cfg = polls.loadConfig(guild.id);
    const texts = list(b.answer);
    const emojis = list(b.answerEmoji);
    const ids = list(b.answerId);
    const known = poll ? valuesFromPoll(poll, cfg).answers : [];
    const rows = texts.map((t, i) => {
      const id = poll && /^\d{1,2}$/.test(str(ids[i])) && Number(ids[i]) < poll.options.length ? str(ids[i]) : '';
      return { id, text: t.replace(/\s+/g, ' ').trim(), emoji: str(emojis[i]), votes: id ? known[Number(id)].votes : 0 };
    });
    const values = {
      channelId: poll ? poll.channel_id : str(b.channelId),
      question: str(b.question).replace(/\s+/g, ' '),
      answers: rows.length ? rows : [{ id: '', text: '', emoji: cfg.emojis[0] }],
      mode: b.mode === 'multiple' ? 'multiple' : 'unique',
      duration: str(b.duration),
      participants: str(b.participants),
    };
    const fail = (error) => ({ values, error });

    if (!values.question) return fail('Écris la question du sondage.');
    if (values.question.length > polls.MAX_QUESTION_LENGTH) return fail(`La question fait ${polls.MAX_QUESTION_LENGTH} caractères maximum.`);

    const filled = rows.filter((r) => r.text);
    if (filled.length < 2) return fail('Il faut au moins 2 réponses.');
    if (filled.length > polls.MAX_OPTIONS) return fail(`${polls.MAX_OPTIONS} réponses maximum.`);
    const long = filled.find((r) => r.text.length > polls.MAX_OPTION_LENGTH);
    if (long) return fail(`La réponse « ${long.text.slice(0, 40)}… » est trop longue (${polls.MAX_OPTION_LENGTH} caractères maximum).`);
    if (new Set(filled.map((r) => r.text.toLowerCase())).size !== filled.length) return fail('Deux réponses sont identiques.');
    const sources = filled.map((r) => (r.id === '' ? null : Number(r.id)));
    if (new Set(sources.filter((x) => x !== null)).size !== sources.filter((x) => x !== null).length) return fail('Une réponse apparaît deux fois : recharge la page.');

    const chosen = filled.map((r, i) => r.emoji || cfg.emojis[i] || polls.DEFAULT_EMOJIS[i]);
    const bad = chosen.findIndex((e) => !polls.validEmoji(e, guild));
    if (bad !== -1) return fail(`L’emoji de la réponse ${bad + 1} n’est pas valable : choisis-le dans la liste.`);
    if (new Set(chosen).size !== chosen.length) return fail('Chaque réponse doit avoir un emoji différent.');

    // Fin : « keep » garde la date actuelle, une durée repart de maintenant
    let endsAt = null;
    if (values.duration === 'keep' && poll) endsAt = poll.ends_at;
    else if (values.duration) {
      const minutes = Number(values.duration);
      if (!polls.DURATIONS.some((d) => d.value === minutes)) return fail('Durée invalide.');
      endsAt = Date.now() + minutes * 60_000;
    }
    let maxVoters = null;
    if (values.participants) {
      maxVoters = Number(values.participants);
      if (!Number.isInteger(maxVoters) || maxVoters < 1 || maxVoters > polls.MAX_VOTERS_LIMIT) {
        return fail(`Le nombre de participants doit être entre 1 et ${polls.MAX_VOTERS_LIMIT}.`);
      }
    }
    return {
      values,
      data: {
        question: values.question,
        options: filled.map((r) => r.text),
        emojis: chosen,
        sources,
        multiple: values.mode === 'multiple',
        endsAt,
        maxVoters,
      },
    };
  }

  app.get('/guild/:guildId/polls/new', requireLogin, requireGuildAdmin, (req, res) => renderForm(req, res));

  app.post('/guild/:guildId/polls/new', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const { values, error, data } = readForm(req, guild, null);
      const fail = (text) => renderForm(req, res, { values, status: 400, flash: { type: 'error', text } });
      if (error) return fail(error);
      const channel = postableChannels(guild).some((c) => c.id === values.channelId) ? guild.channels.cache.get(values.channelId) : null;
      if (!channel) return fail('Choisis un salon où Aiby peut écrire (voir, envoyer des messages et intégrer des liens).');

      const poll = polls.createPoll({
        guildId: guild.id,
        channelId: channel.id,
        authorId: req.session.user.id,
        botId: guild.client.user.id,
        question: data.question,
        options: data.options,
        multiple: data.multiple,
        durationMinutes: data.endsAt ? Math.round((data.endsAt - Date.now()) / 60_000) : null,
        maxVoters: data.maxVoters,
        emojis: data.emojis,
      });
      try {
        const message = await channel.send(await polls.render(poll, guild, { withContent: true }));
        polls.setMessageId(poll.id, message.id);
      } catch (err) {
        polls.deletePoll(poll.id);
        console.error('[sondages] publication depuis le dashboard :', err.message);
        return fail(`Discord a refusé la publication : ${err.message}`);
      }
      setFlash(req, 'success', `Sondage publié dans #${channel.name} ✅ Tu peux le modifier ici tant qu'il est en cours.`);
      res.redirect(pollUrl(guild.id, poll.id));
    } catch (err) {
      next(err);
    }
  });

  // Page « Configurer » d'un sondage en cours
  app.get('/guild/:guildId/polls/:pollId', requireLogin, requireGuildAdmin, (req, res, next) => {
    const poll = findPoll(req.guild, req.params.pollId);
    if (!/^\d{1,12}$/.test(req.params.pollId)) return next();
    if (!poll) return res.status(404).render('error', { message: 'Sondage introuvable.' });
    if (poll.ended) {
      setFlash(req, 'warning', 'Ce sondage est terminé : il ne peut plus être modifié. Ses votes restent dans les logs.');
      return res.redirect(`${logsUrl(req.guild.id)}?q=${encodeURIComponent(poll.question.slice(0, 60))}`);
    }
    return renderForm(req, res, { poll });
  });

  app.post('/guild/:guildId/polls/:pollId', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      if (!/^\d{1,12}$/.test(req.params.pollId)) return next();
      const guild = req.guild;
      const poll = findPoll(guild, req.params.pollId);
      if (!poll) return res.status(404).render('error', { message: 'Sondage introuvable.' });
      if (poll.ended) {
        setFlash(req, 'warning', 'Ce sondage vient de se terminer : les modifications n’ont pas été enregistrées.');
        return res.redirect(logsUrl(guild.id));
      }
      const { values, error, data } = readForm(req, guild, poll);
      if (error) return renderForm(req, res, { poll, values, status: 400, flash: { type: 'error', text: error } });

      const result = polls.updatePoll(poll.id, data);
      if (!result) {
        setFlash(req, 'warning', 'Ce sondage vient de se terminer : les modifications n’ont pas été enregistrées.');
        return res.redirect(logsUrl(guild.id));
      }
      const sync = await polls.refreshMessage(poll.id, guild).catch((err) => ({ ok: false, err }));
      const notes = [];
      if (result.removed) notes.push(`${result.removed} vote(s) des réponses supprimées ont été retirés`);
      if (result.trimmed) notes.push(`${result.trimmed} vote(s) en trop retirés (passage en choix unique : chacun garde son premier vote)`);
      if (sync.closed) {
        setFlash(req, 'success', `Modifications enregistrées. Le nombre de participants était déjà atteint : le sondage est terminé.${notes.length ? ` ${notes.join(' ; ')}.` : ''}`);
        return res.redirect(logsUrl(guild.id));
      }
      if (!sync.ok) {
        setFlash(req, 'warning', `Modifications enregistrées, mais le message Discord n’a pas pu être mis à jour (supprimé ou salon inaccessible). Il se mettra à jour au prochain vote s’il existe encore.${notes.length ? ` ${notes.join(' ; ')}.` : ''}`);
      } else {
        setFlash(req, 'success', `Sondage modifié ✅ Le message sur Discord est à jour.${notes.length ? ` ${notes.join(' ; ')}.` : ''}`);
      }
      return res.redirect(pollUrl(guild.id, poll.id));
    } catch (err) {
      return next(err);
    }
  });

  app.post('/guild/:guildId/polls/:pollId/close', requireLogin, writeLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const poll = findPoll(req.guild, req.params.pollId);
      if (!poll) return res.status(404).render('error', { message: 'Sondage introuvable.' });
      const ended = await polls.closeFromDashboard(poll.id, req.guild, req.session.user.id);
      setFlash(req, ended ? 'success' : 'warning', ended
        ? `Sondage « ${poll.question} » clôturé 🏁 Les résultats ont été annoncés sur Discord.`
        : 'Ce sondage était déjà terminé.');
      return res.redirect(`${logsUrl(req.guild.id)}?q=${encodeURIComponent(poll.question.slice(0, 60))}`);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/guild/:guildId/polls/:pollId/delete', requireLogin, writeLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const poll = findPoll(req.guild, req.params.pollId);
      if (!poll) return res.status(404).render('error', { message: 'Sondage introuvable.' });
      await polls.deleteFromDashboard(poll.id, req.guild);
      setFlash(req, 'success', `Sondage « ${poll.question} » supprimé (message Discord et votes).`);
      return res.redirect(base(req.guild.id));
    } catch (err) {
      return next(err);
    }
  });

  // ---------- Logs : qui a voté quoi ----------
  async function readFilters(guild, query) {
    const q = (k, max = 100) => (typeof query[k] === 'string' ? query[k].trim().slice(0, max) : '');
    const form = { q: q('q'), status: ['open', 'ended'].includes(q('status')) ? q('status') : 'all', author: q('author'), voter: q('voter') };
    const filters = { search: form.q, status: form.status };
    if (form.author) filters.authorIds = await findUserIds(guild, form.author);
    let voterIds = null;
    if (form.voter) voterIds = new Set(await findUserIds(guild, form.voter));
    return { form, filters, voterIds };
  }

  const VOTERS_PER_PAGE = 50;
  const discordUrl = (guild, poll) => (poll.message_id ? `https://discord.com/channels/${guild.id}/${poll.channel_id}/${poll.message_id}` : null);
  const pollLogUrl = (gid, id) => `${logsUrl(gid)}/${id}`;

  // Résumé d'un sondage pour la liste (sans les votants)
  function pollRow(guild, poll) {
    const r = polls.results(poll);
    const channel = guild.channels.cache.get(poll.channel_id);
    const lead = r.max > 0 ? r.counts.indexOf(r.max) : -1;
    const ties = r.max > 0 ? r.counts.filter((n) => n === r.max).length : 0;
    return {
      id: poll.id,
      question: poll.question,
      url: pollLogUrl(guild.id, poll.id),
      created: dateFr(poll.created_at),
      ended: poll.ended,
      multiple: poll.multiple,
      author: person(guild, poll.author_id),
      channel: channel ? channel.name : null,
      voters: r.voters,
      votes: r.totalVotes,
      options: poll.options.length,
      leader: lead === -1 ? null : `${poll.options[lead]}${ties > 1 ? ` (+${ties - 1} à égalité)` : ''}`,
      leaderPct: lead === -1 ? '' : polls.fmtPct(r.percents[lead]),
    };
  }

  // Charge un sondage de ce serveur depuis l'URL (null sinon)
  function pollFromParams(req) {
    const id = /^\d{1,12}$/.test(req.params.pollId) ? Number(req.params.pollId) : 0;
    const poll = id ? polls.getPoll(id) : null;
    return poll && poll.guild_id === req.guild.id ? poll : null;
  }

  app.get('/guild/:guildId/polls/logs', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const { form, filters, voterIds } = await readFilters(guild, req.query);

      // Filtre « a voté » : on garde les sondages où ce membre a voté
      let rows;
      let total;
      const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
      if (voterIds) {
        const all = polls.listPolls(guild.id, { ...filters, limit: 5000, offset: 0 }).rows
          .filter((p) => polls.pollDetails(p).byOption.some((vs) => vs.some((v) => voterIds.has(v.userId))));
        total = all.length;
        rows = all.slice((page - 1) * PER_PAGE, page * PER_PAGE);
      } else {
        ({ rows, total } = polls.listPolls(guild.id, { ...filters, limit: PER_PAGE, offset: (page - 1) * PER_PAGE }));
      }
      const pages = Math.max(1, Math.ceil(total / PER_PAGE));
      await warm(guild, rows.map((p) => p.author_id));

      const params = new URLSearchParams(Object.entries(form).filter(([k, v]) => v && !(k === 'status' && v === 'all')));
      const url = (p) => { const s = new URLSearchParams(params); if (p > 1) s.set('page', p); const t = s.toString(); return `${logsUrl(guild.id)}${t ? `?${t}` : ''}`; };
      const voterQs = form.voter ? `?voter=${encodeURIComponent(form.voter)}` : '';

      res.render('poll-logs', {
        guild: guildView(guild),
        active: 'polllogs',
        base: logsUrl(guild.id),
        settingsUrl: base(guild.id),
        form,
        filtered: Boolean(form.q || form.author || form.voter || form.status !== 'all'),
        totals: polls.totals(guild.id),
        total,
        rows: rows.map((p) => { const r = pollRow(guild, p); r.url += voterQs; return r; }),
        page,
        pages,
        prevUrl: page > 1 ? url(page - 1) : null,
        nextUrl: page < pages ? url(page + 1) : null,
      });
    } catch (err) {
      next(err);
    }
  });

  // Export CSV d'un sondage : une ligne par vote
  app.get('/guild/:guildId/polls/logs/:pollId.csv', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const id = /^\d{1,12}$/.test(req.params.pollId) ? Number(req.params.pollId) : 0;
      const poll = id ? polls.getPoll(id) : null;
      if (!poll || poll.guild_id !== guild.id) return res.status(404).render('error', { message: 'Sondage introuvable.' });

      const d = polls.pollDetails(poll);
      await warm(guild, d.byOption.flat().map((v) => v.userId));
      // Un tableur exécute les cellules qui commencent par = + - @ : on les neutralise
      const cell = (v) => {
        let s = v === null || v === undefined ? '' : String(v);
        if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
        return `"${s.replace(/"/g, '""')}"`;
      };
      const lines = [['Sondage', 'Réponse', 'Membre', 'ID membre', 'Date du vote']];
      poll.options.forEach((text, i) => {
        for (const v of d.byOption[i]) lines.push([cell(poll.question), cell(text), cell(nameOf(guild, v.userId)), cell(v.userId), cell(dateFr(v.votedAt))]);
      });
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="sondage-${poll.id}.csv"` });
      return res.send(`﻿${lines.map((l) => l.join(';')).join('\r\n')}`);
    } catch (err) {
      next(err);
    }
  });

  // Vue d'un sondage : informations et réponses (cliquer une réponse = ses votants)
  app.get('/guild/:guildId/polls/logs/:pollId', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const poll = pollFromParams(req);
      if (!poll) return res.status(404).render('error', { message: 'Sondage introuvable.' });
      const cfg = polls.loadConfig(guild.id);
      const d = polls.pollDetails(poll);

      // Arrivé depuis le filtre « A voté » : on indique ce que ce membre a choisi
      const voterRaw = typeof req.query.voter === 'string' ? req.query.voter.trim().slice(0, 100) : '';
      let voterNote = null;
      if (voterRaw) {
        const ids = new Set(await findUserIds(guild, voterRaw));
        const picks = poll.options.filter((_, i) => d.byOption[i].some((v) => ids.has(v.userId)));
        voterNote = { who: voterRaw, picks };
      }
      await warm(guild, [poll.author_id, poll.closed_by]);
      const channel = guild.channels.cache.get(poll.channel_id);

      res.render('poll-log', {
        guild: guildView(guild),
        active: 'polllogs',
        logsUrl: logsUrl(guild.id),
        p: {
          id: poll.id,
          question: poll.question,
          ended: poll.ended,
          multiple: poll.multiple,
          author: person(guild, poll.author_id),
          closedBy: poll.closed_by ? person(guild, poll.closed_by) : null,
          channel: channel ? channel.name : null,
          url: discordUrl(guild, poll),
          created: dateFr(poll.created_at),
          closed: dateFr(poll.closed_at),
          endsAt: !poll.ended && poll.ends_at ? dateFr(Math.floor(poll.ends_at / 1000)) : '',
          maxVoters: poll.max_voters,
          voters: d.voters,
          votes: d.totalVotes,
          csvUrl: `${logsUrl(guild.id)}/${poll.id}.csv`,
          options: poll.options.map((text, i) => ({
            text,
            url: `${pollLogUrl(guild.id, poll.id)}/${i + 1}`,
            emoji: emojiView(polls.emojiFor(poll, cfg, i)),
            count: d.counts[i],
            pct: Math.round(d.percents[i] * 10) / 10,
            pctText: polls.fmtPct(d.percents[i]),
            winner: d.max > 0 && d.counts[i] === d.max,
          })),
        },
        voterNote,
      });
    } catch (err) {
      next(err);
    }
  });

  // Votants d'une réponse : recherche + pages
  app.get('/guild/:guildId/polls/logs/:pollId/:option', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const poll = pollFromParams(req);
      const n = /^\d{1,2}$/.test(req.params.option) ? Number(req.params.option) : 0;
      if (!poll || n < 1 || n > poll.options.length) return res.status(404).render('error', { message: 'Réponse introuvable.' });
      const i = n - 1;
      const cfg = polls.loadConfig(guild.id);
      const d = polls.pollDetails(poll);
      const all = d.byOption[i];
      await warm(guild, all.map((v) => v.userId));

      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      const sort = req.query.sort === 'old' ? 'old' : req.query.sort === 'name' ? 'name' : 'recent';
      let list = all.map((v) => ({ ...person(guild, v.userId), votedAt: v.votedAt || 0, date: dateFr(v.votedAt) }));
      if (q) {
        const needle = q.toLowerCase();
        list = list.filter((v) => v.name.toLowerCase().includes(needle) || v.id === q.replace(/[<@!>]/g, ''));
      }
      if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
      else if (sort === 'old') list.sort((a, b) => a.votedAt - b.votedAt);
      else list.sort((a, b) => b.votedAt - a.votedAt);

      const total = list.length;
      const pages = Math.max(1, Math.ceil(total / VOTERS_PER_PAGE));
      const page = Math.max(1, Math.min(pages, Number.parseInt(req.query.page, 10) || 1));
      const here = `${pollLogUrl(guild.id, poll.id)}/${n}`;
      const url = (pg) => {
        const s = new URLSearchParams();
        if (q) s.set('q', q);
        if (sort !== 'recent') s.set('sort', sort);
        if (pg > 1) s.set('page', pg);
        const t = s.toString();
        return `${here}${t ? `?${t}` : ''}`;
      };

      res.render('poll-voters', {
        guild: guildView(guild),
        active: 'polllogs',
        logsUrl: logsUrl(guild.id),
        pollUrl: pollLogUrl(guild.id, poll.id),
        here,
        question: poll.question,
        ended: poll.ended,
        option: {
          n,
          text: poll.options[i],
          emoji: emojiView(polls.emojiFor(poll, cfg, i)),
          count: d.counts[i],
          pctText: polls.fmtPct(d.percents[i]),
        },
        others: poll.options.map((text, k) => ({ n: k + 1, text, count: d.counts[k], url: `${pollLogUrl(guild.id, poll.id)}/${k + 1}`, current: k === i })),
        form: { q, sort },
        total,
        voters: list.slice((page - 1) * VOTERS_PER_PAGE, page * VOTERS_PER_PAGE),
        page,
        pages,
        prevUrl: page > 1 ? url(page - 1) : null,
        nextUrl: page < pages ? url(page + 1) : null,
      });
    } catch (err) {
      next(err);
    }
  });
};
