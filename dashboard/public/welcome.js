const form = document.getElementById('welcome-form');
const input = document.getElementById('message');
const out = document.getElementById('preview-text');
const img = document.getElementById('card-img');
const cardStatus = document.getElementById('card-status');
const overlayVal = document.getElementById('overlay-val');
const defaults = JSON.parse(form.dataset.defaults);
const token = () => form.elements._csrf.value;

// ----- Aperçu du texte Discord (textContent : jamais d'HTML injecté) -----
function renderText() {
  const d = out.dataset;
  let text = input.value;
  // Page « Au revoir » : exemple de motif, ajouté en bas si le message ne le place pas
  if (d.cause === '1' && !['{cause}', '{moderator}', '{reason}'].some((v) => text.includes(v))) {
    text += '\n{cause}';
  }
  out.textContent = text
    .replaceAll('{user}', (d.mention === '1' ? '@' : '') + d.display)
    .replaceAll('{username}', d.username)
    .replaceAll('{server}', d.server)
    .replaceAll('{count}', d.count)
    .replaceAll('{cause}', '🔨 Banni par Modérateur · Raison : exemple')
    .replaceAll('{moderator}', 'Modérateur')
    .replaceAll('{reason}', 'exemple');
}

// ----- Affichage du code couleur à côté des pastilles -----
function syncHex() {
  form.querySelectorAll('input[type="color"]').forEach((c) => {
    const hex = c.closest('.swatch')?.querySelector('.hex');
    if (hex) hex.textContent = c.value;
  });
}
form.addEventListener('input', syncHex);
document.getElementById('reset-card').addEventListener('click', syncHex);
syncHex();

// ----- Aperçu de la carte (le formulaire en cours est envoyé, rien n'est enregistré) -----
let timer;
let controller;
let currentUrl;

async function refreshCard() {
  controller?.abort();
  controller = new AbortController();
  try {
    const res = await fetch(form.dataset.preview, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'x-csrf-token': token(),
      },
      body: new URLSearchParams(new FormData(form)),
      signal: controller.signal,
    });
    if (!res.ok) {
      cardStatus.textContent =
        res.status === 429
          ? '⏳ Trop de modifications d’un coup, patiente quelques secondes.'
          : `Aperçu indisponible (erreur ${res.status}). Regarde le terminal du bot.`;
      return;
    }
    cardStatus.textContent = '';
    const url = URL.createObjectURL(await res.blob());
    img.src = url;
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = url;
  } catch (err) {
    if (err.name !== 'AbortError') {
      cardStatus.textContent = 'Impossible de générer l’aperçu.';
      console.error(err);
    }
  }
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(refreshCard, 500);
}

function onChange(e) {
  if (e.target.id === 'message') return renderText();
  if (e.target.name === 'overlay') overlayVal.textContent = e.target.value;
  if (e.target.name && !e.target.name.startsWith('autoRole')) schedule();
}
form.addEventListener('input', onChange);
form.addEventListener('change', onChange);

document.getElementById('reset-card').addEventListener('click', () => {
  const f = form.elements;
  f.cardTitle.value = defaults.title;
  f.cardName.value = defaults.name;
  f.cardFooter.value = defaults.footer;
  f.cardFont.value = defaults.font;
  f.colorTitle.value = defaults.colors.title;
  f.colorName.value = defaults.colors.name;
  f.colorFooter.value = defaults.colors.footer;
  f.colorRing.value = defaults.colors.ring;
  f.overlay.value = defaults.overlay;
  overlayVal.textContent = defaults.overlay;
  refreshCard();
});

// ----- Image de fond -----
const bgUrl = form.dataset.bg;
const fileInput = document.getElementById('bg-file');
const removeBtn = document.getElementById('bg-remove');
const bgStatus = document.getElementById('bg-status');
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_SIZE = 5 * 1024 * 1024;

document.getElementById('bg-upload').addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file) return;
  if (!ALLOWED.includes(file.type)) {
    bgStatus.textContent = 'Format non supporté (PNG, JPG ou WebP).';
    return;
  }
  if (file.size > MAX_SIZE) {
    bgStatus.textContent = 'Image trop lourde (5 Mo maximum).';
    return;
  }

  bgStatus.textContent = 'Envoi en cours…';
  try {
    const res = await fetch(bgUrl, {
      method: 'POST',
      headers: { 'Content-Type': file.type, 'x-csrf-token': token() },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      bgStatus.textContent = '' + (data.error || `Erreur ${res.status}`);
      return;
    }
    bgStatus.textContent = 'Image mise à jour.';
    removeBtn.hidden = false;
    refreshCard();
  } catch (err) {
    console.error(err);
    bgStatus.textContent = 'Échec de l’envoi.';
  }
});

removeBtn.addEventListener('click', async () => {
  bgStatus.textContent = 'Suppression…';
  try {
    const res = await fetch(`${bgUrl}/delete`, { method: 'POST', headers: { 'x-csrf-token': token() } });
    if (!res.ok) throw new Error(res.status);
    bgStatus.textContent = 'Image par défaut rétablie.';
    removeBtn.hidden = true;
    refreshCard();
  } catch (err) {
    console.error(err);
    bgStatus.textContent = 'Impossible de rétablir l’image par défaut.';
  }
});

renderText();
refreshCard();