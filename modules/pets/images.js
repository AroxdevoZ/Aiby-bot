// Images des Pets, œufs, Dresseurs et Boss : stockées en local, réencodées en PNG
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { AttachmentBuilder } = require('discord.js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const ROOT = path.join(__dirname, '..', '..', 'data', 'pets');
const MAX_SIDE = 512;
const MAX_BYTES = 5 * 1024 * 1024;
const FILE_RE = /^[a-f0-9]{24}\.png$/;
const GUILD_RE = /^\d{17,20}$/;

const isFile = (f) => typeof f === 'string' && FILE_RE.test(f);
const imagePath = (guildId, file) => (GUILD_RE.test(String(guildId)) && isFile(file) ? path.join(ROOT, String(guildId), file) : null);
const hasImage = (guildId, file) => {
  const p = imagePath(guildId, file);
  return Boolean(p && fs.existsSync(p));
};

// On vérifie le contenu réel du fichier, pas son extension
function looksLikeImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  const png = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const webp = buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
  const gif = buf.subarray(0, 4).toString('latin1') === 'GIF8';
  return png || jpg || webp || gif;
}

// Décode, réduit (512 px max, proportions gardées) et réencode : rien du fichier d'origine n'est conservé
async function saveImage(guildId, buffer) {
  if (!GUILD_RE.test(String(guildId))) throw new Error('Serveur invalide');
  if (!looksLikeImage(buffer) || buffer.length > MAX_BYTES) throw new Error('Format non supporté (PNG, JPG, WebP ou GIF, 5 Mo max)');
  const img = await loadImage(buffer);
  if (img.width < 16 || img.height < 16 || img.width > 8000 || img.height > 8000) throw new Error('Dimensions invalides');
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = createCanvas(w, h);
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);

  const file = `${crypto.randomBytes(12).toString('hex')}.png`;
  fs.mkdirSync(path.join(ROOT, String(guildId)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, String(guildId), file), canvas.toBuffer('image/png'));
  return file;
}

// Pièce jointe Discord -> fichier local (seulement depuis le CDN de Discord)
async function saveFromUrl(guildId, url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('Lien invalide'); }
  if (u.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(u.hostname)) {
    throw new Error('Image refusée : envoie-la en pièce jointe');
  }
  const res = await fetch(u, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error('Téléchargement impossible');
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new Error('Image trop lourde (5 Mo max)');
  return saveImage(guildId, Buffer.from(await res.arrayBuffer()));
}

function deleteImage(guildId, file) {
  const p = imagePath(guildId, file);
  if (p && fs.existsSync(p)) fs.unlinkSync(p);
}

// Pour un embed : { files, url } ; url = 'attachment://<name>' ou null
function attach(guildId, file, name = 'pet.png') {
  const p = imagePath(guildId, file);
  if (!p || !fs.existsSync(p)) return { files: [], url: null };
  return { files: [new AttachmentBuilder(p, { name })], url: `attachment://${name}` };
}

module.exports = { ROOT, isFile, imagePath, hasImage, saveImage, saveFromUrl, deleteImage, attach, looksLikeImage };
