// /help : liste des commandes d'Aiby, ou fiche détaillée d'une commande.
// La liste est construite à partir des commandes chargées : une nouvelle commande
// apparaît toute seule (pense juste à lui donner une catégorie et une explication ci-dessous).
const {
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
  PermissionsBitField,
  ApplicationCommandOptionType: T,
  InteractionContextType,
} = require('discord.js');

const COLOR = 0x8b4fd0;

// Catégories affichées dans l'ordre. Les commandes « voice-… » vont dans « Salons vocaux ».
const CATEGORIES = [
  { id: 'general', label: '✨ Général', commands: ['help', 'ping', 'recherche', 'sondage', 'sondage-fin'] },
  { id: 'levels', label: '📈 Niveaux & XP', commands: ['rang', 'classement', 'xp'] },
  { id: 'economy', label: '💰 Économie', commands: ['solde', 'boutique', 'coins'] },
  { id: 'pets', label: '🐾 Pets', commands: ['pet', 'admin'] },
  { id: 'voice', label: '🔊 Salons vocaux temporaires', prefix: 'voice-' },
  {
    id: 'moderation',
    label: '🔨 Modération',
    commands: [
      'warn', 'unwarn', 'infractions', 'mute', 'tempmute', 'unmute', 'kick', 'ban', 'tempban', 'unban', 'clear', 'slowmode',
      'user-info', 'role-info', 'server-info', 'clear-all-infractions',
    ],
  },
  { id: 'staff', label: '⭐ Staff', commands: ['staff'] },
  { id: 'config', label: '⚙️ Configuration du serveur', commands: ['bienvenue', 'aurevoir', 'panneau', 'episodes'] },
];
const OTHER = { id: 'other', label: '📦 Autres' };

// Explications détaillées, affichées par /help commande:<nom>
const DETAILS = {
  help: 'Affiche la liste des commandes que tu peux utiliser. Choisis une commande dans l’option `commande` pour voir sa fiche détaillée.',
  ping: 'Vérifie que le bot est en ligne et affiche sa latence avec Discord.',
  recherche: 'Cherche un anime ou un manga sur le Bureau des Otakus et affiche sa fiche. Tu peux limiter la recherche aux animes ou aux mangas, et afficher le résultat pour toi seul avec `prive`.',
  sondage: 'Crée un sondage dans le salon. Choisis le `mode` : choix unique (une seule réponse par membre) ou choix multiple. Écris les `reponses` séparées par « ; » (2 à 20) ; sans réponses, le sondage est en Oui / Non. Les pourcentages (sur l’ensemble des votes) se mettent à jour à chaque vote. Re-clique sur une réponse pour retirer ton vote. Le sondage se ferme tout seul après la `duree` choisie et/ou quand le nombre de `participants` est atteint ; sinon l’auteur ou un modérateur le clôture avec le bouton 🏁 ou `/sondage-fin`.',
  'sondage-fin': 'Termine un sondage ouvert du salon actuel : choisis-le dans la liste. Réservé à l’auteur du sondage et aux modérateurs. Les résultats sont annoncés dans le salon.',
  rang: 'Affiche la carte de niveau d’un membre : niveau, XP actuelle, XP nécessaire pour le niveau suivant et place dans le classement. On gagne de l’XP en discutant et en vocal.',
  classement: 'Affiche le classement des membres qui ont le plus d’XP sur le serveur, page par page.',
  xp: 'Réservé au staff. Donne, retire ou fixe l’XP et le niveau d’un membre, ou remet son XP à zéro.',
  solde: 'Affiche le porte-monnaie d’un membre : solde actuel, rang, total gagné et total dépensé.',
  boutique: 'Ouvre la boutique du serveur dans un message que toi seul vois. Tu peux y dépenser tes coins (rôles, objets, œufs de Pets…).',
  coins: 'Réservé au staff. Donne, retire ou fixe le solde de coins d’un membre.',
  pet: 'Le mini-jeu des Pets : achète des œufs, fais-les éclore en discutant, fais évoluer tes Pets, compose ton équipe et affronte les autres membres, les Dresseurs et les Boss.',
  admin: 'Réservé au staff. Gère le système de Pets : espèces, catégories d’œufs, réglages, Dresseurs et Boss. La plupart de ces réglages existent aussi dans le dashboard.',
  bienvenue: 'Réservé au staff. Règle le message envoyé quand un membre rejoint le serveur : salon, texte (variables `{user}` `{username}` `{server}` `{count}`), activation et test.',
  aurevoir: 'Réservé au staff. Règle le message envoyé quand un membre quitte le serveur : salon, texte (mêmes variables que /bienvenue), activation et test.',
  panneau: 'Réservé au staff. Crée des panneaux de rôles : les membres choisissent eux-mêmes leurs rôles avec un menu. Crée le panneau, ajoute les rôles, puis publie-le dans un salon.',
  staff: 'Note un membre du staff de 1 à 5 étoiles avec `/staff noter` (dans les salons autorisés), ou affiche sa note moyenne avec `/staff note`. Tu peux ajouter un commentaire à ta note ; seul le staff du serveur voit qui a mis quelle note.',
  warn: 'Réservé au staff. Ajoute une infraction à un membre et le prévient en message privé. Quand le seuil réglé dans le dashboard est atteint, la sanction automatique s’applique (muet, expulsion, ban…).',
  unwarn: 'Réservé au staff. Retire un avertissement à un membre. S’il en a plusieurs, choisis dans la liste celui à retirer. Une sanction déjà appliquée (muet, ban…) reste en place.',
  infractions: 'Réservé au staff. Affiche les infractions d’un membre : sur 24 heures, sur 7 jours, au total, et les 10 dernières avec leur raison.',
  mute: 'Réservé au staff. Rend un membre muet (écrit et vocal) jusqu’au `/unmute`.',
  tempmute: 'Réservé au staff. Rend un membre muet pendant une `duree` : `10m`, `2h`, `1h30`, `3j`, `1sem`…',
  unmute: 'Réservé au staff. Rend la parole à un membre muet.',
  kick: 'Réservé au staff. Expulse un membre du serveur ; il peut revenir avec une invitation.',
  ban: 'Réservé au staff. Bannit un membre, même s’il n’est plus sur le serveur (colle son identifiant). `supprimer_messages` efface aussi ses messages récents.',
  tempban: 'Réservé au staff. Bannit un membre pendant une `duree` (`12h`, `7j`, `1sem`…). Il est débanni tout seul à la fin.',
  unban: 'Réservé au staff. Débannit un membre : colle son identifiant dans `membre`.',
  clear: 'Réservé au staff. Supprime les derniers messages du salon (100 au maximum), ou seulement ceux d’un `membre`. Les messages épinglés sont gardés ; ceux de plus de 14 jours ne peuvent pas être supprimés (limite de Discord).',
  slowmode: 'Réservé au staff. Impose un délai entre deux messages dans un salon (`10s`, `5m`…, 6 h au maximum). `0` le désactive.',
  'clear-all-infractions': 'Réservé aux gestionnaires du serveur. Supprime définitivement les infractions de TOUS les membres. Il faut mettre `confirmer` sur Vrai.',
  episodes: 'Réservé au staff. Annonce les épisodes VF du jour d’après le planning du Bureau des Otakus : récap quotidien, alerte à chaque sortie, rôle à mentionner.',
};
const VOICE_DETAIL =
  'Ces commandes agissent sur le salon vocal temporaire dans lequel tu te trouves. Rejoins le salon « hub » pour en créer un : tu en deviens propriétaire et il disparaît dès qu’il est vide. Sauf `/voice-owner` et `/voice-claim`, seuls le propriétaire et les modérateurs peuvent les utiliser.';

// ---------- Utilitaires ----------

const categoryOf = (name) =>
  CATEGORIES.find((c) => (c.prefix ? name.startsWith(c.prefix) : c.commands.includes(name))) ?? OTHER;

const jsonOf = (command) => (typeof command.data.toJSON === 'function' ? command.data.toJSON() : command.data);

// Le membre peut-il voir / utiliser cette commande ici ?
function canUse(interaction, command) {
  const json = jsonOf(command);
  const inGuild = Boolean(interaction.guildId);
  if (!inGuild && json.contexts && !json.contexts.includes(InteractionContextType.BotDM)) return false;
  if (json.default_member_permissions != null) {
    const perms = interaction.memberPermissions;
    if (!perms || !perms.has(new PermissionsBitField(BigInt(json.default_member_permissions)))) return false;
  }
  // Une commande peut se déclarer indisponible (ex. /voice-… désactivée dans le dashboard)
  if (inGuild && typeof command.isAvailable === 'function') {
    try {
      if (!command.isAvailable(interaction)) return false;
    } catch {
      /* en cas de doute, on l'affiche */
    }
  }
  return true;
}

function visibleCommands(interaction) {
  const order = (name) => {
    const cat = categoryOf(name);
    const ci = cat === OTHER ? CATEGORIES.length : CATEGORIES.indexOf(cat);
    const pos = cat.commands ? cat.commands.indexOf(name) : 0;
    return [ci, pos, name];
  };
  return [...interaction.client.commands.values()]
    .filter((c) => canUse(interaction, c))
    .sort((a, b) => {
      const [x, y] = [order(a.data.name), order(b.data.name)];
      return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]);
    });
}

// Identifiants des commandes, pour des mentions cliquables </nom:id> (mis en cache 10 min)
async function commandIds(client) {
  const cache = client.helpIdCache;
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.ids;
  const ids = new Map();
  try {
    const list = await client.application.commands.fetch();
    for (const cmd of list.values()) ids.set(cmd.name, cmd.id);
  } catch {
    /* pas grave : on affichera /nom en texte simple */
  }
  client.helpIdCache = { at: Date.now(), ids };
  return ids;
}

const mention = (ids, path) => {
  const id = ids.get(path.split(' ')[0]);
  return id ? `</${path}:${id}>` : `\`/${path}\``;
};

// Arguments d'une (sous-)commande : <obligatoire> [facultatif]
function usage(options = [], max = 4) {
  const args = options.filter((o) => o.type !== T.Subcommand && o.type !== T.SubcommandGroup);
  const shown = [...args.filter((o) => o.required), ...args.filter((o) => !o.required)];
  const parts = shown.slice(0, max).map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`));
  if (shown.length > max) parts.push(`+${shown.length - max} option${shown.length - max > 1 ? 's' : ''}`);
  return parts.length ? ` \`${parts.join(' ')}\`` : '';
}

// Range des lignes dans des champs d'embed (1024 caractères max par champ)
function toFields(title, lines) {
  const fields = [];
  let buf = '';
  for (const line of lines) {
    const l = line.length > 1024 ? `${line.slice(0, 1021)}…` : line;
    if (buf && buf.length + 1 + l.length > 1024) {
      fields.push({ name: fields.length ? `${title} (suite)` : title, value: buf });
      buf = '';
    }
    buf = buf ? `${buf}\n${l}` : l;
  }
  if (buf) fields.push({ name: fields.length ? `${title} (suite)` : title, value: buf });
  return fields;
}

const STAFF_TAG = ' 🛡️';
const isStaffOnly = (command) => jsonOf(command).default_member_permissions != null;

// ---------- Vues ----------

async function overview(interaction) {
  const ids = await commandIds(interaction.client);
  const groups = new Map();
  for (const command of visibleCommands(interaction)) {
    const cat = categoryOf(command.data.name);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(command);
  }

  const fields = [];
  for (const [cat, commands] of groups) {
    const lines = commands.map((c) => {
      const json = jsonOf(c);
      return `${mention(ids, json.name)} — ${json.description}${isStaffOnly(c) ? STAFF_TAG : ''}`;
    });
    fields.push(...toFields(cat.label, lines));
  }

  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setAuthor({ name: `Aide de ${interaction.client.user.username}`, iconURL: interaction.client.user.displayAvatarURL() })
    .setDescription(
      'Voici les commandes que tu peux utiliser ici.\n' +
        'Pour le détail d’une commande : `/help commande:<nom>`.' +
        (fields.some((f) => f.value.includes(STAFF_TAG)) ? '\n🛡️ = réservé au staff.' : '')
    )
    .addFields(fields.slice(0, 25));

  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function detail(interaction, command) {
  const ids = await commandIds(interaction.client);
  const json = jsonOf(command);
  const name = json.name;
  const options = json.options ?? [];
  const hasSubs = options.some((o) => o.type === T.Subcommand || o.type === T.SubcommandGroup);

  const explanation = name.startsWith('voice-') ? `${json.description}.\n\n${VOICE_DETAIL}` : DETAILS[name] ?? json.description;
  const embed = new EmbedBuilder()
    .setColor(COLOR)
    .setTitle(`/${name}${isStaffOnly(command) ? STAFF_TAG : ''}`)
    .setDescription(explanation)
    .setFooter({ text: '<obligatoire>  [facultatif]  ·  ' + categoryOf(name).label });

  const fields = [];
  if (hasSubs) {
    // Sous-commandes sans groupe
    const direct = options.filter((o) => o.type === T.Subcommand);
    if (direct.length) {
      const lines = direct.map((s) => `${mention(ids, `${name} ${s.name}`)}${usage(s.options)} — ${s.description}`);
      fields.push(...toFields('Utilisation', lines));
    }
    // Groupes de sous-commandes (ex. /admin pet …)
    for (const g of options.filter((o) => o.type === T.SubcommandGroup)) {
      const lines = (g.options ?? []).map(
        (s) => `${mention(ids, `${name} ${g.name} ${s.name}`)}${usage(s.options, 2)} — ${s.description}`
      );
      fields.push(...toFields(`${g.name} — ${g.description}`, lines));
    }
  } else {
    fields.push({ name: 'Utilisation', value: `${mention(ids, name)}${usage(options, 10)}` });
    if (options.length) {
      const lines = options.map((o) => `\`${o.name}\`${o.required ? '' : ' *(facultatif)*'} — ${o.description}`);
      fields.push(...toFields('Options', lines));
    }
  }

  // Un embed est limité à 6000 caractères : on coupe proprement si besoin
  let total = embed.data.title.length + embed.data.description.length + embed.data.footer.text.length;
  for (const f of fields.slice(0, 25)) {
    total += f.name.length + f.value.length;
    if (total > 5800) {
      embed.addFields({ name: '…', value: 'Liste raccourcie : utilise l’autocomplétion de Discord pour voir le reste.' });
      break;
    }
    embed.addFields(f);
  }

  return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

// ---------- Commande ----------

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Affiche la liste des commandes et leur explication')
    .addStringOption((o) =>
      o.setName('commande').setDescription('Voir le détail d’une commande').setAutocomplete(true).setMaxLength(32)
    ),

  async execute(interaction) {
    const query = interaction.options.getString('commande')?.trim().replace(/^\//, '').toLowerCase();
    if (!query) return overview(interaction);

    const command = interaction.client.commands.get(query);
    if (!command || !canUse(interaction, command)) {
      return interaction.reply({
        content: `❓ Je ne connais pas de commande \`/${query}\` que tu puisses utiliser ici. Tape \`/help\` pour voir la liste.`,
        flags: MessageFlags.Ephemeral,
      });
    }
    return detail(interaction, command);
  },

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().trim().replace(/^\//, '').toLowerCase();
    const choices = visibleCommands(interaction)
      .map((c) => jsonOf(c))
      .filter((j) => !focused || j.name.includes(focused) || j.description.toLowerCase().includes(focused))
      .slice(0, 25)
      .map((j) => ({ name: `/${j.name} — ${j.description}`.slice(0, 100), value: j.name }));
    await interaction.respond(choices);
  },
};
