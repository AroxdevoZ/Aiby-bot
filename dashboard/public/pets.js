// Pages Pets : envoi d'images, probabilités en direct, recherche de salons, confirmations
const csrf = () => document.querySelector('input[name="_csrf"]')?.value || '';
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// ----- Images (boutons data-upload / data-remove) -----
const picker = document.createElement('input');
picker.type = 'file';
picker.accept = ALLOWED.join(',');
picker.hidden = true;
document.body.appendChild(picker);
let target = null;

const scope = (btn) => btn.closest('.form-img') || btn.closest('.panel');
const setStatus = (btn, text) => { const s = scope(btn)?.querySelector('[data-status]'); if (s) s.textContent = text; };
const setImage = (btn, url) => {
  const box = scope(btn)?.querySelector('[data-img-box]');
  if (!box) return;
  box.textContent = '';
  if (url) {
    const img = document.createElement('img');
    img.alt = '';
    img.src = url;
    box.appendChild(img);
  } else {
    box.textContent = '—';
  }
  const rm = scope(btn)?.querySelector('[data-remove]');
  if (rm) rm.hidden = !url;
};

document.querySelectorAll('[data-upload]').forEach((btn) => {
  btn.addEventListener('click', () => { target = btn; picker.click(); });
});

picker.addEventListener('change', async () => {
  const file = picker.files[0];
  picker.value = '';
  if (!file || !target) return;
  const btn = target;
  if (!ALLOWED.includes(file.type)) return setStatus(btn, 'Format non supporté (PNG, JPG, WebP, GIF).');
  if (file.size > 5 * 1024 * 1024) return setStatus(btn, 'Image trop lourde (5 Mo max).');
  setStatus(btn, 'Envoi…');
  try {
    const res = await fetch(btn.dataset.upload, { method: 'POST', headers: { 'Content-Type': file.type, 'x-csrf-token': csrf() }, body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setStatus(btn, data.error || `Erreur ${res.status}`);
    setImage(btn, data.url);
    setStatus(btn, 'Image enregistrée.');
  } catch (err) {
    console.error(err);
    setStatus(btn, 'Échec de l’envoi.');
  }
  return undefined;
});

document.querySelectorAll('[data-remove]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    if (!confirm('Retirer cette image ?')) return;
    try {
      const res = await fetch(btn.dataset.remove, { method: 'POST', headers: { 'x-csrf-token': csrf() } });
      if (!res.ok) throw new Error(res.status);
      setImage(btn, null);
      setStatus(btn, 'Image retirée.');
    } catch (err) {
      console.error(err);
      setStatus(btn, 'Impossible de retirer l’image.');
    }
  });
});

// ----- Probabilités des œufs, recalculées à chaque saisie -----
document.querySelectorAll('[data-pool]').forEach((table) => {
  const inputs = [...table.querySelectorAll('[data-weight]')];
  const update = () => {
    const total = inputs.reduce((s, i) => s + (i.dataset.on === '1' ? Math.max(0, Number(i.value) || 0) : 0), 0);
    inputs.forEach((i) => {
      const w = Math.max(0, Number(i.value) || 0);
      const cell = i.closest('tr').querySelector('[data-pct]');
      const pct = i.dataset.on === '1' && total > 0 ? (w / total) * 100 : 0;
      cell.textContent = w > 0 && i.dataset.on === '1' ? `${pct.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %` : '—';
      i.closest('tr').classList.toggle('in-pool', w > 0);
    });
  };
  inputs.forEach((i) => i.addEventListener('input', update));
  update();
});

// ----- Exemple d'EXP dans les réglages -----
const form = document.getElementById('pets-form');
if (form) {
  const ex = document.getElementById('exp-example');
  const upd = () => {
    const base = Number(form.elements.lv_expBase.value) || 0;
    const step = Number(form.elements.lv_expStep.value) || 0;
    const evo1 = Number(form.elements.lv_evo1.value) || 10;
    let total = 0;
    for (let l = 1; l < evo1; l += 1) total += base + step * (l - 1);
    ex.value = `${total.toLocaleString('fr-FR')} EXP jusqu’au niv. ${evo1}`;
  };
  ['lv_expBase', 'lv_expStep', 'lv_evo1'].forEach((n) => form.elements[n].addEventListener('input', upd));
  upd();
}

// ----- Stats proposées selon la rareté (nouvelle espèce) -----
const sf = document.getElementById('species-form');
const applyBtn = document.getElementById('apply-suggest');
if (sf && applyBtn) {
  const sug = JSON.parse(sf.dataset.suggest || '{}');
  applyBtn.addEventListener('click', () => {
    const s = sug[sf.elements.rarity.value];
    if (!s) return;
    for (const stage of [1, 2, 3]) {
      for (const k of ['atk', 'def', 'hp']) {
        const input = sf.querySelector(`[data-stat="${stage}-${k}"]`);
        if (input) input.value = s[stage][k];
      }
    }
  });
}

// ----- Recherche dans les listes de salons -----
document.querySelectorAll('.picker-filter').forEach((input) => {
  const list = document.getElementById(input.dataset.target);
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    list.querySelectorAll('.pick').forEach((p) => { p.hidden = q && !p.textContent.toLowerCase().includes(q); });
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
});

// ----- Confirmations -----
document.querySelectorAll('form.confirm-delete').forEach((f) => {
  f.addEventListener('submit', (e) => {
    if (!confirm(`Supprimer « ${f.dataset.name} » ?`)) e.preventDefault();
  });
});
