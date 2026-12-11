// Tickets (pas de JS inline : la CSP l'interdit)
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Interrupteur « Actif » : enregistrement immédiat
const toggleForm = document.getElementById('tk-toggle');
if (toggleForm) toggleForm.addEventListener('change', () => toggleForm.submit());

// Recherche dans la liste des rôles
document.querySelectorAll('.picker-filter').forEach((input) => {
  const picker = document.getElementById(input.dataset.target);
  if (!picker) return;
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    picker.querySelectorAll('.pick').forEach((p) => { p.hidden = Boolean(q) && !p.textContent.toLowerCase().includes(q); });
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
});

// ---------- Aperçu du panneau ----------
const panelForm = document.getElementById('panneau');
const pv = document.getElementById('tk-pv');
if (panelForm && pv) {
  const f = panelForm.elements;
  const $ = (id) => document.getElementById(id);
  let cats = [];
  try { cats = JSON.parse(pv.dataset.cats || '[]'); } catch { cats = []; }
  const COLORS = { primary: '#5865f2', secondary: '#4e5058', success: '#248046', danger: '#da373c' };

  function render() {
    const style = f.style.value || 'buttons';
    $('pv-title').textContent = f.title.value;
    $('pv-title').hidden = !f.title.value;
    $('pv-desc').textContent = f.description.value;
    $('pv-embed').style.borderLeftColor = f.color.value;
    $('placeholder-field').hidden = style !== 'select';

    $('pv-empty').hidden = cats.length > 0;
    $('pv-select').hidden = style !== 'select' || !cats.length;
    $('pv-select-text').textContent = f.placeholder.value || 'Choisis le type de ticket…';
    const box = $('pv-buttons');
    box.hidden = style === 'select' || !cats.length;
    box.replaceChildren(...cats.map((c) => {
      const b = document.createElement('span');
      b.className = 'chip';
      b.style.background = COLORS[c.style] || COLORS.primary;
      b.textContent = `${c.emoji ? `${c.emoji} ` : ''}${c.name}`;
      return b;
    }));
  }
  panelForm.addEventListener('input', render);
  panelForm.addEventListener('change', render);
  render();
}

// ---------- Formulaire d'une catégorie ----------
const catForm = document.getElementById('cat-form');
if (catForm) {
  const $ = (id) => document.getElementById(id);
  const items = [...document.querySelectorAll('.tk-q')];
  const enabled = $('form-enabled');
  const addBtn = $('add-question');

  // Seules les questions remplies sont visibles (au moins une)
  const anyFilled = items.some((li) => li.dataset.filled);
  items.forEach((li, i) => { li.hidden = !li.dataset.filled && (anyFilled || i > 0); });

  // Lire / écrire les champs d'une question
  const fieldsOf = (li) => [...li.querySelectorAll('input, select')];
  const getQ = (li) => fieldsOf(li).map((el) => (el.type === 'checkbox' ? el.checked : el.value));
  const setQ = (li, vals) => fieldsOf(li).forEach((el, k) => { if (el.type === 'checkbox') el.checked = vals[k]; else el.value = vals[k]; });
  const clearQ = (li) => fieldsOf(li).forEach((el) => {
    if (el.type === 'checkbox') el.checked = true;
    else if (el.tagName === 'SELECT') el.selectedIndex = 0;
    else if (el.name.endsWith('_files')) el.value = '3';
    else el.value = '';
  });

  const visible = () => items.filter((li) => !li.hidden);
  function renumber() {
    visible().forEach((li, n) => { li.querySelector('.tk-q-head strong').textContent = `Question ${n + 1}`; });
    addBtn.hidden = visible().length >= items.length;
  }

  addBtn.addEventListener('click', () => {
    const next = items.find((li) => li.hidden);
    if (!next) return;
    next.hidden = false;
    renumber();
    next.querySelector('input[type="text"]').focus();
    render();
  });

  items.forEach((li) => {
    li.querySelector('.tk-q-remove').addEventListener('click', () => {
      // Les questions suivantes remontent d'un cran, la dernière est vidée puis cachée
      const vis = visible();
      const at = vis.indexOf(li);
      for (let k = at; k < vis.length - 1; k++) setQ(vis[k], getQ(vis[k + 1]));
      const last = vis[vis.length - 1];
      clearQ(last);
      if (vis.length > 1) last.hidden = true;
      renumber();
      render();
    });
  });

  // Options selon le type de question (texte ou fichiers)
  function syncTypes() {
    items.forEach((li) => {
      const file = li.querySelector('.tk-q-style').value === 'file';
      li.querySelectorAll('.tk-only-text').forEach((el) => { el.hidden = file; });
      li.querySelectorAll('.tk-only-file').forEach((el) => { el.hidden = !file; });
    });
  }

  // Aperçu de la fenêtre Discord
  function render() {
    syncTypes();
    const on = enabled.checked;
    $('form-body').hidden = !on;
    $('form-off-hint').hidden = on;
    $('modal-title').textContent = (catForm.elements.name.value || 'Nouvelle catégorie').slice(0, 45);
    const fields = visible()
      .map((li) => {
        const i = li.dataset.index;
        const el = catForm.elements;
        return {
          label: el[`q${i}_label`].value,
          placeholder: el[`q${i}_placeholder`].value,
          paragraph: el[`q${i}_style`].value === 'paragraph',
          file: el[`q${i}_style`].value === 'file',
          images: el[`q${i}_accept`].value !== 'all',
          maxFiles: el[`q${i}_files`].value || '3',
          required: el[`q${i}_required`].checked,
        };
      })
      .filter((q) => q.label);
    const show = on && fields.length > 0;
    $('modal-pv').hidden = !show;
    $('modal-none').hidden = show;
    $('modal-fields').replaceChildren(...fields.map((q) => {
      const wrap = document.createElement('div');
      wrap.className = 'tk-modal-field';
      const lbl = document.createElement('div');
      lbl.className = 'tk-modal-label';
      lbl.textContent = q.label.toUpperCase();
      if (q.required) {
        const star = document.createElement('span');
        star.textContent = ' *';
        star.className = 'tk-req';
        lbl.appendChild(star);
      }
      wrap.append(lbl);
      if (q.file) {
        if (q.placeholder) {
          const help = document.createElement('div');
          help.className = 'tk-modal-help';
          help.textContent = q.placeholder;
          wrap.append(help);
        }
        const drop = document.createElement('div');
        drop.className = 'tk-modal-drop';
        drop.textContent = `📎 Ajouter ${q.images ? 'des images' : 'des fichiers'} (${q.maxFiles} max.)`;
        wrap.append(drop);
      } else {
        const box = document.createElement('div');
        box.className = `tk-modal-input${q.paragraph ? ' para' : ''}`;
        box.textContent = q.placeholder;
        wrap.append(box);
      }
      return wrap;
    }));
  }

  catForm.addEventListener('input', render);
  catForm.addEventListener('change', render);
  renumber();
  render();
}
