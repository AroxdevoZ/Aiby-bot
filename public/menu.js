function closeMenus(except) {
  document.querySelectorAll('details.usermenu[open]').forEach((d) => {
    if (!except || !d.contains(except)) d.removeAttribute('open');
  });
}
document.addEventListener('click', (e) => closeMenus(e.target));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });