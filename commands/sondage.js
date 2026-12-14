// /sondage     : créer un sondage à 2 réponses (Oui / Non par défaut) ou jusqu'à 20,
//                en choix unique ou multiple, avec les pourcentages en direct.
// /sondage-fin : choisir un sondage ouvert du salon et le terminer.
// Les deux commandes s'activent / se désactivent dans la page Sondages du dashboard.
const { SlashCommandBuilder, InteractionContextType, MessageFlags } = require('discord.js');
const polls = require('../modules/polls');

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

const DURATIONS = polls.DURATIONS;

// La commande est-elle utilisable sur ce serveur (module actif + commande activée) ?
function available(guildId, name) {
  const cfg = polls.loadConfig(guildId);
  return cfg.enabled && cfg.commands[name] !== false;
}

function refuse(interaction, name) {
  const cfg = polls.loadConfig(interaction.guildId);
  return interaction.reply(ephemeral(cfg.enabled
    ? `⛔ La commande \`/${name}\` est désactivée sur ce serveur.`
    : '⛔ Les sondages sont désactivés sur ce serveur.'));
}

const sondage = {
  data: new SlashCommandBuilder()
    .setName('sondage')
    .setDescription('Créer un sondage dans le salon actuel')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) => o.setName('question').setDescription('La question posée')
      .setRequired(true).setMaxLength(polls.MAX_QUESTION_LENGTH))
    .addStringOption((o) => o.setName('mode').setDescription('Combien de réponses chaque membre peut choisir')
      .setRequired(true)
      .addChoices(
        { name: '🔘 Choix unique (une seule réponse)', value: 'unique' },
        { name: '☑️ Choix multiple (plusieurs réponses)', value: 'multiple' },
      ))
    .addStringOption((o) => o.setName('reponses')
      .setDescription(`Réponses séparées par « ; » (2 à ${polls.MAX_OPTIONS}). Vide = Oui ; Non`)
      .setMaxLength(1800))
    .addIntegerOption((o) => o.setName('duree').setDescription('Fermeture automatique après…')
      .addChoices(...DURATIONS))
    .addIntegerOption((o) => o.setName('participants').setDescription('Fermeture automatique quand ce nombre de membres a voté')
      .setMinValue(1).setMaxValue(polls.MAX_VOTERS_LIMIT)),

  isAvailable: (interaction) => available(interaction.guildId, 'sondage'),

  async execute(interaction) {
    if (!available(interaction.guildId, 'sondage')) return refuse(interaction, 'sondage');

    const question = interaction.options.getString('question', true).trim();
    const multiple = interaction.options.getString('mode', true) === 'multiple';
    const options = polls.parseOptions(interaction.options.getString('reponses'));
    const durationMinutes = interaction.options.getInteger('duree');
    const maxVoters = interaction.options.getInteger('participants');

    const error = polls.validateOptions(options);
    if (error) return interaction.reply(ephemeral(`⚠️ ${error}`));

    const poll = polls.createPoll({
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      authorId: interaction.user.id,
      botId: interaction.client.user.id,
      question,
      options,
      multiple,
      durationMinutes,
      maxVoters,
    });

    try {
      const payload = await polls.render(poll, interaction.guild, { withContent: true });
      const response = await interaction.reply({ ...payload, withResponse: true });
      polls.setMessageId(poll.id, response.resource.message.id);
    } catch (err) {
      polls.deletePoll(poll.id);
      throw err;
    }
  },
};

const sondageFin = {
  data: new SlashCommandBuilder()
    .setName('sondage-fin')
    .setDescription('Choisir un sondage du salon actuel et le terminer')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((o) => o.setName('sondage').setDescription('Le sondage à terminer')
      .setRequired(true).setAutocomplete(true)),

  isAvailable: (interaction) => available(interaction.guildId, 'sondage-fin'),

  async autocomplete(interaction) {
    const typed = interaction.options.getFocused().toLowerCase();
    const choices = polls.openPollsInChannel(interaction.guildId, interaction.channelId)
      .filter((p) => !typed || p.question.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((p) => ({ name: `#${p.id} · ${p.question}`.slice(0, 100), value: String(p.id) }));
    await interaction.respond(choices).catch(() => {});
  },

  async execute(interaction) {
    if (!available(interaction.guildId, 'sondage-fin')) return refuse(interaction, 'sondage-fin');
    const id = Number.parseInt(interaction.options.getString('sondage', true), 10);
    if (!Number.isInteger(id)) return interaction.reply(ephemeral('⚠️ Choisis un sondage dans la liste proposée.'));

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const res = await polls.endFromCommand(id, interaction);
    if (res.error) return interaction.editReply(`⚠️ ${res.error}`);
    return interaction.editReply(`🏁 Le sondage « ${res.poll.question} » est terminé.`);
  },
};

module.exports = [sondage, sondageFin];
