// Les champs vides ne sont pas envoyés : l'adresse de la recherche reste courte et partageable
const form = document.getElementById('log-search');
form.addEventListener('submit', () => {
  form.querySelectorAll('input, select').forEach((el) => {
    if ((el.type === 'text' || el.type === 'date' || el.tagName === 'SELECT') && !el.value) el.disabled = true;
  });
});

// Retour arrière du navigateur : on réactive les champs
window.addEventListener('pageshow', () => form.querySelectorAll('[disabled]').forEach((el) => { el.disabled = false; }));
