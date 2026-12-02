const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  InteractionContextType,
  MessageFlags,
} = require('discord.js');
const levels = require('../modules/levels');

const memberOpt = (o) => o.setName('membre').setDescription('Le membre concerné').setRequired(true);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('xp')
    .setDescription("Gérer l'XP des membres")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) =>
      s
        .setName('donner')
        .setDescription("Donner de l'XP à un membre")
        .addUserOption(memberOpt)
        .addIntegerOption((o) => o.setName('montant').setDescription("Quantité d'XP").setMinValue(1).setMaxValue(1_000_000).setRequired(true))
    )
    .addSubcommand((s) =>
      s
        .setName('retirer')
        .setDescription("Retirer de l'XP à un membre")
        .addUserOption(memberOpt)
        .addIntegerOption((o) => o.setName('montant').setDescription("Quantité d'XP").setMinValue(1).setMaxValue(1_000_000).setRequired(true))
    )
    .addSubcommand((s) =>
      s
        .setName('niveau')
        .setDescription("Placer un membre directement à un niveau")
        .addUserOption(memberOpt)
        .addIntegerOption((o) => o.setName('niveau').setDescription('Le niveau').setMinValue(0).setMaxValue(levels.MAX_LEVEL).setRequired(true))
    )
    .addSubcommand((s) =>
      s.setName('reinitialiser').setDescription("Remettre l'XP d'un membre à zéro").addUserOption(memberOpt)
    ),

  async execute(interaction) {
    // Vérification côté serveur, on ne se fie pas qu'à Discord
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({
        content: "⛔ Tu n'as pas la permission d'utiliser cette commande.",
        flags: MessageFlags.Ephemeral,
      });
    }
    const reply = (content) => interaction.editReply({ content, allowedMentions: { parse: [] } });

    const user = interaction.options.getUser('membre', true);
    if (user.bot) {
      return interaction.reply({ content: '🤖 Les bots ne gagnent pas d’XP.', flags: MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    if (!member) return reply("⚠️ Ce membre n'est pas sur le serveur.");

    const opts = { channel: interaction.channel };
    let result;
    switch (interaction.options.getSubcommand()) {
      case 'donner':
        result = await levels.giveXp(member, interaction.options.getInteger('montant', true), opts);
        break;
      case 'retirer':
        result = await levels.giveXp(member, -interaction.options.getInteger('montant', true), opts);
        break;
      case 'niveau':
        result = await levels.setLevel(member, interaction.options.getInteger('niveau', true), opts);
        break;
      case 'reinitialiser':
        await levels.resetMember(member);
        return reply(`✅ L'XP de ${member} a été remise à zéro.`);
    }

    const s = levels.getStats(interaction.guildId, member.id);
    return reply(
      `✅ ${member} : ${result.before.toLocaleString('fr-FR')} → **${result.after.toLocaleString('fr-FR')} XP** ` +
        `(niveau ${result.oldLevel} → **${s.level}**).`
    );
  },
};
