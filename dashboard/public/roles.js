// Confirmation avant les actions destructrices (pas de JS inline : la CSP l'interdit)
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Aperçu en direct du panneau
const form = document.getElementById('panel-form');
const pv = document.getElementById('pv');

if (form && pv) {
  const items = JSON.parse(pv.dataset.items || '[]');
  const $ = (id) => document.getElementById(id);
  const short = (e) => (e || '').replace(/^<a?:(\w+):\d+>$/, ':$1:');

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.textContent = text; // textContent : jamais d'HTML injecté
    return n;
  };
  const fill = (container, make) => container.replaceChildren(...items.map(make));

  function render() {
    const f = form.elements;
    const style = (form.querySelector('input[name="style"]:checked') || {}).value || 'select';

    $('pv-embed').style.borderLeftColor = f['color'].value;
    $('pv-title').textContent = f['title'].value;
    $('pv-desc').textContent = f['description'].value;
    $('pv-desc').hidden = !f['description'].value;

    $('pv-list').hidden = style !== 'reactions';
    fill($('pv-list'), (it) => el('div', '', `${short(it.emoji)} · ${it.label}`));

    $('pv-select').hidden = style !== 'select';
    $('pv-select-text').textContent = f['placeholder'].value || 'Choisis tes rôles…';

    $('pv-buttons').hidden = style !== 'buttons';
    fill($('pv-buttons'), (it) => el('span', 'chip', `${short(it.emoji)} ${it.label}`.trim()));

    $('pv-reactions').hidden = style !== 'reactions';
    fill($('pv-reactions'), (it) => el('span', 'chip react', short(it.emoji) || '❔'));

    $('style-hint-reactions').hidden = style !== 'reactions';
  }

  form.addEventListener('input', render);
  render();
}

// ----- Sélection multiple de rôles -----
const picker = document.getElementById('picker');
if (picker) {
  const filter = document.getElementById('role-filter');
  const count = document.getElementById('pick-count');
  const boxes = () => [...picker.querySelectorAll('input[type="checkbox"]')];
  const visibleBoxes = () => boxes().filter((b) => !b.closest('.pick').hidden);
  const update = () => { count.textContent = boxes().filter((b) => b.checked).length; };

  filter.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    picker.querySelectorAll('.pick').forEach((l) => {
      l.hidden = Boolean(q) && !l.dataset.name.includes(q);
    });
  });
  filter.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });

  document.getElementById('pick-all').addEventListener('click', () => {
    visibleBoxes().forEach((b) => { b.checked = true; });
    update();
  });
  document.getElementById('pick-none').addEventListener('click', () => {
    boxes().forEach((b) => { b.checked = false; });
    update();
  });
  picker.addEventListener('change', update);
}