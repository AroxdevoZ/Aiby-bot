// Pages du dashboard pour les salons vocaux temporaires : hubs, commandes, salons ouverts.
// Tout ce qui arrive du formulaire est revérifié ici avant d'être enregistré.
const { ChannelType } = require('discord.js');
const tv = require('../modules/tempVoice');

const NEW = '__new__';

module.exports = function registerTempVoiceRoutes(app, h) {
  const { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, SNOWFLAKE, guildView } = h;
  const base = (gid) => `/guild/${gid}/temp-voice`;
  const sorted = (guild, type) => [...guild.channels.cache.values()]
    .filter((c) => c.type === type)
    .sort((a, b) => a.rawPosition - b.rawPosition);

  // Salons vocaux qui peuvent servir de hub (pas un salon temporaire, pas déjà un autre hub)
  function hubCandidates(guild, currentHubId = null) {
    const cats = new Map(sorted(guild, ChannelType.GuildCategory).map((c) => [c.id, c.name]));
    return sorted(guild, ChannelType.GuildVoice)
      .filter((c) => !tv.getTemp(c.id))
      .filter((c) => { const hub = tv.hubByChannel(c.id); return !hub || hub.id === currentHubId; })
      .map((c) => ({ id: c.id, name: c.name, category: c.parentId ? cats.get(c.parentId) || null : null }));
  }
  const categories = (guild) => sorted(guild, ChannelType.GuildCategory).map((c) => ({ id: c.id, name: c.name }));

  function loadHub(req, res, next) {
    const id = req.params.hubId;
    const hub = /^\d{1,9}$/.test(id) ? tv.getHub(Number(id)) : null;
    if (!hub || hub.guild_id !== req.guild.id) return res.status(404).render('error', { message: 'Hub introuvable.' });
    req.hub = hub;
    next();
  }

  // ---------- Page principale ----------
  app.get('/guild/:guildId/temp-voice', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const hubs = tv.listHubs(guild.id).map((hb) => {
      const ch = guild.channels.cache.get(hb.channel_id);
      const cat = hb.category_id ? guild.channels.cache.get(hb.category_id) : ch?.parent;
      return {
        id: hb.id,
        name: ch ? ch.name : 'Salon supprimé',
        missing: !ch,
        category: cat ? cat.name : null,
        template: hb.name_template,
        limit: hb.user_limit,
      };
    });
    const open = tv.listTemps(guild.id).map((t) => {
      const ch = guild.channels.cache.get(t.channel_id);
      const owner = guild.members.cache.get(t.owner_id);
      return {
        name: ch ? ch.name : 'Salon supprimé',
        owner: owner ? owner.displayName : t.owner_id,
        members: ch ? tv.humans(ch) : 0,
        limit: ch?.userLimit || 0,
        since: t.created_at,
      };
    });
    res.render('temp-voice', {
      guild: guildView(guild),
      active: 'tempvoice',
      base: base(guild.id),
      cfg: tv.loadConfig(guild.id),
      commands: tv.COMMANDS,
      hubs,
      open,
      max: tv.MAX_HUBS,
      missing: tv.missingPermissions(guild),
    });
  });

  // Interrupteur « Actif » du module
  app.post('/guild/:guildId/temp-voice/toggle', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const cfg = tv.loadConfig(req.guild.id);
    tv.saveConfig(req.guild.id, { ...cfg, enabled: req.body.enabled === 'on' });
    setFlash(req, 'success', req.body.enabled === 'on' ? 'Salons temporaires activés ✅' : 'Salons temporaires désactivés.');
    res.redirect(base(req.guild.id));
  });

  // Commandes activées / désactivées
  app.post('/guild/:guildId/temp-voice/commands', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const cfg = tv.loadConfig(req.guild.id);
    const commands = Object.fromEntries(tv.COMMAND_KEYS.map((k) => [k, req.body[`cmd_${k}`] === 'on']));
    tv.saveConfig(req.guild.id, { ...cfg, commands });
    setFlash(req, 'success', 'Commandes enregistrées ✅');
    res.redirect(`${base(req.guild.id)}#commandes`);
  });

  // ---------- Formulaire d'un hub ----------
  function readHubForm(req, currentHub = null) {
    const guild = req.guild;
    const values = {
      channelId: str(req.body.channelId),
      newName: str(req.body.newName),
      newParentId: str(req.body.newParentId),
      categoryId: str(req.body.categoryId),
      nameTemplate: str(req.body.nameTemplate),
      userLimit: str(req.body.userLimit),
      bitrate: str(req.body.bitrate),
      welcome: req.body.welcome === 'on',
    };
    const catIds = new Set(categories(guild).map((c) => c.id));

    if (values.channelId === NEW) {
      if (!values.newName || values.newName.length > 100) return { values, error: 'Donne un nom (100 caractères max) au salon hub à créer.' };
      if (values.newParentId && !catIds.has(values.newParentId)) return { values, error: 'Catégorie du hub invalide.' };
    } else {
      const allowed = new Set(hubCandidates(guild, currentHub?.id).map((c) => c.id));
      if (!SNOWFLAKE.test(values.channelId) || !allowed.has(values.channelId)) return { values, error: 'Choisis un salon vocal valide pour le hub.' };
    }
    if (values.categoryId && (!SNOWFLAKE.test(values.categoryId) || !catIds.has(values.categoryId))) {
      return { values, error: 'Catégorie des salons créés invalide.' };
    }
    if (values.nameTemplate.length > 100) return { values, error: 'Le nom des salons est limité à 100 caractères.' };
    const limit = values.userLimit === '' ? 0 : Number(values.userLimit);
    if (!Number.isInteger(limit) || limit < 0 || limit > 99) return { values, error: 'La limite de membres doit être entre 0 et 99.' };
    const bitrate = values.bitrate === '' ? null : Number(values.bitrate);
    if (bitrate !== null && (!Number.isInteger(bitrate) || bitrate < 8 || bitrate > 384)) {
      return { values, error: 'Le débit audio doit être entre 8 et 384 kbps.' };
    }

    return {
      values,
      data: {
        channelId: values.channelId,
        categoryId: values.categoryId || null,
        nameTemplate: values.nameTemplate || tv.DEFAULT_TEMPLATE,
        userLimit: limit,
        bitrate,
        welcome: values.welcome,
      },
    };
  }

  // Crée le salon hub sur Discord quand « Créer un nouveau salon » est choisi
  async function resolveHubChannel(req, form) {
    if (form.data.channelId !== NEW) return form.data.channelId;
    const ch = await req.guild.channels.create({
      name: form.values.newName,
      type: ChannelType.GuildVoice,
      parent: form.values.newParentId || null,
      reason: `Hub de salons temporaires créé depuis le dashboard par ${req.session.user.username || req.session.user.id}`,
    });
    return ch.id;
  }

  function renderHubForm(req, res, { hub = null, values, status = 200, flash } = {}) {
    const guild = req.guild;
    if (flash) res.locals.flash = flash;
    const ch = hub ? guild.channels.cache.get(hub.channel_id) : null;
    res.status(status).render('temp-voice-hub', {
      guild: guildView(guild),
      active: 'tempvoice',
      base: base(guild.id),
      hub: hub ? { id: hub.id, name: ch ? ch.name : 'Salon supprimé', missing: !ch } : null,
      values,
      channels: hubCandidates(guild, hub?.id),
      categories: categories(guild),
      maxBitrate: Math.round((guild.maximumBitrate || 96000) / 1000),
      NEW,
      DEFAULT_TEMPLATE: tv.DEFAULT_TEMPLATE,
      missing: tv.missingPermissions(guild),
    });
  }

  const emptyValues = () => ({
    channelId: NEW, newName: '➕ Créer un salon', newParentId: '', categoryId: '',
    nameTemplate: tv.DEFAULT_TEMPLATE, userLimit: '0', bitrate: '', welcome: true,
  });

  app.get('/guild/:guildId/temp-voice/new', requireLogin, requireGuildAdmin, (req, res) => {
    if (tv.countHubs(req.guild.id) >= tv.MAX_HUBS) {
      setFlash(req, 'error', `Limite de ${tv.MAX_HUBS} hubs atteinte.`);
      return res.redirect(base(req.guild.id));
    }
    renderHubForm(req, res, { values: emptyValues() });
  });

  app.post('/guild/:guildId/temp-voice/new', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const form = readHubForm(req);
      const fail = (text) => renderHubForm(req, res, { values: form.values, status: 400, flash: { type: 'error', text } });
      if (form.error) return fail(form.error);
      if (tv.countHubs(guild.id) >= tv.MAX_HUBS) return fail(`Limite de ${tv.MAX_HUBS} hubs atteinte.`);

      let channelId;
      try {
        channelId = await resolveHubChannel(req, form);
      } catch (err) {
        return fail(`Impossible de créer le salon hub : ${err.message}. Vérifie que le bot a la permission « Gérer les salons ».`);
      }
      tv.createHub(guild.id, { ...form.data, channelId });
      const name = guild.channels.cache.get(channelId)?.name || 'Hub';
      setFlash(req, 'success', `Hub « ${name} » créé ✅ Rejoins-le sur Discord pour tester.`);
      res.redirect(base(guild.id));
    } catch (err) {
      next(err);
    }
  });

  app.get('/guild/:guildId/temp-voice/:hubId', requireLogin, requireGuildAdmin, loadHub, (req, res) => {
    const hb = req.hub;
    const exists = req.guild.channels.cache.has(hb.channel_id);
    renderHubForm(req, res, {
      hub: hb,
      values: {
        channelId: exists ? hb.channel_id : NEW,
        newName: '➕ Créer un salon',
        newParentId: '',
        categoryId: hb.category_id || '',
        nameTemplate: hb.name_template,
        userLimit: String(hb.user_limit),
        bitrate: hb.bitrate ? String(hb.bitrate) : '',
        welcome: Boolean(hb.welcome),
      },
    });
  });

  app.post('/guild/:guildId/temp-voice/:hubId', requireLogin, strictLimiter, requireGuildAdmin, loadHub, async (req, res, next) => {
    try {
      const { guild, hub } = req;
      const form = readHubForm(req, hub);
      const fail = (text) => renderHubForm(req, res, { hub, values: form.values, status: 400, flash: { type: 'error', text } });
      if (form.error) return fail(form.error);

      let channelId;
      try {
        channelId = await resolveHubChannel(req, form);
      } catch (err) {
        return fail(`Impossible de créer le salon hub : ${err.message}`);
      }
      tv.updateHub(hub.id, { ...form.data, channelId });
      setFlash(req, 'success', 'Modifications enregistrées ✅');
      res.redirect(`${base(guild.id)}/${hub.id}`);
    } catch (err) {
      next(err);
    }
  });

  app.post('/guild/:guildId/temp-voice/:hubId/delete', requireLogin, writeLimiter, requireGuildAdmin, loadHub, async (req, res, next) => {
    try {
      const { guild, hub } = req;
      const ch = guild.channels.cache.get(hub.channel_id);
      const name = ch ? ch.name : 'Hub';
      tv.deleteHub(hub.id);
      let note = '';
      if (req.body.deleteChannel === 'on' && ch) {
        await ch.delete('Hub de salons temporaires supprimé depuis le dashboard')
          .catch(() => { note = ' Le salon Discord n’a pas pu être supprimé (permission manquante ?).'; });
      }
      setFlash(req, note ? 'warning' : 'success', `Hub « ${name} » supprimé ✅${note}`);
      res.redirect(base(guild.id));
    } catch (err) {
      next(err);
    }
  });
};
