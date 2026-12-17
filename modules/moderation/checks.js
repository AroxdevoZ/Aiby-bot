// Détection : chaque fonction reçoit un texte et dit si la règle est enfreinte (aucun appel à Discord ici).
const INVITE_RE = /(?:discord(?:app)?\.com\/invite|discord\.gg|dsc\.gg|discord\.me)\/+([\w-]{2,100})/gi;
const URL_RE = /https?:\/\/[^\s<>|)\]]+/gi;
const CUSTOM_EMOJI_RE = /<a?:\w{2,32}:\d{17,20}>/g;
const EMOJI_RE = /\p{RGI_Emoji}/gv;
const MENTION_RE = /<@[!&]?(\d{17,20})>/g;
// Caractères invisibles glissés au milieu d'un mot pour contourner le filtre
const INVISIBLE_RE = /[­͏؜᠎​-‏‪-‮⁠-⁤﻿]/g;

const fold = (s) => s.normalize('NFKD').replace(/\p{Mn}/gu, '').replace(INVISIBLE_RE, '').toLowerCase();
// Texte sans liens, mentions ni émojis du serveur (leurs lettres ne comptent pas)
const plain = (s) => s.replace(URL_RE, ' ').replace(CUSTOM_EMOJI_RE, ' ').replace(/<(?:@[!&]?|#|t:)[^>]*>/g, ' ');

// Mots interdits : « mot » = le mot entier ; « mot* », « *mot », « *mot* » = aussi collé à d'autres lettres
const wordCache = new Map();
function wordsRegex(words) {
  const key = words.join('\n');
  if (!wordCache.has(key)) {
    if (wordCache.size > 50) wordCache.clear();
    const parts = words.map((w) => {
      const core = fold(w.replace(/^\*+|\*+$/g, '')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      if (!core) return null;
      return `${w.startsWith('*') ? '' : '(?<![\\p{L}\\p{N}])'}${core}${w.endsWith('*') ? '' : '(?![\\p{L}\\p{N}])'}`;
    }).filter(Boolean);
    wordCache.set(key, parts.length ? new RegExp(parts.join('|'), 'u') : null);
  }
  return wordCache.get(key);
}

const hostOf = (url) => {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
};
const inviteCodes = (text) => [...new Set([...text.matchAll(INVITE_RE)].map((m) => m[1]))];

const CHECKS = {
  badwords: (text, r) => Boolean(wordsRegex(r.words)?.test(fold(text))),

  repeated(text, r) {
    const t = plain(text);
    // Lettres, chiffres et ponctuation de phrase : les lignes « ------ » de mise en page sont permises
    if (new RegExp(`([\\p{L}\\p{N}!?])\\1{${r.chars - 1},}`, 'iu').test(t)) return true;
    let prev = null;
    let run = 0;
    for (const w of fold(t).split(/[^\p{L}\p{N}]+/u)) {
      if (!w) continue;
      run = w === prev ? run + 1 : 1;
      prev = w;
      if (run >= r.words) return true;
    }
    return false;
  },

  links(text, r) {
    return (text.match(URL_RE) || []).some((url) => {
      if (inviteCodes(url).length) return false; // géré par la règle « Invitations »
      const host = hostOf(url);
      return host && !r.allowed.some((d) => host === d || host.endsWith(`.${d}`));
    });
  },

  caps(text, r) {
    const letters = plain(text).match(/\p{L}/gu) || [];
    const up = letters.filter((c) => c !== c.toLowerCase()).length;
    return letters.length >= r.min && (up / letters.length) * 100 >= r.percent;
  },

  emojis(text, r) {
    const custom = text.match(CUSTOM_EMOJI_RE)?.length || 0;
    return custom + (text.replace(CUSTOM_EMOJI_RE, ' ').match(EMOJI_RE)?.length || 0) > r.max;
  },

  spoilers: (text, r) => (text.match(/\|\|[^|]+(?:\|[^|]+)*\|\|/g)?.length || 0) > r.max,

  mentions: (text, r) => new Set([...text.matchAll(MENTION_RE)].map((m) => m[1])).size > r.max,

  // 4 accents empilés ou plus sur au moins 2 caractères (aucune langue courante ne fait ça)
  zalgo: (text) => (text.match(/\p{Mn}{4,}/gu) || []).length >= 2,
};

// Pings d'un message, hors code (`@everyone` entre ` ` ne prévient personne) et hors ping de soi-même
function hasPing(content, r, authorId) {
  const t = content.replace(/```[\s\S]*?```|``[^\n]*?``|`[^`\n]+`/g, ' ');
  return (r.everyone && /@(?:everyone|here)(?![\p{L}\p{N}_])/u.test(t))
    || (r.roles && /<@&\d{17,20}>/.test(t))
    || (r.members && [...t.matchAll(/<@!?(\d{17,20})>/g)].some((m) => m[1] !== authorId));
}

module.exports = { hasPing, CHECKS, inviteCodes, hostOf, fold, URL_RE };
