// The full profile of a person: a large window with everything the simulation knows about
// them, laid out in cards with small charts (inline SVG, no libraries).

import type { Appearance } from '../render/people';
import { date } from '../sim/time';
import { h, money, type AgentCard } from './panels';
import { t, tc, gendered } from '../i18n';

/** One sample of someone's needs and money, taken while their card or profile is open. */
export interface Sample {
  tick: number;
  needs: number[];
  money: number;
}

export interface ProfileActions {
  onPerson: (id: number) => void;
  onFollow: () => void;
  onClose: () => void;
}

const SVG = 'http://www.w3.org/2000/svg';
function s(tag: string, attrs: Record<string, string | number> = {}, ...children: (SVGElement | string)[]): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of children) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

/** A front-facing pixel portrait drawn from the same colours as the 3D figure. */
function portrait(a: Appearance | null): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  c.className = 'portrait';
  const g = c.getContext('2d');
  if (!g || !a) return c;
  const px = (x: number, y: number, w: number, hh: number, col: number | string) => {
    g.fillStyle = typeof col === 'number' ? hex(col) : col;
    g.fillRect(x * 8, y * 8, w * 8, hh * 8);
  };
  px(0, 0, 12, 12, a.female ? '#f8d7e3' : '#d3e9f7');
  // Shirt and shoulders.
  px(2, 9, 8, 3, a.shirt);
  px(5, 9, 2, 1, a.skin);
  // Head.
  px(3, 3, 6, 6, a.skin);
  // Hair.
  if (!a.bald) {
    px(3, 2, 6, 2, a.hair);
    px(2, 3, 1, 2, a.hair);
    px(9, 3, 1, 2, a.hair);
    if (a.hairStyle === 1) {
      px(2, 3, 1, 6, a.hair);
      px(9, 3, 1, 6, a.hair);
    }
    if (a.hairStyle === 2) px(9, 4, 2, 2, a.hair);
  } else {
    px(2, 4, 1, 2, a.hair);
    px(9, 4, 1, 2, a.hair);
  }
  // Eyes, glasses, mouth.
  px(4, 5, 1, 1, '#1f1f24');
  px(7, 5, 1, 1, '#1f1f24');
  if (a.glasses) {
    g.strokeStyle = '#3e2723';
    g.lineWidth = 3;
    g.strokeRect(3 * 8 + 4, 4 * 8 + 4, 16, 14);
    g.strokeRect(6 * 8 + 4, 4 * 8 + 4, 16, 14);
  }
  px(5, 7, 2, 1, '#b5655a');
  return c;
}

function card(title: string, cls: string, ...body: (Node | null)[]): HTMLElement {
  return h('section', { class: `pcard ${cls}` }, h('h3', {}, t(title)), ...body.filter((x): x is Node => x !== null));
}

/** Needs as bars, each with a sparkline of the samples taken so far. */
function needsChart(c: AgentCard, history: Sample[]): HTMLElement {
  return h(
    'div',
    { class: 'pneeds' },
    ...c.needs.map(([name, v], k) => {
      const pct = Math.round(v / 100);
      const cls = pct < 25 ? 'low' : pct < 55 ? 'mid' : 'high';
      const pts = history.map((x) => x.needs[k] / 100);
      return h(
        'div',
        { class: 'pneed' },
        h('span', { class: 'need-label' }, tc(name)),
        h('div', { class: 'need-bar' }, h('div', { class: `need-fill ${cls}`, style: `width:${pct}%` })),
        h('span', { class: 'need-val' }, `${pct}`),
        pts.length > 1 ? sparkline(pts, 0, 100, 70, 18) : h('span', {}),
      );
    }),
  );
}

function sparkline(values: number[], min: number, max: number, w: number, hh: number): HTMLElement {
  const span = Math.max(1e-9, max - min);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * w).toFixed(1)},${(hh - ((v - min) / span) * hh).toFixed(1)}`).join('');
  const el = h('span', { class: 'pspark' });
  el.append(s('svg', { viewBox: `0 0 ${w} ${hh}`, width: w, height: hh }, s('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 })));
  return el;
}

/** Personality on eight axes (0..15). */
function radar(traits: [string, number][]): HTMLElement {
  const W = 260;
  const C = W / 2;
  const R = 78;
  const n = traits.length;
  const at = (k: number, r: number) => {
    const a = (k / n) * Math.PI * 2 - Math.PI / 2;
    return [C + Math.cos(a) * r, C + Math.sin(a) * r];
  };
  const svg = s('svg', { viewBox: `0 0 ${W} ${W}`, class: 'pradar' });
  for (const f of [1 / 3, 2 / 3, 1]) {
    svg.append(s('polygon', { points: traits.map((_, k) => at(k, R * f).join(',')).join(' '), class: 'grid' }));
  }
  traits.forEach(([name, v], k) => {
    const [x, y] = at(k, R);
    svg.append(s('line', { x1: C, y1: C, x2: x, y2: y, class: 'grid' }));
    const [lx, ly] = at(k, R + 18);
    svg.append(s('text', { x: lx, y: ly + 4, 'text-anchor': Math.abs(lx - C) < 8 ? 'middle' : lx > C ? 'start' : 'end' }, `${tc(name)} ${v}`));
  });
  svg.append(s('polygon', { points: traits.map(([, v], k) => at(k, (R * Math.max(0.5, v)) / 15).join(',')).join(' '), class: 'shape' }));
  const wrap = h('div', { class: 'pradar-wrap' });
  wrap.append(svg);
  return wrap;
}

/** The usual week: half-hour cells, asleep / work or school / free, and a marker for now. */
function weekChart(week: string[], tick: number): HTMLElement {
  const L = 34;
  const cw = 9;
  const rh = 16;
  const W = L + 48 * cw + 10;
  const H = 18 + 7 * rh;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pweek' });
  for (const hr of [0, 6, 12, 18, 24]) svg.append(s('text', { x: L + hr * 2 * cw, y: 11, 'text-anchor': 'middle' }, `${hr}h`));
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  week.forEach((row, d) => {
    svg.append(s('text', { x: 0, y: 18 + d * rh + 11 }, t(days[d])));
    for (let k = 0; k < 48; k++) {
      const ch = row[k];
      svg.append(s('rect', { x: L + k * cw, y: 18 + d * rh, width: cw - 1, height: rh - 2, rx: 1.5, class: ch === 'S' ? 'sleep' : ch === 'W' ? 'work' : 'free' }));
    }
  });
  const now = date(tick);
  const x = L + (now.hour * 2 + now.minute / 30) * cw;
  svg.append(s('rect', { x: x - 1, y: 18 + now.weekday * rh - 2, width: 3, height: rh + 2, class: 'now' }));
  const wrap = h('div', { class: 'pweek-wrap' });
  wrap.append(svg);
  wrap.append(h('div', { class: 'plegend' }, h('i', { class: 'sleep' }), `${t('Asleep')} `, h('i', { class: 'work' }), `${t('Work / school')} `, h('i', { class: 'free' }), `${t('Free time')} `, h('i', { class: 'now' }), t('Now')));
  return wrap;
}

/** Where their savings sit among the town's adults (deciles drawn as equal steps). */
function wealthStrip(c: AgentCard): HTMLElement | null {
  const q = c.town_wealth;
  if (q.length !== 11) return null;
  const W = 320;
  const svg = s('svg', { viewBox: `0 0 ${W} 54`, class: 'pwealth' });
  for (let k = 0; k < 10; k++) {
    svg.append(s('rect', { x: (k * W) / 10, y: 14, width: W / 10 - 1, height: 14, style: `fill:hsl(${10 + k * 11}, 55%, ${38 + k * 2}%)` }));
  }
  const x = (c.wealth_percentile / 100) * W;
  svg.append(s('path', { d: `M${x - 6},4 L${x + 6},4 L${x},13 Z`, class: 'marker' }));
  svg.append(s('text', { x: 0, y: 44 }, money(q[0], 0)));
  svg.append(s('text', { x: W / 2, y: 44, 'text-anchor': 'middle' }, t('median {m}', { m: money(q[5], 0) })));
  svg.append(s('text', { x: W, y: 44, 'text-anchor': 'end' }, money(q[10], 0)));
  const wrap = h('div', {});
  wrap.append(svg);
  return wrap;
}

function moneyBars(c: AgentCard): HTMLElement {
  const rows: [string, number, string][] = [
    ['Monthly pay', c.income_month_cents, 'pay'],
    [c.housing.includes('mortgage') ? 'Mortgage (household)' : 'Rent (household)', c.rent_cents, 'rent'],
  ];
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return h(
    'div',
    { class: 'pbars' },
    ...rows.map(([label, v, cls]) =>
      h('div', { class: 'pbar' }, h('span', {}, t(label)), h('div', { class: 'need-bar' }, h('div', { class: `pfill ${cls}`, style: `width:${(v / max) * 100}%` })), h('span', { class: 'need-val' }, money(v, 0))),
    ),
  );
}

const GENERATIONS: [string, string[]][] = [
  ['Grandparents', ['grandmother', 'grandfather']],
  ['Parents', ['mother', 'father']],
  ['Partner, siblings and household', ['wife', 'husband', 'partner', 'sister', 'brother', 'sibling', 'household']],
  ['Children', ['daughter', 'son', 'adopted daughter', 'adopted son']],
  ['Grandchildren', ['granddaughter', 'grandson']],
];

function personChip(r: { id: number; name: string; relation: string; age: number }, onPerson: (id: number) => void): HTMLElement {
  const b = h('button', { class: 'pchip' }, h('b', {}, r.name), h('span', { class: 'muted' }, ` ${tc(r.relation)}, ${r.age}`));
  b.addEventListener('click', () => onPerson(r.id));
  return b;
}

function familyTree(c: AgentCard, onPerson: (id: number) => void): HTMLElement {
  if (!c.family.length) return h('p', { class: 'muted' }, t(c.visitor ? 'Their family lives in another town.' : 'No family in town.'));
  const rows: HTMLElement[] = [];
  for (const [label, rels] of GENERATIONS) {
    const people = c.family.filter((r) => rels.includes(r.relation));
    const me = label.startsWith('Partner') ? h('span', { class: 'pchip me' }, h('b', {}, c.name.split(' ')[0]), h('span', { class: 'muted' }, t(' (them)'))) : null;
    if (!people.length && !me) continue;
    rows.push(h('div', { class: 'pgen' }, h('div', { class: 'pgen-label' }, t(label)), h('div', { class: 'pgen-people' }, me, ...people.map((r) => personChip(r, onPerson)))));
  }
  return h('div', { class: 'ptree' }, ...rows);
}

export function renderProfile(el: HTMLElement, c: AgentCard, look: Appearance | null, history: Sample[], tick: number, following: boolean, act: ProfileActions) {
  const follow = h('button', { class: following ? 'btn active' : 'btn' }, t(following ? 'Following' : 'Follow on the map'));
  follow.addEventListener('click', act.onFollow);
  const close = h('button', { class: 'btn icon', 'aria-label': t('Close') }, '✕');
  close.addEventListener('click', act.onClose);
  const money0 = history.length > 1 ? history[0].money : null;
  const moneyValues = history.map((x) => x.money);
  const ill = c.health !== 'Healthy';
  el.replaceChildren(
    h(
      'header',
      { class: 'phead' },
      portrait(look),
      h(
        'div',
        { class: 'pid' },
        h('h2', {}, c.name),
        h('div', { class: 'muted' }, `${t('{age} years old', { age: c.age })} · ${t('born {d}', { d: tc(c.birthday) })} · ${t(c.female ? 'woman' : 'man')}${c.visitor ? ` · ${t('visitor')}` : ''}`),
        h('div', { class: 'pocc' }, gendered(tc(c.occupation), c.female), c.workplace !== '—' ? h('span', { class: 'muted' }, t(' at {p}', { p: tc(c.workplace) })) : null),
        h('p', { class: 'doing' }, h('b', {}, t('Now: ')), gendered(tc(c.doing), c.female), c.place && c.place !== 'on the road' ? h('span', { class: 'muted' }, ` · ${tc(c.place)}`) : null),
      ),
      h('div', { class: 'pactions' }, follow, close),
    ),
    ...(c.notes.length ? [h('p', { class: 'notes' }, ...c.notes.map((n) => h('span', { class: 'chip' }, gendered(tc(n), c.female))))] : []),
    h(
      'div',
      { class: 'pgrid' },
      card(
        'At a glance',
        'facts-card',
        h(
          'dl',
          { class: 'facts' },
          h('dt', {}, t('Home')), h('dd', {}, tc(c.home)),
          h('dt', {}, t('Housing')), h('dd', {}, tc(c.housing) + (c.rent_arrears > 0 ? t(c.rent_arrears > 1 ? ' ({n} months behind)' : ' ({n} month behind)', { n: c.rent_arrears }) : '')),
          h('dt', {}, t('Relationship')), h('dd', {}, gendered(tc(c.relationship), c.female)),
          h('dt', {}, t('Education')), h('dd', {}, gendered(tc(c.education), c.female)),
          h('dt', {}, t('Health')), h('dd', { class: ill ? 'neg' : '' }, gendered(tc(c.health), c.female)),
          h('dt', {}, t('Agenda')), h('dd', {}, tc(c.schedule)),
          c.businesses.length ? h('dt', {}, t('Owns')) : null,
          c.businesses.length ? h('dd', {}, c.businesses.map(tc).join(', ')) : null,
        ),
      ),
      card(
        'Money',
        'money-card',
        h(
          'div',
          { class: 'pbig' },
          h('div', {}, h('div', { class: `pbig-v ${c.money_cents < 0 ? 'neg' : ''}` }, money(c.money_cents, 0)), h('div', { class: 'muted' }, t('savings'))),
          h('div', {}, h('div', { class: 'pbig-v' }, c.wage_per_shift_cents ? money(c.wage_per_shift_cents, 0) : '—'), h('div', { class: 'muted' }, t('pay per shift'))),
          money0 !== null ? h('div', {}, h('div', { class: `pbig-v ${c.money_cents - money0 < 0 ? 'neg' : 'pos'}` }, `${c.money_cents - money0 >= 0 ? '+' : ''}${money(c.money_cents - money0, 0)}`), h('div', { class: 'muted' }, t('since you opened it'))) : null,
        ),
        moneyBars(c),
        moneyValues.length > 1 ? h('div', { class: 'pspark-row' }, h('span', { class: 'muted' }, t('Savings while watching ')), sparkline(moneyValues, Math.min(...moneyValues), Math.max(...moneyValues) + 1, 160, 28)) : null,
        h('h4', {}, t('Richer than {p}% of the adults in town', { p: c.wealth_percentile })),
        wealthStrip(c),
      ),
      card('Needs', 'needs-card', needsChart(c, history), history.length < 2 ? h('p', { class: 'muted small' }, t('Keep this open to see how their needs change.')) : null),
      card('Personality', 'radar-card', radar(c.traits)),
      card('A usual week', 'week-card', weekChart(c.week, tick)),
      card('Family', 'family-card', familyTree(c, act.onPerson)),
      card('Friends', 'friends-card', c.friends.length ? h('div', { class: 'pgen-people' }, ...c.friends.map((f) => personChip(f, act.onPerson))) : h('p', { class: 'muted' }, t('No close friends yet.'))),
      card('Diary', 'diary-card', c.journal.length ? h('ol', { class: 'ptimeline' }, ...c.journal.map((j) => h('li', {}, h('span', { class: 'when' }, tc(j.when)), h('span', {}, gendered(tc(j.text), c.female))))) : h('p', { class: 'muted' }, t('Nothing written yet.'))),
    ),
  );
}
