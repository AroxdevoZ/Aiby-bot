const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  InteractionContextType,
  MessageFlags,
} = require('discord.js');
const rr = require('../modules/reactionRoles');

const NAME_RE = /^[\p{L}\p{N} _-]{1,32}$/u;
const EMOJI_RE =
  /^(<a?:\w{2,32}:\d{17,20}>|[\p{Extended_Pictographic}\p{Regional_Indicator}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]+)$/u;

const panelOption = (o) =>
  o.setName('panneau').setDescription('Nom du panneau').setAutocomplete(true).setRequired(true);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('panneau')
    .setDescription('Gérer les panneaux de rôles')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) =>
      s
        .setName('creer')
        .setDescription('Créer un nouveau panneau')
        .addStringOption((o) =>
          o.setName('nom').setDescription('Nom interne (ex: genres)').setMaxLength(32).setRequired(true)
        )
        .addStringOption((o) =>
          o.setName('titre').setDescription('Titre affiché').setMaxLength(100).setRequired(true)
        )
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('Plusieurs rôles, un seul à la fois, ou retrait du rôle')
            .setRequired(true)
            .addChoices(
              { name: 'Plusieurs rôles possibles', value: 'multiple' },
              { name: 'Un seul rôle à la fois', value: 'unique' },
              { name: 'Retirer le rôle (réagir = retrait)', value: 'remove' }
            )
        )
        .addStringOption((o) =>
          o.setName('description').setDescription('Texte sous le titre').setMaxLength(1000)
        )
    )
    .addSubcommand((s) =>
      s
        .setName('ajouter')
        .setDescription('Ajouter un rôle à un panneau')
        .addStringOption(panelOption)
        .addRoleOption((o) => o.setName('role').setDescription('Le rôle à proposer').setRequired(true))
        .addStringOption((o) =>
          o.setName('libelle').setDescription('Texte affiché (par défaut : nom du rôle)').setMaxLength(100)
        )
        .addStringOption((o) => o.setName('emoji').setDescription('Emoji affiché à côté du rôle'))
        .addStringOption((o) =>
          o.setName('description').setDescription('Petite description sous le rôle').setMaxLength(100)
        )
    )
    .addSubcommand((s) =>
      s
        .setName('retirer')
        .setDescription('Retirer un rôle d\'un panneau')
        .addStringOption(panelOption)
        .addRoleOption((o) => o.setName('role').setDescription('Le rôle à retirer').setRequired(true))
    )
    .addSubcommand((s) =>
      s
        .setName('publier')
        .setDescription('Publier ou mettre à jour un panneau')
        .addStringOption(panelOption)
        .addChannelOption((o) =>
          o
            .setName('salon')
            .setDescription('Salon de publication (par défaut : le salon actuel)')
            .addChannelTypes(ChannelType.GuildText)
        )
    )
    .addSubcommand((s) =>
      s.setName('supprimer').setDescription('Supprimer un panneau').addStringOption(panelOption)
    )
    .addSubcommand((s) => s.setName('liste').setDescription('Voir tous les panneaux')),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused().toLowerCase();
    const choices = rr
      .listPanels(interaction.guildId)
      .filter((p) => p.name.toLowerCase().includes(focused))
      .slice(0, 25)
      .map((p) => ({ name: p.name, value: p.name }));
    await interaction.respond(choices);
  },

  async execute(interaction) {
    // Vérification côté serveur, on ne se fie pas qu'à Discord
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return interaction.reply({
        content: "⛔ Tu n'as pas la permission d'utiliser cette commande.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();
    const reply = (content) =>
      interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

    // ----- Sous-commandes sans panneau existant -----
    if (sub === 'liste') {
      const panels = rr.listPanels(guild.id);
      if (!panels.length) return reply('Aucun panneau. Crée-en un avec `/panneau creer`.');
      const lines = panels.map((p) => {
        const n = rr.getItems(p.id).length;
        const where = p.channel_id ? `publié dans <#${p.channel_id}>` : 'non publié';
        const mode = { unique: 'choix unique', remove: 'retrait du rôle' }[p.mode] || 'choix multiple';
        return `• **${p.name}** : ${mode}, ${n} rôle(s), ${where}`;
      });
      return reply(lines.join('\n'));
    }

    if (sub === 'creer') {
      const name = interaction.options.getString('nom', true).trim();
      if (!NAME_RE.test(name)) {
        return reply('❌ Nom invalide : lettres, chiffres, espaces, `-` et `_` uniquement (32 max).');
      }
      if (rr.listPanels(guild.id).length >= rr.MAX_PANELS) {
        return reply(`❌ Limite de ${rr.MAX_PANELS} panneaux atteinte.`);
      }
      if (rr.getPanel(guild.id, name)) return reply('❌ Un panneau porte déjà ce nom.');

      rr.createPanel({
        guildId: guild.id,
        name,
        title: interaction.options.getString('titre', true),
        description: interaction.options.getString('description'),
        mode: interaction.options.getString('mode', true),
      });
      return reply(
        `✅ Panneau **${name}** créé. Ajoute des rôles avec \`/panneau ajouter\`, puis publie-le avec \`/panneau publier\`.`
      );
    }

    // ----- Sous-commandes qui ciblent un panneau -----
    const panelName = interaction.options.getString('panneau', true);
    const panel = rr.getPanel(guild.id, panelName);
    if (!panel) return reply('❌ Panneau introuvable. Utilise `/panneau liste` pour voir les panneaux.');

    switch (sub) {
      case 'ajouter': {
        const role = guild.roles.cache.get(interaction.options.getRole('role', true).id);
        if (!role) return reply('❌ Rôle introuvable.');

        if (rr.getItems(panel.id).length >= rr.MAX_ITEMS) {
          return reply(`❌ Un menu est limité à ${rr.MAX_ITEMS} rôles.`);
        }
        if (rr.getItems(panel.id).some((i) => i.role_id === role.id)) {
          return reply('❌ Ce rôle est déjà dans le panneau.');
        }

        const problem = rr.checkRoleAssignable(guild, role, interaction.member);
        if (problem) return reply(`⛔ ${problem}`);

        const emoji = interaction.options.getString('emoji')?.trim() || null;
        if (emoji && !EMOJI_RE.test(emoji)) {
          return reply("❌ Emoji invalide. Utilise un emoji classique ou un emoji personnalisé de ce serveur.");
        }

        rr.addItem(panel.id, {
          roleId: role.id,
          label: interaction.options.getString('libelle') || role.name.slice(0, 100),
          emoji,
          description: interaction.options.getString('description'),
        });
        await rr.refreshPublished(guild, panel.id);
        return reply(`✅ ${role} ajouté au panneau **${panel.name}**.`);
      }

      case 'retirer': {
        const roleId = interaction.options.getRole('role', true).id;
        const result = rr.removeItem(panel.id, roleId);
        if (result.changes === 0) return reply("❌ Ce rôle n'est pas dans ce panneau.");
        await rr.refreshPublished(guild, panel.id);
        return reply(`✅ <@&${roleId}> retiré du panneau **${panel.name}**.`);
      }

      case 'publier': {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const chosen = interaction.options.getChannel('salon');
        const target = chosen ?? (panel.channel_id ? null : interaction.channel);
        try {
          const result = await rr.publishPanel(guild, panel, target);
          return interaction.editReply(
            result.ok
              ? `✅ Panneau ${result.updated ? 'mis à jour' : 'publié'} : ${result.message.url}`
              : `⚠️ ${result.reason}`
          );
        } catch (err) {
          console.error('[panneau publier]', err);
          return interaction.editReply('❌ Échec de la publication. Vérifie les emojis et les permissions.');
        }
      }

      case 'supprimer': {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await rr.removePublished(guild, panel);
        rr.deletePanel(panel.id);
        return interaction.editReply(`✅ Panneau **${panel.name}** supprimé.`);
      }
    }
  },
};