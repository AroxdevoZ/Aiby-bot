// Aperçu en direct du récap des épisodes VF (pas de JS inline : la CSP l'interdit)
const form = document.getElementById('ep-form');
const pv = document.getElementById('pv');

if (form && pv) {
  const $ = (id) => document.getElementById(id);

  function render() {
    const f = form.elements;
    const roleOpt = f.roleId.selectedOptions[0];
    const nodes = [];
    if (roleOpt && roleOpt.value) {
      const m = document.createElement('span');
      m.className = 'mention';
      m.textContent = roleOpt.textContent.trim();
      nodes.push(m, document.createTextNode(' '));
    }
    nodes.push(document.createTextNode('Voici les épisodes VF qui sortent aujourd’hui !'));
    $('pv-content').replaceChildren(...nodes);
    $('pv-embed').style.borderLeftColor = f.color.value;
  }

  form.addEventListener('input', render);
  form.addEventListener('change', render);
  render();
}

// Confirmation avant les actions destructrices
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// ----- Images du récap (une par jour) -----
const imgSection = document.getElementById('ep-images');
if (imgSection) {
  const base = imgSection.dataset.base;
  const fileInput = document.getElementById('ep-file');
  const status = document.getElementById('ep-img-status');
  const token = () => document.querySelector('input[name="_csrf"]').value;
  const ALLOWED = ['image/png', 'image/jpeg', 'image/webp'];
  const MAX_SIZE = 5 * 1024 * 1024;
  let currentDate = null;

  imgSection.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const day = btn.closest('.ep-day');
    currentDate = day.dataset.date;

    if (btn.dataset.act === 'upload') {
      fileInput.click();
      return;
    }
    if (btn.dataset.act === 'test') {
      btn.disabled = true;
      status.textContent = 'Envoi du test…';
      try {
        const res = await fetch(`${base}/${currentDate}/test`, { method: 'POST', headers: { 'x-csrf-token': token() } });
        const data = await res.json().catch(() => ({}));
        status.textContent = res.ok
          ? data.message
          : data.error || (res.status === 429 ? 'Trop de tests d’un coup, patiente une minute.' : `Erreur ${res.status}`);
      } catch (err) {
        console.error(err);
        status.textContent = 'Échec de l’envoi du test.';
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (btn.dataset.act === 'delete') {
      if (!window.confirm('Supprimer l’image de ce jour ? Le récap reprendra la liste des épisodes.')) return;
      status.textContent = 'Suppression…';
      try {
        const res = await fetch(`${base}/${currentDate}/delete`, { method: 'POST', headers: { 'x-csrf-token': token() } });
        if (!res.ok) throw new Error(res.status);
        location.reload();
      } catch (err) {
        console.error(err);
        status.textContent = 'Impossible de supprimer l’image.';
      }
    }
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file || !currentDate) return;
    if (!ALLOWED.includes(file.type)) {
      status.textContent = 'Format non supporté (PNG, JPG ou WebP).';
      return;
    }
    if (file.size > MAX_SIZE) {
      status.textContent = 'Image trop lourde (5 Mo maximum).';
      return;
    }
    status.textContent = 'Envoi en cours…';
    try {
      const res = await fetch(`${base}/${currentDate}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type, 'x-csrf-token': token() },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        status.textContent = data.error || (res.status === 429 ? 'Trop d’envois d’un coup, patiente un peu.' : `Erreur ${res.status}`);
        return;
      }
      location.reload();
    } catch (err) {
      console.error(err);
      status.textContent = 'Échec de l’envoi.';
    }
  });
}
