function closeMenus(except) {
  document.querySelectorAll('details.usermenu[open]').forEach((d) => {
    if (!except || !d.contains(except)) d.removeAttribute('open');
  });
}
document.addEventListener('click', (e) => closeMenus(e.target));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });

// Catégories du menu : on retient celles qui sont réduites, pour toutes les pages (1 an, sur ce navigateur)
document.querySelectorAll('.nav-group[data-group] > summary').forEach((summary) => {
  summary.addEventListener('click', () => {
    const group = summary.parentElement;
    const closed = new Set((/(?:^|; )nav_closed=([a-z.]*)/.exec(document.cookie)?.[1] || '').split('.').filter(Boolean));
    // Au moment du clic, l'attribut « open » a encore son ancienne valeur
    if (group.open) closed.add(group.dataset.group);
    else closed.delete(group.dataset.group);
    document.cookie = `nav_closed=${[...closed].join('.')}; path=/; max-age=31536000; samesite=lax`;
  });
});
