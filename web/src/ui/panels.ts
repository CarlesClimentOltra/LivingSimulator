// DOM panels: person card, building card, city stats and the newspaper. Read-only.

import { t, tc, num, locale, gendered } from '../i18n';

export interface AgentCard {
  id: number;
  region: number;
  name: string;
  age: number;
  female: boolean;
  visitor: boolean;
  home: string;
  occupation: string;
  workplace: string;
  schedule: string;
  doing: string;
  place: string;
  needs: [string, number][];
  money_cents: number;
  family: { id: number; name: string; relation: string; age: number }[];
  journal: { tick: number; when: string; text: string }[];
  housing: string;
  rent_cents: number;
  rent_arrears: number;
  businesses: string[];
  education: string;
  relationship: string;
  health: string;
  notes: string[];
  birthday: string;
  traits: [string, number][];
  friends: { id: number; name: string; relation: string; age: number }[];
  /** 7 rows (Monday first) of 48 half hours: 'S' asleep, 'W' work/school, '.' free. */
  week: string[];
  wage_per_shift_cents: number;
  income_month_cents: number;
  town_wealth: number[];
  wealth_percentile: number;
}

export interface DemoSample {
  tick: number;
  population: number;
  births: number;
  deaths: number;
  marriages: number;
  immigrants: number;
  emigrants: number;
  ill: number;
  commuters_out: number;
  commuters_in: number;
}

export interface DemographyStats {
  pyramid: [number, number][];
  average_age: number;
  births_30d: number;
  deaths_30d: number;
  marriages_30d: number;
  arrivals_30d: number;
  departures_30d: number;
  ill: number;
  pregnant: number;
  couples: number;
  commuters_out: number;
  commuters_in: number;
  university_graduates: number;
  history: DemoSample[];
}

export interface FirmInfo {
  kind: string;
  open: boolean;
  owner: string;
  cash_cents: number;
  price: string;
  stock: number;
  staff: number;
  positions: number;
  revenue_yesterday_cents: number;
  costs_yesterday_cents: number;
  customers_yesterday: number;
}

export interface DaySample {
  tick: number;
  food_price: number;
  unemployment_permille: number;
  treasury: number;
  avg_savings: number;
  output: number;
  avg_rent: number;
  firms_open: number;
  firms_closed: number;
  income_tax_permille: number;
}

export interface EconomyStats {
  treasury_cents: number;
  income_tax_permille: number;
  sales_tax_permille: number;
  unemployment_permille: number;
  food_price_cents: number;
  avg_rent_cents: number;
  firms_open: number;
  firms_closed: number;
  owners: number;
  renters: number;
  output_cents: number;
  exports_cents: number;
  imports_cents: number;
  rent_paid_cents: number;
  hires: number;
  layoffs: number;
  history: DaySample[];
}

export interface BuildingCard {
  id: number;
  name: string;
  kind: string;
  floors: number;
  dwellings: number;
  present: number;
  occupants: [number, string][];
  firm: FirmInfo | null;
  site: SiteInfo | null;
  landlord: string | null;
}

export interface SiteInfo {
  building: string;
  phase: string;
  progress_permille: number;
  phase_permille: number;
  funder: string;
  builder: string;
  days: number;
  cost_cents: number;
  workers_here: number;
}

export interface ConstructionStats {
  open: { site: number; what: string; phase: string; progress_permille: number; funder: string; days: number }[];
  started: number;
  finished: number;
  streets: number;
  units_yesterday: number;
  map_tiles: number;
}

export interface TechStats {
  points_per_day: number;
  researchers: number;
  tree: { id: string; name: string; description: string; cost_points: number; status: string; progress_permille: number; requires: string[]; when: string }[];
  history: number[];
}

export interface SafetyStats {
  by_crime_30d: [string, number][];
  solved_30d: number;
  convictions_30d: number;
  inmates: number;
  inmates_from_elsewhere: number;
  officers: number;
  safety: number;
  recent: { building: number; what: string; place: string; when: string; status: string }[];
  history: { tick: number; incidents: number; solved: number; inmates: number; safety: number }[];
}

export interface Stats {
  name: string;
  population: number;
  households: number;
  buildings: number;
  employed: number;
  unemployed: number;
  students: number;
  children: number;
  retired: number;
  visitors: number;
  away: number;
  travelling: number;
  by_activity: [string, number][];
  avg_needs: [string, number][];
  avg_money_cents: number;
  trips_yesterday: number;
  meals_out_yesterday: number;
  groceries_yesterday: number;
  shelves_empty_yesterday: number;
  wages_yesterday_cents: number;
  economy: EconomyStats;
  demography: DemographyStats;
  construction: ConstructionStats;
  safety?: SafetyStats;
  technology?: TechStats;
}

export interface NewsLine {
  tick: number;
  when: string;
  headline: string;
  body: string;
}

type Child = Node | string | null | undefined | false;

export function h(tag: string, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function money(cents: number, decimals = 2): string {
  const v = Math.abs(cents / 100).toLocaleString(locale(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${cents < 0 ? '-' : ''}$${v}`;
}

const FIRM_KINDS: Record<string, string> = {
  Public: 'Public service',
  Shop: 'Shop',
  FoodService: 'Restaurant / café',
  Leisure: 'Leisure',
  Farm: 'Farm',
  Factory: 'Factory',
  Warehouse: 'Warehouse',
  Office: 'Office',
  RealEstate: 'Real estate agency',
  Construction: 'Construction company',
};

/** Small inline SVG line chart. */
function sparkline(values: number[], format: (v: number) => string, color = '#64b5f6'): HTMLElement {
  const wrap = h('div', { class: 'spark' });
  if (values.length < 2) {
    wrap.append(h('span', { class: 'muted' }, t('Not enough data yet.')));
    return wrap;
  }
  const w = 280;
  const hgt = 46;
  const pad = 3;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => `${(pad + (i / (values.length - 1)) * (w - 2 * pad)).toFixed(1)},${(hgt - pad - ((v - min) / span) * (hgt - 2 * pad)).toFixed(1)}`)
    .join(' ');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('class', 'spark-svg');
  const line = document.createElementNS(ns, 'polyline');
  line.setAttribute('points', pts);
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', color);
  line.setAttribute('stroke-width', '2');
  line.setAttribute('stroke-linejoin', 'round');
  svg.append(line);
  wrap.append(
    svg,
    h('div', { class: 'spark-range' }, h('span', {}, `${t('min')} ${format(min)}`), h('span', {}, `${t('now')} ${format(values[values.length - 1])}`), h('span', {}, `${t('max')} ${format(max)}`)),
  );
  return wrap;
}

function bar(label: string, value: number): HTMLElement {
  const pct = Math.round(value / 100);
  const cls = pct < 25 ? 'low' : pct < 55 ? 'mid' : 'high';
  return h('div', { class: 'need' }, h('span', { class: 'need-label' }, tc(label)), h('div', { class: 'need-bar' }, h('div', { class: `need-fill ${cls}`, style: `width:${pct}%` })), h('span', { class: 'need-val' }, `${pct}`));
}

export function renderAgentCard(el: HTMLElement, c: AgentCard, onRelative: (id: number) => void, following: boolean, onFollow: () => void, onDetails?: () => void) {
  const fam = c.family.length
    ? h(
        'ul',
        { class: 'family' },
        ...c.family.map((r) => {
          const a = h('a', { href: '#' }, r.name);
          a.addEventListener('click', (e) => {
            e.preventDefault();
            onRelative(r.id);
          });
          return h('li', {}, a, ` — ${tc(r.relation)}, ${r.age}`);
        }),
      )
    : h('p', { class: 'muted' }, t(c.visitor ? 'Family lives in another town.' : 'Lives alone.'));
  const follow = h('button', { class: following ? 'btn active' : 'btn' }, t(following ? 'Following' : 'Follow'));
  follow.addEventListener('click', onFollow);
  const details = onDetails ? h('button', { class: 'btn primary wide' }, t('Full profile ›')) : null;
  details?.addEventListener('click', onDetails!);
  el.replaceChildren(
    h('div', { class: 'card-head' }, h('div', { class: `avatar ${c.female ? 'f' : 'm'}` }, c.name.slice(0, 1)), h('div', {}, h('h2', {}, c.name), h('div', { class: 'muted' }, t('{age} years · {occupation}', { age: c.age, occupation: gendered(tc(c.occupation), c.female) }))), follow),
    ...(details ? [details] : []),
    h('p', { class: 'doing' }, h('b', {}, t('Now: ')), gendered(tc(c.doing), c.female), c.place && c.place !== 'on the road' ? h('span', { class: 'muted' }, ` · ${tc(c.place)}`) : null),
    h(
      'dl',
      { class: 'facts' },
      h('dt', {}, t('Home')), h('dd', {}, tc(c.home)),
      h('dt', {}, t('Work / school')), h('dd', {}, tc(c.workplace)),
      h('dt', {}, t('Agenda')), h('dd', {}, tc(c.schedule)),
      h('dt', {}, t('Money')), h('dd', {}, money(c.money_cents)),
      h('dt', {}, t('Family')), h('dd', {}, gendered(tc(c.relationship), c.female)),
      h('dt', {}, t('Education')), h('dd', {}, gendered(tc(c.education), c.female)),
      h('dt', {}, t('Health')), h('dd', { class: c.health === 'Healthy' ? '' : 'neg' }, gendered(tc(c.health), c.female)),
      h('dt', {}, t('Housing')), h('dd', {}, tc(c.housing) + (c.rent_arrears > 0 ? t(c.rent_arrears > 1 ? ' ({n} months behind)' : ' ({n} month behind)', { n: c.rent_arrears }) : '')),
      c.businesses.length ? h('dt', {}, t('Owns')) : null,
      c.businesses.length ? h('dd', {}, c.businesses.map(tc).join(', ')) : null,
    ),
    h('p', { class: 'notes' }, ...c.notes.map((n) => h('span', { class: 'chip' }, gendered(tc(n), c.female)))),
    h('h3', {}, t('Needs')),
    h('div', { class: 'needs' }, ...c.needs.map(([n, v]) => bar(n, v))),
    h('h3', {}, t('Family')),
    fam,
    h('h3', {}, t('Diary')),
    h('ol', { class: 'journal' }, ...c.journal.map((j) => h('li', {}, h('span', { class: 'when' }, tc(j.when)), ' ', gendered(tc(j.text), c.female)))),
  );
}

export function renderBuildingCard(el: HTMLElement, b: BuildingCard, onPerson: (id: number) => void) {
  const f = b.firm;
  const stocked = f !== null && (f.stock > 0 || ['Shop', 'Warehouse', 'Farm', 'FoodService'].includes(f.kind));
  const firm = f
    ? [
        h('h3', {}, t(FIRM_KINDS[f.kind] ?? f.kind)),
        f.open ? null : h('p', { class: 'warn' }, t('Closed: the business went bankrupt and is waiting for a new owner.')),
        h(
          'dl',
          { class: 'facts' },
          h('dt', {}, t('Owner')),
          h('dd', {}, tc(f.owner)),
          f.kind !== 'Public' ? h('dt', {}, t('Cash')) : null,
          f.kind !== 'Public' ? h('dd', { class: f.cash_cents < 0 ? 'neg' : '' }, money(f.cash_cents)) : null,
          f.price !== '—' ? h('dt', {}, t('Price')) : null,
          f.price !== '—' ? h('dd', {}, tc(f.price)) : null,
          stocked ? h('dt', {}, t('Stock')) : null,
          stocked ? h('dd', {}, t('{n} meals', { n: num(f.stock) })) : null,
          h('dt', {}, t('Staff')),
          h('dd', {}, t('{a} of {b} positions', { a: f.staff, b: f.positions })),
          f.kind !== 'Public' ? h('dt', {}, t('Yesterday')) : null,
          f.kind !== 'Public'
            ? h(
                'dd',
                { class: f.revenue_yesterday_cents - f.costs_yesterday_cents < 0 ? 'neg' : 'pos' },
                t('{a} in, {b} out', { a: money(f.revenue_yesterday_cents, 0), b: money(f.costs_yesterday_cents, 0) }) + (f.customers_yesterday ? t(' · {n} customers', { n: f.customers_yesterday }) : ''),
              )
            : null,
        ),
      ]
    : [];
  const site = b.site;
  const works = site
    ? [
        h('h3', {}, t('Building a new {what}', { what: tc(site.building.toLowerCase()) })),
        h('div', { class: 'progress' }, h('div', { style: `width:${site.progress_permille / 10}%` })),
        h(
          'dl',
          { class: 'facts' },
          h('dt', {}, t('Now')),
          h('dd', {}, tc(site.phase) + (site.phase_permille ? ` (${Math.round(site.phase_permille / 10)}%)` : '')),
          h('dt', {}, t('Overall')),
          h('dd', {}, t(site.days === 1 ? '{p}% · {n} day of works' : '{p}% · {n} days of works', { p: Math.round(site.progress_permille / 10), n: site.days })),
          h('dt', {}, t('Paid by')),
          h('dd', {}, tc(site.funder)),
          h('dt', {}, t('Built by')),
          h('dd', {}, tc(site.builder)),
          h('dt', {}, t('Budget')),
          h('dd', {}, money(site.cost_cents, 0)),
          h('dt', {}, t('Workers')),
          h('dd', {}, t('{n} on site now', { n: site.workers_here })),
        ),
      ]
    : [];
  const owner = b.landlord ? h('p', { class: 'muted' }, t('Homes let by {p}.', { p: tc(b.landlord) })) : null;
  const meta = site
    ? t('Construction site')
    : `${tc(b.kind)} · ${t(b.floors > 1 ? '{n} floors' : '{n} floor', { n: b.floors })}${b.dwellings ? ` · ${t(b.dwellings > 1 ? '{n} homes' : '{n} home', { n: b.dwellings })}` : ''} · ${t('{n} inside', { n: b.present })}`;
  el.replaceChildren(
    ...([
      h('div', { class: 'card-head' }, h('div', { class: 'avatar b' }, '⌂'), h('div', {}, h('h2', {}, tc(b.name)), h('div', { class: 'muted' }, meta))),
      ...works,
      owner,
      ...firm,
      h('h3', {}, t(site ? 'On site now' : 'Inside now')),
      b.occupants.length
        ? h(
            'ul',
            { class: 'family' },
            ...b.occupants.map(([id, name]) => {
              const a = h('a', { href: '#' }, name);
              a.addEventListener('click', (e) => {
                e.preventDefault();
                onPerson(id);
              });
              return h('li', {}, a);
            }),
          )
        : h('p', { class: 'muted' }, t('Nobody is here right now.')),
    ].filter(Boolean) as HTMLElement[]),
  );
}

function stat(label: string, value: string | number): HTMLElement {
  return h('div', { class: 'stat' }, h('div', { class: 'stat-v' }, typeof value === 'number' ? num(value) : value), h('div', { class: 'stat-l' }, t(label)));
}

export function renderStats(el: HTMLElement, s: Stats, history: string[] = []) {
  const top = s.by_activity.slice(0, 8);
  const max = Math.max(1, ...top.map(([, n]) => n));
  el.replaceChildren(
    h('h2', {}, s.name),
    ...(history.length ? [h('p', { class: 'muted small town-history' }, history.join(' · '))] : []),
    h(
      'div',
      { class: 'stats-grid' },
      stat('inhabitants', s.population),
      stat('households', s.households),
      stat('employed', s.employed),
      stat('job seekers', s.unemployed),
      stat('children', s.children),
      stat('retired', s.retired),
      stat('on the move', s.travelling),
      stat('visitors', s.visitors),
    ),
    h('h3', {}, t('Right now')),
    h('div', { class: 'acts' }, ...top.map(([a, n]) => h('div', { class: 'act' }, h('span', {}, tc(a)), h('div', { class: 'act-bar' }, h('div', { style: `width:${(n / max) * 100}%` })), h('span', { class: 'act-n' }, num(n))))),
    h('h3', {}, t('Average needs')),
    h('div', { class: 'needs' }, ...s.avg_needs.map(([n, v]) => bar(n, v))),
    h('h3', {}, t('Yesterday')),
    h(
      'div',
      { class: 'stats-grid' },
      stat('trips', s.trips_yesterday),
      stat('meals out', s.meals_out_yesterday),
      stat('grocery runs', s.groceries_yesterday),
      stat('empty shelves', s.shelves_empty_yesterday),
      stat('wages paid', money(s.wages_yesterday_cents, 0)),
      stat('avg savings', money(s.avg_money_cents, 0)),
    ),
    ...techSection(s.technology),
    ...safetySection(s.safety),
    ...economySection(s.economy),
    ...demographySection(s.demography),
  );
}

/** Building sites elsewhere, from the summaries of the other towns. */
export interface OtherWorks {
  name: string;
  sites: number;
  go: () => void;
}

/** The "Works" tab: what is being built in this town, and where else. */
export function renderWorks(el: HTMLElement, s: Stats, others: OtherWorks[]) {
  const rows = others.map((o) => {
    const a = h('a', { href: '#' }, o.name);
    a.addEventListener('click', (e) => {
      e.preventDefault();
      o.go();
    });
    return h('div', { class: 'act' }, a, h('span', { class: 'act-n' }, o.sites === 1 ? t('1 building site') : t('{n} building sites', { n: o.sites })));
  });
  el.replaceChildren(
    h('h2', {}, s.name),
    ...constructionSection(s.construction),
    ...(rows.length ? [h('h3', {}, t('Other towns')), h('div', { class: 'acts' }, ...rows)] : []),
  );
}

let onSite: ((building: number) => void) | null = null;
/** Called when a construction project is clicked in the stats panel. */
export function setSiteHandler(f: (building: number) => void) {
  onSite = f;
}

function techSection(tree: TechStats | undefined): HTMLElement[] {
  if (!tree) return [];
  const icon: Record<string, string> = { known: '✓', researching: '⚗', adopting: '⇄', available: '○', locked: '·' };
  const label: Record<string, string> = {
    known: 'known',
    researching: 'being researched',
    adopting: 'arriving from a neighbouring town',
    available: 'can be researched',
    locked: 'needs',
  };
  const rows = tree.tree.map((x) =>
    h(
      'div',
      { class: `tech ${x.status}` },
      h('div', { class: 'tech-head' }, h('span', { class: 'tech-icon' }, icon[x.status] ?? ''), h('strong', {}, tc(x.name))),
      x.status === 'researching' ? h('div', { class: 'progress' }, h('div', { style: `width:${x.progress_permille / 10}%` })) : null,
      h(
        'div',
        { class: 'muted small' },
        x.status === 'locked' ? t('needs {x}', { x: x.requires.map(tc).join(t(' and ')) }) : t(label[x.status]) + (x.when ? ` · ${tc(x.when)}` : '') + (x.status === 'researching' ? ` · ${Math.round(x.progress_permille / 10)}%` : ''),
      ),
      h('div', { class: 'small' }, tc(x.description)),
    ),
  );
  const known = tree.tree.filter((x) => x.status === 'known').length;
  return [
    h('h3', {}, t('Technology')),
    h(
      'div',
      { class: 'stats-grid' },
      stat('known', t('{a} of {b}', { a: known, b: tree.tree.length })),
      stat('research points / day', tree.points_per_day),
      stat('researchers', tree.researchers),
    ),
    tree.researchers === 0 ? h('p', { class: 'muted small' }, t('No university or research lab here: new technology arrives from neighbouring towns.')) : null,
    ...rows,
  ].filter(Boolean) as HTMLElement[];
}

function safetySection(s: SafetyStats | undefined): HTMLElement[] {
  if (!s) return [];
  const total = s.by_crime_30d.reduce((a, [, n]) => a + n, 0);
  const rows = s.recent.map((x) => {
    const place = h('a', { href: '#' }, tc(x.place));
    place.addEventListener('click', (e) => {
      e.preventDefault();
      onSite?.(x.building);
    });
    return h('div', { class: 'incident' }, h('div', {}, h('strong', {}, tc(x.what)), t(' at {p}', { p: '' }), place), h('div', { class: 'muted small' }, `${tc(x.when)} · ${tc(x.status)}`));
  });
  return [
    h('h3', {}, t('Safety (30 days)')),
    h(
      'div',
      { class: 'stats-grid' },
      stat('incidents', total),
      stat('solved', s.solved_30d),
      stat('convictions', s.convictions_30d),
      stat('in jail', s.inmates + s.inmates_from_elsewhere),
      stat('police officers', s.officers),
      stat('feeling safe', `${Math.round(s.safety / 10)}%`),
    ),
    h('div', { class: 'acts' }, ...s.by_crime_30d.map(([n, v]) => h('div', { class: 'act' }, h('span', {}, tc(n)), h('span', { class: 'act-n' }, String(v))))),
    h('h3', {}, t('Incidents per day')),
    sparkline(s.history.map((x) => x.incidents), (v) => String(v), '#ff8a65'),
    h('h3', {}, t('Police log')),
    ...(rows.length ? rows : [h('p', { class: 'muted' }, t('A quiet town: nothing to report.'))]),
  ];
}

function constructionSection(c: ConstructionStats | undefined): HTMLElement[] {
  if (!c) return [];
  const rows = c.open.map((p) => {
    const name = p.site !== 0xffffffff ? h('a', { href: '#' }, tc(p.what)) : h('span', {}, tc(p.what));
    if (p.site !== 0xffffffff) {
      name.addEventListener('click', (e) => {
        e.preventDefault();
        onSite?.(p.site);
      });
    }
    return h(
      'div',
      { class: 'project' },
      h('div', { class: 'project-head' }, name, h('span', { class: 'muted' }, `${Math.round(p.progress_permille / 10)}%`)),
      h('div', { class: 'progress' }, h('div', { style: `width:${p.progress_permille / 10}%` })),
      h('div', { class: 'muted small' }, `${tc(p.phase)} · ${tc(p.funder)} · ${t('day {n}', { n: p.days + 1 })}`),
    );
  });
  return [
    h('h3', {}, t('Construction')),
    h(
      'div',
      { class: 'stats-grid' },
      stat('under way', c.open.length),
      stat('finished', c.finished),
      stat('new streets', c.streets),
      stat('builder shifts yesterday', c.units_yesterday),
    ),
    ...(rows.length ? rows : [h('p', { class: 'muted' }, t('Nothing is being built right now: the town has what it needs.'))]),
  ];
}

export function renderNews(el: HTMLElement, cityName: string, news: NewsLine[]) {
  el.replaceChildren(
    h('div', { class: 'paper-title' }, t('The {city} Chronicle', { city: cityName })),
    ...news.slice(0, 20).map((n) => h('article', { class: 'news' }, h('div', { class: 'when' }, tc(n.when)), h('h4', {}, tc(n.headline)), h('p', {}, tc(n.body)))),
  );
}

function economySection(e: EconomyStats): HTMLElement[] {
  const hist = e.history;
  const pct = (p: number) => `${num(p / 10, 1)}%`;
  return [
    h('h3', {}, t('Economy')),
    h(
      'div',
      { class: 'stats-grid' },
      stat('unemployment', pct(e.unemployment_permille)),
      stat('meal at the shop', money(e.food_price_cents)),
      stat('average rent', money(e.avg_rent_cents, 0)),
      stat('town treasury', money(e.treasury_cents, 0)),
      stat('income tax', pct(e.income_tax_permille)),
      stat('sales tax', pct(e.sales_tax_permille)),
      stat('businesses open', e.firms_open),
      stat('closed (bankrupt)', e.firms_closed),
      stat('homeowners', e.owners),
      stat('renting', e.renters),
      stat('exports yesterday', money(e.exports_cents, 0)),
      stat('imports yesterday', money(e.imports_cents, 0)),
      stat('hired yesterday', e.hires),
      stat('laid off yesterday', e.layoffs),
    ),
    h('h3', {}, t('Unemployment (60 days)')),
    sparkline(hist.map((d) => d.unemployment_permille), pct, '#e57373'),
    h('h3', {}, t('Price of a meal')),
    sparkline(hist.map((d) => d.food_price), (v) => money(v), '#ffb74d'),
    h('h3', {}, t('Town treasury')),
    sparkline(hist.map((d) => d.treasury), (v) => money(v, 0), '#81c784'),
    h('h3', {}, t('Output (firms + public wages)')),
    sparkline(hist.map((d) => d.output), (v) => money(v, 0), '#64b5f6'),
  ];
}

function pyramid(bands: [number, number][]): HTMLElement {
  const max = Math.max(1, ...bands.flatMap(([m, f]) => [m, f]));
  const rows = bands
    .map(([m, f], i) => {
      const label = i === bands.length - 1 ? `${i * 5}+` : `${i * 5}–${i * 5 + 4}`;
      return h(
        'div',
        { class: 'pyr-row' },
        h('div', { class: 'pyr-bar m' }, h('div', { style: `width:${(m / max) * 100}%` })),
        h('span', { class: 'pyr-age' }, label),
        h('div', { class: 'pyr-bar f' }, h('div', { style: `width:${(f / max) * 100}%` })),
      );
    })
    .reverse();
  return h('div', { class: 'pyramid' }, h('div', { class: 'pyr-legend' }, h('span', {}, t('♂ men')), h('span', {}, t('women ♀'))), ...rows);
}

function demographySection(d: DemographyStats): HTMLElement[] {
  return [
    h('h3', {}, t('People')),
    h(
      'div',
      { class: 'stats-grid' },
      stat('average age', d.average_age),
      stat('couples', d.couples),
      stat('births (30 days)', d.births_30d),
      stat('deaths (30 days)', d.deaths_30d),
      stat('weddings (30 days)', d.marriages_30d),
      stat('expecting a baby', d.pregnant),
      stat('arrived (30 days)', d.arrivals_30d),
      stat('left (30 days)', d.departures_30d),
      stat('ill right now', d.ill),
      stat('university graduates', d.university_graduates),
      stat('commute out', d.commuters_out),
      stat('commute in', d.commuters_in),
    ),
    h('h3', {}, t('Population pyramid')),
    pyramid(d.pyramid),
    h('h3', {}, t('Population (60 days)')),
    sparkline(d.history.map((x) => x.population), (v) => num(v), '#ba68c8'),
  ];
}
