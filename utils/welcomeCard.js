const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const fs = require('node:fs');
const path = require('node:path');

const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const BG_DIR = path.join(__dirname, '..', 'data', 'backgrounds');
const CARD_W = 1024;
const CARD_H = 450;

// ---------- Polices disponibles (liste fermée) ----------
const FONTS = {
  system:     { label: 'Système (par défaut)', family: 'sans-serif', bold: true },
  poppins:    { label: 'Poppins (moderne)', family: 'BDO Poppins', pkg: 'poppins', file: 'poppins-latin-700-normal.woff' },
  montserrat: { label: 'Montserrat (élégante)', family: 'BDO Montserrat', pkg: 'montserrat', file: 'montserrat-latin-700-normal.woff' },
  oswald:     { label: 'Oswald (condensée)', family: 'BDO Oswald', pkg: 'oswald', file: 'oswald-latin-700-normal.woff' },
  bebas:      { label: 'Bebas Neue (titre impactant)', family: 'BDO Bebas', pkg: 'bebas-neue', file: 'bebas-neue-latin-400-normal.woff' },
  bangers:    { label: 'Bangers (style comics / manga)', family: 'BDO Bangers', pkg: 'bangers', file: 'bangers-latin-400-normal.woff' },
  pacifico:   { label: 'Pacifico (manuscrite)', family: 'BDO Pacifico', pkg: 'pacifico', file: 'pacifico-latin-400-normal.woff' },
  marker:     { label: 'Permanent Marker (feutre)', family: 'BDO Marker', pkg: 'permanent-marker', file: 'permanent-marker-latin-400-normal.woff' },
  pixel:      { label: 'Press Start 2P (pixel rétro)', family: 'BDO Pixel', pkg: 'press-start-2p', file: 'press-start-2p-latin-400-normal.woff' },
};

for (const [key, f] of Object.entries(FONTS)) {
  if (key === 'system') { f.available = true; continue; }
  const file = path.join(__dirname, '..', 'node_modules', '@fontsource', f.pkg, 'files', f.file);
  try {
    if (!fs.existsSync(file)) throw new Error('fichier introuvable');
    GlobalFonts.registerFromPath(file, f.family);
    f.available = true;
  } catch (err) {
    f.available = false;
    console.warn(`[welcomeCard] Police "${key}" indisponible (${err.message}). Essaie : npm install @fontsource/${f.pkg}`);
  }
}

// Nom CSS d'une police (réutilisé par la carte de rang)
function fontFamily(key) {
  const f = FONTS[key]?.available ? FONTS[key] : FONTS.system;
  return { family: f.family === 'sans-serif' ? 'sans-serif' : `"${f.family}"`, bold: Boolean(f.bold) };
}

const listFonts = () =>
  Object.entries(FONTS).filter(([, f]) => f.available).map(([key, f]) => ({ key, label: f.label }));

// ---------- Types de cartes : chacun a ses réglages et son image ----------
const KINDS = {
  welcome: {
    defaults: {
      title: 'BIENVENUE',
      name: '{user}',
      footer: 'Tu es le membre n°{count}',
      font: 'system',
      colors: { title: '#ffffff', name: '#ffffff', footer: '#d9d9d9', ring: '#ffffff' },
      overlay: 45,
    },
    defaultBg: ['welcome-bg.png'],
    customFile: (guildId) => `${guildId}.png`, // nom historique conservé
  },
  goodbye: {
    defaults: {
      title: 'AU REVOIR',
      name: '{user} a quitté le bureau',
      footer: 'Nous sommes maintenant {count} membres',
      font: 'system',
      colors: { title: '#ffffff', name: '#ffffff', footer: '#d9d9d9', ring: '#e06666' },
      overlay: 55,
    },
    defaultBg: ['goodbye-bg.png', 'welcome-bg.png'], // à défaut, on reprend la bannière de bienvenue
    customFile: (guildId) => `${guildId}-goodbye.png`,
  },
};

const kindOf = (kind) => (KINDS[kind] ? kind : 'welcome');
const cardDefaultsFor = (kind) => KINDS[kindOf(kind)].defaults;

// ---------- Validation : on ne fait jamais confiance à ce qu'on reçoit ----------
const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

function normalizeCard(raw, kind = 'welcome') {
  const D = cardDefaultsFor(kind);
  const c = raw && typeof raw === 'object' ? raw : {};
  const text = (v, def, max) => (typeof v === 'string' ? v.trim().slice(0, max) : def);

  const colors = {};
  for (const k of Object.keys(D.colors)) {
    const v = c.colors?.[k];
    colors[k] = isHex(v) ? v.toLowerCase() : D.colors[k];
  }

  const o = Number(c.overlay);
  return {
    title: text(c.title, D.title, 40),
    name: text(c.name, D.name, 60),
    footer: text(c.footer, D.footer, 60),
    font: typeof c.font === 'string' && FONTS[c.font] ? c.font : D.font,
    colors,
    overlay: Number.isFinite(o) && c.overlay !== '' && c.overlay != null
      ? Math.min(80, Math.max(0, Math.round(o)))
      : D.overlay,
  };
}

function fillVars(template, vars) {
  return template
    .replaceAll('{user}', String(vars.user))
    .replaceAll('{username}', String(vars.username))
    .replaceAll('{server}', String(vars.server))
    .replaceAll('{count}', String(vars.count))
    .replaceAll('{cause}', String(vars.cause ?? ''));
}

// ---------- Images de fond (une par serveur ET par type de carte) ----------
const isGuildId = (id) => /^\d{17,20}$/.test(String(id));
const customBgPath = (guildId, kind) => path.join(BG_DIR, KINDS[kindOf(kind)].customFile(guildId));

function hasCustomBackground(guildId, kind = 'welcome') {
  return isGuildId(guildId) && fs.existsSync(customBgPath(guildId, kind));
}

function backgroundPath(guildId, kind = 'welcome') {
  if (hasCustomBackground(guildId, kind)) return customBgPath(guildId, kind);
  for (const file of KINDS[kindOf(kind)].defaultBg) {
    const p = path.join(ASSETS_DIR, file);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// On vérifie le contenu réel du fichier, pas son extension
function looksLikeImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  const png = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const webp = buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  return png || jpg || webp;
}

// Décode, recadre au centre et réencode : rien du fichier d'origine n'est conservé
async function saveBackground(guildId, buffer, kind = 'welcome') {
  if (!isGuildId(guildId)) throw new Error('Serveur invalide');
  if (!looksLikeImage(buffer)) throw new Error('Format non supporté');

  const img = await loadImage(buffer);
  if (img.width < 200 || img.height < 100 || img.width > 8000 || img.height > 8000) {
    throw new Error('Dimensions invalides');
  }

  const canvas = createCanvas(CARD_W, CARD_H);
  const ctx = canvas.getContext('2d');
  const scale = Math.max(CARD_W / img.width, CARD_H / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  ctx.drawImage(img, (CARD_W - w) / 2, (CARD_H - h) / 2, w, h);

  fs.mkdirSync(BG_DIR, { recursive: true });
  fs.writeFileSync(customBgPath(guildId, kind), canvas.toBuffer('image/png'));
}

function deleteBackground(guildId, kind = 'welcome') {
  if (hasCustomBackground(guildId, kind)) fs.unlinkSync(customBgPath(guildId, kind));
}

// ---------- Génération de l'image ----------
async function createWelcomeCard({ kind = 'welcome', guildId, username, displayName, serverName, avatarUrl, memberCount, cause = '', card }) {
  const cfg = normalizeCard(card, kind);
  const font = FONTS[cfg.font]?.available ? FONTS[cfg.font] : FONTS.system;
  const family = font.family === 'sans-serif' ? 'sans-serif' : `"${font.family}"`;
  const fontStr = (size, bold) => `${font.bold && bold ? 'bold ' : ''}${size}px ${family}`;
  const vars = { user: displayName || username, username, server: serverName || '', count: memberCount, cause };

  const W = CARD_W;
  const H = CARD_H;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  // Fond : image personnalisée, sinon image par défaut, sinon dégradé violet
  const bgPath = backgroundPath(guildId, kind);
  if (bgPath) {
    const bg = await loadImage(bgPath);
    ctx.drawImage(bg, 0, 0, W, H);
  } else {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#1a1033');
    g.addColorStop(1, '#5b2a86');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // Voile sombre réglable
  ctx.fillStyle = `rgba(0, 0, 0, ${cfg.overlay / 100})`;
  ctx.fillRect(0, 0, W, H);

  // Avatar rond
  const res = await fetch(avatarUrl);
  const avatar = await loadImage(Buffer.from(await res.arrayBuffer()));
  const cx = W / 2;
  const cy = 150;
  const r = 90;

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(avatar, cx - r, cy - r, r * 2, r * 2);
  ctx.restore();

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.lineWidth = 8;
  ctx.strokeStyle = cfg.colors.ring;
  ctx.stroke();

  // Textes : la taille diminue toute seule si la ligne est trop longue
  ctx.textAlign = 'center';
  const drawLine = (template, y, color, size, bold) => {
    const t = fillVars(template, vars).trim();
    if (!t) return; // ligne vide = ligne masquée
    let s = size;
    ctx.font = fontStr(s, bold);
    while (ctx.measureText(t).width > W - 120 && s > 14) {
      s -= 2;
      ctx.font = fontStr(s, bold);
    }
    ctx.fillStyle = color;
    ctx.fillText(t, cx, y);
  };

  drawLine(cfg.title, 305, cfg.colors.title, 44, true);
  drawLine(cfg.name, 360, cfg.colors.name, 40, true);
  drawLine(cfg.footer, 410, cfg.colors.footer, 26, false);

  return canvas.toBuffer('image/png');
}

module.exports = {
  createWelcomeCard, normalizeCard, listFonts, fontFamily, cardDefaultsFor,
  saveBackground, deleteBackground, hasCustomBackground,
};