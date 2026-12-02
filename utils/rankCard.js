const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { fontFamily } = require('./welcomeCard');

const W = 934;
const H = 282;

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// 12 345 -> « 12,3 k » pour que les gros nombres tiennent sur la carte
function shortNumber(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace('.0', '').replace('.', ',')} M`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(1).replace('.0', '').replace('.', ',')} k`;
  return n.toLocaleString('fr-FR').replace(/ | /g, ' ');
}

function voiceLabel(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

/**
 * Carte de rang inspirée de MEE6.
 * stats : { rank, level, current, needed, messages, voice_minutes }
 * card  : { font, colors: { bg1, bg2, accent, text } } (déjà validé par levels.normalizeConfig)
 */
async function createRankCard({ displayName, avatarUrl, stats, card }) {
  const { family, bold } = fontFamily(card.font);
  const font = (size, strong = true) => `${bold && strong ? 'bold ' : ''}${size}px ${family}`;
  const c = card.colors;

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  // Fond arrondi en dégradé
  roundRect(ctx, 0, 0, W, H, 26);
  ctx.save();
  ctx.clip();
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, c.bg1);
  g.addColorStop(1, c.bg2);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // Panneau sombre intérieur
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  roundRect(ctx, 22, 22, W - 44, H - 44, 18);
  ctx.fill();
  ctx.restore();

  // Avatar
  const cx = 130;
  const cy = H / 2;
  const r = 78;
  try {
    const res = await fetch(avatarUrl);
    const avatar = await loadImage(Buffer.from(await res.arrayBuffer()));
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(avatar, cx - r, cy - r, r * 2, r * 2);
    ctx.restore();
  } catch {
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.lineWidth = 6;
  ctx.strokeStyle = c.accent;
  ctx.stroke();

  const left = 250;
  const right = W - 50;

  // En haut à droite : RANG #x  NIVEAU y
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'right';
  let x = right;
  const segment = (text, size, color, gap) => {
    ctx.font = font(size);
    ctx.fillStyle = color;
    ctx.fillText(text, x, 88);
    x -= ctx.measureText(text).width + gap;
  };
  segment(String(stats.level), 56, c.accent, 8);
  segment('NIVEAU', 22, c.accent, 26);
  segment(stats.rank ? `#${stats.rank}` : '—', 56, c.text, 8);
  segment('RANG', 22, c.text, 0);

  // Nom (rétréci s'il est trop long) et XP
  const xpMain = shortNumber(stats.current);
  const xpRest = ` / ${shortNumber(stats.needed)} XP`;
  ctx.font = font(24, false);
  const restW = ctx.measureText(xpRest).width;
  ctx.font = font(24);
  const mainW = ctx.measureText(xpMain).width;
  ctx.textAlign = 'left';
  ctx.globalAlpha = 0.65;
  ctx.font = font(24, false);
  ctx.fillStyle = c.text;
  ctx.fillText(xpRest, right - restW, 168);
  ctx.globalAlpha = 1;
  ctx.font = font(24);
  ctx.fillText(xpMain, right - restW - mainW, 168);

  const nameMax = right - restW - mainW - 30 - left;
  let size = 40;
  let name = displayName;
  ctx.font = font(size);
  while (ctx.measureText(name).width > nameMax && size > 22) {
    size -= 2;
    ctx.font = font(size);
  }
  while (ctx.measureText(name).width > nameMax && name.length > 1) name = name.slice(0, -1);
  if (name !== displayName) name = `${name.slice(0, -1)}…`;
  ctx.fillStyle = c.text;
  ctx.fillText(name, left, 168);

  // Barre de progression
  const barY = 186;
  const barH = 36;
  const barW = right - left;
  roundRect(ctx, left, barY, barW, barH, barH / 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.stroke();
  const ratio = stats.needed ? Math.min(1, stats.current / stats.needed) : 0;
  if (ratio > 0) {
    roundRect(ctx, left, barY, Math.max(barH, barW * ratio), barH, barH / 2);
    ctx.fillStyle = c.accent;
    ctx.fill();
  }

  // Petites statistiques sous la barre
  ctx.font = font(17, false);
  ctx.globalAlpha = 0.7;
  ctx.fillStyle = c.text;
  ctx.fillText(
    `${shortNumber(stats.messages)} message${stats.messages > 1 ? 's' : ''}  ·  ${voiceLabel(stats.voice_minutes)} en vocal`,
    left + 4,
    246
  );
  ctx.globalAlpha = 1;

  return canvas.toBuffer('image/png');
}

module.exports = { createRankCard };
