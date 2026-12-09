const { SlashCommandBuilder, InteractionContextType } = require('discord.js');
const interactions = require('../modules/pets/interactions');

const petOpt = (o, required = true) => o.setName('pet').setDescription('Le Pet (tape son nom ou son numéro)').setAutocomplete(true).setRequired(required);
const memberOpt = (o, desc = 'Le membre à afficher (toi par défaut)') => o.setName('membre').setDescription(desc);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('pet')
    .setDescription('Collectionne, fais évoluer et fais combattre tes Pets')
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('boutique').setDescription('Acheter des œufs'))
    .addSubcommand((s) => s.setName('incubateur').setDescription('Voir la progression de ton œuf'))
    .addSubcommand((s) => s.setName('sac').setDescription('Voir tes potions de combat'))
    .addSubcommand((s) => s.setName('collection').setDescription('Afficher une collection de Pets')
      .addUserOption((o) => memberOpt(o))
      .addIntegerOption((o) => o.setName('page').setDescription('Numéro de page').setMinValue(1)))
    .addSubcommand((s) => s.setName('voir').setDescription('Afficher la fiche détaillée d’un Pet')
      .addStringOption((o) => petOpt(o, false))
      .addUserOption((o) => memberOpt(o, 'Propriétaire du Pet (toi par défaut)')))
    .addSubcommand((s) => s.setName('equipe').setDescription('Choisir ton Pet actif et ton équipe')
      .addStringOption((o) => petOpt(o, false))
      .addIntegerOption((o) => o.setName('place').setDescription('Place dans l’équipe (1 = Pet actif)').setMinValue(1).setMaxValue(6)))
    .addSubcommand((s) => s.setName('evoluer').setDescription('Faire évoluer un Pet qui a le niveau requis').addStringOption((o) => petOpt(o)))
    .addSubcommand((s) => s.setName('renommer').setDescription('Donner un surnom à un Pet')
      .addStringOption((o) => petOpt(o))
      .addStringOption((o) => o.setName('nom').setDescription('Nouveau surnom (vide = nom de l’espèce)').setMaxLength(32)))
    .addSubcommand((s) => s.setName('relacher').setDescription('Relâcher un Pet (il disparaît définitivement)').addStringOption((o) => petOpt(o)))
    .addSubcommand((s) => s.setName('stats').setDescription('Consulter les statistiques Pets d’un membre').addUserOption((o) => memberOpt(o)))
    .addSubcommand((s) => s.setName('classement').setDescription('Consulter les classements')
      .addStringOption((o) => o.setName('type').setDescription('Classement à afficher').addChoices(
        { name: 'Niveaux', value: 'level' }, { name: 'Collection', value: 'collection' },
        { name: 'Duels', value: 'pvp' }, { name: 'Boss', value: 'boss' },
      )))
    .addSubcommand((s) => s.setName('duel').setDescription('Défier un membre avec ton Pet actif')
      .addUserOption((o) => o.setName('membre').setDescription('Ton adversaire').setRequired(true)))
    .addSubcommand((s) => s.setName('dresseurs').setDescription('Voir les Dresseurs disponibles'))
    .addSubcommand((s) => s.setName('boss').setDescription('Voir le Boss en cours')),

  execute: (interaction) => interactions.runPetCommand(interaction),
  autocomplete: (interaction) => interactions.autocomplete(interaction),
};
