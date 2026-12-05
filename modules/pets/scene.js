// Image de la scène de combat (tour par tour) : les deux Pets, avec leur barre de vie juste en dessous.
// Redessinée à chaque tour ; Discord ne permet pas de mettre une image dans un champ d'embed.
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { fontFamily } = require('../../utils/welcomeCard');
const images = require('./images');
const battle = require('./battle');

const W = 900;
const H = 380;
const BOX = 190; // taille de l'image du Pet
const cache = new Map(); // chemin -> image décodée (les images des Pets changent rarement)

async function petImage(guildId, file) {
  const p = images.imagePath(guildId, file);
  if (!p || !images.hasImage(guildId, file)) return null;
  if (!cache.has(p)) {
    if (cache.size > 200) cache.clear();
    cache.set(p, loadImage(p).catch(() => null));
  }
  return cache.get(p);
}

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

// Texte raccourci avec « … » s'il dépasse
function fitText(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

const hpColor = (r) => (r > 0.5 ? ['#3ecf8e', '#2fb67a'] : r > 0.2 ? ['#f5c542', '#e0a82e'] : ['#f05064', '#d43c50']);

async function drawSide(ctx, guildId, side, { cx, active, ended, font }) {
  const f = side.fighter;
  const ko = f.hp <= 0;
  const x = cx - BOX / 2;
  const y = 28;

  // Cadre de l'image (lueur si c'est son tour)
  ctx.save();
  if (active && !ended) {
    ctx.shadowColor = 'rgba(139, 79, 208, 0.9)';
    ctx.shadowBlur = 28;
  }
  roundRect(ctx, x - 6, y - 6, BOX + 12, BOX + 12, 22);
  ctx.fillStyle = active && !ended ? '#8b4fd0' : 'rgba(255,255,255,0.08)';
  ctx.fill();
  ctx.restore();
  roundRect(ctx, x, y, BOX, BOX, 18);
  ctx.fillStyle = '#161722';
  ctx.fill();

  const img = await petImage(guildId, f.image);
  ctx.save();
  roundRect(ctx, x, y, BOX, BOX, 18);
  ctx.clip();
  if (ko) ctx.globalAlpha = 0.25;
  if (img) {
    const s = Math.min(BOX / img.width, BOX / img.height);
    const w = img.width * s;
    const h = img.height * s;
    ctx.drawImage(img, x + (BOX - w) / 2, y + (BOX - h) / 2, w, h);
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = font(84);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', cx, y + BOX / 2 + 4);
  }
  ctx.restore();
  if (ko) {
    ctx.save();
    ctx.translate(cx, y + BOX / 2);
    ctx.rotate(-0.25);
    ctx.fillStyle = '#f05064';
    ctx.font = font(52);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('K.O.', 0, 0);
    ctx.restore();
  }

  // Nom et niveau
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.font = font(26);
  ctx.fillText(fitText(ctx, f.name, 380), cx, y + BOX + 42);
  ctx.fillStyle = '#a9a3c4';
  ctx.font = font(17, false);
  const atk = battle.effStat(f, 'atk');
  const def = battle.effStat(f, 'def');
  const sub = [f.level ? `Niv. ${f.level}` : null, `ATK ${atk}`, `DEF ${def}`].filter(Boolean).join('  ·  ');
  ctx.fillText(fitText(ctx, `${side.name}  ·  ${sub}`, 400), cx, y + BOX + 68);

  // Barre de vie
  const bw = 340;
  const bh = 24;
  const bx = cx - bw / 2;
  const by = y + BOX + 84;
  const r = f.maxHp ? Math.max(0, f.hp) / f.maxHp : 0;
  roundRect(ctx, bx, by, bw, bh, bh / 2);
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fill();
  if (r > 0) {
    const [c1, c2] = hpColor(r);
    const g = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    g.addColorStop(0, c1);
    g.addColorStop(1, c2);
    roundRect(ctx, bx, by, Math.max(bh, bw * r), bh, bh / 2);
    ctx.fillStyle = g;
    ctx.fill();
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = font(16);
  ctx.textBaseline = 'middle';
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 4;
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.55)';
  const hpText = `${Math.max(0, f.hp).toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ')} / ${f.maxHp.toLocaleString('fr-FR').replace(/\u202f|\u00a0/g, ' ')} PV`;
  ctx.strokeText(hpText, cx, by + bh / 2 + 1);
  ctx.fillText(hpText, cx, by + bh / 2 + 1);
  ctx.restore();

  // Équipe : une pastille par Pet (vert = en forme, gris = K.O., contour = au combat)
  if (side.team.length > 1) {
    const n = side.team.length;
    const gap = 22;
    let px = cx - ((n - 1) * gap) / 2;
    for (let i = 0; i < n; i += 1) {
      const m = side.team[i].fighter;
      ctx.beginPath();
      ctx.arc(px, by + bh + 20, i === side.idx ? 8 : 6, 0, Math.PI * 2);
      ctx.fillStyle = m.hp <= 0 ? '#4a4a5a' : '#3ecf8e';
      ctx.fill();
      if (i === side.idx) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
      px += gap;
    }
  }

  // Effets en cours (potions)
  const mods = (ko ? [] : f.mods || []).map((m) => `${m.stat === 'atk' ? 'ATK' : 'DEF'} +${m.percent} %`);
  if (mods.length) {
    ctx.font = font(14);
    const text = mods.join('   ');
    const tw = ctx.measureText(text).width + 20;
    roundRect(ctx, cx - tw / 2, y - 2, tw, 22, 11);
    ctx.fillStyle = 'rgba(139, 79, 208, 0.9)';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, cx, y + 9);
  }
}

// st : état d'un combat au tour par tour (modules/pets/duel.js)
async function renderScene(guildId, st) {
  const { family, bold } = fontFamily('system');
  const font = (size, strong = true) => `${bold || strong ? 'bold ' : ''}${size}px ${family}`;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');

  roundRect(ctx, 0, 0, W, H, 24);
  ctx.save();
  ctx.clip();
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#1d1b2e');
  g.addColorStop(1, '#2a1d3f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // Sol de l'arène
  const floor = ctx.createRadialGradient(W / 2, H + 60, 40, W / 2, H + 60, 520);
  floor.addColorStop(0, 'rgba(139, 79, 208, 0.35)');
  floor.addColorStop(1, 'rgba(139, 79, 208, 0)');
  ctx.fillStyle = floor;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  await drawSide(ctx, guildId, st.a, { cx: W * 0.25, active: st.turn === 'a', ended: st.ended, font });
  await drawSide(ctx, guildId, st.b, { cx: W * 0.75, active: st.turn === 'b', ended: st.ended, font });

  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = font(40);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('VS', W / 2, 28 + BOX / 2);

  return canvas.toBuffer('image/png');
}

module.exports = { renderScene };
