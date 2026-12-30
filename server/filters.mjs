// Content filters for browser users, enforced in the bridge (a modified client
// can't skip them).
//
//  - checkName(name):  strict slur filter for nicknames: confusables, leetspeak,
//    separators, stretched letters and the whole string reversed.
//  - checkSlurText(text): same idea for chat text, but short terms must be whole
//    words so normal sentences don't trip on joined-up word boundaries.
//  - findUrl(text):    strict link detector, including the usual dodges
//    (hxxp, "example dot com", example[.]com, e x a m p l e . c o m, unicode dots,
//    c0m, %2e, bare IPs, www., discord invites...).
//
// Bundled defaults and optional local text lists in server/filters/
// are re-read whenever the bridge reloads its config.

import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'filters');

// ---------------------------------------------------------------- normalising
const CONFUSABLE = {
  // Cyrillic
  'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x',
  'і': 'i', 'ї': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'ɡ': 'g', 'ԛ': 'q', 'ԝ': 'w', 'һ': 'h', 'ӏ': 'l', 'г': 'r', 'п': 'n', 'и': 'u', 'л': 'n', 'ь': 'b', 'з': '3',
  // Greek
  'α': 'a', 'β': 'b', 'γ': 'y', 'δ': 'd', 'ε': 'e', 'η': 'n', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x', 'ω': 'w', 'μ': 'u', 'ς': 's', 'σ': 'o',
  // misc latin-ish
  'ı': 'i', 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ħ': 'h', 'ŧ': 't', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'þ': 'p', 'ð': 'd', 'ŋ': 'n', 'ɑ': 'a', 'ɩ': 'i', 'ʀ': 'r', 'ɴ': 'n', 'ɢ': 'g', 'ʜ': 'h', 'ᴋ': 'k', 'ᴛ': 't',
  '¡': 'i', '€': 'e', '£': 'l', '¥': 'y', '©': 'c', '®': 'r', '¢': 'c',
};
const ZERO_WIDTH = /[­͏؜ᅟᅠ឴឵᠋-᠎​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g;

function baseNormalize(s) {
  let t = String(s).normalize('NFKC').toLowerCase().replace(ZERO_WIDTH, '');
  t = t.normalize('NFD').replace(/\p{M}+/gu, '').normalize('NFC');   // strip accents / combining marks
  let out = '';
  for (const ch of t) out += CONFUSABLE[ch] ?? ch;
  return out;
}

// leetspeak; the ambiguous ones (1 | l !) get several variants
const LEET = { '0': 'o', '3': 'e', '4': 'a', '@': 'a', '$': 's', '5': 's', '7': 't', '+': 't', '8': 'b', '9': 'g', '6': 'g', '(': 'c', '<': 'c', '{': 'c', '[': 'c', '2': 'z', 'ph': 'f', '><': 'x', '}{': 'h', '|-|': 'h', '/\\/\\': 'm', '|\\|': 'n', '\\/': 'v', '\\/\\/': 'w', 'vv': 'w', '|<': 'k', '|)': 'd' };
const LEET_MULTI = Object.keys(LEET).filter((k) => k.length > 1).sort((a, b) => b.length - a.length);
function deLeet(t, oneAs, lAs) {
  for (const k of LEET_MULTI) t = t.split(k).join(LEET[k]);
  let out = '';
  for (const ch of t) {
    if (ch === '1' || ch === '|' || ch === '!') out += oneAs;
    else if (ch === 'l') out += lAs;
    else out += LEET[ch] ?? ch;
  }
  return out;
}

function letterVariants(s) {
  const b = baseNormalize(s);
  const set = new Set();
  for (const [one, l] of [['i', 'l'], ['l', 'l'], ['i', 'i']]) set.add(deLeet(b, one, l).replace(/[^a-z]+/g, ''));
  return [...set];
}

// ---------------------------------------------------------------- word lists
function parseList(text) {
  return text.split(/\r?\n/).map(l => l.replace(/#.*/, '').trim().toLowerCase()).filter(Boolean);
}

function readList(file) {
  try { return parseList(fs.readFileSync(path.join(DIR, file), 'utf8')); }
  catch { return []; }
}

function moderationTerms() {
  // Keep existing local customizations. Missing overrides use the shipped defaults.
  const local = path.join(DIR, 'slurs.txt');
  if (fs.existsSync(local)) return parseList(fs.readFileSync(local, 'utf8'));
  return parseList(gunzipSync(fs.readFileSync(path.join(DIR, 'moderation.gz'))).toString('utf8'));
}

// Keep repeated letters in the original term. For example, the two middle
// letters in "book" may stretch, but must never collapse to one.
function termRegex(term) {
  const letters = term.replace(/[^a-z]/g, '');
  let re = '';
  for (let i = 0; i < letters.length;) {
    let j = i; while (j < letters.length && letters[j] === letters[i]) j++;
    const n = j - i;
    re += letters[i] + (n === 1 ? '+' : `{${n},}`);
    i = j;
  }
  return re;
}

let lists = null;
export function loadLists() {
  const slurs = moderationTerms();
  const allow = readList('allow.txt').map((w) => w.replace(/[^a-z]/g, '')).filter((w) => w.length > 2);
  const longTerms = slurs.filter((t) => t.replace(/[^a-z]/g, '').length > 4);
  const shortTerms = slurs.filter((t) => { const n = t.replace(/[^a-z]/g, '').length; return n > 0 && n <= 4; });
  const digitTerms = slurs.filter((t) => /^[0-9]+$/.test(t));
  const mk = (arr) => arr.length ? new RegExp(arr.map(termRegex).join('|')) : null;
  const allowRe = allow.length ? new RegExp(allow.sort((a, b) => b.length - a.length).map(termRegex).join('|'), 'g') : null;
  const sites = readList('sites.txt').map((w) => w.replace(/[^a-z0-9]/g, '')).filter((w) => w.length >= 4);
  lists = {
    sites: sites.length ? new RegExp(sites.sort((a, b) => b.length - a.length).join('|')) : null,
    any: mk([...longTerms, ...shortTerms]),
    long: mk(longTerms),
    shortWord: shortTerms.length ? new RegExp('^(?:' + shortTerms.map(termRegex).join('|') + ')$') : null,
    allowRe,
    digitTerms,
    counts: { slurs: slurs.length, allow: allow.length, sites: sites.length },
  };
  return lists.counts;
}

function stripAllowed(letters) {
  return lists.allowRe ? letters.replace(lists.allowRe, '_') : letters;
}
const reverse = (s) => [...s].reverse().join('');

// ---------------------------------------------------------------- slur checks
export function checkName(name) {
  if (!lists) loadLists();
  const digits = baseNormalize(name).replace(/[^0-9]/g, '');
  for (const d of lists.digitTerms) if (digits.includes(d) || reverse(digits).includes(d)) return { hit: true, term: d };
  if (!lists.any) return { hit: false };
  for (const v of letterVariants(name)) {
    for (const s of [v, reverse(v)]) {
      const m = stripAllowed(s).match(lists.any);
      if (m) return { hit: true, term: m[0] };
    }
  }
  return { hit: false };
}

export function checkSlurText(text) {
  if (!lists) loadLists();
  const b = baseNormalize(text);
  const digits = b.replace(/[^0-9\s]/g, '');
  for (const d of lists.digitTerms) if (new RegExp(`(^|\\D)${d}(\\D|$)`).test(digits)) return { hit: true, term: d };
  // long terms: whole message joined (catches "n i g g e r", reversed sentences)
  if (lists.long) {
    for (const v of letterVariants(text)) {
      for (const s of [v, reverse(v)]) {
        const m = stripAllowed(s).match(lists.long);
        if (m) return { hit: true, term: m[0] };
      }
    }
  }
  // short terms: per word (and per word reversed), plus letter-spaced runs
  if (lists.shortWord || lists.long) {
    const words = b.split(/\s+/).filter(Boolean);
    const spacedRuns = (b.match(/(?:^|\s)((?:\S\s+){2,}\S)(?=\s|$)/g) || []).map((r) => r.replace(/\s+/g, ''));
    for (const w of [...words, ...spacedRuns]) {
      for (const v of letterVariants(w)) {
        for (const s of [v, reverse(v)]) {
          const clean = stripAllowed(s);
          if (lists.shortWord && clean.split('_').some((part) => lists.shortWord.test(part))) return { hit: true, term: s };
          if (lists.long) { const m = clean.match(lists.long); if (m) return { hit: true, term: m[0] }; }
        }
      }
    }
  }
  return { hit: false };
}

// ---------------------------------------------------------------- URL detection
// TLDs that are matched even when written with spaces ("site . ru"); kept to the
// ones people actually link, minus ones that are everyday English words.
const SPACED_TLDS = 'com|net|org|info|biz|xyz|top|site|online|club|shop|store|live|stream|app|dev|io|gg|ru|su|cn|uk|de|fr|nl|pl|br|jp|kr|tk|ml|ga|cf|gq|cc|ws|ly|tv|fm|link|click|vip|win|bid|lol|fun|icu|cam|sex|xxx|porn|adult|onion|zip|mov|gov|edu|mil|int|eu|ca|au|nz|es|ch|se|ua|tw|hk|sg|vn|id|ph|gl|im|sh|pw|mobi|pro|name|tech|space|website|today|world|life|social|chat|video|tube|cloud|host|tokyo|moe|wtf|ninja|rocks|blog|news|media|page|digital|email|money|cash|bet|casino|games|game|fyi|art|biz|nu|sx|vg|tf|re|yt';
// ccTLDs (and a few common gTLDs) matched only when written without spaces ("t.me", "bit.ly")
const TIGHT_TLDS = SPACED_TLDS + '|me|be|to|it|in|is|no|so|at|us|my|am|do|go|co|ai|li|la|tk|ac|ad|ae|af|ag|al|ar|as|az|ba|bd|bg|bh|by|bz|cl|cm|cr|cu|cv|cy|cz|dk|dz|ec|ee|eg|fi|fj|ge|gh|gr|gt|hn|hr|ht|hu|ie|il|iq|ir|jm|jo|ke|kg|kh|kw|kz|lb|lk|lt|lu|lv|ma|md|mk|mn|mo|mt|mu|mv|mx|mz|na|ng|ni|np|om|pa|pe|pk|pr|ps|pt|py|qa|ro|rs|rw|sa|sc|sd|si|sk|sn|sv|sy|th|tj|tm|tn|tr|tt|tz|ug|uy|uz|ve|vu|ye|za|zm|zw';
const TIGHT_DOMAIN = new RegExp(`(?:^|[^a-z0-9-])((?:[a-z0-9-]{1,63}\\.)+(?:${TIGHT_TLDS}))(?![a-z0-9-])`);
const SPACED_DOMAIN = new RegExp(`(?:^|[^a-z0-9-])([a-z0-9-]{2,63}\\s*\\.\\s*(?:[a-z0-9-]{1,63}\\s*\\.\\s*)*(?:${SPACED_TLDS}))(?![a-z0-9-])`);
const DOTS = /[。．｡․‧·∙⋅•・･܁܂ׅ۔⸳⸱﹒]/g;
const SCHEME = /(?:^|[^a-z])(?:h\W{0,3}[tx]\W{0,3}[tx]\W{0,3}p\W{0,3}s?\W{0,3}[:;]|(?:ftp|sftp|wss?|file|magnet|mailto|javascript|vbscript|steam|discord|tg|irc|ircs|onion)\s*:)/;

const SINGLE = String.raw`[a-z0-9](?![a-z0-9])`, SEP = String.raw`[\s_*\-~]*`;
const SPACED_RUN = new RegExp(String.raw`(?<![a-z0-9])(?:${SINGLE}${SEP}){3,}${SINGLE}(?:${SEP}\.${SEP}(?:${SINGLE}${SEP})*${SINGLE})*`, 'g');

// spelled-out dots people use to dodge filters ("dot", "d0t", "dawt", "period", ...)
const DOTWORD = String.raw`(?:dot|d0t|dawt|dott|doot|dotz|period|punkt|punto|point)`;
const DELIM = String.raw`[\s_\-*~|+]`;
// high-risk TLDs also caught when separated only by spaces ("porn gov", "site com")
const BARE_TLDS = 'com|gov|xxx|onion|ru|xyz|tk|porn';
// ordinary words that may sit before "com"/"gov" in normal chat ("the gov", "team com")
const SPACE_TLD_STOP = new Set('the that this these those its his her their our your my any some all and but not was were are is are has had have will would can could team red blue green yellow with from about like just more less big new old good bad real said says what when where which there here then than they them gov com'.split(' '));
const SPACE_TLD = new RegExp(String.raw`(?:^|[^a-z0-9])([a-z0-9-]{3,63})\s+(?:${BARE_TLDS})(?![a-z0-9])`);
// dotted / spaced single letters ending in a TLD: "p.o.r.n.g.o.v"
const LETTER_RUN = /(?<![a-z0-9])(?:[a-z0-9][\s._*~-]+){4,}[a-z0-9](?![a-z0-9])/g;
const RUN_TLD = new RegExp(String.raw`(?:${SPACED_TLDS})$`);
const REVERSED_DOMAIN = new RegExp(String.raw`(?:^|[^a-z0-9-])((?:[a-z0-9-]{2,63}\.)+(?:${SPACED_TLDS}))(?![a-z0-9-])`);

function urlCandidates(text) {
  let t = baseNormalize(text).replace(DOTS, '.');
  t = t.replace(/%2e/gi, '.').replace(/%2f/gi, '/').replace(/%3a/gi, ':');
  // spelled / bracketed dots and slashes
  t = t.replace(new RegExp(String.raw`\s*[\(\[\{<]\s*(?:${DOTWORD}|dt|\.|,)\s*[\)\]\}>]\s*`, 'g'), '.')
       .replace(new RegExp(String.raw`${DELIM}+${DOTWORD}${DELIM}+`, 'g'), '.')
       .replace(new RegExp(String.raw`${DOTWORD}(?=(?:${SPACED_TLDS})(?![a-z0-9]))`, 'g'), '.')
       .replace(/\s*[\(\[\{<]\s*(?:slash|\/)\s*[\)\]\}>]\s*/g, '/')
       .replace(/\s+slash\s+/g, '/')
       // comma / semicolon / pipe / backslash / underscore used as a dot before a TLD
       .replace(new RegExp(String.raw`\s*[,;|\_]\s*(?=(?:${SPACED_TLDS})(?![a-z0-9]))`, 'g'), '.');
  // letter-spaced runs: "g o o g l e . c o m" -> "google.com"
  // (only standalone single characters are joined, so neighbouring words stay apart)
  const unspaced = t
    .replace(SPACED_RUN, (run) => run.replace(/[\s_*\-~]+/g, ''))
    .replace(/\.[\s_*\-~]*((?:[a-z0-9](?![a-z0-9])[\s_*\-~]*){1,5}[a-z0-9](?![a-z0-9]))/g, (m, tld) => '.' + tld.replace(/[\s_*\-~]+/g, ''));
  const leet = (s) => s.replace(/0/g, 'o').replace(/3/g, 'e').replace(/@/g, 'a').replace(/\$/g, 's').replace(/1/g, 'l').replace(/!/g, 'i');
  const joined = leet(t).replace(/[^a-z0-9]+/g, '');   // all letters/digits run together, for site names
  return { t, unspaced, leet: leet(t), leetUnspaced: leet(unspaced), joined, reversed: [...leet(unspaced)].reverse().join('') };
}

function letterRunHit(s) {
  for (const m of s.match(LETTER_RUN) || []) {
    const j = m.replace(/[^a-z0-9]/g, '');
    if (j.length >= 5 && RUN_TLD.test(j)) return m;
  }
  return null;
}

export function findUrl(text) {
  if (!lists) loadLists();
  const c = urlCandidates(text);
  const tests = [
    ['scheme', (s) => s.match(SCHEME), [c.t, c.unspaced]],
    ['://', (s) => s.match(/:\s*\/\s*\//), [c.t]],
    ['www', (s) => s.match(/(?:^|[^a-z])w\W?w\W?w(?![a-z])/), [c.t, c.unspaced]],
    ['http', (s) => s.match(/(?:^|[^a-z])h\W{0,3}[tx]\W{0,3}[tx]\W{0,3}p\W{0,3}s?(?![a-z])/), [c.t, c.unspaced]],
    ['ip', (s) => s.match(/(?:^|[^0-9.])(\d{1,3}(?:\s*\.\s*\d{1,3}){3})(?![0-9])/), [c.t, c.unspaced]],
    ['domain', (s) => s.match(TIGHT_DOMAIN), [c.t, c.unspaced, c.leet, c.leetUnspaced]],
    ['spaced domain', (s) => s.match(SPACED_DOMAIN), [c.t, c.unspaced, c.leet, c.leetUnspaced]],
    ['space tld', (s) => { const m = s.match(SPACE_TLD); return m && !SPACE_TLD_STOP.has(m[1]) ? m : null; }, [c.t, c.leet]],
    ['letter run', (s) => { const r = letterRunHit(s); return r ? [r] : null; }, [c.t, c.leet]],
    ['reversed domain', (s) => s.match(REVERSED_DOMAIN), [c.reversed]],
    ['invite', (s) => s.match(/(?:discord(?:app)?|dsc)\s*\.?\s*(?:gg|com|io|me)\b|\.gg\s*\/|\/invite\//), [c.t, c.unspaced]],
    ['site name', (s) => (lists.sites ? s.match(lists.sites) : null), [c.joined]],
  ];
  for (const [kind, fn, inputs] of tests) {
    for (const s of inputs) {
      const m = fn(s);
      if (m) return { hit: true, kind, match: (m[1] || m[0]).trim().slice(0, 80) };
    }
  }
  return { hit: false };
}

// ---------------------------------------------------------------- HTML helpers
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function htmlToText(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<img\b[^>]*>/gi, ' [image] ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return ''; } }
      return ENT[e.toLowerCase()] ?? m;
    })
    .trim();
}
// Reject mixed session/channel targets too. Client-supplied actors are untrusted.
// Murmur can address server notices directly without a user actor.
export function privateMessageBlocked(message, fromServer = false) {
  return !!message.session?.length && (!fromServer || !!message.actor);
}

export function escapeHtml(s) { return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])).replace(/\n/g, '<br>'); }
