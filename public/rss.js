// Confirmation avant les actions destructrices (pas de JS inline : la CSP l'interdit)
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Aperçu en direct du message
const form = document.getElementById('feed-form');
const pv = document.getElementById('pv');

if (form && pv) {
  const feedName = pv.dataset.feed || 'Nom du flux';
  const $ = (id) => document.getElementById(id);

  function render() {
    const f = form.elements;
    const roleOpt = f.roleId.selectedOptions[0];
    const role = roleOpt && roleOpt.value ? roleOpt.textContent.trim() : '';
    const template = f.message.value || f.message.placeholder;

    const parts = template
      .replaceAll('{feed}', feedName)
      .replaceAll('{title}', "Titre de l'article")
      .replaceAll('{link}', 'https://…')
      .split('{role}');

    // textContent uniquement : jamais d'HTML injecté
    const nodes = [];
    parts.forEach((p, i) => {
      if (i > 0 && role) {
        const m = document.createElement('span');
        m.className = 'mention';
        m.textContent = role;
        nodes.push(m);
      }
      nodes.push(document.createTextNode(p));
    });
    $('pv-content').replaceChildren(...nodes);
    $('pv-author').textContent = feedName;
    $('pv-embed').style.borderLeftColor = f.color.value;
  }

  form.addEventListener('input', render);
  form.addEventListener('change', render);
  render();
}
