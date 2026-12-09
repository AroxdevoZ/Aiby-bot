// Moteur de combat (aucun accès à Discord ni à la base) : équipes qui s'affrontent tour par tour, automatiquement
const { parseTypeChart } = require('./config');

// Combattant : { name, atk, def, hp, maxHp, type, level, petId, image }
function fighter(base) {
  const maxHp = Math.max(1, Math.round(base.maxHp ?? base.hp));
  return { ...base, atk: Math.max(1, Math.round(base.atk)), def: Math.max(0, Math.round(base.def)), maxHp, hp: Math.min(maxHp, Math.max(1, Math.round(base.hp))) };
}

function typeFactor(chart, mult, atkType, defType) {
  if (!atkType || !defType) return 1;
  const a = atkType.toLowerCase();
  const d = defType.toLowerCase();
  if (chart.some(([x, y]) => x === a && y === d)) return mult;
  if (chart.some(([x, y]) => x === d && y === a)) return 1 / mult;
  return 1;
}

// ---------- Effets temporaires (objets : potion d'attaque, de défense…) ----------
// f.mods = [{ stat: 'atk' | 'def', percent, turns, fresh }]
function effStat(f, stat) {
  const bonus = (f.mods || []).filter((m) => m.stat === stat).reduce((sum, m) => sum + m.percent, 0);
  return Math.max(stat === 'atk' ? 1 : 0, Math.round(f[stat] * (1 + bonus / 100)));
}

// effect : { kind: 'heal', amount?, percent? } | { kind: 'atk' | 'def', percent, turns }
function applyEffect(f, effect) {
  if (effect.kind === 'heal') {
    const want = effect.percent ? Math.round((f.maxHp * effect.percent) / 100) : Math.round(effect.amount || 0);
    const healed = Math.max(0, Math.min(f.maxHp - f.hp, want));
    f.hp += healed;
    return { kind: 'heal', value: healed };
  }
  if (effect.kind === 'atk' || effect.kind === 'def') {
    f.mods = [...(f.mods || []), { stat: effect.kind, percent: effect.percent || 0, turns: Math.max(1, effect.turns || 1), fresh: true }];
    return { kind: effect.kind, value: effect.percent || 0, turns: Math.max(1, effect.turns || 1) };
  }
  return { kind: 'none', value: 0 };
}

// Fin du tour du propriétaire : un effet dure N de ses tours (celui où il est pris ne compte pas)
function tickMods(f) {
  f.mods = (f.mods || [])
    .map((m) => (m.fresh ? { ...m, fresh: false } : { ...m, turns: m.turns - 1 }))
    .filter((m) => m.turns > 0);
}

// Dégâts = ATK × facteur − DEF adverse × facteur, ± variation, ×critique, ×type ; minimum 1
function damage(att, def, opts, rng = Math.random) {
  const b = opts.battle;
  let dmg = effStat(att, 'atk') * b.atkFactor - effStat(def, 'def') * b.defFactor;
  const spread = b.variance / 100;
  if (spread > 0) dmg *= 1 - spread + rng() * spread * 2;
  const eff = typeFactor(opts.chart, b.typeMultiplier, att.type, def.type);
  dmg *= eff;
  const crit = rng() * 100 < b.critChance;
  if (crit) dmg *= b.critMultiplier;
  return { dmg: Math.max(1, Math.round(dmg)), crit, eff };
}

// Seuil de PV sous lequel une potion de soin emportée est bue automatiquement
const AUTO_HEAL_AT = 0.4;

function itemLine(item, f, r) {
  const what = r.kind === 'heal' ? `récupère **${r.value} PV**`
    : r.kind === 'atk' ? `gagne **+${r.value} % d’ATK** pendant ${r.turns} tour(s)`
      : `gagne **+${r.value} % de DEF** pendant ${r.turns} tour(s)`;
  return `${item.emoji || '🎒'} **${item.name}** : ${f.name} ${what}`;
}

/**
 * Combat entre deux équipes. Les Pets K.O. sont remplacés par le suivant ; les PV restants sont conservés.
 * opts : { battle: cfg.battle, maxRounds?, rng?, bags?: { a?: [objet], b?: [objet] } }
 *   objet : { id, name, emoji, effect } — une entrée = une potion emportée.
 *   Attaque / défense : bues avant le premier coup (sur le premier Pet). Soin : bu tout seul quand
 *   le Pet en jeu passe sous 40 % de ses PV (cela prend son tour).
 * Renvoie { winner: 'a'|'b'|'draw', rounds, dealt: { a, b }, log, teams: { a, b }, used: { a: [id], b: [id] } }
 */
function fightTeams(teamA, teamB, opts) {
  const rng = opts.rng || Math.random;
  const o = { battle: opts.battle, chart: parseTypeChart(opts.battle.typeChart) };
  const maxRounds = opts.maxRounds || opts.battle.maxRounds;
  const teams = { a: teamA.map(fighter), b: teamB.map(fighter) };
  const idx = { a: 0, b: 0 };
  const dealt = { a: 0, b: 0 };
  const log = [];
  const alive = (side) => idx[side] < teams[side].length;
  // Initiative : le plus rapide n'existe pas, alors on tire au sort qui commence
  const order = rng() < 0.5 ? ['a', 'b'] : ['b', 'a'];
  let rounds = 0;

  // Potions emportées
  const bags = { a: [...(opts.bags?.a || [])], b: [...(opts.bags?.b || [])] };
  const used = { a: [], b: [] };
  for (const side of ['a', 'b']) {
    const f = teams[side][0];
    if (!f) continue;
    for (const item of bags[side].filter((it) => it.effect?.kind === 'atk' || it.effect?.kind === 'def')) {
      const r = applyEffect(f, item.effect);
      used[side].push(item.id);
      log.push({ round: 1, side, item: true, ai: 0, hp: f.hp, text: itemLine(item, f, r) });
    }
    // Bue avant le combat : l'effet dure exactement N attaques
    f.mods = (f.mods || []).map((m) => ({ ...m, fresh: false }));
    bags[side] = bags[side].filter((it) => it.effect?.kind === 'heal');
  }
  const start = { a: teams.a.map((f) => f.hp), b: teams.b.map((f) => f.hp) };

  while (alive('a') && alive('b') && rounds < maxRounds) {
    rounds += 1;
    for (const side of order) {
      const foe = side === 'a' ? 'b' : 'a';
      if (!alive(side) || !alive(foe)) break;
      const att = teams[side][idx[side]];
      const target = teams[foe][idx[foe]];
      // PV bas et potion de soin dans le sac : le Pet la boit au lieu d'attaquer
      if (bags[side].length && att.hp < att.maxHp && att.hp <= att.maxHp * AUTO_HEAL_AT) {
        const item = bags[side].shift();
        const r = applyEffect(att, item.effect);
        used[side].push(item.id);
        log.push({ round: rounds, side, item: true, ai: idx[side], hp: att.hp, text: itemLine(item, att, r) });
        tickMods(att);
        continue;
      }
      const hit = damage(att, target, o, rng);
      const real = Math.min(hit.dmg, target.hp);
      target.hp -= real;
      dealt[side] += real;
      const ko = target.hp <= 0;
      log.push({ round: rounds, side, ai: idx[side], ti: idx[foe], attacker: att.name, target: target.name, dmg: hit.dmg, crit: hit.crit, eff: hit.eff, ko, hp: target.hp, maxHp: target.maxHp });
      tickMods(att);
      if (ko) idx[foe] += 1;
    }
  }

  let winner = 'draw';
  if (!alive('b') && alive('a')) winner = 'a';
  else if (!alive('a') && alive('b')) winner = 'b';
  return { winner, rounds, dealt, log, teams, start, used, timeout: winner === 'draw' && rounds >= maxRounds };
}

// Ligne de journal lisible pour Discord
function describe(e) {
  if (e.item) return e.text;
  const tags = [e.crit ? '💥 critique' : null, e.eff > 1 ? '✨ super efficace' : e.eff < 1 ? '🛡️ peu efficace' : null].filter(Boolean);
  return `**${e.attacker}** inflige **${e.dmg}** à ${e.target}${tags.length ? ` (${tags.join(', ')})` : ''}${e.ko ? ' — **K.O. !**' : ''}`;
}

module.exports = { fighter, damage, typeFactor, fightTeams, describe, effStat, applyEffect, tickMods };
