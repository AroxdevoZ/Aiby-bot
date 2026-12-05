// Client de l'API du site Bureau des Otakus (index.php?api=bot&action=...).
// Documentation côté site : app/docs/API_BOT.md
// Utilise BUREAU_API_URL et BUREAU_API_KEY du fichier .env (les mêmes que les annonces d'épisodes).

const API_URL = () => (process.env.BUREAU_API_URL || 'https://bureau-des-otakus.fr/index.php').trim();
const API_KEY = () => (process.env.BUREAU_API_KEY || '').trim();

class BureauApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'BureauApiError';
    this.status = status;
  }
}

const hasKey = () => !!API_KEY();

async function get(params, { timeout = 15_000 } = {}) {
  const key = API_KEY();
  if (!key) throw new BureauApiError('BUREAU_API_KEY manquante dans le fichier .env du bot.');

  const url = new URL(API_URL());
  url.searchParams.set('api', 'bot');
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }

  let res;
  try {
    res = await fetch(url, {
      headers: { 'X-Api-Key': key, Accept: 'application/json', 'User-Agent': 'AibyBot/1.0' },
      signal: AbortSignal.timeout(timeout),
    });
  } catch (err) {
    throw new BureauApiError(err.name === 'TimeoutError' ? 'Le site ne répond pas.' : `Connexion impossible (${err.message}).`);
  }

  let body = null;
  try { body = await res.json(); } catch { /* réponse non JSON */ }
  if (!res.ok || !body?.ok) {
    throw new BureauApiError(body?.error ? body.error : `Le site a répondu ${res.status}.`, res.status);
  }
  return body;
}

// ---------- Raccourcis ----------

// type : 'anime' | 'manga' | 'all'
async function search(q, { type = 'all', limit = 10, timeout } = {}) {
  const body = await get({ action: 'search', q, type, limit }, { timeout });
  return body.results || [];
}

// Renvoie null si l'œuvre n'existe pas (404)
async function work({ id, slug } = {}, { timeout } = {}) {
  try {
    const body = await get({ action: 'work', id, slug }, { timeout });
    return body.work || null;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

module.exports = { get, search, work, hasKey, BureauApiError };
