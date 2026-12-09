const crypto = require('node:crypto');
const express = require('express');

const DISCORD = 'https://discord.com/api/v10';
const router = express.Router();

const redirectUri = () => `${process.env.DASHBOARD_URL || 'http://localhost:3000'}/auth/callback`;

function safeEqual(a, b) {
  const A = Buffer.from(String(a));
  const B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

// Étape 1 : on envoie l'utilisateur chez Discord
router.get('/login', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const params = new URLSearchParams({
    client_id: process.env.CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: 'identify guilds', // identifiant + liste des serveurs (avec tes permissions)
    state,
    prompt: 'none',
  });
  req.session.save(() => res.redirect(`https://discord.com/oauth2/authorize?${params}`));
});

// Étape 2 : Discord nous renvoie l'utilisateur avec un code
router.get('/callback', async (req, res) => {
  const { code, state } = req.query;
  const expected = req.session.oauthState;
  delete req.session.oauthState;

  if (typeof code !== 'string' || typeof state !== 'string' || !expected || !safeEqual(state, expected)) {
    return res.status(400).render('error', { message: 'Connexion invalide ou expirée. Réessaie.' });
  }

  try {
    const tokenRes = await fetch(`${DISCORD}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.CLIENT_ID,
        client_secret: process.env.CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri(),
      }),
    });
    if (!tokenRes.ok) throw new Error(`Échec échange du code (${tokenRes.status})`);
    const { access_token } = await tokenRes.json();

    const meRes = await fetch(`${DISCORD}/users/@me`, {
      headers: { Authorization: `Bearer ${access_token}` },
    });
    if (!meRes.ok) throw new Error(`Échec lecture du profil (${meRes.status})`);
    const me = await meRes.json();
    if (!/^\d{17,20}$/.test(me.id)) throw new Error('Identifiant invalide');

    // Serveurs que l'utilisateur peut gérer (propriétaire, Administrateur ou Gérer le serveur)
    // Discord limite cette requête : en cas de « trop de requêtes » (429), on attend et on réessaie une fois.
    // Avant, une réponse en erreur donnait une liste vide en silence → « Tu n'as pas la permission » partout.
    const fetchGuilds = () => fetch(`${DISCORD}/users/@me/guilds`, { headers: { Authorization: `Bearer ${access_token}` } });
    let gRes = await fetchGuilds();
    if (gRes.status === 429) {
      const body = await gRes.json().catch(() => ({}));
      const wait = Math.min(5, Math.max(0.5, Number(body.retry_after) || Number(gRes.headers.get('retry-after')) || 1));
      await new Promise((r) => setTimeout(r, wait * 1000));
      gRes = await fetchGuilds();
    }
    if (!gRes.ok) {
      console.error(`[dashboard auth] liste des serveurs refusée par Discord (${gRes.status})`);
      return res.status(503).render('error', {
        message: 'Discord n’a pas donné la liste de tes serveurs (trop de requêtes). Attends quelques secondes puis reconnecte-toi.',
      });
    }
    const rawGuilds = await gRes.json();
    const guilds = rawGuilds
      .filter((g) => /^\d{17,20}$/.test(g.id))
      .filter((g) => g.owner || (BigInt(g.permissions) & 0x28n) !== 0n) // 0x8 admin, 0x20 gérer le serveur
      .map((g) => ({ id: g.id, name: g.name, icon: g.icon, owner: g.owner, permissions: g.permissions }));

    // On n'a plus besoin du jeton : on le révoque
    await fetch(`${DISCORD}/oauth2/token/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.CLIENT_ID,
        client_secret: process.env.CLIENT_SECRET,
        token: access_token,
        token_type_hint: 'access_token',
      }),
    }).catch(() => {});

    const user = {
      id: me.id,
      name: me.global_name || me.username,
      avatar: me.avatar
        ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=64`
        : 'https://cdn.discordapp.com/embed/avatars/0.png',
    };

    // Nouvelle session à la connexion (évite la fixation de session)
    req.session.regenerate((err) => {
      if (err) throw err;
      req.session.user = user;
      req.session.guilds = guilds;
      req.session.guildsAt = Date.now();
      req.session.save(() => res.redirect('/servers'));
    });
  } catch (err) {
    console.error('[dashboard auth]', err);
    res.status(500).render('error', { message: 'La connexion a échoué. Réessaie dans un instant.' });
  }
});

module.exports = router;