// Interface language. The simulation core writes English; this module translates both the
// interface strings (`t`) and the texts the core produces (`tc`), which are built from the
// templates in /data and a few fixed sentences, so they can be matched back to their parts.

import * as es from './es';

export type Lang = 'en' | 'es';
export const LANGS: { id: Lang; name: string }[] = [
  { id: 'en', name: 'English' },
  { id: 'es', name: 'Español' },
];

const KEY = 'livingsim.lang';

function initial(): Lang {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'en' || q === 'es') return q;
  try {
    const s = localStorage.getItem(KEY);
    if (s === 'en' || s === 'es') return s;
  } catch {
    /* storage unavailable */
  }
  return (navigator.language || '').toLowerCase().startsWith('es') ? 'es' : 'en';
}

let lang: Lang = initial();
const listeners: (() => void)[] = [];

export function getLang(): Lang {
  return lang;
}

/** BCP 47 tag for number and date formatting. */
export function locale(): string {
  return lang === 'es' ? 'es-ES' : 'en-US';
}

export function setLang(l: Lang) {
  if (l === lang) return;
  lang = l;
  try {
    localStorage.setItem(KEY, l);
  } catch {
    /* storage unavailable */
  }
  document.documentElement.lang = l;
  for (const f of listeners) f();
}

export function onLang(f: () => void) {
  listeners.push(f);
}

function fill(s: string, vars?: Record<string, string | number>): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** Interface string, written in English, with `{x}` placeholders. */
export function t(en: string, vars?: Record<string, string | number>): string {
  if (lang === 'en') return fill(en, vars);
  return fill(es.UI[en] ?? es.WORDS[en] ?? en, vars);
}

/** Localised number. */
export function num(n: number, digits = 0): string {
  return n.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// ---- Texts written by the simulation ----

interface Pattern {
  re: RegExp;
  names: string[];
  out: string;
}

const PLACEHOLDER: Record<string, string> = {
  amount: '(-?\\$[\\d,]+(?:\\.\\d\\d)?)',
  n: '(-?[\\d,.]+)',
};

function compile(table: Record<string, string>): Pattern[] {
  const list: { p: Pattern; fixed: number }[] = [];
  for (const [src, out] of Object.entries(table)) {
    if (!src.includes('{')) continue;
    const names: string[] = [];
    let re = '';
    let last = 0;
    for (const m of src.matchAll(/\{(\w+)\}/g)) {
      re += src.slice(last, m.index).replace(/[.*+?^$()|[\]\\]/g, '\\$&');
      const prev = names.indexOf(m[1]);
      if (prev >= 0) re += `\\${prev + 1}`;
      else {
        names.push(m[1]);
        re += PLACEHOLDER[m[1]] ?? '(.+?)';
      }
      last = m.index! + m[0].length;
    }
    re += src.slice(last).replace(/[.*+?^$()|[\]\\]/g, '\\$&');
    const fixed = src.replace(/\{\w+\}/g, '').length;
    list.push({ p: { re: new RegExp(`^${re}$`), names, out }, fixed });
  }
  // The most specific (longest fixed text) first.
  return list.sort((a, b) => b.fixed - a.fixed).map((x) => x.p);
}

let templates: Pattern[] | null = null;
let namePatterns: Pattern[] | null = null;
const cache = new Map<string, string>();

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WHEN = new RegExp(`^(${DAYS_EN.join('|')}) (${MONTHS_EN.join('|')}) (\\d+), (\\d\\d:\\d\\d)$`);
const BIRTHDAY = new RegExp(`^(${MONTHS_EN.join('|')}) (\\d+)$`);
const STREET = new RegExp(`^(.+) (${Object.keys(es.STREET_TYPES).join('|')})$`);

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function word(s: string): string | undefined {
  const w = es.WORDS[s] ?? es.TEMPLATES[s] ?? es.UI[s];
  if (w !== undefined) return w;
  // "corner shop" (a building type in a sentence) is "Corner shop" in the data.
  const cap = es.WORDS[upperFirst(s)];
  if (cap !== undefined && s !== upperFirst(s)) return lowerFirst(cap);
  return undefined;
}

function translate(s: string, depth: number): string {
  if (!s || depth > 4) return s;
  const w = word(s);
  if (w !== undefined) return w;
  let m = WHEN.exec(s);
  if (m) {
    const d = es.WEEKDAYS[DAYS_EN.indexOf(m[1])].slice(0, 3);
    return `${d} ${m[3]} de ${es.MONTHS[MONTHS_EN.indexOf(m[2])]}, ${m[4]}`;
  }
  m = BIRTHDAY.exec(s);
  if (m) return `${m[2]} de ${es.MONTHS[MONTHS_EN.indexOf(m[1])]}`;
  templates ??= compile(es.TEMPLATES);
  namePatterns ??= compile(es.NAME_PATTERNS);
  for (const p of templates) {
    const r = p.re.exec(s);
    if (!r) continue;
    const vals: Record<string, string> = {};
    p.names.forEach((k, i) => {
      const v = r[i + 1];
      vals[k] = k === 'amount' || k === 'n' ? v : translate(v, depth + 1);
    });
    return fill(p.out, vals);
  }
  for (const p of namePatterns) {
    const r = p.re.exec(s);
    if (!r) continue;
    const vals: Record<string, string> = {};
    p.names.forEach((k, i) => (vals[k] = r[i + 1]));
    return fill(p.out, vals);
  }
  m = STREET.exec(s);
  if (m) return `${es.STREET_TYPES[m[2]]} ${m[1]}`;
  // A list: "A, B and C".
  if (s.includes(', ')) return s.split(', ').map((x) => translate(x, depth + 1)).join(', ');
  return s;
}

/** A text produced by the simulation core (names, activities, diary entries, news…). */
export function tc(s: string): string {
  if (lang === 'en' || !s) return s;
  let r = cache.get(s);
  if (r === undefined) {
    r = translate(s, 0);
    if (cache.size > 20000) cache.clear();
    cache.set(s, r);
  }
  return r;
}

/** Resolves Spanish "o/a" endings ("Casado/a", "Profesor/a") for someone of known sex. */
export function gendered(s: string, female: boolean): string {
  if (lang === 'en') return s;
  return s.replace(/(\p{L}*?)([oe]?)\/a\b/gu, (_, stem: string, end: string) => (female ? `${stem}a` : stem + end));
}

document.documentElement.lang = lang;
