// Confirmations avant les actions irréversibles
document.querySelectorAll('form.confirm-delete').forEach((f) => {
  f.addEventListener('submit', (e) => {
    if (!confirm(`Supprimer « ${f.dataset.name} » ? L’historique des achats est conservé.`)) e.preventDefault();
  });
});
document.querySelectorAll('form.confirm-refund').forEach((f) => {
  f.addEventListener('submit', (e) => {
    if (!confirm('Rembourser cet achat ? Le membre récupère ses coins. Un rôle déjà donné n’est pas retiré.')) e.preventDefault();
  });
});
