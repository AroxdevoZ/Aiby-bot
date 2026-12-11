// Transcript d'un ticket : une page HTML autonome (s'ouvre dans n'importe quel navigateur)
// avec tous les messages du salon, et ceux du fil d'aide privé s'il existe.
const MAX_MESSAGES = 5000;
// Les liens d'images Discord expirent : on intègre les images au fichier (dans une limite de taille,
// pour que le transcript reste envoyable sur Discord)
const INLINE_MAX_FILE = 3 * 1024 * 1024;
const INLINE_MAX_TOTAL = 6 * 1024 * 1024;

async function inlineImages(messages) {
  const map = new Map();
  let total = 0;
  for (const m of messages) {
    for (const a of m.attachments.values()) {
      if (!(a.contentType || '').startsWith('image/') || !a.size || a.size > INLINE_MAX_FILE || total + a.size > INLINE_MAX_TOTAL) continue;
      try {
        const res = await fetch(a.url, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        total += buf.length;
        map.set(a.url, `data:${a.contentType.split(';')[0]};base64,${buf.toString('base64')}`);
      } catch { /* on garde le lien */ }
    }
  }
  return map;
}

const esc = (s) => String(s ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const dateFr = (d) => new Date(d).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });

// Tous les messages d'un salon, du plus ancien au plus récent
async function fetchAll(channel, max = MAX_MESSAGES) {
  const out = [];
  let before;
  while (out.length < max) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) }).catch(() => null);
    if (!batch || !batch.size) break;
    out.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return out.reverse();
}

// Texte Discord → HTML lisible (mentions remplacées par les noms, gras / italique / code simples)
function renderText(text, guild) {
  let html = esc(text);
  html = html.replace(/&lt;@!?(\d{17,20})&gt;/g, (_, id) => {
    const m = guild.members.cache.get(id);
    return `<span class="mention">@${esc(m ? m.displayName : id)}</span>`;
  });
  html = html.replace(/&lt;@&amp;(\d{17,20})&gt;/g, (_, id) => `<span class="mention">@${esc(guild.roles.cache.get(id)?.name || 'rôle')}</span>`);
  html = html.replace(/&lt;#(\d{17,20})&gt;/g, (_, id) => `<span class="mention">#${esc(guild.channels.cache.get(id)?.name || 'salon')}</span>`);
  html = html.replace(/&lt;t:(\d+)(?::\w)?&gt;/g, (_, s) => esc(dateFr(Number(s) * 1000)));
  html = html.replace(/```(?:\w*\n)?([\s\S]*?)```/g, '<pre>$1</pre>');
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return html;
}

function renderMessage(msg, guild, inline = new Map()) {
  const member = guild.members.cache.get(msg.author.id);
  const name = member ? member.displayName : msg.author.username;
  const avatar = (member || msg.author).displayAvatarURL({ extension: 'png', size: 64 });
  const parts = [];
  if (msg.content) parts.push(`<div class="text">${renderText(msg.content, guild)}</div>`);

  for (const e of msg.embeds) {
    const color = e.hexColor || '#4d6bfe';
    const fields = (e.fields || []).map((f) =>
      `<div class="field"><div class="fname">${renderText(f.name, guild)}</div><div class="fvalue">${renderText(f.value, guild)}</div></div>`).join('');
    parts.push(`<div class="embed" style="border-color:${esc(color)}">` +
      (e.author?.name ? `<div class="eauthor">${esc(e.author.name)}</div>` : '') +
      (e.title ? `<div class="etitle">${renderText(e.title, guild)}</div>` : '') +
      (e.description ? `<div class="edesc">${renderText(e.description, guild)}</div>` : '') +
      (fields ? `<div class="fields">${fields}</div>` : '') +
      (e.footer?.text ? `<div class="efoot">${esc(e.footer.text)}</div>` : '') +
      '</div>');
  }

  for (const a of msg.attachments.values()) {
    const isImg = (a.contentType || '').startsWith('image/');
    parts.push(isImg
      ? `<a class="att" href="${esc(a.url)}" target="_blank" rel="noopener"><img src="${esc(inline.get(a.url) || a.url)}" alt="${esc(a.name)}"></a>`
      : `<a class="att file" href="${esc(a.url)}" target="_blank" rel="noopener">📎 ${esc(a.name)}</a>`);
  }
  if (msg.stickers?.size) parts.push(`<div class="muted">[sticker : ${esc([...msg.stickers.values()].map((s) => s.name).join(', '))}]</div>`);
  if (!parts.length) parts.push('<div class="muted">[message sans texte]</div>');

  return `<div class="msg"><img class="avatar" src="${esc(avatar)}" alt=""><div class="body">` +
    `<div class="head"><span class="name${msg.author.bot ? ' bot' : ''}">${esc(name)}</span>` +
    `${msg.author.bot ? '<span class="tag">BOT</span>' : ''}<span class="time">${esc(dateFr(msg.createdTimestamp))}</span></div>` +
    `${parts.join('')}</div></div>`;
}

const CSS = `
*{box-sizing:border-box}body{margin:0;background:#313338;color:#dbdee1;font:15px/1.45 "gg sans","Segoe UI",Roboto,Helvetica,Arial,sans-serif}
header{background:#1e1f22;padding:22px 28px;border-bottom:1px solid #111214}
h1{margin:0 0 10px;font-size:20px;color:#f2f3f5}h2{margin:28px 28px 6px;font-size:15px;color:#f2f3f5;text-transform:uppercase;letter-spacing:.04em}
.meta{display:flex;flex-wrap:wrap;gap:8px 26px;font-size:13px;color:#b5bac1}.meta b{color:#f2f3f5;font-weight:600}
.answers{margin:18px 28px 0;background:#2b2d31;border-left:4px solid #4d6bfe;border-radius:4px;padding:12px 16px}
.msgs{padding:8px 0 30px}.msg{display:flex;gap:14px;padding:8px 28px}.msg:hover{background:#2e3035}
.avatar{width:40px;height:40px;border-radius:50%;flex:none;background:#1e1f22}.body{min-width:0;flex:1}
.head{display:flex;align-items:baseline;gap:8px}.name{font-weight:600;color:#f2f3f5}.name.bot{color:#c9cdfb}
.tag{background:#5865f2;color:#fff;font-size:10px;font-weight:600;padding:1px 5px;border-radius:3px}
.time{font-size:12px;color:#949ba4}.text{white-space:pre-wrap;word-break:break-word}
.mention{background:rgba(88,101,242,.3);color:#c9cdfb;border-radius:3px;padding:0 2px}
code{background:#1e1f22;border-radius:3px;padding:1px 4px;font-size:13px}pre{background:#1e1f22;border-radius:4px;padding:8px;white-space:pre-wrap}
.embed{background:#2b2d31;border-left:4px solid;border-radius:4px;padding:10px 14px;margin:6px 0;max-width:620px}
.eauthor{font-size:13px;font-weight:600}.etitle{font-weight:700;color:#f2f3f5;margin-bottom:4px}.edesc{white-space:pre-wrap;font-size:14px}
.fields{display:grid;gap:8px;margin-top:8px}.fname{font-weight:600;font-size:13px;color:#f2f3f5}.fvalue{white-space:pre-wrap;font-size:14px}
.efoot{font-size:12px;color:#949ba4;margin-top:8px}.att img{max-width:400px;max-height:300px;border-radius:6px;margin-top:6px;display:block}
.att.file{display:inline-block;margin-top:6px;background:#2b2d31;border:1px solid #1e1f22;border-radius:6px;padding:8px 12px;color:#00a8fc}
.muted{color:#949ba4;font-style:italic}footer{padding:16px 28px;color:#949ba4;font-size:12px;border-top:1px solid #1e1f22}
`;

/**
 * Construit le transcript.
 * info = { guild, channel, ticket, categoryName, ownerName, claimerName, helpThread? }
 * Renvoie { buffer, count, fileName }.
 */
async function buildTranscript({ guild, channel, ticket, categoryName, ownerName, claimerName, helpThread = null }) {
  const messages = await fetchAll(channel);
  const thread = helpThread ? await fetchAll(helpThread, 1000) : [];
  const inline = await inlineImages([...messages, ...thread]);
  const num = String(ticket.number).padStart(4, '0');
  const answers = JSON.parse(ticket.answers || '[]');

  const meta = [
    ['Serveur', guild.name],
    ['Catégorie', categoryName],
    ['Ouvert par', ownerName],
    ['Pris en charge par', claimerName || '—'],
    ['Ouvert le', dateFr(ticket.created_at * 1000)],
    ['Fermé le', ticket.closed_at ? dateFr(ticket.closed_at * 1000) : '—'],
    ...(ticket.rating_stars ? [['Note', `${'★'.repeat(ticket.rating_stars)}${'☆'.repeat(5 - ticket.rating_stars)}`]] : []),
  ];

  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ticket n°${num} · ${esc(guild.name)}</title><style>${CSS}</style></head><body>
<header><h1>Ticket n°${num} · ${esc(channel.name)}</h1><div class="meta">${meta.map(([k, v]) => `<span>${esc(k)} : <b>${esc(v)}</b></span>`).join('')}</div></header>
${answers.length ? `<div class="answers">${answers.map((a) => `<div class="field"><div class="fname">${esc(a.label)}</div><div class="fvalue">${esc(a.value || '—')}</div></div>`).join('')}</div>` : ''}
<h2>Messages (${messages.length})</h2><div class="msgs">${messages.map((m) => renderMessage(m, guild, inline)).join('\n')}</div>
${thread.length ? `<h2>Fil d'aide privé du staff (${thread.length})</h2><div class="msgs">${thread.map((m) => renderMessage(m, guild, inline)).join('\n')}</div>` : ''}
<footer>Transcript généré par Aiby le ${esc(dateFr(Date.now()))}${messages.length >= MAX_MESSAGES ? ` · limité aux ${MAX_MESSAGES} derniers messages` : ''}</footer>
</body></html>`;

  return { buffer: Buffer.from(html, 'utf8'), count: messages.length, fileName: `transcript-ticket-${num}.html` };
}

module.exports = { buildTranscript };
