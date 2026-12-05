const {
  SlashCommandBuilder, PermissionFlagsBits, ChannelType, InteractionContextType, MessageFlags, EmbedBuilder,
} = require('discord.js');
const episodes = require('../modules/episodes');
const { roleProblem } = require('../modules/rss');

const yesNo = (v) => (v ? '✅ oui' : '❌ non');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('episodes')
    .setDescription('Annonces des épisodes VF du jour (planning du Bureau des Otakus)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((s) => s.setName('config').setDescription('Régler les annonces (seules les options remplies changent)')
      .addChannelOption((o) => o.setName('salon').setDescription('Salon où publier les annonces')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addBooleanOption((o) => o.setName('actif').setDescription('Activer ou couper les annonces'))
      .addStringOption((o) => o.setName('heure').setDescription('Heure du récap quotidien, heure de Paris (ex. 09:00)').setMaxLength(5))
      .addBooleanOption((o) => o.setName('recap').setDescription('Envoyer le récap des épisodes du jour'))
      .addBooleanOption((o) => o.setName('alertes').setDescription('Envoyer aussi un message à la sortie de chaque épisode'))
      .addRoleOption((o) => o.setName('role').setDescription('Rôle à mentionner dans les annonces'))
      .addBooleanOption((o) => o.setName('sans_role').setDescription('Ne plus mentionner de rôle'))
      .addStringOption((o) => o.setName('couleur').setDescription('Couleur des messages (ex. #f47521)').setMaxLength(7)))
    .addSubcommand((s) => s.setName('voir').setDescription('Voir les réglages et les épisodes VF d’aujourd’hui'))
    .addSubcommand((s) => s.setName('test').setDescription('Publier le récap du jour maintenant dans le salon configuré (sans mention)')),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    const { guild } = interaction;

    if (sub === 'config') {
      const changes = {};
      const channel = interaction.options.getChannel('salon');
      const enabled = interaction.options.getBoolean('actif');
      const time = interaction.options.getString('heure');
      const recap = interaction.options.getBoolean('recap');
      const alerts = interaction.options.getBoolean('alertes');
      const role = interaction.options.getRole('role');
      const noRole = interaction.options.getBoolean('sans_role');
      const color = interaction.options.getString('couleur');
      const warnings = [];

      if (channel) {
        const problem = episodes.channelProblem(guild, guild.channels.cache.get(channel.id));
        if (problem) return interaction.reply({ content: `❌ ${problem}`, flags: MessageFlags.Ephemeral });
        changes.channelId = channel.id;
      }
      if (time != null) {
        const t = episodes.normalizeTime(time);
        if (!t) return interaction.reply({ content: '❌ Heure invalide. Exemple : `09:00` ou `18h30`.', flags: MessageFlags.Ephemeral });
        changes.recapTime = t;
      }
      if (color != null) {
        if (!/^#[0-9a-f]{6}$/i.test(color)) return interaction.reply({ content: '❌ Couleur invalide. Exemple : `#f47521`.', flags: MessageFlags.Ephemeral });
        changes.color = color;
      }
      if (recap != null) changes.recap = recap;
      if (alerts != null) changes.alerts = alerts;
      if (role) {
        changes.roleId = role.id;
        const target = guild.channels.cache.get(changes.channelId || episodes.getConfig(guild.id).channelId);
        const problem = roleProblem(guild, role, target);
        if (problem) warnings.push(`⚠️ ${problem}`);
      }
      if (noRole) changes.roleId = null;
      if (enabled != null) changes.enabled = enabled;

      const current = episodes.getConfig(guild.id);
      // Choisir un salon pour la première fois active les annonces
      if (changes.channelId && !current.channelId && enabled == null) changes.enabled = true;
      const config = { ...current, ...changes };
      if (config.enabled && !config.channelId) {
        return interaction.reply({ content: '❌ Choisis d’abord un salon avec l’option `salon`.', flags: MessageFlags.Ephemeral });
      }
      episodes.saveConfig(guild.id, changes);

      const lines = [
        `**Annonces :** ${yesNo(config.enabled)}`,
        `**Salon :** ${config.channelId ? `<#${config.channelId}>` : '—'}`,
        `**Récap quotidien :** ${config.recap ? `✅ chaque jour à ${config.recapTime}` : '❌ non'}`,
        `**Alerte à chaque sortie :** ${yesNo(config.alerts)}`,
        `**Rôle mentionné :** ${config.roleId ? `<@&${config.roleId}>` : 'aucun'}`,
        ...warnings,
      ];
      return interaction.reply({ content: `✅ Réglages enregistrés.\n${lines.join('\n')}`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }

    if (sub === 'voir') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const st = episodes.status(guild.id);
      const c = st.config;
      const e = new EmbedBuilder()
        .setColor(/^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#f47521')
        .setTitle('📺 Annonces des épisodes VF')
        .addFields(
          { name: 'Annonces', value: yesNo(c.enabled), inline: true },
          { name: 'Salon', value: c.channelId ? `<#${c.channelId}>` : '—', inline: true },
          { name: 'Rôle', value: c.roleId ? `<@&${c.roleId}>` : 'aucun', inline: true },
          { name: 'Récap quotidien', value: c.recap ? `à ${c.recapTime} (Paris)${st.recapSentToday ? ' · envoyé aujourd’hui' : ''}` : 'désactivé', inline: true },
          { name: 'Alerte à chaque sortie', value: yesNo(c.alerts), inline: true },
        );

      let today;
      if (!st.hasKey) {
        today = '⚠️ `BUREAU_API_KEY` manque dans le fichier `.env` du bot.';
      } else {
        try {
          const data = await episodes.todayEpisodes({ force: true });
          today = data.releases.length
            ? data.releases.slice(0, 15).map((r) => `• ${r.timestamp ? `<t:${r.timestamp}:t>` : r.time || '?'} — ${r.work?.title || r.title} (${r.label})`).join('\n')
              + (data.releases.length > 15 ? `\n… et ${data.releases.length - 15} autre(s)` : '')
            : 'Aucun épisode VF prévu aujourd’hui sur le planning.';
        } catch (err) {
          today = `⚠️ Impossible de joindre le site : ${err.message}`;
        }
      }
      e.addFields({ name: 'Aujourd’hui', value: today.slice(0, 1024) });
      if (st.sendError) e.addFields({ name: 'Dernier problème d’envoi', value: st.sendError.message.slice(0, 1024) });
      return interaction.editReply({ embeds: [e] });
    }

    if (sub === 'test') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const { count } = await episodes.sendRecapNow(guild);
        return interaction.editReply(count
          ? `✅ Récap envoyé dans <#${episodes.getConfig(guild.id).channelId}> (${count} épisode${count > 1 ? 's' : ''}).`
          : 'ℹ️ Aucun épisode VF prévu aujourd’hui : rien à envoyer.');
      } catch (err) {
        return interaction.editReply(`❌ ${err.message}`);
      }
    }
  },
};
