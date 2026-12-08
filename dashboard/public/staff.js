// Notes du staff (pas de JS inline : la CSP l'interdit)
document.addEventListener('submit', (e) => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Interrupteur « Actif » : enregistrement immédiat
const toggleForm = document.getElementById('sr-toggle');
if (toggleForm) toggleForm.addEventListener('change', () => toggleForm.submit());

// Recherche dans les listes de rôles / salons
document.querySelectorAll('.picker-filter').forEach((input) => {
  const picker = document.getElementById(input.dataset.target);
  if (!picker) return;
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    picker.querySelectorAll('.pick').forEach((p) => { p.hidden = Boolean(q) && !p.textContent.toLowerCase().includes(q); });
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
});

// Barres de répartition des étoiles
document.querySelectorAll('.sr-bar > span[data-pct]').forEach((bar) => {
  bar.style.width = `${Math.min(100, Math.max(0, Number(bar.dataset.pct) || 0))}%`;
});
