// Page Modération (pas de JS inline : la CSP l'interdit)
const form = document.getElementById('mod-form');

// Interrupteur « Actif » : enregistrement immédiat
const toggleForm = document.getElementById('mod-toggle');
toggleForm.addEventListener('change', () => { dirty = false; toggleForm.submit(); });

// Prévient si on quitte un onglet sans enregistrer
let dirty = false;
const touch = (e) => {
  if (e?.target?.classList?.contains('picker-filter')) return;
  dirty = true;
  document.getElementById('mod-dirty').textContent = 'Modifications non enregistrées.';
};
form.addEventListener('input', touch);
form.addEventListener('submit', () => { dirty = false; });
window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

// Recherche dans les listes de rôles / salons
document.querySelectorAll('.picker-filter').forEach((input) => {
  const picker = document.getElementById(input.dataset.target);
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    picker.querySelectorAll('.pick').forEach((p) => { p.hidden = Boolean(q) && !p.textContent.toLowerCase().includes(q); });
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
});

// Règle active : mise en avant de sa case
const syncRule = (select) => select.closest('.mod-rule').classList.toggle('on', select.value !== 'off');
form.querySelectorAll('[data-rule]').forEach((s) => { s.addEventListener('change', () => syncRule(s)); syncRule(s); });

// Un nombre invalide dans des « Réglages » repliés : on les ouvre pour que le navigateur puisse le montrer
form.addEventListener('invalid', (e) => { const d = e.target.closest('details'); if (d) d.open = true; }, true);

// Durée visible seulement pour les sanctions temporaires (le champ reste envoyé : les listes sont alignées)
const syncAuto = (select) => { select.closest('.mod-auto').querySelector('[data-duration]').hidden = !('timed' in select.selectedOptions[0].dataset); };
form.querySelectorAll('[data-auto]').forEach(syncAuto);

// Lignes : ajout et suppression
document.querySelectorAll('[data-add]').forEach((btn) => {
  const rows = document.getElementById(`${btn.dataset.add}-rows`);
  const tpl = document.getElementById(`${btn.dataset.add}-tpl`);
  const sync = () => { btn.disabled = rows.children.length >= Number(btn.dataset.max); };
  btn.addEventListener('click', () => {
    rows.appendChild(tpl.content.cloneNode(true));
    const row = rows.lastElementChild;
    row.querySelectorAll('[data-auto]').forEach(syncAuto);
    row.querySelector('select').focus();
    sync();
    touch();
  });
  rows.addEventListener('click', (e) => {
    if (!e.target.closest('[data-remove]')) return;
    e.target.closest('li').remove();
    sync();
    touch();
  });
  rows.addEventListener('change', (e) => {
    if (e.target.matches('[data-auto]')) syncAuto(e.target);
    // Les cases d'un salon restreint sont réunies dans un seul champ caché
    if (e.target.matches('[data-allow]')) {
      const row = e.target.closest('li');
      row.querySelector('[name="restrictedAllow"]').value = [...row.querySelectorAll('[data-allow]:checked')].map((c) => c.dataset.allow).join(',');
    }
  });
  sync();
});

// Logs : le serveur choisi décide des salons proposés, pour le salon par défaut et pour chaque log
const logGuild = document.getElementById('log-guild');
if (logGuild) {
  const select = document.getElementById('log-channel');
  const groups = new Map([...select.querySelectorAll('optgroup')].map((g) => [g.dataset.guild, [...g.children]]));
  const none = select.options[0];
  const saved = select.value;
  const savedGuild = logGuild.value;
  const routes = [...document.querySelectorAll('[data-route]')].map((el) => ({ el, saved: el.value }));
  const show = () => {
    const options = groups.get(logGuild.value) || [];
    select.replaceChildren(none, ...options);
    // Revenir sur le serveur enregistré remet ses salons ; sur un autre, il faut les choisir
    select.value = options.some((o) => o.value === saved) ? saved : '';
    for (const r of routes) {
      r.el.replaceChildren(r.el.options[0], ...options.map((o) => new Option(o.textContent, o.value.split(':')[1])));
      r.el.value = logGuild.value === savedGuild ? r.saved : '';
    }
  };
  logGuild.addEventListener('change', show);
  document.getElementById('log-guild-field').hidden = false;
  show();

  const advanced = document.getElementById('log-advanced');
  const mode = () => {
    document.getElementById('log-groups').classList.toggle('advanced', advanced.checked);
    document.getElementById('log-channel-label').textContent = advanced.checked ? 'Salon par défaut' : 'Salon des logs';
    document.getElementById('log-channel-hint').textContent = advanced.checked ? 'Pour les logs sans salon choisi ci-dessous.' : 'Choisis un salon visible du staff seulement.';
  };
  advanced.addEventListener('change', mode);
  mode();
}
