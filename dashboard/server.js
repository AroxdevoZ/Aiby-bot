const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const SqliteStore = require('better-sqlite3-session-store')(session);
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { PermissionFlagsBits, ChannelType } = require('discord.js');

const { db } = require('../database');
const { getModuleConfig, setModuleConfig } = require('../database');
const welcome = require('../modules/welcome');
const goodbye = require('../modules/goodbye');
const {
  createWelcomeCard, normalizeCard, listFonts, cardDefaultsFor,
  saveBackground, deleteBackground, hasCustomBackground,
} = require('../utils/welcomeCard');
const customBots = require('../modules/customBots');
const rr = require('../modules/reactionRoles');
const rss = require('../modules/rss');
const episodes = require('../modules/episodes');
const levels = require('../modules/levels');
const economy = require('../modules/economy');
const auditLog = require('../modules/auditLog');
const shopDiscord = require('../modules/shopDiscord');
const tempVoice = require('../modules/tempVoice');
const staffRating = require('../modules/staffRating');
const tickets = require('../modules/tickets');
const polls = require('../modules/polls');
const moderation = require('../modules/moderation/config');
const { createRankCard } = require('../utils/rankCard');
const authRouter = require('./auth');
const { icon, LOG_TYPE_ICONS, ROLE_STYLE_ICONS } = require('./icons');
const MANAGE_MASK = 0x28n;          // Administrateur | Gérer le serveur
const GUILDS_FRESH_MS = 2 * 60 * 60 * 1000;

function requireLogin(req, res, next) {
  if (!req.session.user) return res.redirect('/');
  next();
}

// Serveur de la session que l'utilisateur peut gérer (d'après Discord à la connexion)
function sessionGuild(req, guildId) {
  if (!/^\d{17,20}$/.test(String(guildId))) return null;
  const g = (req.session.guilds || []).find((x) => x.id === guildId);
  if (!g) return null;
  return g.owner || (BigInt(g.permissions) & MANAGE_MASK) !== 0n ? g : null;
}

const iconUrl = (g) => (g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null);

// Pages qui exigent un bot actif : vérification EN DIRECT via le bot du serveur
async function requireGuildAdmin(req, res, next) {
  try {
    const sg = sessionGuild(req, req.params.guildId);
    // La liste de la session vient de Discord à la connexion et peut être incomplète ou dépassée.
    // Si le bot est sur le serveur, la vérification en direct ci-dessous fait foi (propriétaire ou « Gérer le serveur »).
    const id = sg?.id ?? (/^\d{17,20}$/.test(String(req.params.guildId)) ? String(req.params.guildId) : null);
    if (!id) return res.status(403).render('error', { message: "Tu n'as pas la permission de gérer ce serveur." });

    const guild = customBots.guildFor(id) || req.app.locals.client.guilds.cache.get(id);
    if (!guild) {
      if (!sg) return res.status(403).render('error', { message: "Tu n'as pas la permission de gérer ce serveur." });
      req.session.flash = { type: 'warning', text: "Connecte d'abord ton bot à ce serveur pour utiliser les modules." };
      return res.redirect(`/guild/${sg.id}/custom-bot`);
    }

    const member = await guild.members.fetch(req.session.user.id).catch(() => null);
    const ok = member && (guild.ownerId === member.id || member.permissions.has(PermissionFlagsBits.ManageGuild));
    if (!ok) return res.status(403).render('error', { message: "Tu n'as pas la permission de gérer ce serveur." });

    req.guild = guild;
    req.member = member;
    next();
  } catch (err) {
    next(err);
  }
}

// Page de configuration du bot : fonctionne même sans bot sur le serveur
function requireGuildSetup(req, res, next) {
  const sg = sessionGuild(req, req.params.guildId);
  if (!sg) return res.status(403).render('error', { message: "Tu n'as pas la permission de gérer ce serveur." });
  if (req.method !== 'GET' && Date.now() - (req.session.guildsAt || 0) > GUILDS_FRESH_MS) {
    return res.status(403).render('error', {
      message: 'Ta connexion date un peu. Déconnecte-toi, reconnecte-toi, puis réessaie.',
    });
  }
  const live = customBots.guildFor(sg.id);
  req.guildInfo = { id: sg.id, name: sg.name, icon: iconUrl(sg), memberCount: live?.memberCount ?? null };
  next();
}

function safeEqual(a, b) {
  const A = Buffer.from(String(a ?? ''));
  const B = Buffer.from(String(b ?? ''));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

function guildView(guild) {
  return { id: guild.id, name: guild.name, icon: guild.iconURL({ size: 128 }), memberCount: guild.memberCount };
}

function textChannels(guild) {
  return [...guild.channels.cache.values()]
    .filter((c) => c.type === ChannelType.GuildText)
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((c) => ({ id: c.id, name: c.name }));
}

// Limite stricte pour les actions coûteuses (aperçu, test, enregistrement)
const strictLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const previewLimiter = rateLimit({ windowMs: 60 * 1000, limit: 40, standardHeaders: true, legacyHeaders: false });

// Transforme le formulaire en réglages de carte (tout est revalidé par normalizeCard)
function cardFromBody(body, kind) {
  return normalizeCard(
    {
      title: body.cardTitle,
      name: body.cardName,
      footer: body.cardFooter,
      font: body.cardFont,
      colors: {
        title: body.colorTitle,
        name: body.colorName,
        footer: body.colorFooter,
        ring: body.colorRing,
      },
      overlay: body.overlay,
    },
    kind
  );
}

// Les deux pages partagent le même moteur mais ont des réglages séparés
const CARD_PAGES = [
  {
    kind: 'welcome',
    slug: 'welcome',
    mod: welcome,
    send: (member) => welcome.sendWelcome(member, { ignoreEnabled: true }),
    view: {
      title: 'Bienvenue',
      icon: 'user-plus',
      heading: 'Message de bienvenue',
      subtitle: 'Envoyé automatiquement quand un membre rejoint le serveur.',
      activateLabel: 'le message de bienvenue',
      audience: 'Ce que verront les nouveaux membres.',
      mention: true,
    },
  },
  {
    kind: 'goodbye',
    slug: 'goodbye',
    mod: goodbye,
    send: (member) => goodbye.sendGoodbye(member, { ignoreEnabled: true }),
    view: {
      title: 'Au revoir',
      icon: 'user-minus',
      heading: "Message d'au revoir",
      subtitle: 'Envoyé automatiquement quand un membre quitte le serveur.',
      activateLabel: "le message d'au revoir",
      audience: 'Ce qui sera affiché quand un membre part.',
      mention: false,
      causeVars: true, // {cause}, {moderator}, {reason}
    },
  },
];

// ---------- Démarrage ----------
function startDashboard(client) {
  if (!process.env.CLIENT_SECRET || !process.env.SESSION_SECRET) {
    console.error('⚠️ Dashboard non démarré : CLIENT_SECRET ou SESSION_SECRET manquant dans le .env');
    return;
  }

  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.DASHBOARD_PORT) || 3000;
  app.locals.client = client;
  app.locals.icon = icon;
  app.locals.logTypeIcons = LOG_TYPE_ICONS;
  app.locals.roleStyleIcons = ROLE_STYLE_ICONS;

  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  if (isProd) app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
        imgSrc: ["'self'", 'data:', 'blob:', 'https://cdn.discordapp.com'],
          upgradeInsecureRequests: isProd ? [] : null,
        },
      },
    })
  );

  app.use('/static', express.static(path.join(__dirname, 'public')));
  // Les navigateurs demandent /favicon.ico à la racine même sans <link>
  app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dirname, 'public', 'icons', 'favicon.ico')));
  app.use(express.urlencoded({ extended: false, limit: '60kb' }));
  app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: true, legacyHeaders: false }));

  app.use(
    session({
      store: new SqliteStore({ client: db, expired: { clear: true, intervalMs: 15 * 60 * 1000 } }),
      name: 'bdo.sid',
      secret: process.env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: 7 * 24 * 60 * 60 * 1000 },
    })
  );

  // Jeton CSRF : exigé sur tout ce qui n'est pas une simple lecture
  app.use((req, res, next) => {
    if (!req.session.csrf) req.session.csrf = crypto.randomBytes(32).toString('hex');
    res.locals.csrf = req.session.csrf;
    res.locals.user = req.session.user || null;
    // Catégories réduites du menu (cookie écrit par menu.js) : lues ici pour que le menu s'affiche bon du premier coup
    res.locals.navClosed = (/(?:^|; )nav_closed=([a-z.]{0,200})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '').split('.').filter(Boolean);
    res.locals.flash = req.session.flash || null;
    delete req.session.flash;

    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const token = req.body?._csrf || req.get('x-csrf-token');
    if (!safeEqual(token, req.session.csrf)) {
      return res.status(403).render('error', { message: 'Session expirée. Recharge la page et réessaie.' });
    }
    next();
  });

  // ---------- Routes ----------
  app.get('/', (req, res) => {
    if (req.session.user) return res.redirect('/servers');
    res.render('login');
  });

  app.use('/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false }), authRouter);

  app.post('/logout', (req, res) => {
    req.session.destroy(() => {
      res.clearCookie('bdo.sid');
      res.redirect('/');
    });
  });

  // Liste des serveurs que l'utilisateur peut gérer (et où le bot est présent)
  const inviteUrl = () =>
    `https://discord.com/oauth2/authorize?client_id=${process.env.CLIENT_ID}&scope=bot%20applications.commands&permissions=1099798015190`;

  app.get('/servers', requireLogin, (req, res) => {
    const guilds = (req.session.guilds || []).map((g) => {
      const live = customBots.guildFor(g.id) || client.guilds.cache.get(g.id);
      return { id: g.id, name: g.name, icon: iconUrl(g), memberCount: live?.memberCount ?? null, ready: Boolean(live) };
    });
    // Serveurs dont le membre est propriétaire et où Aiby est présent, même s'ils manquent dans la liste de la session
    for (const g of client.guilds.cache.values()) {
      if (g.ownerId === req.session.user.id && !guilds.some((x) => x.id === g.id)) {
        guilds.push({ id: g.id, name: g.name, icon: g.iconURL({ extension: 'png', size: 128 }), memberCount: g.memberCount, ready: true });
      }
    }

    // Les serveurs où le bot est déjà présent d'abord, puis l'ordre alphabétique
    guilds.sort((a, b) => Number(b.ready) - Number(a.ready) || a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));

    if (guilds.length === 1 && guilds[0].ready) return res.redirect(`/guild/${guilds[0].id}`);
    res.render('servers', { guilds, inviteUrl: inviteUrl() });
  });

  // Vue d'ensemble d'un serveur
  app.get('/guild/:guildId', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;

    const w = getModuleConfig(guild.id, welcome.MODULE, welcome.DEFAULTS);
    const wChannel = w.channelId ? guild.channels.cache.get(w.channelId) : null;
    const gb = getModuleConfig(guild.id, goodbye.MODULE, goodbye.DEFAULTS);
    const gbChannel = gb.channelId ? guild.channels.cache.get(gb.channelId) : null;
    const panels = rr.listPanels(guild.id);
    const published = panels.filter((p) => p.message_id).length;
    const feeds = rss.listFeeds(guild.id);
    const feedsOn = feeds.filter((f) => f.enabled).length;
    const ep = episodes.getConfig(guild.id);
    const epChannel = ep.channelId ? guild.channels.cache.get(ep.channelId) : null;
    const lv = levels.loadConfig(guild.id);
    const lvRanked = levels.countRanked(guild.id);
    const eco = economy.loadConfig(guild.id);
    const shopItems = economy.listItems(guild.id).length;
    const shopPending = economy.pendingCount(guild.id);
    const petsCfgView = require('../modules/pets/config').loadConfig(guild.id);
    const petsTotals = require('../modules/pets/pets').totals(guild.id);
    const petsSpecies = require('../modules/pets/catalog').listSpecies(guild.id).length;
    const tvCfg = tempVoice.loadConfig(guild.id);
    const tvHubs = tempVoice.countHubs(guild.id);
    const tvOpen = tempVoice.listTemps(guild.id).length;
    const tkCfg = tickets.loadConfig(guild.id);
    const tkStats = tickets.stats(guild.id);
    const tkCats = tickets.countCategories(guild.id);
    const srCfg = staffRating.loadConfig(guild.id);
    const srTotals = staffRating.totals(guild.id);
    const pollCfg = polls.loadConfig(guild.id);
    const pollTotals = polls.totals(guild.id);
    const modCfg = moderation.loadConfig(guild.id);
    const modRules = Object.values(modCfg.automod.rules).filter((r) => r.action !== 'off').length;

    const modules = [
      {
        icon: 'bot',
        name: 'Bot personnalisé',
        href: `/guild/${guild.id}/custom-bot`,
        summary: 'Ton propre nom, avatar et statut',
        state: customBots.isActive(guild.id) ? 'on' : 'off',
        stateLabel: customBots.isActive(guild.id) ? 'En ligne' : 'Désactivé',
      },
      {
        icon: 'user-plus',
        name: 'Bienvenue',
        href: `/guild/${guild.id}/welcome`,
        summary: wChannel ? `Salon : #${wChannel.name}` : 'Aucun salon configuré',
        state: w.enabled ? 'on' : 'off',
        stateLabel: w.enabled ? 'Activé' : 'Désactivé',
      },
            {
        icon: 'user-minus',
        name: 'Au revoir',
        href: `/guild/${guild.id}/goodbye`,
        summary: gbChannel ? `Salon : #${gbChannel.name}` : 'Aucun salon configuré',
        state: gb.enabled ? 'on' : 'off',
        stateLabel: gb.enabled ? 'Activé' : 'Désactivé',
      },
      {
        icon: 'list-checks',
        name: 'Rôles réaction',
        href: `/guild/${guild.id}/roles`,
        summary: `${panels.length} panneau(x), ${published} publié(s)`,
        state: published > 0 ? 'on' : 'off',
        stateLabel: published > 0 ? 'Actif' : 'Aucun panneau publié',
      },
      {
        icon: 'gavel',
        name: 'Modération',
        href: `/guild/${guild.id}/moderation`,
        summary: `${modRules} règle(s) active(s) · ${modCfg.autoActions.length} action(s) automatique(s)`,
        state: modCfg.enabled ? 'on' : 'off',
        stateLabel: modCfg.enabled ? 'Actif' : 'Désactivé',
      },
      {
        icon: 'volume',
        name: 'Salons temporaires',
        href: `/guild/${guild.id}/temp-voice`,
        summary: `${tvHubs} hub(s) · ${tvOpen} salon(s) ouvert(s)`,
        state: tvCfg.enabled && tvHubs > 0 ? 'on' : 'off',
        stateLabel: !tvCfg.enabled ? 'Désactivé' : tvHubs > 0 ? 'Actif' : 'Aucun hub',
      },
      {
        icon: 'ticket',
        name: 'Tickets',
        href: `/guild/${guild.id}/tickets`,
        summary: tkCats
          ? `${tkCats} catégorie(s) · ${tkStats.open || 0} ticket(s) ouvert(s)${tkStats.waiting ? `, ${tkStats.waiting} en attente` : ''}`
          : 'Aucune catégorie configurée',
        state: tkCfg.enabled && tkCats && tkCfg.staffRoleIds.length ? 'on' : 'off',
        stateLabel: !tkCfg.enabled ? 'Désactivé' : !tkCats ? 'Aucune catégorie' : tkCfg.staffRoleIds.length ? 'Actif' : 'Aucun rôle staff',
      },
      {
        icon: 'star',
        name: 'Notes du staff',
        href: `/guild/${guild.id}/staff`,
        summary: srTotals.count
          ? `${srTotals.count} note(s) · moyenne ${staffRating.avgText(srTotals.avg)} / 5`
          : 'Aucune note pour le moment',
        state: srCfg.enabled && srCfg.staffRoleIds.length ? 'on' : 'off',
        stateLabel: !srCfg.enabled ? 'Désactivé' : srCfg.staffRoleIds.length ? 'Actif' : 'Aucun rôle staff',
      },
      {
        icon: 'chart',
        name: 'Sondages',
        href: `/guild/${guild.id}/polls`,
        summary: pollTotals.polls
          ? `${pollTotals.polls} sondage(s) · ${pollTotals.open} en cours`
          : 'Aucun sondage pour le moment',
        state: pollCfg.enabled ? 'on' : 'off',
        stateLabel: pollCfg.enabled ? 'Actif' : 'Désactivé',
      },
      {
        icon: 'trending-up',
        name: 'Niveaux',
        href: `/guild/${guild.id}/levels`,
        summary: `${lvRanked} membre(s) classé(s), ${lv.rewards.list.length} récompense(s)`,
        state: lv.enabled ? 'on' : 'off',
        stateLabel: lv.enabled ? 'Activé' : 'Désactivé',
      },
      {
        icon: 'coins',
        name: 'Coins',
        href: `/guild/${guild.id}/economy`,
        summary: `${eco.currency.name} · ${economy.countRich(guild.id)} membre(s) avec un solde`,
        state: eco.enabled ? 'on' : 'off',
        stateLabel: eco.enabled ? 'Activé' : 'Désactivé',
      },
      {
        icon: 'shopping-bag',
        name: 'Boutique',
        href: `/guild/${guild.id}/shop`,
        summary: `${shopItems} article(s)${shopPending ? ` · ${shopPending} achat(s) à livrer` : ''}`,
        state: eco.enabled && eco.shop.enabled ? 'on' : 'off',
        stateLabel: eco.enabled && eco.shop.enabled ? 'Ouverte' : 'Fermée',
      },
      {
        icon: 'paw',
        name: 'Pets',
        href: `/guild/${guild.id}/pets`,
        summary: `${petsSpecies} espèce(s) · ${petsTotals.pets} Pet(s) chez ${petsTotals.owners} membre(s)`,
        state: petsCfgView.enabled ? 'on' : 'off',
        stateLabel: petsCfgView.enabled ? 'Activé' : 'Désactivé',
      },
      {
        icon: 'rss',
        name: 'Flux RSS',
        href: `/guild/${guild.id}/rss`,
        summary: `${feedsOn} flux actif(s) sur ${feeds.length}`,
        state: feedsOn > 0 ? 'on' : 'off',
        stateLabel: feedsOn > 0 ? 'Actif' : 'Aucun flux actif',
      },
      {
        icon: 'tv',
        name: 'Épisodes VF',
        href: `/guild/${guild.id}/episodes`,
        summary: epChannel
          ? `#${epChannel.name}${ep.recap ? ` · récap à ${ep.recapTime}` : ''}${ep.alerts ? ' · alertes de sortie' : ''}`
          : 'Aucun salon configuré',
        state: ep.enabled && epChannel ? 'on' : 'off',
        stateLabel: ep.enabled && epChannel ? 'Activé' : 'Désactivé',
      },
      {
        icon: 'search',
        name: 'Recherche anime / manga',
        summary: 'Recherche sur bureau-des-otakus.fr',
        state: 'soon',
        stateLabel: 'Bientôt',
      },
    ];

    res.render('guild', { guild: guildView(guild), active: 'overview', modules });
  });

  // ---------- Pages Bienvenue et Au revoir ----------
  const bgUpload = express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '5mb' });

  for (const pg of CARD_PAGES) {
    const route = `/guild/:guildId/${pg.slug}`;
    const { MODULE, DEFAULTS } = pg.mod;

    // Page de configuration
    app.get(route, requireLogin, requireGuildAdmin, (req, res) => {
      const guild = req.guild;
      const cfg = getModuleConfig(guild.id, MODULE, DEFAULTS);
      res.render('card-module', {
        guild: guildView(guild),
        active: pg.slug,
        pg: pg.view,
        base: `/guild/${guild.id}/${pg.slug}`,
        cfg,
        card: normalizeCard(cfg.card, pg.kind),
        fonts: listFonts(),
        cardDefaults: cardDefaultsFor(pg.kind),
        hasBg: hasCustomBackground(guild.id, pg.kind),
        channels: textChannels(guild),
        me: { display: req.member.displayName, username: req.member.user.username },
        autoRole:
          pg.kind === 'welcome'
            ? {
                enabled: Boolean(cfg.autoRole?.enabled),
                selected: new Set(cfg.autoRole?.roleIds || []),
                available: [...guild.roles.cache.values()]
                  .filter((r) => !rr.checkRoleAssignable(guild, r, req.member))
                  .sort((a, b) => b.position - a.position)
                  .map((r) => ({ id: r.id, name: r.name })),
              }
            : null,
      });
    });

    // Enregistrement
    app.post(route, requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
      const guild = req.guild;
      const back = `/guild/${guild.id}/${pg.slug}`;
      const fail = (text) => {
        req.session.flash = { type: 'error', text };
        return res.redirect(back);
      };

      const enabled = req.body.enabled === 'on';
      const channelId = typeof req.body.channelId === 'string' ? req.body.channelId : '';
      const message = typeof req.body.message === 'string' ? req.body.message.trim() : '';

      // On ne fait jamais confiance au formulaire : tout est revérifié ici
      let channel = null;
      if (channelId) {
        channel = /^\d{17,20}$/.test(channelId) ? guild.channels.cache.get(channelId) : null;
        if (!channel || channel.type !== ChannelType.GuildText) return fail('Salon invalide.');
      }
      if (!message || message.length > 500) return fail('Le message doit faire entre 1 et 500 caractères.');
      if (enabled && !channel) return fail("Choisis un salon avant d'activer.");

            // Rôles automatiques (page Bienvenue uniquement)
      let autoRole;
      if (pg.kind === 'welcome') {
        const rawIds = req.body.autoRoleIds;
        const ids = [...new Set((Array.isArray(rawIds) ? rawIds : [rawIds]).filter((v) => typeof v === 'string' && /^\d{17,20}$/.test(v)))];
        // On ne fait jamais confiance au formulaire : chaque rôle est revérifié
        const valid = ids.filter((id) => {
          const role = guild.roles.cache.get(id);
          return role && !rr.checkRoleAssignable(guild, role, req.member);
        });
        const autoEnabled = req.body.autoRoleEnabled === 'on';
        if (autoEnabled && !valid.length) return fail('Choisis au moins un rôle à donner aux nouveaux membres.');
        if (valid.length > 20) return fail('20 rôles maximum.');
        autoRole = { enabled: autoEnabled, roleIds: valid };
      }

      const current = getModuleConfig(guild.id, MODULE, DEFAULTS);
      setModuleConfig(guild.id, MODULE, {
        ...current,
        enabled,
        channelId: channel ? channel.id : null,
        message,
        card: cardFromBody(req.body, pg.kind),
        ...(autoRole ? { autoRole } : {}),
      });

      let warning = null;
      if (channel) {
        const perms = channel.permissionsFor(guild.members.me);
        const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles];
        if (!perms || !perms.has(needed)) {
          warning = "Enregistré, mais Aiby n'a pas les permissions nécessaires dans ce salon (voir le salon, envoyer des messages, joindre des fichiers).";
        }
      }
      req.session.flash = warning
        ? { type: 'warning', text: warning }
        : { type: 'success', text: 'Modifications enregistrées ✅' };
      res.redirect(back);
    });

    // Message de test
    app.post(`${route}/test`, requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
      try {
        const result = await pg.send(req.member);
        req.session.flash = result.ok
          ? { type: 'success', text: 'Message de test envoyé dans le salon configuré ✅' }
          : { type: 'error', text: result.reason };
        res.redirect(`/guild/${req.guild.id}/${pg.slug}`);
      } catch (err) {
        next(err);
      }
    });

    // Aperçu en direct (rien n'est enregistré)
    app.post(`${route}/preview.png`, requireLogin, previewLimiter, requireGuildAdmin, async (req, res) => {
      try {
        const buffer = await createWelcomeCard({
          kind: pg.kind,
          guildId: req.guild.id,
          username: req.member.user.username,
          displayName: req.member.displayName,
          serverName: req.guild.name,
          avatarUrl: req.member.displayAvatarURL({ extension: 'png', size: 256 }),
          memberCount: req.guild.memberCount,
          cause: pg.kind === 'goodbye' ? 'Banni par Modérateur · Raison : exemple' : '',
          card: cardFromBody(req.body, pg.kind),
        });
        res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        res.send(buffer);
      } catch (err) {
        console.error('[dashboard preview]', err);
        res.status(500).end();
      }
    });

    // Image de fond (propre à cette page)
    app.post(`${route}/background`, requireLogin, strictLimiter, requireGuildAdmin, bgUpload, async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'Image manquante ou format non supporté (PNG, JPG ou WebP).' });
      }
      try {
        await saveBackground(req.guild.id, req.body, pg.kind);
        res.json({ ok: true });
      } catch (err) {
        console.error('[dashboard background]', err.message);
        res.status(400).json({ error: 'Image illisible ou dimensions invalides.' });
      }
    });

    app.post(`${route}/background/delete`, requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
      deleteBackground(req.guild.id, pg.kind);
      res.json({ ok: true });
    });
  }

  // ---------- Page Rôles ----------
  const writeLimiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });
  const PANEL_NAME_RE = /^[\p{L}\p{N} _-]{1,32}$/u;
  const HEX_RE = /^#?[0-9a-f]{6}$/i;
  const SNOWFLAKE = /^\d{17,20}$/;
  const rolesUrl = (guildId, panelId) => `/guild/${guildId}/roles${panelId ? `/${panelId}` : ''}`;
  const setFlash = (req, type, text) => { req.session.flash = { type, text }; };
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const shortEmoji = (e) => (e ? e.replace(/^<a?:(\w+):\d+>$/, ':$1:') : '');

  // Le panneau doit exister ET appartenir à ce serveur
  function loadPanel(req, res, next) {
    const id = req.params.panelId;
    const panel = /^\d{1,9}$/.test(id) ? rr.getPanelById(Number(id)) : null;
    if (!panel || panel.guild_id !== req.guild.id) {
      return res.status(404).render('error', { message: 'Panneau introuvable.' });
    }
    req.panel = panel;
    next();
  }

  // Liste des panneaux
  app.get('/guild/:guildId/roles', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const panels = rr.listPanels(guild.id).map((p) => {
      const ch = p.channel_id ? guild.channels.cache.get(p.channel_id) : null;
      return {
        id: p.id,
        name: p.name,
        title: p.title,
        style: rr.STYLES[p.style] || { label: p.style, icon: '❔' },
        styleKey: p.style,
        mode: { unique: 'Choix unique', remove: 'Retrait du rôle' }[p.mode] || 'Choix multiple',
        count: rr.getItems(p.id).length,
        published: Boolean(p.message_id),
        channelName: ch ? ch.name : null,
      };
    });
    res.render('roles', {
      guild: guildView(guild),
      active: 'roles',
      base: rolesUrl(guild.id),
      panels,
      styles: rr.STYLES,
      max: rr.MAX_PANELS,
    });
  });

  // Création d'un panneau
  app.post('/guild/:guildId/roles/new', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const back = rolesUrl(guild.id);
    const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };

    const name = str(req.body.name);
    const title = str(req.body.title);
    const style = str(req.body.style);
    const mode = str(req.body.mode);

    if (!PANEL_NAME_RE.test(name)) return fail('Nom invalide : lettres, chiffres, espaces, - et _ (32 max).');
    if (!title || title.length > 100) return fail('Le titre doit faire entre 1 et 100 caractères.');
    if (!rr.STYLES[style]) return fail('Style invalide.');
    if (!rr.MODES[mode]) return fail('Mode invalide.');
    if (rr.listPanels(guild.id).length >= rr.MAX_PANELS) return fail(`Limite de ${rr.MAX_PANELS} panneaux atteinte.`);
    if (rr.getPanel(guild.id, name)) return fail('Un panneau porte déjà ce nom.');

    rr.createPanel({ guildId: guild.id, name, title, description: '', mode });
    const panel = rr.getPanel(guild.id, name);
    rr.updatePanel(panel.id, { style });
    setFlash(req, 'success', 'Panneau créé ✅ Ajoute maintenant des rôles.');
    res.redirect(rolesUrl(guild.id, panel.id));
  });

  // Page d'un panneau
  app.get('/guild/:guildId/roles/:panelId', requireLogin, requireGuildAdmin, loadPanel, (req, res) => {
    const { guild, panel } = req;

    const items = rr.getItems(panel.id).map((it) => {
      const role = guild.roles.cache.get(it.role_id);
      return {
        ...it,
        roleName: role ? role.name : 'Rôle supprimé',
        problem: role ? rr.checkRoleAssignable(guild, role) : 'Ce rôle a été supprimé du serveur.',
      };
    });

    const used = new Set(items.map((i) => i.role_id));
    const available = [...guild.roles.cache.values()]
      .filter((r) => !used.has(r.id) && !rr.checkRoleAssignable(guild, r, req.member))
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name }));

    // Rôles proposables comme « rôle à retirer » (hors rôles du panneau)
    const removable = [...guild.roles.cache.values()]
      .filter((r) => !used.has(r.id) && (r.id === panel.remove_role_id || !rr.checkRoleAssignable(guild, r, req.member)))
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name }));
    const removeRole = panel.remove_role_id ? guild.roles.cache.get(panel.remove_role_id) : null;
    const removeRoleProblem = panel.remove_role_id
      ? (removeRole
          ? (used.has(removeRole.id) ? 'Ce rôle fait aussi partie du panneau : il ne sera pas retiré.' : rr.checkRoleAssignable(guild, removeRole))
          : 'Ce rôle a été supprimé du serveur.')
      : null;

    res.render('role-panel', {
      guild: guildView(guild),
      active: 'roles',
      base: rolesUrl(guild.id),
      panel,
      color: panel.color || '#5b2a86',
      items,
      previewItems: rr.getEntries(panel).map((i) => ({ label: i.label, emoji: i.emoji || '' })),
      available,
      removable,
      removeRoleProblem,
      styles: rr.STYLES,
      channels: textChannels(guild),
      messageUrl:
        panel.message_id && panel.channel_id
          ? `https://discord.com/channels/${guild.id}/${panel.channel_id}/${panel.message_id}`
          : null,
    });
  });

  // Enregistrement des réglages du panneau
  app.post('/guild/:guildId/roles/:panelId', requireLogin, writeLimiter, requireGuildAdmin, loadPanel, async (req, res, next) => {
    try {
      const { guild, panel } = req;
      const back = rolesUrl(guild.id, panel.id);
      const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };

      const title = str(req.body.title);
      const description = str(req.body.description);
      const style = str(req.body.style);
      const mode = str(req.body.mode);
      const color = str(req.body.color);
      const placeholder = str(req.body.placeholder);
      const image = str(req.body.image);
      const removeRoleId = str(req.body.removeRoleId);

      if (!title || title.length > 100) return fail('Le titre doit faire entre 1 et 100 caractères.');
      if (description.length > 2000) return fail('La description est limitée à 2000 caractères.');
      if (!rr.STYLES[style]) return fail('Style invalide.');
      if (!rr.MODES[mode]) return fail('Mode invalide.');
      if (color && !HEX_RE.test(color)) return fail('Couleur invalide.');
      if (placeholder.length > 100) return fail('Le texte du menu est limité à 100 caractères.');

      let imageUrl = null;
      if (image) {
        try {
          const u = new URL(image);
          if (u.protocol !== 'https:' || image.length > 500) throw new Error();
          imageUrl = image;
        } catch {
          return fail('Image invalide : il faut un lien https://…');
        }
      }

      const items = rr.getItems(panel.id);

      // Rôle à retirer (optionnel) : revérifié côté serveur
      let removeRole = null;
      if (removeRoleId && removeRoleId !== panel.remove_role_id) {
        removeRole = SNOWFLAKE.test(removeRoleId) ? guild.roles.cache.get(removeRoleId) : null;
        if (!removeRole) return fail('Rôle à retirer introuvable.');
        if (items.some((i) => i.role_id === removeRole.id)) return fail('Le rôle à retirer ne peut pas faire partie du panneau.');
        const problem = rr.checkRoleAssignable(guild, removeRole, req.member);
        if (problem) return fail(`Rôle à retirer : ${problem}`);
      }

      const allOn = Boolean(panel.all_enabled);
      if (allOn && mode !== 'multiple') {
        return fail('« Tous les rôles » n’est compatible qu’avec le mode « Plusieurs rôles possibles » : désactive-le d’abord.');
      }
      const total = items.length + (allOn ? 1 : 0);
      if (total > rr.STYLES[style].max) {
        return fail(`Le style « ${rr.STYLES[style].label} » accepte ${rr.STYLES[style].max} entrées maximum (il y en a ${total}).`);
      }
      if (style === 'reactions' && (items.some((i) => !i.emoji) || (allOn && !panel.all_emoji))) {
        return fail('Mode réactions : chaque rôle (et « Tous les rôles ») doit avoir un emoji. Complète-les d’abord.');
      }

      rr.updatePanel(panel.id, {
        title,
        description,
        style,
        mode,
        color: color ? '#' + color.replace('#', '').toLowerCase() : null,
        placeholder: placeholder || null,
        image_url: imageUrl,
        remove_role_id: removeRoleId ? (removeRole ? removeRole.id : panel.remove_role_id) : null,
      });

      if (panel.message_id) {
        const result = await rr.publishPanel(guild, rr.getPanelById(panel.id));
        setFlash(
          req,
          result.ok && !result.warning ? 'success' : 'warning',
          result.ok
            ? result.warning || 'Enregistré et mis à jour sur Discord ✅'
            : `Enregistré, mais la mise à jour sur Discord a échoué : ${result.reason}`
        );
      } else {
        setFlash(req, 'success', 'Modifications enregistrées ✅');
      }
      res.redirect(back);
    } catch (err) {
      next(err);
    }
  });

   // Ajouter plusieurs rôles d'un coup
  app.post('/guild/:guildId/roles/:panelId/items', requireLogin, writeLimiter, requireGuildAdmin, loadPanel, async (req, res, next) => {
    try {
      const { guild, panel } = req;
      const back = rolesUrl(guild.id, panel.id);

      const raw = req.body.roleIds;
      const ids = [...new Set((Array.isArray(raw) ? raw : [raw]).filter((v) => typeof v === 'string' && SNOWFLAKE.test(v)))];
      if (!ids.length) {
        setFlash(req, 'error', 'Sélectionne au moins un rôle.');
        return res.redirect(back);
      }

      const existing = new Set(rr.getItems(panel.id).map((i) => i.role_id));
      let room = rr.STYLES[panel.style].max - rr.getEntries(panel).length;
      const added = [];
      const skipped = [];

      for (const id of ids) {
        const role = guild.roles.cache.get(id);
        if (!role || existing.has(id)) continue;
        // Chaque rôle est revérifié ici : on ne fait jamais confiance au formulaire
        if (rr.checkRoleAssignable(guild, role, req.member) || room <= 0) {
          skipped.push(role.name);
          continue;
        }
        rr.addItem(panel.id, { roleId: role.id, label: role.name.slice(0, 100), emoji: null, description: null });
        added.push(role.name);
        room -= 1;
      }

      if (added.length) await rr.refreshPublished(guild, panel.id);

      if (!added.length) setFlash(req, 'error', 'Aucun rôle ajouté (non autorisés ou limite atteinte).');
      else if (skipped.length) setFlash(req, 'warning', `${added.length} rôle(s) ajouté(s). Ignorés : ${skipped.join(', ')} (non autorisés ou limite atteinte).`);
      else setFlash(req, 'success', `${added.length} rôle(s) ajouté(s) ✅`);
      res.redirect(back);
    } catch (err) {
      next(err);
    }
  });

  // Entrée spéciale « Tous les rôles »
  app.post('/guild/:guildId/roles/:panelId/all', requireLogin, writeLimiter, requireGuildAdmin, loadPanel, async (req, res, next) => {
    try {
      const { guild, panel } = req;
      const back = rolesUrl(guild.id, panel.id);
      const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };

      const enabled = req.body.allEnabled === 'on';
      const label = str(req.body.allLabel).slice(0, 80) || null;
      const emoji = str(req.body.allEmoji) || null;
      const position = req.body.allPosition === 'start' ? 'start' : 'end';
      const items = rr.getItems(panel.id);

      if (emoji && !rr.isValidEmoji(emoji)) return fail('Emoji invalide : un emoji classique ou un emoji personnalisé <:nom:id>.');
      if (enabled) {
        if (panel.mode !== 'multiple') return fail('Disponible uniquement en mode « Plusieurs rôles possibles ».');
        if (items.length < 2) return fail('Ajoute au moins 2 rôles au panneau avant d’activer « Tous les rôles ».');
        if (items.length + 1 > rr.STYLES[panel.style].max) return fail('La limite du style est atteinte : il n’y a plus de place pour cette entrée.');
        if (panel.style === 'reactions' && !emoji) return fail('En mode réactions, l’emoji est obligatoire.');
        if (emoji && items.some((i) => i.emoji === emoji)) return fail('Cet emoji est déjà utilisé par un rôle du panneau.');
      }

      rr.updatePanel(panel.id, { all_enabled: enabled ? 1 : 0, all_label: label, all_emoji: emoji, all_position: position });
      await rr.refreshPublished(guild, panel.id);
      setFlash(req, 'success', enabled ? 'Entrée « Tous les rôles » activée ✅' : 'Entrée « Tous les rôles » désactivée ✅');
      res.redirect(back);
    } catch (err) {
      next(err);
    }
  });

  // Modifier le texte / l'emoji / la description d'un rôle
  app.post('/guild/:guildId/roles/:panelId/items/:roleId/update', requireLogin, writeLimiter, requireGuildAdmin, loadPanel, async (req, res, next) => {
    try {
      const { guild, panel } = req;
      const back = rolesUrl(guild.id, panel.id);
      const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };

      const roleId = req.params.roleId;
      const item = SNOWFLAKE.test(roleId) ? rr.getItems(panel.id).find((i) => i.role_id === roleId) : null;
      if (!item) return fail('Rôle introuvable dans ce panneau.');

      const role = guild.roles.cache.get(roleId);
      const label = str(req.body.label).slice(0, 100) || (role ? role.name.slice(0, 100) : item.label);
      const emoji = str(req.body.emoji) || null;
      const description = str(req.body.description).slice(0, 100) || null;
      if (emoji && !rr.isValidEmoji(emoji)) return fail('Emoji invalide : un emoji classique ou un emoji personnalisé <:nom:id>.');
      if (panel.style === 'reactions' && !emoji) return fail('En mode réactions, l’emoji est obligatoire.');

      rr.updateItem(panel.id, roleId, { label, emoji, description });
      await rr.refreshPublished(guild, panel.id);
      setFlash(req, 'success', 'Rôle mis à jour ✅');
      res.redirect(back);
    } catch (err) {
      next(err);
    }
  });

  // Déplacer un rôle
  app.post('/guild/:guildId/roles/:panelId/items/:roleId/move', requireLogin, writeLimiter, requireGuildAdmin, loadPanel, async (req, res, next) => {
    try {
      const { guild, panel } = req;
      const dir = req.body.dir === 'up' ? 'up' : req.body.dir === 'down' ? 'down' : null;
      if (dir && SNOWFLAKE.test(req.params.roleId)) {
        if (rr.moveItem(panel.id, req.params.roleId, dir)) await rr.refreshPublished(guild, panel.id);
      }
      res.redirect(rolesUrl(guild.id, panel.id));
    } catch (err) {
      next(err);
    }
  });

  // Retirer un rôle
  app.post('/guild/:guildId/roles/:panelId/items/:roleId/delete', requireLogin, writeLimiter, requireGuildAdmin, loadPanel, async (req, res, next) => {
    try {
      const { guild, panel } = req;
      if (SNOWFLAKE.test(req.params.roleId)) {
        const result = rr.removeItem(panel.id, req.params.roleId);
        if (result.changes) {
          await rr.refreshPublished(guild, panel.id);
          setFlash(req, 'success', 'Rôle retiré du panneau ✅');
        }
      }
      res.redirect(rolesUrl(guild.id, panel.id));
    } catch (err) {
      next(err);
    }
  });

  // Publier / mettre à jour
  app.post('/guild/:guildId/roles/:panelId/publish', requireLogin, writeLimiter, requireGuildAdmin, loadPanel, async (req, res, next) => {
    try {
      const { guild, panel } = req;
      const back = rolesUrl(guild.id, panel.id);

      const channelId = str(req.body.channelId);
      const channel = SNOWFLAKE.test(channelId) ? guild.channels.cache.get(channelId) : null;
      if (!channel || channel.type !== ChannelType.GuildText) {
        setFlash(req, 'error', 'Choisis un salon valide.');
        return res.redirect(back);
      }

      const result = await rr.publishPanel(guild, panel, channel);
      if (!result.ok) setFlash(req, 'error', result.reason);
      else if (result.warning) setFlash(req, 'warning', `Panneau publié, mais : ${result.warning}`);
      else setFlash(req, 'success', `Panneau ${result.updated ? 'mis à jour' : 'publié'} dans #${channel.name} ✅`);
      res.redirect(back);
    } catch (err) {
      next(err);
    }
  });

  // Supprimer le panneau (et son message)
  app.post('/guild/:guildId/roles/:panelId/delete', requireLogin, writeLimiter, requireGuildAdmin, loadPanel, async (req, res, next) => {
    try {
      const { guild, panel } = req;
      await rr.removePublished(guild, panel);
      rr.deletePanel(panel.id);
      setFlash(req, 'success', `Panneau « ${panel.name} » supprimé ✅`);
      res.redirect(rolesUrl(guild.id));
    } catch (err) {
      next(err);
    }
  });

  // ---------- Flux RSS ----------
  const rssUrl = (guildId, feedId) => `/guild/${guildId}/rss${feedId ? `/${feedId}` : ''}`;
  const COLOR_RE = /^#[0-9a-f]{6}$/i;

  // Le flux doit exister ET appartenir à ce serveur
  function loadFeed(req, res, next) {
    const id = req.params.feedId;
    const feed = /^\d{1,9}$/.test(id) ? rss.getFeed(Number(id)) : null;
    if (!feed || feed.guild_id !== req.guild.id) {
      return res.status(404).render('error', { message: 'Flux introuvable.' });
    }
    req.feed = feed;
    next();
  }

  // On ne fait jamais confiance au formulaire : tout est revérifié ici
  function readFeedForm(req) {
    const guild = req.guild;
    const values = {
      url: str(req.body.url),
      channelId: str(req.body.channelId),
      roleId: str(req.body.roleId),
      message: str(req.body.message),
      color: str(req.body.color).toLowerCase(),
      enabled: req.body.enabled === 'on',
    };

    let url;
    try { url = new URL(values.url); } catch { url = null; }
    if (!url || !['http:', 'https:'].includes(url.protocol) || values.url.length > 500) {
      return { values, error: 'Lien RSS invalide : il doit commencer par http:// ou https://' };
    }
    const allowedChannels = new Set(rss.postableChannels(guild).map((c) => c.id));
    if (!SNOWFLAKE.test(values.channelId) || !allowedChannels.has(values.channelId)) {
      return { values, error: 'Choisis un salon valide.' };
    }
    if (values.roleId) {
      const allowedRoles = new Set(rss.mentionableRoles(guild).map((r) => r.id));
      if (!SNOWFLAKE.test(values.roleId) || !allowedRoles.has(values.roleId)) return { values, error: 'Rôle invalide.' };
    }
    if (values.message.length > 500) return { values, error: 'Le message est limité à 500 caractères.' };
    if (values.color && !COLOR_RE.test(values.color)) return { values, error: 'Couleur invalide.' };

    return {
      values,
      data: {
        url: values.url,
        channelId: values.channelId,
        roleId: values.roleId || null,
        message: values.message || rss.DEFAULT_MESSAGE,
        color: values.color || rss.DEFAULT_COLOR,
        enabled: values.enabled,
      },
    };
  }

  // Avertissements (le flux est enregistré mais risque de ne pas fonctionner comme prévu)
  function feedWarnings(guild, channelId, roleId) {
    const channel = guild.channels.cache.get(channelId) || null;
    const role = roleId ? guild.roles.cache.get(roleId) : null;
    return [rss.channelProblem(guild, channel), roleId && !role ? 'Le rôle choisi a été supprimé.' : rss.roleProblem(guild, role, channel)]
      .filter(Boolean);
  }

  function renderFeedForm(req, res, { feed = null, values, status = 200, flash } = {}) {
    const guild = req.guild;
    if (flash) res.locals.flash = flash;
    res.status(status).render('rss-feed', {
      guild: guildView(guild),
      active: 'rss',
      base: rssUrl(guild.id),
      feed,
      values,
      channels: rss.postableChannels(guild),
      roles: rss.mentionableRoles(guild),
      defaults: { message: rss.DEFAULT_MESSAGE, color: rss.DEFAULT_COLOR },
      warnings: feed ? feedWarnings(guild, values.channelId, values.roleId) : [],
    });
  }

  // Liste des flux
  app.get('/guild/:guildId/rss', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const feeds = rss.listFeeds(guild.id).map((f) => {
      const ch = guild.channels.cache.get(f.channel_id);
      const role = f.role_id ? guild.roles.cache.get(f.role_id) : null;
      return {
        id: f.id,
        title: f.title || f.url,
        url: f.url,
        channelName: ch ? ch.name : 'salon supprimé',
        roleName: f.role_id ? (role ? role.name : 'rôle supprimé') : null,
        enabled: Boolean(f.enabled),
        error: f.last_error,
      };
    });
    res.render('rss', {
      guild: guildView(guild),
      active: 'rss',
      base: rssUrl(guild.id),
      feeds,
      max: rss.MAX_FEEDS,
    });
  });

  // Nouveau flux
  app.get('/guild/:guildId/rss/new', requireLogin, requireGuildAdmin, (req, res) => {
    renderFeedForm(req, res, {
      values: { url: '', channelId: '', roleId: '', message: rss.DEFAULT_MESSAGE, color: rss.DEFAULT_COLOR, enabled: true },
    });
  });

  app.post('/guild/:guildId/rss/new', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const form = readFeedForm(req);
      const fail = (text) => renderFeedForm(req, res, { values: form.values, status: 400, flash: { type: 'error', text } });

      if (form.error) return fail(form.error);
      if (rss.countFeeds(guild.id) >= rss.MAX_FEEDS) return fail(`Limite de ${rss.MAX_FEEDS} flux atteinte.`);
      if (rss.listFeeds(guild.id).some((f) => f.url === form.data.url && f.channel_id === form.data.channelId)) {
        return fail('Ce flux est déjà suivi dans ce salon.');
      }

      let created;
      try {
        created = await rss.createFeed(guild.id, form.data);
      } catch (err) {
        return fail(`Impossible de lire ce flux : ${err.message}`);
      }

      const warnings = feedWarnings(guild, form.data.channelId, form.data.roleId);
      setFlash(
        req,
        warnings.length ? 'warning' : 'success',
        warnings.length
          ? `Flux ajouté, mais : ${warnings.join(' ')}`
          : `Flux « ${created.feed.title} » ajouté ✅ Les prochains articles seront publiés automatiquement.`
      );
      res.redirect(rssUrl(guild.id));
    } catch (err) {
      next(err);
    }
  });

  // Page d'un flux
  app.get('/guild/:guildId/rss/:feedId', requireLogin, requireGuildAdmin, loadFeed, (req, res) => {
    const f = req.feed;
    renderFeedForm(req, res, {
      feed: f,
      values: { url: f.url, channelId: f.channel_id, roleId: f.role_id || '', message: f.message, color: f.color, enabled: Boolean(f.enabled) },
    });
  });

  // Enregistrement
  app.post('/guild/:guildId/rss/:feedId', requireLogin, strictLimiter, requireGuildAdmin, loadFeed, async (req, res, next) => {
    try {
      const { guild, feed } = req;
      const form = readFeedForm(req);
      const fail = (text) => renderFeedForm(req, res, { feed, values: form.values, status: 400, flash: { type: 'error', text } });
      if (form.error) return fail(form.error);

      if (form.data.url !== feed.url) {
        try {
          await rss.changeUrl(feed, form.data.url);
        } catch (err) {
          return fail(`Impossible de lire ce flux : ${err.message}`);
        }
      }
      rss.updateFeed(feed.id, {
        channel_id: form.data.channelId,
        role_id: form.data.roleId,
        message: form.data.message,
        color: form.data.color,
        enabled: form.data.enabled ? 1 : 0,
      });

      const warnings = feedWarnings(guild, form.data.channelId, form.data.roleId);
      setFlash(req, warnings.length ? 'warning' : 'success', warnings.length ? `Enregistré, mais : ${warnings.join(' ')}` : 'Modifications enregistrées ✅');
      res.redirect(rssUrl(guild.id, feed.id));
    } catch (err) {
      next(err);
    }
  });

  // Activer / désactiver depuis la liste
  app.post('/guild/:guildId/rss/:feedId/toggle', requireLogin, writeLimiter, requireGuildAdmin, loadFeed, (req, res) => {
    rss.updateFeed(req.feed.id, { enabled: req.feed.enabled ? 0 : 1 });
    setFlash(req, 'success', req.feed.enabled ? 'Flux désactivé.' : 'Flux activé ✅');
    res.redirect(rssUrl(req.guild.id));
  });

  // Envoi du dernier article pour tester
  app.post('/guild/:guildId/rss/:feedId/test', requireLogin, strictLimiter, requireGuildAdmin, loadFeed, async (req, res, next) => {
    try {
      try {
        await rss.sendTest(req.guild, req.feed);
        setFlash(req, 'success', 'Dernier article envoyé dans le salon ✅');
      } catch (err) {
        setFlash(req, 'error', `Test impossible : ${err.message}`);
      }
      res.redirect(rssUrl(req.guild.id, req.feed.id));
    } catch (err) {
      next(err);
    }
  });

  // Suppression
  app.post('/guild/:guildId/rss/:feedId/delete', requireLogin, writeLimiter, requireGuildAdmin, loadFeed, (req, res) => {
    rss.deleteFeed(req.feed.id);
    setFlash(req, 'success', `Flux « ${req.feed.title || req.feed.url} » supprimé ✅`);
    res.redirect(rssUrl(req.guild.id));
  });

  // ---------- Épisodes VF du jour ----------
  const episodesUrl = (guildId) => `/guild/${guildId}/episodes`;

  function episodeWarnings(guild, config) {
    if (!config.channelId) return config.enabled ? ['Choisis un salon pour que les annonces puissent partir.'] : [];
    const channel = guild.channels.cache.get(config.channelId) || null;
    const role = config.roleId ? guild.roles.cache.get(config.roleId) : null;
    return [
      episodes.channelProblem(guild, channel),
      config.roleId && !role ? 'Le rôle choisi a été supprimé.' : rss.roleProblem(guild, role, channel),
    ].filter(Boolean);
  }

  // Images du récap : les 15 prochains jours + les images de jours déjà passés
  function episodeImagesView(guildId) {
    const base = `${episodesUrl(guildId)}/images`;
    const today = episodes.parisNow().date;
    const imageDays = episodes.imageDates().map((date) => {
      const has = episodes.hasImage(guildId, date);
      return {
        date,
        label: episodes.shortDate(date),
        isToday: date === today,
        url: has ? `${base}/${date}?v=${episodes.imageVersion(guildId, date)}` : null,
      };
    });
    const pastImages = episodes.listImageDates(guildId).filter((d) => d < today).length;
    return { imageDays, pastImages, todayImage: imageDays[0].url };
  }

  async function renderEpisodes(req, res, { values, status = 200, flash } = {}) {
    const guild = req.guild;
    if (flash) res.locals.flash = flash;
    const st = episodes.status(guild.id);
    let today = [];
    let apiError = null;
    if (st.hasKey) {
      try {
        today = (await episodes.todayEpisodes()).releases;
      } catch (err) {
        apiError = err.message;
      }
    }
    const v = values || st.config;
    res.status(status).render('episodes', {
      guild: guildView(guild),
      active: 'episodes',
      base: episodesUrl(guild.id),
      values: { ...v, roleId: v.roleId || '', channelId: v.channelId || '', color: COLOR_RE.test(v.color || '') ? v.color : episodes.DEFAULTS.color },
      channels: rss.postableChannels(guild),
      roles: rss.mentionableRoles(guild),
      warnings: episodeWarnings(guild, v),
      today,
      todayLabel: episodes.longDate(episodes.parisNow().date),
      ...episodeImagesView(guild.id),
      apiError,
      hasKey: st.hasKey,
      recapSentToday: st.recapSentToday,
      sendError: st.sendError ? st.sendError.message : null,
    });
  }

  app.get('/guild/:guildId/episodes', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      await renderEpisodes(req, res);
    } catch (err) {
      next(err);
    }
  });

  app.post('/guild/:guildId/episodes', requireLogin, writeLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      // On ne fait jamais confiance au formulaire : tout est revérifié ici
      const values = {
        enabled: req.body.enabled === 'on',
        channelId: str(req.body.channelId),
        roleId: str(req.body.roleId),
        recap: req.body.recap === 'on',
        recapTime: str(req.body.recapTime),
        alerts: req.body.alerts === 'on',
        color: str(req.body.color).toLowerCase(),
      };
      const fail = (text) => renderEpisodes(req, res, { values, status: 400, flash: { type: 'error', text } });

      if (values.channelId) {
        const allowed = new Set(rss.postableChannels(guild).map((c) => c.id));
        if (!SNOWFLAKE.test(values.channelId) || !allowed.has(values.channelId)) return fail('Choisis un salon valide.');
      } else if (values.enabled) {
        return fail('Choisis le salon où publier les annonces.');
      }
      if (values.roleId) {
        const allowed = new Set(rss.mentionableRoles(guild).map((r) => r.id));
        if (!SNOWFLAKE.test(values.roleId) || !allowed.has(values.roleId)) return fail('Rôle invalide.');
      }
      const time = episodes.normalizeTime(values.recapTime);
      if (!time) return fail('Heure du récap invalide (exemple : 09:00).');
      if (values.color && !COLOR_RE.test(values.color)) return fail('Couleur invalide.');

      const config = episodes.saveConfig(guild.id, {
        enabled: values.enabled,
        channelId: values.channelId || null,
        roleId: values.roleId || null,
        recap: values.recap,
        recapTime: time,
        alerts: values.alerts,
        color: values.color || episodes.DEFAULTS.color,
      });
      const warnings = episodeWarnings(guild, config);
      setFlash(req, warnings.length ? 'warning' : 'success',
        warnings.length ? `Enregistré, mais : ${warnings.join(' ')}` : 'Réglages enregistrés ✅');
      res.redirect(episodesUrl(guild.id));
    } catch (err) {
      next(err);
    }
  });

  // ----- Images du récap -----
  const recapImageUpload = express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '5mb' });
  const IMAGE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  app.get('/guild/:guildId/episodes/images/:date', requireLogin, requireGuildAdmin, (req, res) => {
    const { date } = req.params;
    if (!IMAGE_DATE_RE.test(date) || !episodes.hasImage(req.guild.id, date)) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=86400');
    res.sendFile(episodes.imagePath(req.guild.id, date));
  });

  app.post('/guild/:guildId/episodes/images/:date', requireLogin, writeLimiter, requireGuildAdmin, recapImageUpload, async (req, res) => {
    const { date } = req.params;
    if (!IMAGE_DATE_RE.test(date)) return res.status(400).json({ error: 'Date invalide.' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Image manquante ou format non supporté (PNG, JPG ou WebP).' });
    }
    try {
      await episodes.saveImage(req.guild.id, date, req.body);
      res.json({ ok: true });
    } catch (err) {
      console.error('[dashboard episodes image]', err.message);
      res.status(400).json({ error: err.expose ? err.message : 'Image illisible ou abîmée.' });
    }
  });

  app.post('/guild/:guildId/episodes/images/:date/delete', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const { date } = req.params;
    if (!IMAGE_DATE_RE.test(date)) return res.status(400).json({ error: 'Date invalide.' });
    episodes.deleteImage(req.guild.id, date);
    res.json({ ok: true });
  });

  app.post('/guild/:guildId/episodes/images/:date/test', requireLogin, strictLimiter, requireGuildAdmin, async (req, res) => {
    const { date } = req.params;
    if (!IMAGE_DATE_RE.test(date)) return res.status(400).json({ error: 'Date invalide.' });
    try {
      await episodes.sendImageTest(req.guild, date);
      const ch = req.guild.channels.cache.get(episodes.getConfig(req.guild.id).channelId);
      res.json({ ok: true, message: `Récap du ${episodes.shortDate(date)} envoyé${ch ? ` dans #${ch.name}` : ''} ✅` });
    } catch (err) {
      console.error('[dashboard episodes test image]', err.message);
      res.status(400).json({ error: err.expose ? err.message : `Envoi impossible : ${err.message}` });
    }
  });

  app.post('/guild/:guildId/episodes/images-purge', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    const n = episodes.deletePastImages(req.guild.id);
    setFlash(req, 'success', n ? `${n} ancienne(s) image(s) supprimée(s) ✅` : 'Aucune ancienne image à supprimer.');
    res.redirect(episodesUrl(req.guild.id));
  });

  app.post('/guild/:guildId/episodes/test', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      try {
        const { count, image } = await episodes.sendRecapNow(req.guild);
        setFlash(req, count || image ? 'success' : 'warning',
          image ? 'Récap envoyé dans le salon avec l’image du jour ✅'
            : count ? `Récap envoyé dans le salon ✅ (${count} épisode${count > 1 ? 's' : ''})`
            : 'Aucun épisode VF au planning aujourd’hui : rien à envoyer.');
      } catch (err) {
        setFlash(req, 'error', `Test impossible : ${err.message}`);
      }
      res.redirect(episodesUrl(req.guild.id));
    } catch (err) {
      next(err);
    }
  });

  // ---------- Niveaux ----------
  const levelsUrl = (guildId) => `/guild/${guildId}/levels`;
  const list = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter((x) => typeof x === 'string');
  const XP_CHANNEL_TYPES = [
    ChannelType.GuildCategory, ChannelType.GuildText, ChannelType.GuildAnnouncement,
    ChannelType.GuildForum, ChannelType.GuildMedia, ChannelType.GuildVoice, ChannelType.GuildStageVoice,
  ];
  const CHANNEL_ICON = {
    [ChannelType.GuildCategory]: 'folder', [ChannelType.GuildText]: 'hash', [ChannelType.GuildAnnouncement]: 'megaphone',
    [ChannelType.GuildForum]: 'message', [ChannelType.GuildMedia]: 'image', [ChannelType.GuildVoice]: 'volume',
    [ChannelType.GuildStageVoice]: 'mic',
  };

  // Réglages de la carte de rang lus dans le formulaire (revalidés par normalizeConfig)
  const rankCardFromBody = (body) => ({
    font: str(body.cardFont),
    colors: { bg1: body.colorBg1, bg2: body.colorBg2, accent: body.colorAccent, text: body.colorText },
  });

  app.get('/guild/:guildId/levels', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const cfg = levels.loadConfig(guild.id);
    const roleName = (id) => guild.roles.cache.get(id)?.name;

    const top = levels.leaderboard(guild.id, 25).map((r) => {
      const m = guild.members.cache.get(r.user_id);
      return {
        ...r,
        name: m?.displayName || req.app.locals.client.users.cache.get(r.user_id)?.username || `Membre parti (${r.user_id})`,
        avatar: m?.displayAvatarURL({ extension: 'png', size: 64 }) || null,
      };
    });

    res.render('levels', {
      guild: guildView(guild),
      active: 'levels',
      base: levelsUrl(guild.id),
      cfg,
      rates: levels.RATES,
      maxRewards: levels.MAX_REWARDS,
      fonts: listFonts(),
      cardDefaults: levels.DEFAULTS.card,
      textChannels: textChannels(guild),
      // Rôles récompenses possibles : ceux qu'Aiby (et toi) pouvez donner
      rewardRoles: [...guild.roles.cache.values()]
        .filter((r) => !rr.checkRoleAssignable(guild, r, req.member))
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name })),
      rewardsBroken: cfg.rewards.list.filter((r) => !roleName(r.roleId)).length,
      allRoles: [...guild.roles.cache.values()]
        .filter((r) => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name })),
      xpChannels: [...guild.channels.cache.values()]
        .filter((c) => XP_CHANNEL_TYPES.includes(c.type))
        .sort((a, b) => a.rawPosition - b.rawPosition || a.type - b.type)
        .map((c) => ({ id: c.id, name: c.name, icon: CHANNEL_ICON[c.type] || 'hash' })),
      top,
      total: levels.countRanked(guild.id),
      me: { display: req.member.displayName },
    });
  });

  app.post('/guild/:guildId/levels', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const b = req.body;
    const back = levelsUrl(guild.id);
    const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };
    const current = levels.loadConfig(guild.id);

    // Annonce
    const announceMode = str(b.announceMode);
    const announceChannelId = str(b.announceChannelId);
    const message = str(b.announceMessage);
    let announceChannel = null;
    if (announceChannelId) {
      announceChannel = SNOWFLAKE.test(announceChannelId) ? guild.channels.cache.get(announceChannelId) : null;
      if (!announceChannel || announceChannel.type !== ChannelType.GuildText) return fail("Salon d'annonce invalide.");
    }
    if (announceMode === 'channel' && !announceChannel) return fail("Choisis le salon où annoncer les montées de niveau.");
    if (!message || message.length > 1000) return fail('Le message d’annonce doit faire entre 1 et 1000 caractères.');

    // Récompenses : deux listes alignées (niveau[i] ↔ rôle[i])
    const lvls = list(b.rewardLevel);
    const roleIds = list(b.rewardRole);
    const rewards = [];
    for (let i = 0; i < Math.max(lvls.length, roleIds.length); i += 1) {
      const lvl = str(lvls[i]);
      const roleId = str(roleIds[i]);
      if (!lvl && !roleId) continue; // ligne vide
      const n = Number(lvl);
      if (!Number.isInteger(n) || n < 1 || n > levels.MAX_LEVEL) return fail(`Niveau de récompense invalide (1 à ${levels.MAX_LEVEL}).`);
      const role = SNOWFLAKE.test(roleId) ? guild.roles.cache.get(roleId) : null;
      if (!role) return fail(`Choisis un rôle pour la récompense du niveau ${n}.`);
      // Les rôles déjà enregistrés restent acceptés tels quels, les nouveaux sont vérifiés
      const known = current.rewards.list.some((r) => r.roleId === roleId);
      const problem = rr.checkRoleAssignable(guild, role, req.member);
      if (problem && !known) return fail(`@${role.name} : ${problem}`);
      rewards.push({ level: n, roleId });
    }
    if (rewards.length > levels.MAX_REWARDS) return fail(`${levels.MAX_REWARDS} récompenses maximum.`);

    // Rôles et salons sans XP : uniquement des éléments qui existent vraiment
    const noXpRoleIds = list(b.noXpRoleIds).filter((id) => SNOWFLAKE.test(id) && guild.roles.cache.has(id));
    const noXpChannelIds = list(b.noXpChannelIds).filter((id) => SNOWFLAKE.test(id) && guild.channels.cache.has(id));

    const next = levels.normalizeConfig({
      enabled: b.enabled === 'on',
      announce: { mode: announceMode, channelId: announceChannel?.id ?? null, message },
      rewards: { stack: b.rewardsMode !== 'replace', removeOnLoss: b.removeOnLoss === 'on', list: rewards },
      rate: Number(b.rate),
      text: {
        enabled: b.textEnabled === 'on',
        min: b.textMin, max: b.textMax, cooldown: b.textCooldown, forumBonus: b.forumBonus,
      },
      voice: {
        enabled: b.voiceEnabled === 'on',
        xp: b.voiceXp,
        every: b.voiceEvery,
        needCompany: b.voiceNeedCompany === 'on',
        ignoreMuted: b.voiceIgnoreMuted === 'on',
      },
      noXpRoles: { mode: b.noXpRolesMode, ids: noXpRoleIds },
      noXpChannels: { mode: b.noXpChannelsMode, ids: noXpChannelIds },
      card: rankCardFromBody(b),
    });
    levels.saveConfig(guild.id, next);

    const warnings = [];
    if (announceChannel) {
      const perms = announceChannel.permissionsFor(guild.members.me);
      if (!perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
        warnings.push("Aiby ne peut pas écrire dans le salon d'annonce.");
      }
    }
    if (next.rewards.list.length && !guild.members.me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      warnings.push('Aiby a besoin de la permission « Gérer les rôles » pour donner les récompenses.');
    }
    if (next.noXpChannels.mode === 'only' && !next.noXpChannels.ids.length) {
      warnings.push("Aucun salon n'est autorisé : personne ne gagnera d'XP.");
    }
    setFlash(req, warnings.length ? 'warning' : 'success', warnings.length ? `Enregistré, mais : ${warnings.join(' ')}` : 'Modifications enregistrées ✅');
    res.redirect(back);
  });

  // Aperçu de la carte de rang avec le profil de l'admin (rien n'est enregistré)
  app.post('/guild/:guildId/levels/preview.png', requireLogin, previewLimiter, requireGuildAdmin, async (req, res) => {
    try {
      const card = levels.normalizeConfig({ card: rankCardFromBody(req.body) }).card;
      const stats = levels.getStats(req.guild.id, req.member.id);
      const buffer = await createRankCard({
        displayName: req.member.displayName,
        avatarUrl: req.member.displayAvatarURL({ extension: 'png', size: 256 }),
        stats,
        card,
      });
      res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.send(buffer);
    } catch (err) {
      console.error('[dashboard levels preview]', err);
      res.status(500).end();
    }
  });

  // Remise à zéro de tout le classement (confirmation obligatoire)
  app.post('/guild/:guildId/levels/reset', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    if (str(req.body.confirm).toUpperCase() !== 'RESET') {
      setFlash(req, 'error', 'Tape RESET dans le champ pour confirmer la remise à zéro.');
      return res.redirect(levelsUrl(req.guild.id));
    }
    const n = levels.resetGuild(req.guild.id);
    setFlash(req, 'success', `Classement remis à zéro (${n} membre(s)). Les rôles déjà donnés ne sont pas retirés.`);
    res.redirect(levelsUrl(req.guild.id));
  });

  // ---------- Coins ----------
  const economyUrl = (guildId) => `/guild/${guildId}/economy`;
  const shopAdminUrl = (guildId) => `/guild/${guildId}/shop`;
  const logoSrc = (guildId, cfg) => (economy.hasLogo(guildId) ? `/guild/${guildId}/economy/logo.png?v=${cfg.currency.logoVersion}` : null);
  const COOLDOWN_UNITS = { s: 1, m: 60, h: 3600 };
  // 3600 s s'affiche « 1 heure », 90 s reste « 90 secondes »
  const splitCooldown = (sec) => {
    if (sec > 0 && sec % 3600 === 0) return { value: sec / 3600, unit: 'h' };
    if (sec > 0 && sec % 60 === 0) return { value: sec / 60, unit: 'm' };
    return { value: sec, unit: 's' };
  };
  const nameOf = (guild, userId) =>
    guild.members.cache.get(userId)?.displayName ||
    client.users.cache.get(userId)?.username ||
    `Membre parti (${userId})`;
  const avatarOf = (guild, userId) => guild.members.cache.get(userId)?.displayAvatarURL({ extension: 'png', size: 64 }) || null;
  const logoUpload = express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '5mb' });

  app.get('/guild/:guildId/economy', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const cfg = economy.loadConfig(guild.id);
    const top = economy.leaderboard(guild.id, 25).map((r) => ({
      ...r, name: nameOf(guild, r.user_id), avatar: avatarOf(guild, r.user_id),
    }));
    res.render('economy', {
      guild: guildView(guild),
      active: 'economy',
      base: economyUrl(guild.id),
      cfg,
      cooldown: splitCooldown(cfg.text.cooldown),
      maxCooldown: economy.MAX_COOLDOWN,
      logo: logoSrc(guild.id, cfg),
      allRoles: [...guild.roles.cache.values()]
        .filter((r) => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name })),
      channels: [...guild.channels.cache.values()]
        .filter((c) => XP_CHANNEL_TYPES.includes(c.type))
        .sort((a, b) => a.rawPosition - b.rawPosition || a.type - b.type)
        .map((c) => ({ id: c.id, name: c.name, icon: CHANNEL_ICON[c.type] || 'hash' })),
      top,
      total: economy.countRich(guild.id),
      supply: economy.totalSupply(guild.id),
      shopAdmin: shopAdminUrl(guild.id),
    });
  });

  app.post('/guild/:guildId/economy', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    const b = req.body;
    const back = economyUrl(guild.id);
    const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };
    const current = economy.loadConfig(guild.id);

    const name = str(b.currencyName);
    if (!name || name.length > 32 || /[<>@`*_~|\\]/.test(name)) {
      return fail('Nom de la monnaie invalide : 1 à 32 caractères, sans < > @ ` * _ ~ | \\.');
    }
    const emoji = economy.cleanEmoji(str(b.currencyEmoji));
    if (emoji === null) return fail('Emoji invalide : un emoji simple (🪙) ou un emoji du serveur (<:nom:id>).');

    const unit = COOLDOWN_UNITS[str(b.cooldownUnit)] ? str(b.cooldownUnit) : 's';
    const value = Number(str(b.cooldownValue));
    if (!Number.isFinite(value) || value < 0) return fail('Délai anti-spam invalide.');
    const cooldown = Math.round(value * COOLDOWN_UNITS[unit]);
    if (cooldown > economy.MAX_COOLDOWN) return fail('Délai anti-spam : 24 heures maximum.');

    const noCoinRoleIds = list(b.noCoinRoleIds).filter((id) => SNOWFLAKE.test(id) && guild.roles.cache.has(id));
    const noCoinChannelIds = list(b.noCoinChannelIds).filter((id) => SNOWFLAKE.test(id) && guild.channels.cache.has(id));

    const next = economy.normalizeConfig({
      ...current,
      enabled: b.enabled === 'on',
      currency: { ...current.currency, name, emoji },
      text: { enabled: b.textEnabled === 'on', min: b.textMin, max: b.textMax, cooldown },
      voice: {
        enabled: b.voiceEnabled === 'on',
        amount: b.voiceAmount,
        every: b.voiceEvery,
        needCompany: b.voiceNeedCompany === 'on',
        ignoreMuted: b.voiceIgnoreMuted === 'on',
      },
      deletePenalty: { enabled: b.deletePenaltyEnabled === 'on', amount: b.deletePenaltyAmount },
      noCoinRoles: { mode: b.noCoinRolesMode, ids: noCoinRoleIds },
      noCoinChannels: { mode: b.noCoinChannelsMode, ids: noCoinChannelIds },
    });
    economy.saveConfig(guild.id, next);

    const warnings = [];
    if (next.noCoinChannels.mode === 'only' && !next.noCoinChannels.ids.length) {
      warnings.push("Aucun salon n'est autorisé : personne ne gagnera de coins.");
    }
    if (next.text.enabled && next.text.max === 0) warnings.push('Le gain maximum est à 0 : écrire ne rapporte rien.');
    if (next.deletePenalty.enabled && !guild.members.me.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
      warnings.push("Donne à Aiby la permission « Voir les logs du serveur » pour savoir qui a supprimé les messages dans le journal.");
    }
    setFlash(req, warnings.length ? 'warning' : 'success', warnings.length ? `Enregistré, mais : ${warnings.join(' ')}` : 'Modifications enregistrées ✅');
    res.redirect(back);
  });

  // Logo de la monnaie
  app.get('/guild/:guildId/economy/logo.png', requireLogin, requireGuildAdmin, (req, res) => {
    if (!economy.hasLogo(req.guild.id)) return res.status(404).end();
    res.set('Cache-Control', 'private, max-age=86400');
    res.sendFile(economy.logoPath(req.guild.id));
  });

  app.post('/guild/:guildId/economy/logo', requireLogin, strictLimiter, requireGuildAdmin, logoUpload, async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Image manquante ou format non supporté (PNG, JPG ou WebP).' });
    }
    try {
      await economy.saveLogo(req.guild.id, req.body);
      res.json({ ok: true, url: logoSrc(req.guild.id, economy.loadConfig(req.guild.id)) });
    } catch (err) {
      console.error('[dashboard logo]', err.message);
      res.status(400).json({ error: 'Image illisible ou dimensions invalides (32 px minimum).' });
    }
  });

  app.post('/guild/:guildId/economy/logo/delete', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    economy.deleteLogo(req.guild.id);
    res.json({ ok: true });
  });

  app.post('/guild/:guildId/economy/reset', requireLogin, strictLimiter, requireGuildAdmin, (req, res) => {
    if (str(req.body.confirm).toUpperCase() !== 'RESET') {
      setFlash(req, 'error', 'Tape RESET dans le champ pour confirmer la remise à zéro.');
      return res.redirect(economyUrl(req.guild.id));
    }
    const n = economy.resetGuild(req.guild.id, req.session.user.id);
    setFlash(req, 'success', `Tous les soldes ont été remis à zéro (${n} membre(s)).`);
    res.redirect(economyUrl(req.guild.id));
  });

  // ---------- Journal des coins et de la boutique ----------
  const logsUrl = (guildId) => `/guild/${guildId}/economy/logs`;
  const LOGS_PER_PAGE = 50;
  const PURCHASE_STATUSES = ['pending', 'done', 'refunded'];
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  // Nom ou ID (ou mention) -> liste d'identifiants de membres
  async function findUserIds(guild, raw) {
    const q = raw.replace(/^<@!?(\d{17,20})>$/, '$1').trim();
    if (SNOWFLAKE.test(q)) return [q];
    const low = q.toLowerCase();
    const ids = new Set();
    const fetched = await guild.members.fetch({ query: q, limit: 50 }).catch(() => null);
    fetched?.forEach((m) => ids.add(m.id));
    const match = (...names) => names.some((n) => n && n.toLowerCase().includes(low));
    guild.members.cache.forEach((m) => { if (match(m.displayName, m.user.username, m.user.globalName)) ids.add(m.id); });
    client.users.cache.forEach((u) => { if (match(u.username, u.globalName)) ids.add(u.id); }); // membres partis
    return [...ids].slice(0, 300);
  }

  // Lit les filtres de l'URL ; renvoie aussi les valeurs à réafficher dans le formulaire
  async function logFilters(guild, query) {
    const q = (k, max = 100) => (typeof query[k] === 'string' ? query[k].trim().slice(0, max) : '');
    const num = (k) => {
      const v = q(k, 12);
      if (!v) return null;
      const n = Number(v);
      return Number.isInteger(n) && n >= 0 ? n : null;
    };
    const day = (k) => {
      const v = q(k, 10);
      if (!DATE_RE.test(v)) return null;
      const t = new Date(`${v}T00:00:00`).getTime();
      return Number.isFinite(t) ? Math.floor(t / 1000) : null;
    };
    const form = {
      member: q('member'),
      by: q('by'),
      item: q('item', 60),
      actor: ['system', 'staff', 'self'].includes(q('actor')) ? q('actor') : '',
      types: list(query.type).filter((t) => economy.LOG_TYPES[t]),
      from: DATE_RE.test(q('from')) ? q('from') : '',
      to: DATE_RE.test(q('to')) ? q('to') : '',
      min: num('min'),
      max: num('max'),
      status: PURCHASE_STATUSES.includes(q('status')) ? q('status') : '',
      sort: economy.LOG_SORTS[q('sort')] ? q('sort') : 'recent',
    };
    const filters = {
      types: form.types, item: form.item || null, actor: form.actor || null,
      from: day('from'), to: day('to') !== null ? day('to') + 86400 : null, // « au » inclut toute la journée
      min: form.min, max: form.max, status: form.status || null, sort: form.sort,
    };
    if (form.member) filters.userIds = await findUserIds(guild, form.member);
    if (form.by) filters.actorIds = await findUserIds(guild, form.by);
    return { form, filters };
  }

  const fmtDate = (s) => new Date(s * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'medium' });

  app.get('/guild/:guildId/economy/logs', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const cfg = economy.loadConfig(guild.id);
      const { form, filters } = await logFilters(guild, req.query);

      // Export CSV (10 000 lignes max, mêmes filtres)
      if (req.query.format === 'csv') {
        const { rows } = economy.searchLogs(guild.id, filters, { limit: 10000 });
        // Un tableur exécute les cellules qui commencent par = + - @ : on les neutralise
        const cell = (v) => {
          let s = v === null || v === undefined ? '' : String(v);
          if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
          return `"${s.replace(/"/g, '""')}"`;
        };
        const lines = [['Date', 'Type', 'Membre', 'ID membre', 'Montant', 'Solde après', 'Article', 'Statut achat', 'Fait par', 'Note']];
        for (const r of rows) {
          lines.push([
            cell(fmtDate(r.created_at)), cell(economy.LOG_TYPES[r.type]?.label || r.type),
            cell(r.user_id ? nameOf(guild, r.user_id) : ''), cell(r.user_id || ''), r.amount, r.balance_after ?? '',
            cell(r.item_name || ''), cell({ done: 'Livré', pending: 'À livrer', refunded: 'Remboursé' }[r.purchase_status] || ''), cell(r.actor_id ? (r.actor_id === r.user_id ? `${nameOf(guild, r.actor_id)} (lui-même)` : nameOf(guild, r.actor_id)) : 'Automatique'), cell(r.note || ''),
          ]);
        }
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="journal-coins-${guild.id}.csv"` });
        return res.send('﻿' + lines.map((l) => l.join(';')).join('\r\n'));
      }

      const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
      const { rows, stats } = economy.searchLogs(guild.id, filters, { limit: LOGS_PER_PAGE, offset: (page - 1) * LOGS_PER_PAGE });
      const pages = Math.max(1, Math.ceil(stats.total / LOGS_PER_PAGE));

      // URL de la même recherche, avec d'autres paramètres
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) {
        if (k === 'types') v.forEach((t) => params.append('type', t));
        else if (v !== '' && v !== null && !(k === 'sort' && v === 'recent')) params.set(k, String(v));
      }
      const withParams = (extra) => {
        const p = new URLSearchParams(params);
        for (const [k, v] of Object.entries(extra)) { if (v === null) p.delete(k); else p.set(k, v); }
        const s = p.toString();
        return `${logsUrl(guild.id)}${s ? `?${s}` : ''}`;
      };

      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' }); // AAAA-MM-JJ
      res.render('economy-logs', {
        guild: guildView(guild),
        active: 'ecologs',
        base: logsUrl(guild.id),
        cfg,
        form,
        types: economy.LOG_TYPES,
        sorts: { recent: 'Plus récents', old: 'Plus anciens', big: 'Plus gros montants' },
        rows: rows.map((r) => ({
          ...r,
          date: fmtDate(r.created_at),
          t: economy.LOG_TYPES[r.type] || { label: r.type, icon: '•' },
          userName: r.user_id ? nameOf(guild, r.user_id) : null,
          avatar: r.user_id ? avatarOf(guild, r.user_id) : null,
          actorName: r.actor_id ? nameOf(guild, r.actor_id) : null,
          actorSelf: Boolean(r.actor_id && r.actor_id === r.user_id),
          actorAvatar: r.actor_id && r.actor_id !== r.user_id ? avatarOf(guild, r.actor_id) : null,
          actorLink: r.actor_id && r.actor_id !== r.user_id ? withParams({ by: r.actor_id, page: null }) : null,
          memberLink: r.user_id ? withParams({ member: r.user_id, page: null }) : null,
        })),
        stats,
        page,
        pages,
        prevUrl: page > 1 ? withParams({ page: String(page - 1) }) : null,
        nextUrl: page < pages ? withParams({ page: String(page + 1) }) : null,
        csvUrl: withParams({ format: 'csv', page: null }),
        current: req.originalUrl,
        filtered: params.toString() !== '',
        presets: [
          { label: '⏳ Achats à livrer', url: `${logsUrl(guild.id)}?type=purchase&status=pending&sort=old` },
          { label: '🛒 Boutique', url: `${logsUrl(guild.id)}?type=purchase&type=refund&type=deliver` },
          { label: '🛡️ Actions du staff', url: `${logsUrl(guild.id)}?actor=staff` },
          { label: '🧹 Supprimés par un modérateur', url: `${logsUrl(guild.id)}?type=delete_penalty&actor=staff` },
          { label: '🗑️ Messages supprimés', url: `${logsUrl(guild.id)}?type=delete_penalty` },
          { label: '📅 Aujourd’hui', url: `${logsUrl(guild.id)}?from=${today}&to=${today}` },
        ],
        shopAdmin: shopAdminUrl(guild.id),
        auditMissing: cfg.deletePenalty.enabled && !guild.members.me.permissions.has(PermissionFlagsBits.ViewAuditLog),
      });
    } catch (err) {
      next(err);
    }
  });

  // ---------- Logs du serveur Discord (journal d'audit) ----------
  const auditUrl = (guildId) => `/guild/${guildId}/audit`;
  const AUDIT_PER_PAGE = 50;

  // Salon, rôle ou membre (nom, mention ou ID) -> identifiants
  async function findTargetIds(guild, raw) {
    const q = raw.replace(/^<[@#][!&]?(\d{17,20})>$/, '$1').replace(/^[#@]/, '').trim();
    if (SNOWFLAKE.test(q)) return [q];
    const low = q.toLowerCase();
    const ids = new Set(await findUserIds(guild, q));
    guild.channels.cache.forEach((c) => { if (c.name.toLowerCase().includes(low)) ids.add(c.id); });
    guild.roles.cache.forEach((r) => { if (r.name.toLowerCase().includes(low)) ids.add(r.id); });
    return [...ids].slice(0, 500);
  }

  async function auditFilters(guild, query) {
    const q = (k, max = 100) => (typeof query[k] === 'string' ? query[k].trim().slice(0, max) : '');
    const day = (v) => {
      if (!DATE_RE.test(v)) return null;
      const t = new Date(`${v}T00:00:00`).getTime();
      return Number.isFinite(t) ? Math.floor(t / 1000) : null;
    };
    const form = {
      target: q('target'),
      by: q('by'),
      text: q('text', 80),
      origin: ['human', 'bot'].includes(q('origin')) ? q('origin') : '',
      reason: ['with', 'without'].includes(q('reason')) ? q('reason') : '',
      types: list(query.type).filter((t) => auditLog.ACTIONS[t]),
      from: DATE_RE.test(q('from')) ? q('from') : '',
      to: DATE_RE.test(q('to')) ? q('to') : '',
      sort: auditLog.SORTS[q('sort')] ? q('sort') : 'recent',
    };
    const to = day(form.to);
    const filters = {
      kinds: form.types, text: form.text || null, origin: form.origin || null, reason: form.reason || null,
      from: day(form.from), to: to !== null ? to + 86400 : null, sort: form.sort,
    };
    if (form.target) {
      filters.targetIds = await findTargetIds(guild, form.target);
      // Un salon ou un rôle supprimé n'existe plus : on cherche aussi dans le nom gardé en base
      if (!SNOWFLAKE.test(form.target)) filters.targetText = form.target.replace(/^[#@]/, '');
    }
    if (form.by) filters.executorIds = await findUserIds(guild, form.by);
    return { form, filters };
  }

  // Nom affiché d'une cible selon son type
  function auditTarget(guild, r) {
    if (!r.target_id && !r.target_name) return null;
    const type = r.target_type;
    if (type === 'User') {
      const m = guild.members.cache.get(r.target_id);
      return { kind: 'user', name: m?.displayName || client.users.cache.get(r.target_id)?.username || r.target_name || `Membre parti (${r.target_id})`, avatar: m?.displayAvatarURL({ extension: 'png', size: 64 }) || null };
    }
    if (type === 'Guild') return { kind: 'guild', name: 'Le serveur' };
    if (type === 'Channel' || type === 'Thread') {
      const c = guild.channels.cache.get(r.target_id);
      return { kind: 'channel', name: `#${c?.name || r.target_name || r.target_id}`, gone: !c };
    }
    if (type === 'Role') {
      const role = guild.roles.cache.get(r.target_id);
      return { kind: 'role', name: `@${role?.name || r.target_name || r.target_id}`, gone: !role };
    }
    if (type === 'Invite') return { kind: 'other', name: `Invitation ${r.target_name || ''}`.trim() };
    return { kind: 'other', name: r.target_name || r.target_id };
  }

  const executorName = (guild, r) =>
    guild.members.cache.get(r.executor_id)?.displayName || client.users.cache.get(r.executor_id)?.username || r.executor_name || `Membre parti (${r.executor_id})`;

  app.get('/guild/:guildId/audit', requireLogin, requireGuildAdmin, async (req, res, next) => {
    try {
      const guild = req.guild;
      const canRead = auditLog.canRead(guild);
      if (canRead) await auditLog.quickSync(guild); // rattrape ce qui manque (bot hors ligne, etc.)
      const { form, filters } = await auditFilters(guild, req.query);

      if (req.query.format === 'csv') {
        const { rows } = auditLog.search(guild.id, filters, { limit: 10000 });
        const cell = (v) => {
          let s = v === null || v === undefined ? '' : String(v);
          if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
          return `"${s.replace(/"/g, '""')}"`;
        };
        const lines = [['Date', 'Action', 'Fait par', 'ID auteur', 'Bot', 'Cible', 'ID cible', 'Détails', 'Raison']];
        for (const r of rows) {
          const details = [...auditLog.describeExtra(guild, r), ...auditLog.describeChanges(guild, r).map((c) => `${c.label} : ${c.text}`)].join(' | ');
          lines.push([
            cell(fmtDate(r.created_at)), cell(auditLog.ACTIONS[r.kind]?.label || r.kind),
            cell(r.executor_id ? executorName(guild, r) : ''), cell(r.executor_id || ''), r.executor_bot ? 'oui' : 'non',
            cell(auditTarget(guild, r)?.name || ''), cell(r.target_id || ''), cell(details), cell(r.reason || ''),
          ]);
        }
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="logs-serveur-${guild.id}.csv"` });
        return res.send('﻿' + lines.map((l) => l.join(';')).join('\r\n'));
      }

      const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
      const { rows, stats, oldest } = auditLog.search(guild.id, filters, { limit: AUDIT_PER_PAGE, offset: (page - 1) * AUDIT_PER_PAGE });
      const pages = Math.max(1, Math.ceil(stats.total / AUDIT_PER_PAGE));

      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(form)) {
        if (k === 'types') v.forEach((t) => params.append('type', t));
        else if (v !== '' && v !== null && !(k === 'sort' && v === 'recent')) params.set(k, String(v));
      }
      const withParams = (extra) => {
        const p = new URLSearchParams(params);
        for (const [k, v] of Object.entries(extra)) { if (v === null) p.delete(k); else p.set(k, v); }
        const s = p.toString();
        return `${auditUrl(guild.id)}${s ? `?${s}` : ''}`;
      };
      const base = auditUrl(guild.id);
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

      res.render('audit-logs', {
        guild: guildView(guild),
        active: 'auditlogs',
        base,
        form,
        types: auditLog.ACTIONS,
        sorts: { recent: 'Plus récents', old: 'Plus anciens' },
        rows: rows.map((r) => {
          const target = auditTarget(guild, r);
          return {
            ...r,
            date: fmtDate(r.created_at),
            a: auditLog.ACTIONS[r.kind] || auditLog.ACTIONS.other,
            executorName: r.executor_id ? executorName(guild, r) : null,
            executorAvatar: r.executor_id ? avatarOf(guild, r.executor_id) : null,
            executorLink: r.executor_id ? withParams({ by: r.executor_id, page: null }) : null,
            target,
            targetLink: target && r.target_id && target.kind !== 'guild' ? withParams({ target: r.target_id, page: null }) : null,
            extra: auditLog.describeExtra(guild, r),
            changes: auditLog.describeChanges(guild, r),
          };
        }),
        stats,
        oldest: oldest ? fmtDate(oldest).split(' ')[0] : null,
        page,
        pages,
        prevUrl: page > 1 ? withParams({ page: String(page - 1) }) : null,
        nextUrl: page < pages ? withParams({ page: String(page + 1) }) : null,
        csvUrl: withParams({ format: 'csv', page: null }),
        filtered: params.toString() !== '',
        canRead,
        presets: [
          { label: '🔨 Sanctions', url: `${base}?type=member_timeout&type=member_kick&type=member_ban&type=member_unban&type=member_prune&type=automod` },
          { label: '🎭 Rôles des membres', url: `${base}?type=member_role` },
          { label: '🗑️ Messages supprimés', url: `${base}?type=message_delete&type=message_bulk_delete` },
          { label: '#️⃣ Salons et fils', url: `${base}?type=channel_create&type=channel_update&type=channel_delete&type=channel_overwrite&type=thread&type=thread_delete` },
          { label: '🛡️ Rôles du serveur', url: `${base}?type=role_create&type=role_update&type=role_delete` },
          { label: '🤖 Actions des bots', url: `${base}?origin=bot` },
          { label: '👤 Actions humaines', url: `${base}?origin=human` },
          { label: '📅 Aujourd’hui', url: `${base}?from=${today}&to=${today}` },
        ],
      });
    } catch (err) {
      next(err);
    }
  });

  // Relit tout ce que Discord garde encore (45 jours) pour combler d'éventuels trous
  app.post('/guild/:guildId/audit/sync', requireLogin, strictLimiter, requireGuildAdmin, async (req, res) => {
    const guild = req.guild;
    if (!auditLog.canRead(guild)) {
      setFlash(req, 'error', 'Aiby n’a pas la permission « Voir les logs du serveur ».');
      return res.redirect(auditUrl(guild.id));
    }
    try {
      const { added } = await auditLog.sync(guild, { full: true });
      setFlash(req, 'success', added ? `${added} entrée(s) récupérée(s) depuis Discord.` : 'Tout était déjà à jour.');
    } catch (err) {
      console.error('[auditLog] synchro :', err.message);
      setFlash(req, 'error', 'Discord n’a pas répondu. Réessaie dans un instant.');
    }
    res.redirect(auditUrl(guild.id));
  });

  // ---------- Boutique (administration) ----------
  const shopRoles = (guild, member) =>
    [...guild.roles.cache.values()]
      .filter((r) => !rr.checkRoleAssignable(guild, r, member))
      .sort((a, b) => b.position - a.position)
      .map((r) => ({ id: r.id, name: r.name }));

  function loadItem(req, res, next) {
    const item = economy.getItem(req.guild.id, req.params.itemId);
    if (!item) return res.status(404).render('error', { message: 'Article introuvable.' });
    req.item = item;
    next();
  }

  // Lit et vérifie un article envoyé par le formulaire
  function itemFromBody(req, existing = null) {
    const b = req.body;
    const parsed = economy.parseItem({
      name: b.name, description: b.description, emoji: str(b.emoji), price: str(b.price),
      stock: str(b.stock), perUser: str(b.perUser), roleId: str(b.roleId), enabled: b.enabled === 'on',
      petKind: str(b.petKind), petPercent: str(b.petPercent), petTurns: str(b.petTurns),
    });
    if (!parsed.ok) return parsed;
    const roleId = parsed.item.role_id;
    if (parsed.item.pet_item && str(b.roleId)) return { ok: false, reason: 'Une potion de Pet ne peut pas aussi donner un rôle : choisis « Aucun » comme rôle.' };
    if (str(b.roleId) && !roleId) return { ok: false, reason: 'Rôle invalide.' };
    if (roleId) {
      const role = req.guild.roles.cache.get(roleId);
      if (!role) return { ok: false, reason: 'Ce rôle n’existe plus.' };
      // Un rôle déjà enregistré reste accepté tel quel, un nouveau est vérifié
      const problem = rr.checkRoleAssignable(req.guild, role, req.member);
      if (problem && existing?.role_id !== roleId) return { ok: false, reason: `@${role.name} : ${problem}` };
    }
    return parsed;
  }

  app.get('/guild/:guildId/shop', requireLogin, requireGuildAdmin, (req, res) => {
    const guild = req.guild;
    if (require('../modules/pets/items').ensurePotions(guild.id)) shopDiscord.refreshPanel(guild).catch(() => {});
    const cfg = economy.loadConfig(guild.id);
    const items = economy.listItems(guild.id).map((it) => {
      const role = it.role_id ? guild.roles.cache.get(it.role_id) : null;
      return {
        ...it,
        roleName: role?.name || null,
        problem: it.role_id ? (role ? rr.checkRoleAssignable(guild, role) : 'Ce rôle a été supprimé du serveur.') : null,
      };
    });
    const purchases = economy.pendingPurchases(guild.id, 40).map((p) => ({
      ...p, name: nameOf(guild, p.user_id), date: new Date(p.created_at * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }),
    }));
    res.render('shop-admin', {
      guild: guildView(guild),
      active: 'shop',
      base: shopAdminUrl(guild.id),
      cfg,
      logo: logoSrc(guild.id, cfg),
      items,
      maxItems: economy.MAX_ITEMS,
      roles: shopRoles(guild, req.member),
      textChannels: textChannels(guild),
      purchases,
      pending: economy.pendingCount(guild.id),
      panelUrl: cfg.shop.panel.messageId && cfg.shop.panel.channelId
        ? `https://discord.com/channels/${guild.id}/${cfg.shop.panel.channelId}/${cfg.shop.panel.messageId}`
        : null,
      economyUrl: economyUrl(guild.id),
      logsUrl: logsUrl(guild.id),
    });
  });

  app.post('/guild/:guildId/shop', requireLogin, strictLimiter, requireGuildAdmin, async (req, res) => {
    const guild = req.guild;
    const b = req.body;
    const back = shopAdminUrl(guild.id);
    const fail = (text) => { setFlash(req, 'error', text); return res.redirect(back); };
    const current = economy.loadConfig(guild.id);

    const title = str(b.shopTitle);
    const description = str(b.shopDescription);
    if (!title || title.length > 60) return fail('Le titre doit faire entre 1 et 60 caractères.');
    if (description.length > 500) return fail('La description est limitée à 500 caractères.');
    let logChannel = null;
    const logChannelId = str(b.logChannelId);
    if (logChannelId) {
      logChannel = SNOWFLAKE.test(logChannelId) ? guild.channels.cache.get(logChannelId) : null;
      if (!logChannel || logChannel.type !== ChannelType.GuildText) return fail('Salon des achats invalide.');
    }

    const next = economy.normalizeConfig({
      ...current,
      shop: {
        ...current.shop, enabled: b.shopEnabled === 'on', title, description, logChannelId: logChannel?.id ?? null,
        // Couleurs des boutons (valeurs revérifiées par normalizeConfig)
        buttons: Object.fromEntries(Object.keys(current.shop.buttons).map((k) => [k, str(b[`btn_${k}`]) || current.shop.buttons[k]])),
      },
    });
    economy.saveConfig(guild.id, next);

    const warnings = [];
    if (next.shop.enabled && !next.enabled) warnings.push('le module Coins est désactivé, la boutique restera fermée tant qu’il ne l’est pas.');
    if (logChannel && !logChannel.permissionsFor(guild.members.me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
      warnings.push("Aiby ne peut pas écrire dans le salon des achats.");
    }
    const panel = await shopDiscord.refreshPanel(guild);
    if (!panel.ok) warnings.push(`le panneau Discord n’a pas pu être mis à jour (${panel.reason}).`);
    setFlash(req, warnings.length ? 'warning' : 'success', warnings.length ? `Enregistré, mais ${warnings.join(' ')}` : 'Modifications enregistrées ✅');
    res.redirect(back);
  });

  app.post('/guild/:guildId/shop/items/new', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    const back = shopAdminUrl(req.guild.id);
    const parsed = itemFromBody(req);
    if (!parsed.ok) { setFlash(req, 'error', parsed.reason); return res.redirect(back); }
    const result = economy.createItem(req.guild.id, parsed.item);
    if (result.ok) shopDiscord.refreshPanel(req.guild).catch(() => {});
    setFlash(req, result.ok ? 'success' : 'error', result.ok ? 'Article ajouté ✅' : result.reason);
    res.redirect(result.ok ? `${back}#item-${result.id}` : back);
  });

  app.post('/guild/:guildId/shop/items/:itemId', requireLogin, writeLimiter, requireGuildAdmin, loadItem, (req, res) => {
    const back = shopAdminUrl(req.guild.id);
    const parsed = itemFromBody(req, req.item);
    if (!parsed.ok) { setFlash(req, 'error', parsed.reason); return res.redirect(`${back}#item-${req.item.id}`); }
    economy.updateItem(req.guild.id, req.item.id, parsed.item);
    shopDiscord.refreshPanel(req.guild).catch(() => {});
    setFlash(req, 'success', `« ${parsed.item.name} » enregistré ✅`);
    res.redirect(`${back}#item-${req.item.id}`);
  });

  app.post('/guild/:guildId/shop/items/:itemId/delete', requireLogin, writeLimiter, requireGuildAdmin, loadItem, (req, res) => {
    economy.deleteItem(req.guild.id, req.item.id);
    shopDiscord.refreshPanel(req.guild).catch(() => {});
    setFlash(req, 'success', `« ${req.item.name} » supprimé. L’historique des achats est conservé.`);
    res.redirect(shopAdminUrl(req.guild.id));
  });

  // Panneau public sur Discord (bouton « Ouvrir la boutique »)
  app.post('/guild/:guildId/shop/panel', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      const back = shopAdminUrl(req.guild.id);
      const channelId = str(req.body.panelChannelId);
      const channel = SNOWFLAKE.test(channelId) ? req.guild.channels.cache.get(channelId) : null;
      if (!channel || channel.type !== ChannelType.GuildText) { setFlash(req, 'error', 'Choisis un salon pour le panneau.'); return res.redirect(back); }
      const result = await shopDiscord.publishPanel(req.guild, channel.id);
      setFlash(req, result.ok ? 'success' : 'error', result.ok ? `Panneau publié dans #${channel.name} ✅` : result.reason);
      res.redirect(back);
    } catch (err) {
      next(err);
    }
  });

  app.post('/guild/:guildId/shop/panel/delete', requireLogin, strictLimiter, requireGuildAdmin, async (req, res, next) => {
    try {
      await shopDiscord.removePanel(req.guild);
      setFlash(req, 'success', 'Panneau retiré de Discord ✅');
      res.redirect(shopAdminUrl(req.guild.id));
    } catch (err) {
      next(err);
    }
  });

  app.post('/guild/:guildId/shop/purchases/:purchaseId/:action', requireLogin, writeLimiter, requireGuildAdmin, (req, res) => {
    // Retour sur la page d'où vient le clic (boutique ou journal avec ses filtres)
    const from = str(req.body.back);
    const back = from.startsWith(`${logsUrl(req.guild.id)}`) && !/[\r\n\\]|\/\//.test(from) ? from : `${shopAdminUrl(req.guild.id)}#achats`;
    const actor = { actorId: req.session.user.id };
    const id = /^\d{1,9}$/.test(req.params.purchaseId) ? Number(req.params.purchaseId) : null;
    const action = req.params.action;
    let ok = false;
    if (id && action === 'deliver') ok = economy.markDelivered(req.guild.id, id, actor);
    else if (id && action === 'refund') ok = economy.refund(req.guild.id, id, actor);
    else return res.status(404).render('error', { message: 'Page introuvable.' });
    setFlash(
      req,
      ok ? 'success' : 'error',
      ok
        ? action === 'deliver' ? 'Achat marqué comme livré ✅' : 'Achat remboursé ✅ (si c’était un rôle, retire-le à la main si besoin).'
        : 'Achat introuvable ou déjà traité.'
    );
    res.redirect(back);
  });

  // ---------- Pets ----------
  require('./pets')(app, {
    requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, nameOf,
    channelPicker: (guild) => [...guild.channels.cache.values()]
      .filter((c) => XP_CHANNEL_TYPES.includes(c.type))
      .sort((a, b) => a.rawPosition - b.rawPosition || a.type - b.type)
      .map((c) => ({ id: c.id, name: c.name, icon: CHANNEL_ICON[c.type] || 'hash' })),
  });

  // ---------- Salons temporaires ----------
  require('./tempVoice')(app, { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, SNOWFLAKE, guildView });

  // ---------- Modération ----------
  require('./moderation')(app, {
    requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, findUserIds, nameOf, avatarOf, fmtDate,
    channelPicker: (guild) => [...guild.channels.cache.values()]
      .filter((c) => XP_CHANNEL_TYPES.includes(c.type))
      .sort((a, b) => a.rawPosition - b.rawPosition || a.type - b.type)
      .map((c) => ({ id: c.id, name: c.name, icon: CHANNEL_ICON[c.type] || 'hash' })),
  });

  // ---------- Notes du staff ----------
  require('./staffRating')(app, {
    requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, nameOf, avatarOf,
    channelPicker: (guild) => [...guild.channels.cache.values()]
      .filter((c) => XP_CHANNEL_TYPES.includes(c.type))
      .sort((a, b) => a.rawPosition - b.rawPosition || a.type - b.type)
      .map((c) => ({ id: c.id, name: c.name, icon: CHANNEL_ICON[c.type] || 'hash' })),
  });

  // ---------- Sondages ----------
  require('./polls')(app, { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, nameOf, avatarOf, findUserIds });

  // ---------- Tickets ----------
  require('./tickets')(app, { requireLogin, requireGuildAdmin, strictLimiter, writeLimiter, setFlash, str, list, SNOWFLAKE, guildView, nameOf, avatarOf, findUserIds });

  // ---------- Bot personnalisé ----------
  const customUrl = (guildId) => `/guild/${guildId}/custom-bot`;

  app.get('/guild/:guildId/custom-bot', requireLogin, requireGuildSetup, (req, res) => {
    res.render('custom-bot', {
      guild: req.guildInfo,
      active: 'custombot',
      base: customUrl(req.guildInfo.id),
      bot: customBots.publicView(req.guildInfo.id),
    });
  });

  app.post('/guild/:guildId/custom-bot', requireLogin, strictLimiter, requireGuildSetup, async (req, res, next) => {
    try {
      const id = req.guildInfo.id;
      const result = await customBots.save(id, req.body);
      if (!result.ok) setFlash(req, 'error', result.reason);
      else if (customBots.publicView(id).enabled && !customBots.isActive(id)) {
        setFlash(req, 'warning', 'Enregistré. Ton bot est connecté, il ne reste qu’à l’inviter sur le serveur avec le bouton à droite.');
      } else setFlash(req, 'success', 'Modifications enregistrées ✅');
      res.redirect(customUrl(id));
    } catch (err) {
      next(err);
    }
  });

  app.post('/guild/:guildId/custom-bot/remove', requireLogin, strictLimiter, requireGuildSetup, async (req, res, next) => {
    try {
      await customBots.remove(req.guildInfo.id);
      setFlash(req, 'success', 'Bot personnalisé supprimé ✅');
      res.redirect(customUrl(req.guildInfo.id));
    } catch (err) {
      next(err);
    }
  });

  // 404 + erreurs
  app.use((req, res) => res.status(404).render('error', { message: 'Page introuvable.' }));
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Image trop lourde (5 Mo max).' });
    console.error('[dashboard]', err);
    res.status(500).render('error', { message: 'Une erreur est survenue.' });
  });

  // En développement : accessible uniquement depuis ton PC
  app.listen(port, '127.0.0.1', () => {
    console.log(`🌐 Dashboard : ${process.env.DASHBOARD_URL || `http://localhost:${port}`}`);
  });
}

module.exports = { startDashboard };