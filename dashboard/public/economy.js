const form = document.getElementById('economy-form');
const token = () => form.elements._csrf.value;

// ----- Aperçu du nom et de l'emoji -----
const nameInput = document.getElementById('currency-name');
const emojiInput = document.getElementById('currency-emoji');
const syncPreview = () => {
  document.getElementById('pv-name').textContent = nameInput.value.trim() || 'Coins';
  // Un emoji perso <:nom:id> s'affiche :nom: dans l'aperçu
  document.getElementById('pv-emoji').textContent = emojiInput.value.trim().replace(/^<a?:(\w+):\d+>$/, ':$1:');
};
nameInput.addEventListener('input', syncPreview);
emojiInput.addEventListener('input', syncPreview);

// ----- Délai anti-spam : rappel lisible -----
const cdValue = document.getElementById('cooldown-value');
const cdUnit = document.getElementById('cooldown-unit');
const cdHint = document.getElementById('cooldown-hint');
const MAX = Number(cdHint.dataset.max);
const UNITS = { s: 1, m: 60, h: 3600 };
function human(sec) {
  if (sec === 0) return 'aucun délai : chaque message rapporte (déconseillé)';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h && `${h} h`, m && `${m} min`, s && `${s} s`].filter(Boolean).join(' ');
}
function syncCooldown() {
  const sec = Math.round(Number(cdValue.value || 0) * UNITS[cdUnit.value]);
  cdHint.textContent = sec > MAX
    ? '⚠️ 24 heures maximum.'
    : `Un membre gagne des coins au plus une fois toutes les ${human(sec)}. Les messages envoyés entre deux ne rapportent rien.`;
  if (sec === 0) cdHint.textContent = `Délai : ${human(0)}.`;
}
cdValue.addEventListener('input', syncCooldown);
cdUnit.addEventListener('change', syncCooldown);
syncCooldown();

// ----- Recherche dans les listes de rôles / salons -----
document.querySelectorAll('.picker-filter').forEach((input) => {
  const picker = document.getElementById(input.dataset.target);
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    picker.querySelectorAll('.pick').forEach((p) => { p.hidden = q && !p.textContent.toLowerCase().includes(q); });
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
});

// ----- Logo -----
const logoUrl = form.dataset.logo;
const fileInput = document.getElementById('logo-file');
const removeBtn = document.getElementById('logo-remove');
const status = document.getElementById('logo-status');
const img = document.getElementById('logo-img');
const ph = document.getElementById('logo-ph');
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp'];

document.getElementById('logo-upload').addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file) return;
  if (!ALLOWED.includes(file.type)) { status.textContent = '❌ Format non supporté (PNG, JPG ou WebP).'; return; }
  if (file.size > 5 * 1024 * 1024) { status.textContent = '❌ Image trop lourde (5 Mo maximum).'; return; }

  status.textContent = 'Envoi en cours…';
  try {
    const res = await fetch(logoUrl, {
      method: 'POST',
      headers: { 'Content-Type': file.type, 'x-csrf-token': token() },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { status.textContent = '❌ ' + (data.error || `Erreur ${res.status}`); return; }
    img.src = data.url;
    img.hidden = false;
    ph.hidden = true;
    removeBtn.hidden = false;
    status.textContent = '✅ Logo mis à jour.';
  } catch (err) {
    console.error(err);
    status.textContent = '❌ Échec de l’envoi.';
  }
});

removeBtn.addEventListener('click', async () => {
  status.textContent = 'Suppression…';
  try {
    const res = await fetch(`${logoUrl}/delete`, { method: 'POST', headers: { 'x-csrf-token': token() } });
    if (!res.ok) throw new Error(res.status);
    img.hidden = true;
    img.removeAttribute('src');
    ph.hidden = false;
    removeBtn.hidden = true;
    status.textContent = '✅ Logo retiré.';
  } catch (err) {
    console.error(err);
    status.textContent = '❌ Impossible de retirer le logo.';
  }
});
