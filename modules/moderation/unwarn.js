// /unwarn : retirer un avertissement. Un seul -> retiré tout de suite ; plusieurs -> menu pour choisir.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits: P, StringSelectMenuBuilder } = require('discord.js');
const { loadConfig } = require('./config');
const sanctions = require('./sanctions');

const PAGE = 25; // maximum d'un menu Discord
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const fmtDate = (t) => new Date(t * 1000).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' });
const message = (content, components = []) => ({ content, components, allowedMentions: { parse: [] } });

// Même règle que pour les sanctions : un modérateur ne blanchit pas son propre dossier
function refusal(interaction, userId) {
  const cfg = loadConfig(interaction.guildId);
  if (!cfg.enabled || !cfg.commands.unwarn) return '⛔ Cette commande est désactivée sur ce serveur.';
  if (!interaction.memberPermissions?.has(P.ModerateMembers)) return '⛔ Tu n’as pas la permission d’utiliser cette commande.';
  if (userId === interaction.user.id && !interaction.memberPermissions.has(P.ManageGuild)) return '⚠️ Tu ne peux pas retirer tes propres avertissements.';
  return null;
}

async function removeOne(interaction, userId, id) {
  const row = await sanctions.unwarn(interaction.guild, userId, id, { moderator: interaction.user });
  if (!row) return message('⚠️ Cet avertissement a déjà été retiré.');
  const left = sanctions.countSince(interaction.guildId, userId);
  return message(`✅ Avertissement retiré à <@${userId}> : **${row.reason || 'Aucune raison'}** (<t:${row.created_at}:f>).\n${left ? `Il lui en reste **${left}**.` : 'Il ne lui en reste aucun.'}`);
}

async function menu(interaction, userId, page = 0) {
  const total = sanctions.countSince(interaction.guildId, userId);
  if (!total) return message(`<@${userId}> n’a aucun avertissement.`);
  const pages = Math.ceil(total / PAGE);
  const p = Math.min(Math.max(0, page), pages - 1);
  const rows = sanctions.listInfractions(interaction.guildId, userId, PAGE, p * PAGE);

  const names = new Map();
  await Promise.all([...new Set(rows.map((r) => r.moderator_id))].map(async (id) => {
    names.set(id, (await interaction.client.users.fetch(id).catch(() => null))?.username || 'inconnu');
  }));
  const select = new StringSelectMenuBuilder().setCustomId(`mod:unwarn:pick:${userId}`).setPlaceholder('Choisis l’avertissement à retirer')
    .addOptions(rows.map((r) => ({ label: cut(r.reason || 'Aucune raison', 100), description: cut(`${fmtDate(r.created_at)} · par ${names.get(r.moderator_id)}`, 100), value: String(r.id) })));
  const components = [new ActionRowBuilder().addComponents(select)];
  if (pages > 1) {
    const button = (to, label, off) => new ButtonBuilder().setCustomId(`mod:unwarn:page:${userId}:${to}`).setLabel(label).setStyle(ButtonStyle.Secondary).setDisabled(off);
    components.push(new ActionRowBuilder().addComponents(button(p - 1, '◀ Plus récents', p === 0), button(p + 1, 'Plus anciens ▶', p === pages - 1)));
  }
  return message(`<@${userId}> a **${total}** avertissement${total > 1 ? 's' : ''}. Lequel veux-tu retirer ?${pages > 1 ? ` (page ${p + 1} / ${pages})` : ''}`, components);
}

// Commande (la réponse est déjà différée, visible seulement par le modérateur)
async function run(interaction) {
  const { id: userId } = interaction.options.getUser('membre', true);
  const no = refusal(interaction, userId);
  if (no) return interaction.editReply(message(no));
  const rows = sanctions.listInfractions(interaction.guildId, userId, 2);
  return interaction.editReply(rows.length === 1 ? await removeOne(interaction, userId, rows[0].id) : await menu(interaction, userId));
}

// Menu et boutons « mod:unwarn:… »
async function handleComponent(interaction) {
  const [, , kind, userId, to] = interaction.customId.split(':');
  await interaction.deferUpdate();
  // Revérifié à chaque clic : les droits ont pu changer depuis l'ouverture du menu
  const no = refusal(interaction, userId);
  if (no) return interaction.editReply(message(no));
  if (kind === 'pick') return interaction.editReply(await removeOne(interaction, userId, Number(interaction.values[0])));
  return interaction.editReply(await menu(interaction, userId, Number(to)));
}

module.exports = { run, handleComponent };
