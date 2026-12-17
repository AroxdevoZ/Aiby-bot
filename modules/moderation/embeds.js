// Embeds des logs en mode avancé : variables, modèle par défaut de chaque log, rendu.
// (aucun appel à Discord ici : modules/moderation/logs.js fournit les valeurs)

// sample : valeur d'exemple pour l'aperçu du dashboard et le bouton « Envoyer un exemple »
const VARS = {
  action: { label: 'Nom de l’action', sample: 'Avertissement' },
  membre: { label: 'Membre concerné', sample: '@Membre', inline: true },
  'membre.nom': { label: 'Nom du membre', sample: 'Membre' },
  'membre.id': { label: 'Identifiant du membre', sample: '123456789012345678' },
  staff: { label: 'Staff (ou « Sanction automatique »)', field: 'Sanction par', sample: '@Modérateur', inline: true },
  origine: { label: 'Manuelle ou Automatique', sample: 'Manuelle' },
  raison: { label: 'Raison', sample: 'Insultes dans le salon discussion' },
  duree: { label: 'Durée', sample: '2 heures', inline: true },
  infractions: { label: 'Nombre d’avertissements', field: 'Avertissements', sample: '3', inline: true },
  historique: { label: 'Rappel des anciens avertissements', field: 'Avertissements précédents', sample: '12/12/2026 · Spam · 🤖 automatique\n03/12/2026 · Lien interdit · par @Modérateur' },
  avertissement: { label: 'Avertissement retiré', sample: 'Spam\nDonné par @Modérateur le 12/12/2026' },
  regle: { label: 'Règle enfreinte', sample: 'Lien externe', inline: true },
  salon: { label: 'Salon', sample: '#discussion', inline: true },
  contenu: { label: 'Contenu du message', sample: 'Le texte du message' },
  avant: { label: 'Texte avant', sample: 'Ancien texte' },
  apres: { label: 'Texte après', sample: 'Nouveau texte' },
  lien: { label: 'Lien vers le message', sample: 'Voir le message', inline: true },
  fichiers: { label: 'Fichiers joints', sample: 'image.png' },
  nombre: { label: 'Nombre de messages', field: 'Messages', sample: '12', inline: true },
  invitation: { label: 'Invitation', sample: 'discord.gg/exemple' },
  compte: { label: 'Âge du compte', field: 'Compte créé', sample: 'il y a 2 ans', inline: true },
  effectif: { label: 'Nombre de membres du serveur', field: 'Membres', sample: '1234', inline: true },
  arrivee: { label: 'Date d’arrivée', field: 'Arrivé', sample: 'il y a 3 mois', inline: true },
  roles: { label: 'Rôles du membre', field: 'Rôles', sample: '@Otaku @Niveau 10' },
  cible: { label: 'Élément concerné', field: 'Cible', sample: 'annonces', inline: true },
  details: { label: 'Détails du changement', field: 'Détails', sample: 'Nom : ancien → nouveau' },
  serveur: { label: 'Nom du serveur', sample: 'Mon serveur' },
  date: { label: 'Date et heure', sample: '17/12/2026 11:30' },
};

const M = ['membre', 'membre.nom', 'membre.id'];
const S = [...M, 'staff', 'origine', 'raison', 'infractions', 'historique'];
const A = ['cible', 'staff', 'raison', 'details'];
const EVENTS = {
  mod_warn: ['warn', 'Avertissement', S], mod_unwarn: ['ok', 'Avertissement retiré', [...M, 'staff', 'avertissement', 'infractions', 'historique']],
  mod_mute: ['warn', 'Membre rendu muet', [...S, 'duree']], mod_unmute: ['ok', 'Parole rendue au membre', S],
  mod_kick: ['danger', 'Membre expulsé', S], mod_ban: ['danger', 'Ban temporaire', [...S, 'duree']], mod_unban: ['ok', 'Débannissement', S],
  mod_automod: ['danger', 'Message supprimé', [...M, 'salon', 'regle', 'contenu', 'infractions', 'historique']],
  mod_clear: ['danger', 'Messages supprimés avec /clear', ['staff', 'salon', 'nombre', ...M]],
  message_edit: ['warn', 'Message modifié', [...M, 'salon', 'lien', 'avant', 'apres']],
  message_delete: ['danger', 'Message supprimé', [...M, 'salon', 'nombre', 'contenu', 'fichiers']],
  message_invite: ['warn', 'Invitation postée', [...M, 'salon', 'invitation']],
  member_nick: ['info', 'Pseudo modifié', [...M, 'staff', 'raison', 'details']],
  member_ban: ['danger', 'Membre banni', S], member_unban: ['ok', 'Membre débanni', S],
  member_join: ['ok', 'Un membre a rejoint le serveur', [...M, 'compte', 'effectif']],
  member_leave: ['danger', 'Un membre a quitté le serveur', [...M, 'arrivee', 'roles']],
  user_update: ['info', 'Utilisateur modifié', [...M, 'details']],
  role_create: ['ok', 'Rôle créé', A], role_update: ['info', 'Rôle modifié', A], role_delete: ['danger', 'Rôle supprimé', A],
  member_roles: ['info', 'Rôles du membre modifiés', [...M, 'staff', 'raison', 'details']],
  voice_join: ['ok', 'Un membre a rejoint un salon vocal', [...M, 'salon']], voice_leave: ['danger', 'Un membre a quitté un salon vocal', [...M, 'salon']],
  guild_update: ['info', 'Serveur modifié', A], emoji_update: ['info', 'Émojis modifiés', A],
  channel_create: ['ok', 'Salon créé', A], channel_update: ['info', 'Salon mis à jour', A], channel_delete: ['danger', 'Salon supprimé', A],
};
const COLORS = { ok: '#34c38f', info: '#4d6bfe', warn: '#e9b44c', danger: '#f06a7a' };
const COMMON = ['action', 'serveur', 'date'];
const varsOf = (key) => [...EVENTS[key][2], ...COMMON];
const sampleOf = (key) => ({ ...Object.fromEntries(varsOf(key).map((v) => [v, VARS[v].sample])), action: EVENTS[key][1] });

const LIMITS = { title: 200, description: 1500, fields: 12, name: 100, value: 400, footer: 200 };

// Modèle de départ : tout ce que le log sait dire. Le rappel des avertissements est présent d'office pour /warn.
function defaultEmbed(key) {
  const [color, , vars] = EVENTS[key];
  const hidden = new Set(['membre.nom', 'membre.id', 'origine', ...(key === 'mod_warn' ? [] : ['historique']), ...(key === 'mod_warn' || key === 'mod_unwarn' ? [] : ['infractions'])]);
  const order = ['raison', 'historique', 'contenu', 'details']; // les textes longs à la fin
  const list = vars.filter((v) => !hidden.has(v)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const name = (v) => {
    if (v === 'staff') return key.startsWith('mod_') && !['mod_unwarn', 'mod_clear', 'mod_unmute', 'mod_unban'].includes(key) ? VARS.staff.field : 'Par';
    if (v === 'membre' && key === 'mod_clear') return 'Messages de';
    return VARS[v].field || VARS[v].label;
  };
  return {
    title: '{action}', color: COLORS[color], description: '', footer: '', header: true, thumbnail: false,
    fields: list.map((v) => ({ name: name(v), value: v === 'membre' ? '{membre} (`{membre.id}`)' : `{${v}}`, inline: Boolean(VARS[v].inline) })),
  };
}

// Embed reçu du dashboard ou lu en base -> propre, ou null s'il est vide
function normalizeEmbed(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
  const out = {
    title: text(raw.title, LIMITS.title),
    color: /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color.toLowerCase() : COLORS.info,
    description: text(raw.description, LIMITS.description),
    footer: text(raw.footer, LIMITS.footer),
    header: raw.header === true,
    thumbnail: raw.thumbnail === true,
    fields: (Array.isArray(raw.fields) ? raw.fields : [])
      .map((f) => ({ name: text(f?.name, LIMITS.name), value: text(f?.value, LIMITS.value), inline: f?.inline === true }))
      .filter((f) => f.name && f.value)
      .slice(0, LIMITS.fields),
  };
  return out.title || out.description || out.fields.length ? out : null;
}

const VAR_RE = /\{([a-z]+(?:\.[a-z]+)?)\}/g;
// Remplace les variables en une seule passe (une raison qui contient « {membre} » reste telle quelle).
// Une ligne dont toutes les variables sont vides disparaît : pas de « Durée : » sans durée.
function fill(template, vars) {
  return template.split('\n').map((line) => {
    const used = [...line.matchAll(VAR_RE)].map((m) => m[1]).filter((v) => Object.hasOwn(VARS, v));
    if (used.length && used.every((v) => !vars[v])) return null;
    return line.replace(VAR_RE, (raw, v) => (Object.hasOwn(VARS, v) ? String(vars[v] ?? '') : raw)).replace(/ ?\(``\)/g, '');
  }).filter((l) => l !== null).join('\n').trim();
}

module.exports = { VARS, EVENTS, LIMITS, varsOf, sampleOf, defaultEmbed, normalizeEmbed, fill };
