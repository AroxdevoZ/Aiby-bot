// Créer un sondage : réponses dynamiques, emoji par réponse, aperçu en direct (pas de JS inline : CSP)
// Confirmation des actions (clôturer, supprimer)
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

const form = document.getElementById('poll-create');
if (form) {
  const $ = (id) => document.getElementById(id);
  const list = $('answers');
  const template = $('answer-template');
  const MAX = Number(form.dataset.max) || 20;
  let defaults = [];
  try { defaults = JSON.parse(form.dataset.defaultEmojis || '[]'); } catch { defaults = []; }
  const pv = $('pc-pv');
  let cfg = {};
  try { cfg = JSON.parse(pv.dataset.cfg || '{}'); } catch { cfg = {}; }

  const rows = () => [...list.querySelectorAll('.poll-answer')];
  let active = null;

  // Affiche un emoji : Unicode en texte, emoji du serveur en image
  function emojiNode(raw, cls = '') {
    const m = String(raw || '').match(/^<(a?):([\w~]{2,32}):(\d{17,20})>$/);
    if (m) {
      const img = document.createElement('img');
      img.src = `https://cdn.discordapp.com/emojis/${m[3]}.${m[1] ? 'gif' : 'png'}?size=64`;
      img.alt = `:${m[2]}:`;
      if (cls) img.className = cls;
      return img;
    }
    const span = document.createElement('span');
    span.textContent = raw || '';
    return span;
  }

  // Premier emoji par défaut qui n'est pas déjà utilisé par une autre réponse
  function freeEmoji(except) {
    const used = new Set(rows().filter((r) => r !== except).map((r) => r.querySelector('[name="answerEmoji"]').value));
    return defaults.find((e) => !used.has(e)) || '';
  }

  function setActive(row) {
    active = row;
    rows().forEach((r) => r.classList.toggle('on', r === row));
  }

  function setEmoji(row, raw) {
    row.querySelector('[name="answerEmoji"]').value = raw;
    row.querySelector('.poll-answer-emoji').replaceChildren(emojiNode(raw));
  }

  function refresh() {
    const all = rows();
    all.forEach((r, i) => {
      r.querySelector('.poll-answer-num').textContent = i + 1;
      r.querySelector('[name="answer"]').placeholder = `Réponse ${i + 1}`;
      r.querySelector('.poll-answer-remove').disabled = all.length <= 2;
    });
    $('add-answer').disabled = all.length >= MAX;
    const filled = all.filter((r) => r.querySelector('[name="answer"]').value.trim()).length;
    $('answers-count').textContent = `${filled} / ${MAX} réponses remplies`;
    render();
  }

  function addRow(text = '', focus = true) {
    if (rows().length >= MAX) return null;
    const row = template.content.firstElementChild.cloneNode(true);
    list.append(row);
    setEmoji(row, freeEmoji(row));
    row.querySelector('[name="answer"]').value = text;
    refresh();
    if (focus) row.querySelector('[name="answer"]').focus();
    return row;
  }

  // Clics dans la liste : choisir l'emoji d'une réponse, supprimer une réponse
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.poll-answer');
    if (!row) return;
    if (e.target.closest('.poll-answer-remove')) {
      if (rows().length <= 2) return;
      const votes = Number(row.dataset.votes) || 0;
      if (votes && !window.confirm(`Cette réponse a ${votes} vote(s) : ils seront supprimés quand tu enregistreras. Continuer ?`)) return;
      if (active === row) active = null;
      row.remove();
      refresh();
      return;
    }
    if (e.target.closest('.poll-answer-emoji')) {
      setActive(row);
      const search = form.querySelector('[data-emoji-picker] [data-ep="search"]');
      if (search) search.focus({ preventScroll: true });
    }
  });
  list.addEventListener('focusin', (e) => {
    const row = e.target.closest('.poll-answer');
    if (row) setActive(row);
  });
  // Entrée dans une réponse : passe à la suivante (ou en ajoute une)
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('[name="answer"]')) return;
    e.preventDefault();
    const row = e.target.closest('.poll-answer');
    const next = row.nextElementSibling;
    if (next) next.querySelector('[name="answer"]').focus();
    else if (e.target.value.trim()) addRow();
  });

  $('add-answer').addEventListener('click', () => addRow());
  $('yes-no').addEventListener('click', () => {
    const all = rows();
    all.slice(2).forEach((r) => r.remove());
    while (rows().length < 2) addRow('', false);
    const [a, b] = rows();
    a.querySelector('[name="answer"]').value = 'Oui';
    b.querySelector('[name="answer"]').value = 'Non';
    setEmoji(a, '✅');
    setEmoji(b, '❌');
    refresh();
  });

  // Sélecteur : l'emoji va à la réponse active, puis on passe à la suivante
  const pickerEl = form.querySelector('[data-emoji-picker]');
  if (pickerEl && window.AibyEmojiPicker) {
    window.AibyEmojiPicker.mount(pickerEl, {
      onPick(raw) {
        const row = active || rows()[0];
        if (!row) return;
        // Emoji déjà pris par une autre réponse : on échange
        const other = rows().find((r) => r !== row && r.querySelector('[name="answerEmoji"]').value === raw);
        if (other) setEmoji(other, row.querySelector('[name="answerEmoji"]').value);
        setEmoji(row, raw);
        setActive(row.nextElementSibling || row);
        render();
      },
    });
  }

  // ---------- Aperçu ----------
  const f = form.elements;
  function render() {
    const question = f.question.value.trim() || 'Ta question ici';
    const vars = { question, author: `@${pv.dataset.user}`, server: pv.dataset.server, participants: '0', votes: '0', winner: '' };
    const fill = (t) => String(t || '').replace(/\{(question|author|server|participants|votes|winner)\}/g, (_, k) => vars[k] ?? '').trim();
    const set = (id, v) => { const el = $(id); el.textContent = v; el.hidden = !v; };

    set('pc-content', fill(cfg.content));
    set('pc-author', cfg.showAuthor ? `Sondage de ${pv.dataset.user}` : '');
    set('pc-title', fill(cfg.title));
    set('pc-question', String(cfg.title || '').includes('{question}') ? '' : question);
    $('pc-embed').style.borderLeftColor = cfg.color || '#8b4fd0';

    const answers = rows()
      .map((r) => ({ text: r.querySelector('[name="answer"]').value.trim(), emoji: r.querySelector('[name="answerEmoji"]').value }))
      .filter((a) => a.text);
    const shown = answers.length ? answers : [{ text: 'Réponse 1', emoji: defaults[0] }, { text: 'Réponse 2', emoji: defaults[1] }];
    $('pc-options').replaceChildren(...shown.map((a) => {
      const line = document.createElement('div');
      line.className = 'poll-pv-line';
      const name = document.createElement('strong');
      name.textContent = ` ${a.text}`;
      const stats = document.createElement('div');
      const code = document.createElement('code');
      code.textContent = '░'.repeat(12);
      const p = document.createElement('strong');
      p.textContent = ' 0 %';
      stats.append(code, p, document.createTextNode(' · 0 vote'));
      line.append(emojiNode(a.emoji, 'poll-pv-emoji'), name, stats);
      return line;
    }));

    const duration = f.duration.options[f.duration.selectedIndex];
    const max = Number(f.participants.value) || 0;
    const endText = !duration || !duration.value ? '' : duration.value === 'keep' ? duration.dataset.label : `dans ${duration.text}`;
    const ends = [endText, max ? `à ${max} participant${max > 1 ? 's' : ''}` : ''].filter(Boolean);
    $('pc-status').textContent = ends.length ? `⏳ Se termine ${ends.join(' ou ')}` : '🟢 Sondage ouvert';

    const multiple = f.mode.value === 'multiple';
    set('pc-foot', [multiple ? '☑️ Choix multiple' : '🔘 Choix unique', '0 participant', '0 vote', fill(cfg.footer)].filter(Boolean).join(' · '));

    $('pc-buttons').replaceChildren(
      ...shown.map((a) => {
        const b = document.createElement('span');
        b.className = 'chip poll-pv-btn';
        b.append(emojiNode(a.emoji, 'poll-pv-emoji'), document.createTextNode(` ${a.text}`));
        return b;
      }),
      Object.assign(document.createElement('span'), { className: 'chip', textContent: '📋 Mes votes' }),
      Object.assign(document.createElement('span'), { className: 'chip danger', textContent: '🏁 Clôturer' }),
    );
  }

  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  // Emojis des lignes affichées par le serveur (valeurs gardées après une erreur)
  rows().forEach((r) => setEmoji(r, r.querySelector('[name="answerEmoji"]').value || freeEmoji(r)));
  setActive(rows()[0]);
  refresh();
}
