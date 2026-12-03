// Confirmation avant achat (et pas de double clic)
document.querySelectorAll('form.buy-form').forEach((f) => {
  f.addEventListener('submit', (e) => {
    if (!confirm(`Acheter « ${f.dataset.name} » pour ${f.dataset.price} ?`)) {
      e.preventDefault();
      return;
    }
    f.querySelector('button').disabled = true;
  });
});
