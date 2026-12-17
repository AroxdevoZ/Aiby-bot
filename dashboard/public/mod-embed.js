// Éditeur d'embed d'un log : variables, champs et aperçu en direct
const form = document.getElementById('embed-form');
const samples = JSON.parse(form.dataset.samples);
const rows = document.getElementById('field-rows');
const addBtn = document.getElementById('field-add');
const $ = (id) => document.getElementById(id);

let dirty = false;
form.addEventListener('submit', (e) => {
  if (e.submitter?.id === 'embed-reset' && !window.confirm('Remplacer cet embed par le modèle par défaut ?')) { e.preventDefault(); return; }
  dirty = false;
});
window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

// ---------- Aperçu ----------
const fill = (text) => text.replace(/\{([a-z]+(?:\.[a-z]+)?)\}/g, (raw, v) => (Object.hasOwn(samples, v) ? samples[v] : raw));
// Gras, code et mentions, sans jamais passer par du HTML
function write(el, text, rich = true) {
  el.replaceChildren();
  if (!rich) { el.textContent = text; return; }
  for (const part of text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|[@#][\p{L}\p{N}_-]+)/u)) {
    if (!part) continue;
    const bold = /^\*\*(.+)\*\*$/.exec(part);
    const code = /^`(.+)`$/.exec(part);
    const node = document.createElement(bold ? 'strong' : code ? 'code' : 'span');
    node.textContent = bold?.[1] ?? code?.[1] ?? part;
    if (/^[@#]/.test(part)) node.className = 'mention';
    el.appendChild(node);
  }
}
function preview() {
  const v = (name) => form.elements[name].value.trim();
  $('pv').style.borderLeftColor = v('color');
  const set = (id, text, rich) => { write($(id), text, rich); $(id).hidden = !text; };
  set('pv-title', fill(v('title')), false);
  set('pv-desc', fill(v('description')));
  set('pv-foot', [fill(v('footer')), samples.date].filter(Boolean).join(' • '), false);
  $('pv-author').hidden = !form.elements.header.checked;
  $('pv-thumb').hidden = !form.elements.thumbnail.checked;
  $('pv-fields').replaceChildren(...[...rows.children].flatMap((li) => {
    const name = fill(li.querySelector('[name="fieldName"]').value.trim());
    const value = fill(li.querySelector('[name="fieldValue"]').value.trim());
    if (!name || !value) return [];
    const box = document.createElement('div');
    box.className = li.querySelector('[data-inline]').checked ? 'inline' : '';
    const title = document.createElement('strong');
    title.textContent = name;
    const body = document.createElement('div');
    write(body, value);
    box.append(title, body);
    return [box];
  }));
}
const changed = () => { dirty = true; preview(); };
form.addEventListener('input', changed);

// ---------- Variables ----------
let target = form.elements.description; // dernier texte où l'on a cliqué
form.addEventListener('focusin', (e) => { if (e.target.matches('[data-var]')) target = e.target; });
$('vars').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-insert]');
  if (!btn) return;
  if (!target.isConnected) target = form.elements.description;
  const text = btn.dataset.insert;
  if (target.value.length + text.length > target.maxLength) return;
  target.setRangeText(text, target.selectionStart, target.selectionEnd, 'end');
  target.focus();
  changed();
});

// ---------- Champs ----------
const sync = () => {
  addBtn.disabled = rows.children.length >= Number(form.dataset.max);
  [...rows.children].forEach((li, i, all) => {
    li.querySelector('[data-move="-1"]').disabled = i === 0;
    li.querySelector('[data-move="1"]').disabled = i === all.length - 1;
  });
};
addBtn.addEventListener('click', () => {
  rows.appendChild($('field-tpl').content.cloneNode(true));
  rows.lastElementChild.querySelector('[name="fieldName"]').focus();
  sync();
  changed();
});
rows.addEventListener('click', (e) => {
  const li = e.target.closest('li');
  const move = e.target.closest('[data-move]');
  if (move) {
    if (move.dataset.move === '-1') li.previousElementSibling?.before(li);
    else li.nextElementSibling?.after(li);
  } else if (e.target.closest('[data-remove]')) li.remove();
  else return;
  sync();
  changed();
});
rows.addEventListener('change', (e) => {
  if (e.target.matches('[data-inline]')) e.target.closest('li').querySelector('[name="fieldInline"]').value = e.target.checked ? '1' : '0';
});

sync();
preview();
