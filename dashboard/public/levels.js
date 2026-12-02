const form = document.getElementById('levels-form');
const token = () => form.elements._csrf.value;

// ----- Salon d'annonce : visible seulement en mode « salon personnalisé » -----
const mode = document.getElementById('announce-mode');
const channelField = document.getElementById('announce-channel');
const syncMode = () => { channelField.hidden = mode.value !== 'channel'; };
mode.addEventListener('change', syncMode);
syncMode();

// ----- Récompenses : ajout / suppression de lignes -----
const list = document.getElementById('rewards');
const tpl = document.getElementById('reward-tpl');
const addBtn = document.getElementById('add-reward');
const max = Number(addBtn.dataset.max);
const syncAdd = () => { addBtn.disabled = list.children.length >= max; };
addBtn.addEventListener('click', () => {
  if (list.children.length >= max) return;
  list.appendChild(tpl.content.cloneNode(true));
  list.lastElementChild.querySelector('input').focus();
  syncAdd();
});
list.addEventListener('click', (e) => {
  if (!e.target.closest('[data-remove]')) return;
  e.target.closest('.reward').remove();
  syncAdd();
});
syncAdd();

// ----- Taux d'XP : le curseur choisit parmi une liste fixe -----
const range = document.getElementById('rate-range');
const rates = JSON.parse(range.dataset.rates);
range.addEventListener('input', () => {
  const r = rates[Number(range.value)];
  document.getElementById('rate').value = r;
  document.getElementById('rate-val').textContent = String(r).replace('.', ',');
});

// ----- Recherche dans les listes de rôles / salons -----
document.querySelectorAll('.picker-filter').forEach((input) => {
  const picker = document.getElementById(input.dataset.target);
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    picker.querySelectorAll('.pick').forEach((p) => { p.hidden = q && !p.textContent.toLowerCase().includes(q); });
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
});

// ----- Carte de rang : couleurs et aperçu en direct -----
const img = document.getElementById('rank-img');
const status = document.getElementById('rank-status');
const defaults = JSON.parse(form.dataset.defaults);
const colorInputs = [...form.querySelectorAll('input[type="color"]')];
const syncHex = () => colorInputs.forEach((c) => { c.closest('.swatch').querySelector('.hex').textContent = c.value; });

let timer;
let controller;
let currentUrl;
async function refresh() {
  controller?.abort();
  controller = new AbortController();
  // Seuls les réglages de la carte sont envoyés : rien n'est enregistré
  const body = new URLSearchParams({ cardFont: form.elements.cardFont.value });
  colorInputs.forEach((c) => body.append(c.name, c.value));
  try {
    const res = await fetch(form.dataset.preview, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-csrf-token': token() },
      body,
      signal: controller.signal,
    });
    if (!res.ok) {
      status.textContent = res.status === 429
        ? '⏳ Trop de modifications d’un coup, patiente quelques secondes.'
        : `⚠️ Aperçu indisponible (erreur ${res.status}).`;
      return;
    }
    status.textContent = '';
    const url = URL.createObjectURL(await res.blob());
    img.src = url;
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = url;
  } catch (err) {
    if (err.name !== 'AbortError') status.textContent = '⚠️ Impossible de générer l’aperçu.';
  }
}
const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 400); };

form.addEventListener('input', (e) => {
  if (e.target.type === 'color') { syncHex(); schedule(); }
});
form.elements.cardFont.addEventListener('change', schedule);
document.getElementById('reset-card').addEventListener('click', () => {
  form.elements.cardFont.value = defaults.font;
  colorInputs.forEach((c) => { c.value = defaults.colors[c.dataset.key]; });
  syncHex();
  refresh();
});
syncHex();
refresh();
