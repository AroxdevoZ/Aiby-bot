// Duels au tour par tour : chaque joueur choisit son action (attaquer, utiliser un objet, abandonner).
// L'état des duels en cours est gardé en mémoire (un redémarrage du bot interrompt les duels en cours).
const { loadConfig, parseTypeChart } = require('./config');
const battle = require('./battle');
const arena = require('./arena');

const duels = new Map(); // id du message -> état du duel
const MAX_LOG = 40;
const MAX_TIMEOUTS = 3;  // tours manqués d'affilée avant abandon automatique

// ---------- Objets ----------
// Le futur système d'objets se branche ici : list() renvoie les objets utilisables en duel,
// consume() retire l'objet de l'inventaire (renvoie false s'il n'y en a plus).
// Objet : { id, name, emoji, effect: { kind: 'heal', amount?, percent? } | { kind: 'atk' | 'def', percent, turns }, qty }
let itemProvider = {
  list: (/* guildId, userId */) => [],
  consume: (/* guildId, userId, itemId */) => false,
};
const setItemProvider = (p) => { itemProvider = { ...itemProvider, ...p }; };
const listItems = (guildId, userId) => {
  try { return itemProvider.list(guildId, userId) || []; } catch (err) { console.error('[pets] objets :', err.message); return []; }
};

// ---------- Création ----------
const isBusy = (userId) => [...duels.values()].some((d) => !d.ended && (d.a.userId === userId || d.b.userId === userId));

// Un camp : une équipe de Pets qui combattent l'un après l'autre (le K.O. fait entrer le suivant)
function makeSide({ userId = null, name, team, ai = false }) {
  return {
    userId, name: name || 'Joueur', ai, timeouts: 0, items: 0, idx: 0,
    team: team.map((f) => ({ petId: f.petId ?? null, fighter: battle.fighter({ ...f, mods: [] }) })),
    get fighter() { return this.team[this.idx].fighter; },
    get petId() { return this.team[this.idx].petId; },
  };
}

function baseState(guildId, a, b, extra = {}) {
  const cfg = loadConfig(guildId);
  const st = {
    guildId, cfg, kind: 'pvp',
    chart: parseTypeChart(cfg.battle.typeChart),
    a, b,
    turn: Math.random() < 0.5 ? 'a' : 'b',
    round: 1, acted: 0, dealt: { a: 0, b: 0 },
    log: [], ended: false, result: null, deadline: 0, timer: null, messageId: null,
    onFinish: null,
    ...extra,
  };
  st.log.push({ text: `🎲 **${st[st.turn].name}** commence !` });
  if (st[st.turn].ai) aiTurn(st);
  return st;
}

// Duel entre deux membres (Pet actif contre Pet actif)
function create(guildId, aId, bId, names = {}) {
  const problem = arena.duelProblem(guildId, aId, bId);
  if (problem) return { ok: false, reason: problem };
  if (isBusy(aId) || isBusy(bId)) return { ok: false, reason: 'Un des deux joueurs est déjà en plein duel.' };
  const side = (userId, name) => makeSide({ userId, name, team: arena.playerTeam(guildId, userId, { leaderOnly: true }) });
  const st = baseState(guildId, side(aId, names.a), side(bId, names.b), {
    onFinish: (s, winner, forfeit) => arena.recordDuel(guildId, {
      aId, bId, petA: s.a.team[0].petId, petB: s.b.team[0].petId,
      winner, rounds: s.round, dealtA: s.dealt.a, log: s.log.map((l) => l.text), forfeit,
    }),
  });
  return { ok: true, state: st };
}

// Combat contre un Dresseur : toute l'équipe du membre ; le Dresseur joue tout seul
function createTrainerFight(guildId, userId, trainerId, playerName) {
  if (isBusy(userId)) return { ok: false, reason: 'Tu es déjà en plein combat.' };
  const c = arena.trainerCheck(guildId, userId, trainerId);
  if (!c.ok) return c;
  const t = c.trainer;
  const st = baseState(
    guildId,
    makeSide({ userId, name: playerName, team: c.team }),
    makeSide({ name: `Dresseur ${t.name}`, team: c.foes, ai: true }),
    {
      kind: 'trainer', trainer: t,
      // Prêt avant le premier tour : le Dresseur peut commencer (et finir) tout de suite
      onFinish: (s, winner, forfeit) => arena.recordTrainerFight(guildId, userId, t, {
        petIds: s.a.team.map((m) => m.petId), winner, rounds: s.round, dealtA: s.dealt.a,
        log: s.log.map((l) => l.text), forfeit: forfeit === 'a',
      }),
    },
  );
  return { ok: true, state: st };
}

// ---------- Actions ----------
const foeOf = (s) => (s === 'a' ? 'b' : 'a');
const push = (st, text) => { st.log.push({ round: st.round, text }); if (st.log.length > MAX_LOG) st.log.shift(); };

function attack(st, side, { auto = false } = {}) {
  const me = st[side];
  const foe = st[foeOf(side)];
  const hit = battle.damage(me.fighter, foe.fighter, { battle: st.cfg.battle, chart: st.chart });
  const real = Math.min(hit.dmg, foe.fighter.hp);
  foe.fighter.hp -= real;
  st.dealt[side] += real;
  const tags = [hit.crit ? '💥 critique' : null, hit.eff > 1 ? '✨ super efficace' : hit.eff < 1 ? '🛡️ peu efficace' : null].filter(Boolean);
  push(st, `${auto ? '⏱️ ' : ''}**${me.fighter.name}** attaque et inflige **${hit.dmg}**${tags.length ? ` (${tags.join(', ')})` : ''}${foe.fighter.hp <= 0 ? ' — **K.O. !**' : ''}`);
}

function useItem(st, side, item) {
  const me = st[side];
  const r = battle.applyEffect(me.fighter, item.effect);
  const what = {
    heal: `récupère **${r.value} PV**`,
    atk: `gagne **+${r.value} % d’ATK** pendant ${r.turns} tour(s)`,
    def: `gagne **+${r.value} % de DEF** pendant ${r.turns} tour(s)`,
  }[r.kind] || 'ne ressent rien…';
  me.items += 1;
  push(st, `${item.emoji || '🎒'} **${me.name}** utilise **${item.name}** : ${me.fighter.name} ${what}`);
}

// Fin de l'action : K.O. (le Pet suivant entre, ou fin du combat) ? limite de tours ? sinon, au tour de l'autre
function endTurn(st, side) {
  battle.tickMods(st[side].fighter);
  const foe = foeOf(side);
  if (st[foe].fighter.hp <= 0) {
    if (st[foe].idx >= st[foe].team.length - 1) return finish(st, side, 'ko');
    st[foe].idx += 1;
    push(st, `🔄 **${st[foe].name}** envoie **${st[foe].fighter.name}** !`);
  }
  st.acted += 1;
  if (st.acted % 2 === 0) st.round += 1;
  if (st.round > st.cfg.battle.maxRounds) return finish(st, 'draw', 'rounds');
  st.turn = foe;
  if (st[foe].ai) aiTurn(st);
  return null;
}

// Tour d'un adversaire géré par le bot (Dresseur) : il attaque
function aiTurn(st) {
  if (st.ended) return;
  const side = st.turn;
  attack(st, side);
  endTurn(st, side);
}

function finish(st, winner, reason, forfeit = null) {
  st.ended = true;
  clearTimeout(st.timer);
  const rec = st.onFinish ? st.onFinish(st, winner, forfeit) : {};
  st.result = { winner, reason, forfeit, ...rec };
  return st.result;
}

/**
 * Un joueur agit. action : 'attack' | 'item' | 'forfeit'
 * Renvoie { ok, reason? }. Abandonner est possible à tout moment ; le reste seulement à son tour.
 */
function act(st, userId, action, itemId = null) {
  if (st.ended) return { ok: false, reason: 'Ce duel est terminé.' };
  const side = st.a.userId === userId ? 'a' : st.b.userId === userId ? 'b' : null;
  if (!side) return { ok: false, reason: 'Tu ne participes pas à ce combat.' };

  if (action === 'forfeit') {
    push(st, `🏳️ **${st[side].name}** abandonne.`);
    finish(st, foeOf(side), 'forfeit', side);
    return { ok: true };
  }
  if (st.turn !== side) return { ok: false, reason: `Ce n’est pas ton tour : on attend **${st[st.turn].name}**.` };

  if (action === 'attack') {
    attack(st, side);
  } else if (action === 'item') {
    const item = listItems(st.guildId, userId).find((it) => String(it.id) === String(itemId) && it.qty > 0);
    if (!item) return { ok: false, reason: 'Tu n’as plus cet objet.' };
    if (!itemProvider.consume(st.guildId, userId, item.id)) return { ok: false, reason: 'Tu n’as plus cet objet.' };
    useItem(st, side, item);
  } else {
    return { ok: false, reason: 'Action inconnue.' };
  }
  st[side].timeouts = 0;
  endTurn(st, side);
  return { ok: true };
}

// Temps écoulé : attaque automatique ; 3 tours manqués d'affilée = abandon
function timeout(st) {
  if (st.ended) return;
  const side = st.turn;
  st[side].timeouts += 1;
  if (st[side].timeouts >= MAX_TIMEOUTS) {
    push(st, `💤 **${st[side].name}** ne répond plus : abandon automatique.`);
    finish(st, foeOf(side), 'forfeit', side);
    return;
  }
  attack(st, side, { auto: true });
  endTurn(st, side);
}

// ---------- Registre ----------
const register = (messageId, st) => { st.messageId = messageId; duels.set(messageId, st); };
const get = (messageId) => duels.get(messageId) || null;
const remove = (messageId) => { const st = duels.get(messageId); if (st) clearTimeout(st.timer); duels.delete(messageId); };

module.exports = { setItemProvider, listItems, isBusy, create, createTrainerFight, act, timeout, register, get, remove, MAX_TIMEOUTS };
