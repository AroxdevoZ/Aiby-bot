// Sélecteur d'emojis réutilisable (pages Sondages et Créer un sondage).
// AibyEmojiPicker.mount(element, { onPick(raw) }) : remplit les catégories, gère onglets et recherche.
(function () {
  const plain = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  function mount(root, { onPick }) {
    const q = (name) => root.querySelector(`[data-ep="${name}"]`);
    const grid = q('grid');
    const tabs = q('tabs');
    const search = q('search');
    const empty = q('empty');

    // Catégories Unicode (emoji-data.js), après les emojis du serveur
    (window.AIBY_EMOJIS || []).forEach((cat) => {
      const section = document.createElement('div');
      section.className = 'emoji-section';
      section.dataset.cat = cat.id;
      const title = document.createElement('span');
      title.className = 'emoji-section-title';
      title.textContent = cat.label;
      const items = document.createElement('div');
      items.className = 'emoji-items';
      cat.items.forEach((entry) => {
        const i = entry.indexOf(' ');
        const raw = i === -1 ? entry : entry.slice(0, i);
        const words = i === -1 ? '' : entry.slice(i + 1);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emoji-pick';
        b.dataset.raw = raw;
        b.dataset.search = `${words} ${cat.label}`.toLowerCase();
        b.title = words;
        b.textContent = raw;
        items.append(b);
      });
      section.append(title, items);
      grid.append(section);

      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'emoji-tab';
      tab.dataset.cat = cat.id;
      tab.title = cat.label;
      tab.textContent = cat.icon;
      tabs.append(tab);
    });

    // Onglet = défiler jusqu'à la catégorie ; onglet actif selon la position
    tabs.addEventListener('click', (e) => {
      const tab = e.target.closest('.emoji-tab');
      const section = tab && grid.querySelector(`.emoji-section[data-cat="${tab.dataset.cat}"]`);
      if (section) grid.scrollTop = section.offsetTop;
    });
    const markTab = () => {
      let current = null;
      grid.querySelectorAll('.emoji-section:not([hidden])').forEach((s) => {
        if (s.offsetTop <= grid.scrollTop + 8) current = s.dataset.cat;
      });
      tabs.querySelectorAll('.emoji-tab').forEach((t) => t.classList.toggle('on', t.dataset.cat === current));
    };
    grid.addEventListener('scroll', markTab);
    markTab();

    // Recherche (sans tenir compte des accents)
    search.addEventListener('input', () => {
      const text = plain(search.value);
      let any = false;
      grid.querySelectorAll('.emoji-section').forEach((section) => {
        let visible = 0;
        section.querySelectorAll('.emoji-pick').forEach((b) => {
          const ok = !text || plain(b.dataset.search).includes(text) || b.dataset.raw === search.value.trim();
          b.hidden = !ok;
          if (ok) visible += 1;
        });
        section.hidden = visible === 0;
        if (visible) any = true;
      });
      empty.hidden = any;
      grid.scrollTop = 0;
      markTab();
    });
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });

    // Clic sur un emoji (mousedown annulé : la case en cours garde le focus)
    grid.addEventListener('mousedown', (e) => { if (e.target.closest('.emoji-pick')) e.preventDefault(); });
    grid.addEventListener('click', (e) => {
      const btn = e.target.closest('.emoji-pick');
      if (btn) onPick(btn.dataset.raw);
    });
  }

  window.AibyEmojiPicker = { mount };
}());
