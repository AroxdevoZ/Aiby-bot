const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType } = require('discord.js');
const admin = require('../modules/pets/admin');
const { RARITIES } = require('../modules/pets/config');

const rarities = Object.entries(RARITIES).map(([value, r]) => ({ name: r.label, value }));
const stages = [
  { name: 'Œuf', value: 0 }, { name: 'Forme de base', value: 1 },
  { name: 'Évolution 1', value: 2 }, { name: 'Évolution 2 (finale)', value: 3 },
];
const species = (o, req = true) => o.setName('espece').setDescription('L’espèce').setAutocomplete(true).setRequired(req);
const egg = (o, req = true) => o.setName('oeuf').setDescription('La catégorie d’œuf').setAutocomplete(true).setRequired(req);
const img = (o, name, desc) => o.setName(name).setDescription(desc);
const channel = (o) => o.setName('salon').setDescription('Salon où publier (sinon : salon des événements ou celui-ci)')
  .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
const int = (o, name, desc, min = 0, max = 100_000_000) => o.setName(name).setDescription(desc).setMinValue(min).setMaxValue(max);

// Options communes aux œufs (création et modification)
function eggOptions(s, creating) {
  return s
    .addStringOption((o) => o.setName('nom').setDescription('Nom de l’œuf').setMaxLength(40).setRequired(creating))
    .addIntegerOption((o) => int(o, 'prix', 'Prix en monnaie du serveur').setRequired(creating))
    .addIntegerOption((o) => int(o, 'messages', 'Messages nécessaires pour éclore', 1, 100_000).setRequired(creating))
    .addStringOption((o) => o.setName('emoji').setDescription('Emoji (🥚 par défaut)'))
    .addStringOption((o) => o.setName('description').setDescription('Description').setMaxLength(300))
    .addStringOption((o) => o.setName('couleur').setDescription('Couleur des fiches (#8b4fd0)').setMaxLength(7))
    .addAttachmentOption((o) => img(o, 'image', 'Image de l’œuf'))
    .addStringOption((o) => o.setName('identifiant').setDescription('Identifiant (ex. commun)').setMaxLength(32));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('admin')
    .setDescription('Administration du système de Pets')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    // ----- Espèces -----
    .addSubcommandGroup((g) => g.setName('pet').setDescription('Gérer les espèces et les Pets des membres')
      .addSubcommand((s) => s.setName('creer').setDescription('Créer une espèce (stats proposées selon la rareté)')
        .addStringOption((o) => o.setName('nom').setDescription('Nom de la forme de base').setMaxLength(40).setRequired(true))
        .addStringOption((o) => o.setName('rarete').setDescription('Rareté').addChoices(...rarities))
        .addStringOption((o) => o.setName('type').setDescription('Type élémentaire (feu, eau, plante…)').setMaxLength(24))
        .addStringOption((o) => o.setName('description').setDescription('Description').setMaxLength(500))
        .addStringOption((o) => o.setName('nom_evo1').setDescription('Nom de l’évolution 1 (vide = pas d’évolution)').setMaxLength(40))
        .addStringOption((o) => o.setName('nom_evo2').setDescription('Nom de l’évolution 2').setMaxLength(40))
        .addAttachmentOption((o) => img(o, 'image_oeuf', 'Image de l’œuf'))
        .addAttachmentOption((o) => img(o, 'image_base', 'Image de la forme de base'))
        .addAttachmentOption((o) => img(o, 'image_evo1', 'Image de l’évolution 1'))
        .addAttachmentOption((o) => img(o, 'image_evo2', 'Image de l’évolution 2'))
        .addStringOption((o) => egg(o, false).setDescription('Œuf dans lequel elle peut apparaître'))
        .addNumberOption((o) => o.setName('poids').setDescription('Poids dans cet œuf (probabilité relative, 1 par défaut)').setMinValue(0.01).setMaxValue(1_000_000))
        .addStringOption((o) => o.setName('identifiant').setDescription('Identifiant unique (ex. flamouche)').setMaxLength(32)))
      .addSubcommand((s) => s.setName('modifier').setDescription('Modifier une espèce, une de ses formes ou sa place dans un œuf')
        .addStringOption((o) => species(o))
        .addIntegerOption((o) => o.setName('forme').setDescription('Forme à modifier').addChoices(...stages))
        .addStringOption((o) => o.setName('nom_forme').setDescription('Nom de cette forme (vide = retire l’évolution)').setMaxLength(40))
        .addIntegerOption((o) => int(o, 'atk', 'ATK de cette forme', 1, 100_000))
        .addIntegerOption((o) => int(o, 'def', 'DEF de cette forme', 0, 100_000))
        .addIntegerOption((o) => int(o, 'pv', 'PV de cette forme', 1, 1_000_000))
        .addIntegerOption((o) => int(o, 'niveau_evolution', 'Niveau requis pour atteindre cette forme', 2, 1000))
        .addAttachmentOption((o) => img(o, 'image', 'Image de cette forme'))
        .addStringOption((o) => o.setName('nom').setDescription('Nom de l’espèce').setMaxLength(40))
        .addStringOption((o) => o.setName('rarete').setDescription('Rareté').addChoices(...rarities))
        .addStringOption((o) => o.setName('type').setDescription('Type élémentaire').setMaxLength(24))
        .addStringOption((o) => o.setName('description').setDescription('Description').setMaxLength(500))
        .addBooleanOption((o) => o.setName('active').setDescription('Peut sortir des œufs'))
        .addStringOption((o) => egg(o, false).setDescription('Ajouter / régler sa place dans cet œuf'))
        .addNumberOption((o) => o.setName('poids').setDescription('Poids dans cet œuf (0 = retirer)').setMinValue(0).setMaxValue(1_000_000)))
      .addSubcommand((s) => s.setName('supprimer').setDescription('Supprimer une espèce (et les Pets des membres de cette espèce)')
        .addStringOption((o) => species(o))
        .addBooleanOption((o) => o.setName('confirmer').setDescription('Confirmer la suppression définitive')))
      .addSubcommand((s) => s.setName('donner').setDescription('Donner un Pet à un membre')
        .addUserOption((o) => o.setName('membre').setDescription('Le membre').setRequired(true))
        .addStringOption((o) => species(o))
        .addIntegerOption((o) => int(o, 'niveau', 'Niveau de départ', 1, 1000))
        .addIntegerOption((o) => o.setName('forme').setDescription('Forme de départ').addChoices(...stages.slice(1))))
      .addSubcommand((s) => s.setName('retirer').setDescription('Retirer un Pet à un membre')
        .addUserOption((o) => o.setName('membre').setDescription('Le membre').setRequired(true))
        .addStringOption((o) => o.setName('pet').setDescription('Le Pet').setAutocomplete(true).setRequired(true))))
    // ----- Œufs -----
    .addSubcommandGroup((g) => g.setName('oeuf').setDescription('Gérer les catégories d’œufs')
      .addSubcommand((s) => eggOptions(s.setName('creer').setDescription('Créer une catégorie d’œuf'), true))
      .addSubcommand((s) => eggOptions(s.setName('modifier').setDescription('Modifier une catégorie d’œuf').addStringOption((o) => egg(o)), false)
        .addBooleanOption((o) => o.setName('en_vente').setDescription('Visible dans la boutique')))
      .addSubcommand((s) => s.setName('donner').setDescription('Offrir un œuf à un membre')
        .addUserOption((o) => o.setName('membre').setDescription('Le membre').setRequired(true))
        .addStringOption((o) => egg(o))))
    // ----- Réglages -----
    .addSubcommandGroup((g) => g.setName('pets').setDescription('Réglages généraux')
      .addSubcommand((s) => s.setName('config').setDescription('Voir et modifier les réglages principaux')
        .addBooleanOption((o) => o.setName('activer').setDescription('Activer le système de Pets'))
        .addChannelOption((o) => o.setName('salon_annonces').setDescription('Salon des éclosions et évolutions').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addChannelOption((o) => o.setName('salon_evenements').setDescription('Salon par défaut des Dresseurs et Boss').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addChannelOption((o) => o.setName('salon_duels').setDescription('Seul salon où les duels sont autorisés').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
        .addBooleanOption((o) => o.setName('duels_partout').setDescription('Autoriser à nouveau les duels dans tous les salons'))
        .addIntegerOption((o) => int(o, 'delai', 'Secondes minimum entre deux messages comptés', 0, 3600))
        .addIntegerOption((o) => int(o, 'longueur_min', 'Caractères minimum pour qu’un message compte', 0, 200))
        .addIntegerOption((o) => int(o, 'oeufs_actifs', 'Œufs en incubation en même temps', 1, 5))))
    // ----- Dresseurs -----
    .addSubcommandGroup((g) => g.setName('dresseur').setDescription('Événements Dresseurs')
      .addSubcommand((s) => s.setName('creer').setDescription('Créer un Dresseur (équipe complète dans le dashboard)')
        .addStringOption((o) => o.setName('nom').setDescription('Nom du Dresseur').setMaxLength(40).setRequired(true))
        .addStringOption((o) => o.setName('equipe').setDescription('Équipe : espece:niveau, espece:niveau (ex. flamouche:15, herbinou:12)').setRequired(true).setMaxLength(300))
        .addIntegerOption((o) => int(o, 'difficulte', 'Difficulté (1 à 5 étoiles)', 1, 5))
        .addStringOption((o) => o.setName('combat').setDescription('Type de combat (automatique par défaut)').addChoices(
          { name: 'Automatique', value: 'auto' }, { name: 'Tour par tour', value: 'turn' },
        ))
        .addIntegerOption((o) => int(o, 'tentatives', 'Tentatives par membre', 1, 100))
        .addIntegerOption((o) => int(o, 'duree', 'Durée de disponibilité (minutes)', 5, 43200))
        .addIntegerOption((o) => int(o, 'coins_victoire', 'Coins en cas de victoire'))
        .addIntegerOption((o) => int(o, 'exp_victoire', 'EXP en cas de victoire', 0, 1_000_000))
        .addIntegerOption((o) => int(o, 'coins_defaite', 'Coins en cas de défaite'))
        .addIntegerOption((o) => int(o, 'exp_defaite', 'EXP en cas de défaite', 0, 1_000_000))
        .addAttachmentOption((o) => img(o, 'image', 'Image du Dresseur'))
        .addStringOption((o) => o.setName('description').setDescription('Description / réplique').setMaxLength(500)))
      .addSubcommand((s) => s.setName('lancer').setDescription('Faire apparaître un Dresseur')
        .addStringOption((o) => o.setName('dresseur').setDescription('Le Dresseur').setAutocomplete(true).setRequired(true))
        .addChannelOption((o) => channel(o))
        .addIntegerOption((o) => int(o, 'duree', 'Durée en minutes (sinon : celle du Dresseur)', 5, 43200)))
      .addSubcommand((s) => s.setName('terminer').setDescription('Terminer un Dresseur en cours')
        .addStringOption((o) => o.setName('dresseur').setDescription('Le Dresseur').setAutocomplete(true).setRequired(true))))
    // ----- Boss -----
    .addSubcommandGroup((g) => g.setName('boss').setDescription('Boss communautaires')
      .addSubcommand((s) => s.setName('creer').setDescription('Créer un Boss')
        .addStringOption((o) => o.setName('nom').setDescription('Nom du Boss').setMaxLength(40).setRequired(true))
        .addIntegerOption((o) => int(o, 'pv', 'PV totaux (barre commune)', 1, 2_000_000_000).setRequired(true))
        .addIntegerOption((o) => int(o, 'atk', 'ATK', 1, 10_000_000).setRequired(true))
        .addIntegerOption((o) => int(o, 'def', 'DEF', 0, 10_000_000).setRequired(true))
        .addIntegerOption((o) => int(o, 'difficulte', 'Difficulté (1 à 5)', 1, 5))
        .addIntegerOption((o) => int(o, 'duree', 'Durée d’apparition (minutes)', 5, 43200))
        .addIntegerOption((o) => int(o, 'tentatives', 'Tentatives par membre', 1, 100))
        .addIntegerOption((o) => int(o, 'tours', 'Tours par tentative', 1, 100))
        .addIntegerOption((o) => int(o, 'coins_participation', 'Coins pour chaque participant si vaincu'))
        .addIntegerOption((o) => int(o, 'exp_participation', 'EXP pour chaque participant si vaincu', 0, 1_000_000))
        .addStringOption((o) => o.setName('recompenses_top').setDescription('Bonus des meilleurs : coins/exp par place (ex. 500/200, 300/100, 100/50)').setMaxLength(200))
        .addIntegerOption((o) => int(o, 'exp_attaque', 'EXP gagnée à chaque attaque', 0, 1_000_000))
        .addStringOption((o) => o.setName('type').setDescription('Type élémentaire').setMaxLength(24))
        .addAttachmentOption((o) => img(o, 'image', 'Image du Boss'))
        .addStringOption((o) => o.setName('description').setDescription('Description').setMaxLength(500)))
      .addSubcommand((s) => s.setName('invoquer').setDescription('Invoquer un Boss sur le serveur')
        .addStringOption((o) => o.setName('boss').setDescription('Le Boss').setAutocomplete(true).setRequired(true))
        .addChannelOption((o) => channel(o))
        .addIntegerOption((o) => int(o, 'duree', 'Durée en minutes (sinon : celle du Boss)', 5, 43200)))
      .addSubcommand((s) => s.setName('terminer').setDescription('Terminer le Boss en cours')
        .addStringOption((o) => o.setName('issue').setDescription('Résultat (échec par défaut)').addChoices(
          { name: 'Échec (pas de récompense)', value: 'failed' },
          { name: 'Victoire (récompenses distribuées)', value: 'won' },
          { name: 'Annulé', value: 'cancelled' },
        )))
      .addSubcommand((s) => s.setName('supprimer').setDescription('Supprimer un modèle de Boss')
        .addStringOption((o) => o.setName('boss').setDescription('Le Boss').setAutocomplete(true).setRequired(true)))),

  execute: (interaction) => admin.run(interaction),
  autocomplete: (interaction) => admin.autocomplete(interaction),
};
