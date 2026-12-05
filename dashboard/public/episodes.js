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
