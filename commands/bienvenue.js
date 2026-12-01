const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  InteractionContextType,
  MessageFlags,
} = require('discord.js');
const { getModuleConfig, setModuleConfig } = require('../database');
const { MODULE, DEFAULTS, sendWelcome } = require('../modules/welcome');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('bienvenue')
    .setDescription('Configurer le message de bienvenue')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) =>
      s
        .setName('salon')
        .setDescription('Choisir le salon de bienvenue')
        .addChannelOption((o) =>
          o
            .setName('salon')
            .setDescription('Le salon où envoyer le message')
            .addChannelTypes(ChannelType.GuildText)
            .setRequired(true)
        )
    )
    .addSubcommand((s) =>
      s
        .setName('message')
        .setDescription('Modifier le texte (variables : {user} {username} {server} {count})')
        .addStringOption((o) =>
          o
            .setName('texte')
            .setDescription('Le message de bienvenue')
            .setMaxLength(500)
            .setRequired(true)
        )
    )
    .addSubcommand((s) => s.setName('activer').setDescription('Activer le message de bienvenue'))
    .addSubcommand((s) =>
      s.setName('desactiver').setDescription('Désactiver le message de bienvenue')
    )
    .addSubcommand((s) =>
      s.setName('test').setDescription("Envoyer un message de test avec ton profil")
    ),

  async execute(interaction) {
    // Vérification côté serveur, on ne se fie pas qu'à Discord
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({
        content: "⛔ Tu n'as pas la permission d'utiliser cette commande.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const guildId = interaction.guildId;
    const sub = interaction.options.getSubcommand();
    const cfg = getModuleConfig(guildId, MODULE, DEFAULTS);
    const reply = (content) =>
      interaction.reply({ content, flags: MessageFlags.Ephemeral });

    switch (sub) {
      case 'salon': {
        const channel = interaction.options.getChannel('salon', true);
        setModuleConfig(guildId, MODULE, { ...cfg, channelId: channel.id });
        return reply(`✅ Salon de bienvenue défini sur ${channel}.`);
      }
      case 'message': {
        const texte = interaction.options.getString('texte', true);
        setModuleConfig(guildId, MODULE, { ...cfg, message: texte });
        return reply('✅ Message mis à jour. Utilise `/bienvenue test` pour le voir.');
      }
      case 'activer': {
        if (!cfg.channelId) {
          return reply("⚠️ Choisis d'abord un salon avec `/bienvenue salon`.");
        }
        setModuleConfig(guildId, MODULE, { ...cfg, enabled: true });
        return reply('✅ Message de bienvenue **activé**.');
      }
      case 'desactiver': {
        setModuleConfig(guildId, MODULE, { ...cfg, enabled: false });
        return reply('✅ Message de bienvenue **désactivé**.');
      }
      case 'test': {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const result = await sendWelcome(interaction.member, { ignoreEnabled: true });
        return interaction.editReply(
          result.ok ? '✅ Message de test envoyé !' : `⚠️ ${result.reason}`
        );
      }
    }
  },
};