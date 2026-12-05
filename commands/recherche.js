const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const search = require('../modules/animeSearch');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('recherche')
    .setDescription('Chercher un anime ou un manga sur le Bureau des Otakus')
    .addStringOption((o) => o.setName('titre').setDescription('Titre de l’anime ou du manga')
      .setRequired(true).setMaxLength(100).setAutocomplete(true))
    .addStringOption((o) => o.setName('type').setDescription('Limiter la recherche')
      .addChoices(
        { name: 'Anime', value: 'anime' },
        { name: 'Manga', value: 'manga' },
        { name: 'Tout', value: 'all' },
      ))
    .addBooleanOption((o) => o.setName('prive').setDescription('Afficher le résultat seulement pour toi')),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== 'titre') return interaction.respond([]);
    const type = interaction.options.getString('type') || 'all';
    let choices = [];
    try {
      choices = await search.autocompleteChoices(focused.value, type);
    } catch (err) {
      console.error('[recherche] autocomplétion :', err.message);
    }
    await interaction.respond(choices).catch(() => {});
  },

  async execute(interaction) {
    const titre = interaction.options.getString('titre', true);
    const type = interaction.options.getString('type') || 'all';
    const prive = interaction.options.getBoolean('prive') ?? false;

    await interaction.deferReply(prive ? { flags: MessageFlags.Ephemeral } : {});
    try {
      const payload = await search.searchPayload(titre, { type, userId: interaction.user.id });
      await interaction.editReply({ allowedMentions: { parse: [] }, ...payload });
    } catch (err) {
      console.error('[recherche]', err.message);
      await interaction.editReply({ content: `⚠️ Impossible de joindre le site pour le moment : ${err.message}` });
    }
  },
};
