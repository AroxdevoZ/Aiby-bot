// Sondages : réglages, aperçu en direct et logs (pas de JS inline : la CSP l'interdit)
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Interrupteur « Actif » : enregistrement immédiat
const toggleForm = document.getElementById('poll-toggle');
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

// Pastilles de couleur des rôles et barres de pourcentage (pas de style inline dans le HTML)
document.querySelectorAll('.role-dot[data-color]').forEach((d) => { if (d.dataset.color) d.style.background = d.dataset.color; });
document.querySelectorAll('.poll-bar > span[data-pct]').forEach((b) => {
  b.style.width = `${Math.min(100, Math.max(0, Number(b.dataset.pct) || 0))}%`;
});

// ---------- Réglages + aperçu ----------
const form = document.getElementById('poll-form');
if (form) {
  const f = form.elements;
  const $ = (id) => document.getElementById(id);
  const pvPoll = $('pv-poll');
  const ctx = pvPoll.dataset;

  // Exemple de sondage pour l'aperçu
  const SAMPLE = {
    question: 'Quel est ton anime préféré de la saison ?',
    options: ['Frieren', 'Dandadan', 'Solo Leveling'],
    counts: [5, 3, 2],
  };
  const total = SAMPLE.counts.reduce((a, b) => a + b, 0);
  const pct = (n) => `${String(Math.round((n / total) * 1000) / 10).replace('.', ',')} %`;
  const bar = (n) => { const full = Math.round((n / total) * 12); return '█'.repeat(full) + '░'.repeat(12 - full); };
  const vars = {
    question: SAMPLE.question,
    author: `@${ctx.user}`,
    server: ctx.server,
    participants: '8',
    votes: String(total),
    winner: SAMPLE.options[0],
  };
  const fill = (t) => String(t || '').replace(/\{(question|author|server|participants|votes|winner)\}/g, (_, k) => vars[k] ?? '');

  // Emoji d'une case : Unicode tel quel, emoji du serveur en image
  const emojiInputs = [...form.querySelectorAll('.poll-emoji input')];
  function emojiNode(i) {
    const input = emojiInputs[i];
    const v = (input && input.value.trim()) || (input && input.dataset.default) || '';
    const m = v.match(/^<(a?):([\w~]{2,32}):(\d{17,20})>$/);
    if (m) {
      const img = document.createElement('img');
      img.src = `https://cdn.discordapp.com/emojis/${m[3]}.${m[1] ? 'gif' : 'png'}?size=64`;
      img.alt = `:${m[2]}:`;
      img.className = 'poll-pv-emoji';
      return img;
    }
    return document.createTextNode(v);
  }

  function setText(id, value) {
    const el = $(id);
    el.textContent = value;
    el.hidden = !value;
  }

  function line(i, extra) {
    const row = document.createElement('div');
    row.className = 'poll-pv-line';
    row.append(emojiNode(i), document.createTextNode(' '));
    extra(row);
    return row;
  }

  function render() {
    // Sondage
    setText('pv-poll-content', fill(f.msgContent.value).trim());
    setText('pv-poll-author', f.msgShowAuthor.checked ? `Sondage de ${ctx.user}` : '');
    setText('pv-poll-title', fill(f.msgTitle.value).trim());
    // Sans {question} dans le titre ni le texte, la question s'affiche quand même en gros
    const hasQ = (a, b) => `${a.value} ${b ? b.value : ''}`.includes('{question}');
    setText('pv-poll-question', hasQ(f.msgTitle) ? '' : SAMPLE.question);
    $('pv-poll-embed').style.borderLeftColor = f.msgColor.value;
    $('pv-poll-options').replaceChildren(...SAMPLE.options.map((o, i) => line(i, (row) => {
      const name = document.createElement('strong');
      name.textContent = o;
      const stats = document.createElement('div');
      const code = document.createElement('code');
      code.textContent = bar(SAMPLE.counts[i]);
      const p = document.createElement('strong');
      p.textContent = ` ${pct(SAMPLE.counts[i])}`;
      stats.append(code, p, document.createTextNode(` · ${SAMPLE.counts[i]} votes`));
      row.append(name, stats);
    })));
    const footer = ['🔘 Choix unique', '8 participants', `${total} votes`, fill(f.msgFooter.value).trim()].filter(Boolean).join(' · ');
    setText('pv-poll-foot', footer);
    $('pv-poll-buttons').replaceChildren(
      ...SAMPLE.options.map((o, i) => {
        const b = document.createElement('span');
        b.className = 'chip poll-pv-btn';
        b.append(emojiNode(i), document.createTextNode(` ${o}`));
        return b;
      }),
      Object.assign(document.createElement('span'), { className: 'chip', textContent: '📋 Mes votes' }),
      Object.assign(document.createElement('span'), { className: 'chip danger', textContent: '🏁 Clôturer' }),
    );

    // Résultats
    const on = f.resEnabled.checked;
    $('pv-res-embed').hidden = !on;
    $('pv-res-off').hidden = on;
    setText('pv-res-content', on ? fill(f.resContent.value).trim() : '');
    setText('pv-res-title', fill(f.resTitle.value).trim());
    setText('pv-res-desc', fill(f.resDescription.value).trim());
    setText('pv-res-question', hasQ(f.resTitle, f.resDescription) ? '' : SAMPLE.question);
    $('pv-res-embed').style.borderLeftColor = f.resColor.value;
    $('pv-res-lines').replaceChildren(...SAMPLE.options.map((o, i) => line(i, (row) => {
      const p = document.createElement('strong');
      p.textContent = `${i === 0 ? '🏆 ' : ''}${pct(SAMPLE.counts[i])}`;
      row.append(p, document.createTextNode(` (${SAMPLE.counts[i]} votes) — ${o}`));
    })));

    // Code couleur affiché à côté du sélecteur
    form.querySelectorAll('.swatch input[type="color"]').forEach((c) => {
      const hex = c.closest('.swatch').querySelector('.hex');
      if (hex) hex.textContent = c.value;
    });
  }

  form.addEventListener('input', render);
  form.addEventListener('change', render);
  render();

  // Onglets de l'aperçu
  document.querySelectorAll('.poll-pv-tabs [data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.poll-pv-tabs [data-tab]').forEach((b) => b.classList.toggle('on', b === btn));
      document.querySelectorAll('[data-tab-panel]').forEach((p) => { p.hidden = p.dataset.tabPanel !== btn.dataset.tab; });
    });
  });

  // ---------- Sélecteur d'emojis ----------
  let activeEmoji = emojiInputs[0] || null;
  const setActive = (input) => {
    activeEmoji = input;
    emojiInputs.forEach((i) => i.parentElement.classList.toggle('on', i === input));
  };
  if (activeEmoji) setActive(activeEmoji);
  emojiInputs.forEach((input) => input.addEventListener('focus', () => setActive(input)));
  const pickerEl = form.querySelector('[data-emoji-picker]');
  if (pickerEl && window.AibyEmojiPicker) {
    window.AibyEmojiPicker.mount(pickerEl, {
      onPick(raw) {
        if (!activeEmoji) return;
        activeEmoji.value = raw;
        const next = emojiInputs[emojiInputs.indexOf(activeEmoji) + 1];
        setActive(next || activeEmoji);
        render();
      },
    });
  }
  const reset = $('emoji-reset');
  if (reset) reset.addEventListener('click', () => {
    emojiInputs.forEach((i) => { i.value = i.dataset.default; });
    render();
  });
}

// Logs : toute la ligne d'un sondage est cliquable
document.querySelectorAll('tr.poll-row[data-href]').forEach((row) => {
  row.addEventListener('click', (e) => {
    if (e.target.closest('a, button')) return;
    if (e.ctrlKey || e.metaKey) window.open(row.dataset.href, '_blank');
    else window.location.href = row.dataset.href;
  });
});
