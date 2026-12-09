// Aperçu en direct des couleurs des boutons de la boutique (Dashboard → Boutique → Réglages)
const HEX = { primary: '#5865f2', secondary: '#4e5058', success: '#248046', danger: '#da373c' };
document.querySelectorAll('select[data-preview]').forEach((sel) => {
  const chip = document.getElementById(sel.dataset.preview);
  if (!chip) return;
  sel.addEventListener('change', () => { chip.style.background = HEX[sel.value] || HEX.primary; });
});
