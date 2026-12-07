// Salons temporaires (pas de JS inline : la CSP l'interdit)
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Interrupteur « Actif » : enregistrement immédiat
const toggleForm = document.getElementById('tv-toggle');
if (toggleForm) toggleForm.addEventListener('change', () => toggleForm.submit());

// Recherche dans la liste des hubs
const search = document.getElementById('hub-search');
if (search) {
  search.addEventListener('input', () => {
    const term = search.value.trim().toLowerCase();
    document.querySelectorAll('#hub-list > li').forEach((li) => {
      li.hidden = Boolean(term) && !li.dataset.name.includes(term);
    });
  });
}

// Formulaire d'un hub : champs « nouveau salon » + aperçu du nom
const form = document.getElementById('hub-form');
if (form) {
  const f = form.elements;
  const $ = (id) => document.getElementById(id);

  function render() {
    $('new-hub-fields').hidden = f.channelId.value !== '__new__';

    const hubOpt = f.channelId.selectedOptions[0];
    const hubName = f.channelId.value === '__new__'
      ? f.newName.value
      : hubOpt.textContent.replace(/^🔊\s*/, '').split(' — ')[0];
    const tpl = f.nameTemplate.value || f.nameTemplate.placeholder;
    $('pv-name').textContent = tpl
      .replaceAll('{displayname}', 'Aroxd')
      .replaceAll('{username}', 'aroxd')
      .replaceAll('{hub}', hubName.trim())
      .replaceAll('{count}', '1')
      .slice(0, 100);

    const catOpt = f.categoryId.value ? f.categoryId.selectedOptions[0] : null;
    let cat = catOpt ? catOpt.textContent : '';
    if (!cat) {
      cat = f.channelId.value === '__new__'
        ? (f.newParentId.value ? f.newParentId.selectedOptions[0].textContent : '')
        : (hubOpt.textContent.split(' — ')[1] || '');
    }
    $('pv-cat').textContent = (cat || 'Sans catégorie').toUpperCase();

    const limit = Number(f.userLimit.value) || 0;
    $('pv-limit').textContent = limit ? `01/${String(limit).padStart(2, '0')}` : '';
  }

  form.addEventListener('input', render);
  form.addEventListener('change', render);
  render();
}
