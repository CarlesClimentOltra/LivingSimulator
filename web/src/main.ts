// Living Simulator — browser entry point. The visitor can only watch: move the camera,
// follow someone and read their card. Nothing here can change the world.

import * as THREE from 'three';
import './style.css';
import { terrain } from './render/terrain';
import { City, type Content } from './render/city';
import { appearance, People } from './render/people';
import { Stage } from './render/scene';
import { AGENT_STRIDE, A_INFO, type FromWorker, type Manifest, type RegionStatic, type ToWorker } from './sim/protocol';
import { date, formatClock, MONTHS, tickAt, WEEKDAYS } from './sim/time';
import { getLang, LANGS, num, onLang, setLang, t, tc, type Lang } from './i18n';
import * as es from './i18n/es';

/** `t` is shadowed by the time inside frame(). */
const tr = t;
import { weatherAt, weatherLabel } from './sim/weather';
import { grassTint, Precipitation, WEATHER_UNIFORMS } from './render/weather';

const precipitation = new Precipitation();
import { h, renderAgentCard, renderBuildingCard, renderNews, renderStats, renderWorks, setSiteHandler, type AgentCard, type OtherWorks, type BuildingCard, type NewsLine, type Stats } from './ui/panels';
import { renderProfile, type Sample } from './ui/profile';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const stage = new Stage($('view'));
const worker = new Worker(new URL('./sim/worker.ts', import.meta.url), { type: 'module' });
let manifest: Manifest;
let city: City;
let people: People;
let statics: RegionStatic[] = [];
let simTick = 0;
let catchingUp = false;
let selected: { region: number; agent: number } | null = null;
let following = false;
/** The town being watched (region id). */
let activeId = 0;
let reqId = 0;
const pending = new Map<number, (json: string) => void>();

type Request = Extract<ToWorker, { req: number }>;
type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

function ask<T>(msg: DistributiveOmit<Request, 'req'>): Promise<T> {
  const req = ++reqId;
  return new Promise((resolve) => {
    pending.set(req, (json) => resolve(JSON.parse(json) as T));
    worker.postMessage({ ...msg, req } as ToWorker);
  });
}

/** The last notice from the worker, in English (re-translated when the language changes). */
let notice = '';

worker.onmessage = (ev: MessageEvent<FromWorker>) => {
  const m = ev.data;
  switch (m.type) {
    case 'progress': {
      $('load-label').textContent = tc(m.label);
      ($('load-bar').firstElementChild as HTMLElement).style.width = `${Math.round((m.done / Math.max(1, m.total)) * 100)}%`;
      break;
    }
    case 'ready':
      try {
        onReady(m.manifest, JSON.parse(m.content), m.regions);
      } catch (e) {
        console.error('onReady failed', e);
        $('load-label').textContent = t('Could not start the renderer: {e}', { e: String(e) });
      }
      break;
    case 'tick':
      people?.addRoutes(m.routes);
      for (const r of m.regions) {
        people?.setAgents(r.id, r.agents);
        const ri = statics.findIndex((s) => s.info.id === r.id);
        city?.setOccupancy(ri, r.occupancy);
        city?.setSites(ri, r.sites);
        city?.setIncidents(ri, r.incidents, r.tick);
        people?.setPatrols(r.id, r.patrols, r.buses, r.service);
        simTick = r.tick;
      }
      catchingUp = m.catchingUp;
      break;
    case 'static':
      if (!city) break;
      statics = m.regions;
      if (m.highways) {
        manifest.highways = m.highways;
        city.highways = m.highways;
      }
      if (m.meta) {
        manifest.regions = m.meta;
        city.setMeta(m.meta);
      }
      city.rebuild(m.regions);
      people.clearRoutes();
      buildTownBar();
      refreshSide();
      break;
    case 'busy':
      notice = m.message ?? '';
      $('notice').textContent = tc(notice);
      $('notice').classList.toggle('hidden', !m.message);
      break;
    case 'reply':
      pending.get(m.req)?.(m.json);
      pending.delete(m.req);
      break;
    case 'status':
      notice = m.message;
      $('notice').textContent = tc(notice);
      $('notice').classList.toggle('hidden', !m.stalled);
      break;
    case 'reload':
      $('load-label').textContent = t('{reason} Reloading…', { reason: tc(m.reason) });
      setTimeout(() => location.reload(), 4000);
      break;
    case 'error':
      console.error(m.message);
      $('load-label').textContent = t('Something went wrong: {e}', { e: m.message });
      break;
  }
};
// "#town=2" opens (and simulates) that town first.
const hashTown = Number(new URLSearchParams(location.hash.slice(1)).get('town') ?? '0') || 0;
worker.postMessage({ type: 'init', base: new URL('./world/', location.href).href, focus: hashTown } satisfies ToWorker);

function onReady(m: Manifest, content: Content, regions: RegionStatic[]) {
  manifest = m;
  statics = regions;
  city = new City(content, stage.night);
  city.highways = m.highways;
  city.setMeta(m.regions);
  city.build(regions);
  stage.scene.add(city.group);
  const total = m.regions.reduce((a, r) => a + r.population, 0);
  people = new People(content, city.regions, Math.max(4096, Math.ceil(total * 1.3)));
  stage.scene.add(people.group);
  stage.scene.add(marker);
  stage.scene.add(precipitation.group);
  // `?debug`: the renderer objects on window, for the console.
  if (new URLSearchParams(location.search).has('debug')) Object.assign(window, { ls: { stage, city, people, openProfile } });
  focusRegion(m.regions.some((r) => r.id === hashTown) ? hashTown : m.regions[0].id);
  // "#view=x,z,zoom" puts the camera somewhere exact (screenshots, links to a place).
  const view = new URLSearchParams(location.hash.slice(1)).get('view')?.split(',').map(Number);
  if (view && view.length === 3 && view.every(Number.isFinite)) {
    stage.lookAt(view[0], view[1]);
    stage.camera.zoom = view[2];
    stage.camera.updateProjectionMatrix();
  }
  buildTownBar();
  $('loading').classList.add('hidden');
  refreshSide();
  setInterval(refreshSide, 10_000);
  requestAnimationFrame(frame);
}

const staticOf = (id: number) => statics.find((s) => s.info.id === id);

function focusRegion(id: number) {
  const r = manifest.regions.find((x) => x.id === id);
  if (!r) return;
  setActive(id);
  stage.lookAt(r.origin[0] + r.size / 2, r.origin[1] + r.size / 2);
  following = false;
}

/** The town the side panel talks about (follows the camera; see `trackActive`). */
function setActive(id: number) {
  activeId = id;
  // Towns not simulated here start being simulated when the visitor goes there.
  if (!staticOf(id)?.live) worker.postMessage({ type: 'focus', region: id } satisfies ToWorker);
  if (!location.hash.includes('view=')) history.replaceState(null, '', id ? `#town=${id}` : location.pathname + location.search);
  const sel = document.querySelector<HTMLSelectElement>('#town-bar select');
  if (sel) sel.value = String(id);
  refreshSide();
}

/** When the camera wanders into another town, the panel switches to it. */
let lastTrack = 0;
function trackActive(now: number) {
  if (now - lastTrack < 800 || stage.camera.zoom < 0.45) return;
  lastTrack = now;
  const { x, z } = stage.target;
  const r = manifest.regions.find((m) => x >= m.origin[0] && x < m.origin[0] + m.size && z >= m.origin[1] && z < m.origin[1] + m.size);
  if (r && r.id !== activeId) setActive(r.id);
}

function showWorld() {
  const rs = manifest.regions;
  const minX = Math.min(...rs.map((r) => r.origin[0]));
  const maxX = Math.max(...rs.map((r) => r.origin[0] + r.size));
  const minZ = Math.min(...rs.map((r) => r.origin[1]));
  const maxZ = Math.max(...rs.map((r) => r.origin[1] + r.size));
  stage.lookAt((minX + maxX) / 2, (minZ + maxZ) / 2);
  // Fit every town (the camera shows roughly 1/zoom * 120 tiles across).
  stage.camera.zoom = Math.min(0.3, 130 / Math.max(maxX - minX, maxZ - minZ, 1));
  stage.camera.updateProjectionMatrix();
  following = false;
}

/** Town picker and world view, tucked inside the side panel (nothing over the map). */
function buildTownBar() {
  const el = $('town-bar');
  const sel = document.createElement('select');
  sel.className = 'btn';
  sel.setAttribute('aria-label', t('Town'));
  for (const r of [...manifest.regions].sort((a, b) => b.population - a.population)) {
    const o = document.createElement('option');
    o.value = String(r.id);
    o.textContent = `${r.name} · ${num(r.population)}`;
    sel.append(o);
  }
  sel.value = String(activeId);
  sel.addEventListener('change', () => focusRegion(Number(sel.value)));
  const world = document.createElement('button');
  world.className = 'btn';
  world.textContent = t('World');
  world.title = t('See every town');
  world.addEventListener('click', showWorld);
  el.replaceChildren(sel, world);
}

// ---------------------------------------------------------------- side panel

type SideTab = 'stats' | 'build' | 'news';
let sideTab: SideTab = 'stats';
document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    sideTab = b.dataset.tab as SideTab;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    refreshSide();
  }),
);
$('side-toggle').addEventListener('click', () => $('side').classList.toggle('collapsed'));
if (window.innerWidth < 720) $('side').classList.add('collapsed');

async function refreshSide() {
  if (!statics.length) return;
  const r = staticOf(activeId);
  const region = activeId;
  const name = manifest.regions.find((x) => x.id === activeId)?.name ?? '';
  if (!r?.live) {
    $('side-body').replaceChildren(h('h2', {}, name), h('p', { class: 'muted' }, t('Loading this town…')));
    return;
  }
  if (sideTab === 'stats') {
    const s = await ask<Stats | null>({ type: 'stats', region });
    if (s) renderStats($('side-body'), s, townHistory(activeId));
  } else if (sideTab === 'build') {
    const s = await ask<Stats | null>({ type: 'stats', region });
    if (s) renderWorks($('side-body'), s, otherWorks(activeId));
  } else {
    const n = await ask<NewsLine[] | null>({ type: 'news', region });
    if (n) renderNews($('side-body'), name, n);
  }
}

// ---------------------------------------------------------------- town history

/** A line about where the town comes from (shown under its name in the panel). */
function townHistory(id: number): string[] {
  const m = manifest.regions.find((r) => r.id === id);
  const sum = m?.summary;
  if (!sum) return [];
  const parent = sum.parent != null ? manifest.regions.find((r) => r.id === sum.parent)?.name : null;
  return [parent ? t('founded by settlers from {p}', { p: parent }) : '', sum.technologies ? t('{n} new technologies', { n: sum.technologies }) : ''].filter(Boolean);
}

/** Building sites in the other towns (from their summaries), to jump there. */
function otherWorks(id: number): OtherWorks[] {
  return manifest.regions
    .filter((m) => m.id !== id && (m.summary?.under_construction ?? 0) > 0)
    .sort((a, b) => (b.summary?.under_construction ?? 0) - (a.summary?.under_construction ?? 0))
    .map((m) => ({ name: m.name, sites: m.summary!.under_construction, go: () => focusRegion(m.id) }));
}

// ---------------------------------------------------------------- place names

/** Labels with the names of shops, cafés, schools… near the camera when zoomed in. */
const placeEls = new Map<string, HTMLElement>();
const placeV = new THREE.Vector3();
function updatePlaces() {
  const show = stage.camera.zoom > 2;
  $('places').classList.toggle('hidden', !show);
  if (!show) return;
  const rect = stage.renderer.domElement.getBoundingClientRect();
  const radius = 75 / stage.camera.zoom;
  const seen = new Set<string>();
  const shown: [number, number, number][] = [];
  for (const s of statics) {
    if (!s.names) continue;
    const [ox, oz] = s.info.origin;
    for (const [b, name] of s.names) {
      const o = b * 9;
      const x = ox + s.buildings[o + 1] + s.buildings[o + 3] / 2;
      const z = oz + s.buildings[o + 2] + s.buildings[o + 4] / 2;
      if (Math.abs(x - stage.target.x) > radius || Math.abs(z - stage.target.z) > radius) continue;
      const def = city.content.buildings[s.buildings[o]];
      terrain.place(x, (def.roof === 'None' ? 0.6 : 0.15 + def.floors * 0.36) + 0.6, z, placeV).project(stage.camera);
      const sx = ((placeV.x + 1) / 2) * rect.width;
      const sy = ((1 - placeV.y) / 2) * rect.height;
      if (Math.abs(placeV.x) > 1 || Math.abs(placeV.y) > 1) continue;
      const w = tc(name).length * 7 + 20;
      if (shown.some(([px, py, pw]) => Math.abs(px - sx) < (pw + w) / 2 && Math.abs(py - sy) < 24)) continue;
      shown.push([sx, sy, w]);
      const key = `${s.info.id}/${b}`;
      seen.add(key);
      let el = placeEls.get(key);
      if (!el) {
        el = h('div', { class: 'place-label' }, tc(name));
        $('places').append(el);
        placeEls.set(key, el);
      }
      el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%)`;
      if (shown.length > 40) break;
    }
  }
  for (const [k, el] of placeEls) {
    if (!seen.has(k)) {
      el.remove();
      placeEls.delete(k);
    }
  }
}

// Tell the worker where the camera looks, so it downloads the towns nearby in detail.
let lastView = { x: NaN, z: NaN, zoom: NaN, at: 0 };
function sendView(now: number) {
  if (now - lastView.at < 1000) return;
  const { x, z } = stage.target;
  const zoom = stage.camera.zoom;
  if (Math.hypot(x - lastView.x, z - lastView.z) < 150 && Math.abs(zoom - lastView.zoom) < lastView.zoom * 0.3) return;
  lastView = { x, z, zoom, at: now };
  // The view spans about 120/zoom tiles; load a little beyond it. Zoomed far out, towns
  // are only silhouettes (no detailed downloads).
  const r = zoom < 0.25 ? 0 : Math.min(1500, Math.max(600, 110 / zoom));
  worker.postMessage({ type: 'view', x, z, r } satisfies ToWorker);
}

/** A small percentage over every building site near the camera. */
const siteEls = new Map<string, HTMLElement>();
const siteV = new THREE.Vector3();
function updateSites() {
  const show = stage.camera.zoom > 0.7;
  $('sites').classList.toggle('hidden', !show);
  if (!show) return;
  const rect = stage.renderer.domElement.getBoundingClientRect();
  const seen = new Set<string>();
  for (const p of city.sitePoints()) {
    siteV.set(p.x, p.y, p.z).project(stage.camera);
    if (Math.abs(siteV.x) > 1.05 || Math.abs(siteV.y) > 1.05) continue;
    const key = `${p.region}/${p.building}`;
    seen.add(key);
    let el = siteEls.get(key);
    if (!el) {
      el = h('button', { class: 'site-label', title: t('Construction site') });
      el.addEventListener('click', () => openSite(p.region, p.building));
      $('sites').append(el);
      siteEls.set(key, el);
    }
    const txt = `${Math.round(p.permille / 10)}%`;
    if (el.textContent !== txt) el.textContent = txt;
    el.style.transform = `translate(${((siteV.x + 1) / 2) * rect.width}px, ${((1 - siteV.y) / 2) * rect.height}px) translate(-50%, -100%)`;
  }
  for (const [k, el] of siteEls) {
    if (!seen.has(k)) {
      el.remove();
      siteEls.delete(k);
    }
  }
}

// ---------------------------------------------------------------- cards and picking

const marker = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.35, 4).rotateX(Math.PI), new THREE.MeshBasicMaterial({ color: 0xffd54f }));
marker.visible = false;

// Samples of needs and money per person, taken while their card or profile is open
// (the simulation keeps no history per person).
const samples = new Map<string, Sample[]>();
function record(card: AgentCard) {
  const key = `${card.region}/${card.id}`;
  const list = samples.get(key) ?? [];
  if (!list.length || list[list.length - 1].tick !== simTick) {
    list.push({ tick: simTick, needs: card.needs.map(([, v]) => v), money: card.money_cents });
    if (list.length > 240) list.shift();
  }
  samples.set(key, list);
  return list;
}

async function openAgent(region: number, agent: number) {
  selected = { region, agent };
  const card = await ask<AgentCard | null>({ type: 'card', region, agent });
  if (!card) return closeCard();
  record(card);
  renderAgentCard(
    $('card-body'),
    card,
    (id) => openAgent(region, id),
    following,
    () => {
      following = !following;
      openAgent(region, agent);
    },
    () => openProfile(region, agent),
  );
  $('card').classList.remove('hidden');
}

// The full profile: a large window over the map.
const profile = h('div', { id: 'profile', class: 'hidden', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'profile-box' }));
document.body.append(profile);
profile.addEventListener('click', (e) => {
  if (e.target === profile) closeProfile();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !profile.classList.contains('hidden')) closeProfile();
});
function closeProfile() {
  profile.classList.add('hidden');
}
async function openProfile(region: number, agent: number) {
  const first = selected?.region !== region || selected?.agent !== agent || profile.classList.contains('hidden');
  selected = { region, agent };
  const card = await ask<AgentCard | null>({ type: 'card', region, agent });
  if (!card) {
    closeProfile();
    return closeCard();
  }
  const ri = statics.findIndex((s) => s.info.id === region);
  const arr = people?.agents(region);
  const look = arr && ri >= 0 ? appearance(agent, arr[agent * AGENT_STRIDE + A_INFO]) : null;
  const box = profile.firstElementChild as HTMLElement;
  const scroll = box.scrollTop;
  renderProfile(box, card, look, record(card), simTick, following, {
    onPerson: (id) => openProfile(region, id),
    onFollow: () => {
      following = true;
      closeProfile();
      openAgent(region, agent);
    },
    onClose: closeProfile,
  });
  box.scrollTop = first ? 0 : scroll;
  profile.classList.remove('hidden');
}

let shownBuilding: { region: number; building: number } | null = null;
async function openBuilding(region: number, building: number) {
  selected = null;
  shownBuilding = { region, building };
  following = false;
  const card = await ask<BuildingCard | null>({ type: 'building', region, building });
  if (!card) return;
  renderBuildingCard($('card-body'), card, (id) => openAgent(region, id));
  $('card').classList.remove('hidden');
}

setSiteHandler((b) => openSite(activeId, b));

function openSite(region: number, b: number) {
  const s = staticOf(region);
  if (!s) return;
  openBuilding(s.info.id, b);
  const o = b * 9;
  stage.lookAt(s.info.origin[0] + s.buildings[o + 1] + s.buildings[o + 3] / 2, s.info.origin[1] + s.buildings[o + 2] + s.buildings[o + 4] / 2);
  if (stage.camera.zoom < 2) {
    stage.camera.zoom = 2.5;
    stage.camera.updateProjectionMatrix();
  }
}

function closeCard() {
  selected = null;
  following = false;
  $('card').classList.add('hidden');
}
$('card-close').addEventListener('click', closeCard);
stage.onUserMove = () => {
  following = false;
};

const ray = new THREE.Raycaster();
stage.renderer.domElement.addEventListener('click', (e) => {
  if (!people || stage.wasDrag()) return;
  const rect = stage.renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  ray.setFromCamera(ndc, stage.camera);
  const p = people.pick(ray);
  if (p) {
    openAgent(p.region, p.agent);
    openProfile(p.region, p.agent);
    return;
  }
  const hit = ray.intersectObject(city.bodies, false)[0];
  if (hit && hit.instanceId !== undefined) {
    const owner = city.bodyOwner[hit.instanceId];
    openBuilding(statics[owner >>> 20].info.id, owner & 0xfffff);
    return;
  }
  const site = ray.intersectObject(city.siteBodies, false)[0];
  if (site && site.instanceId !== undefined) {
    const owner = city.siteOwner[site.instanceId];
    openBuilding(statics[owner >>> 20].info.id, owner & 0xfffff);
  }
});

setInterval(() => {
  if (selected && !profile.classList.contains('hidden')) openProfile(selected.region, selected.agent);
  else if (selected && !$('card').classList.contains('hidden')) openAgent(selected.region, selected.agent);
}, 2500);

// ---------------------------------------------------------------- frame loop

let interiorsOn = false;
function frame() {
  requestAnimationFrame(frame);
  const now = Date.now();
  const real = tickAt(now, manifest.epoch_ms);
  // The state at simTick covers [simTick - 1, simTick): interpolate inside it.
  const t = Math.min(Math.max(real, simTick - 1), simTick - 0.001);
  // Weather and season (derived from the sim time; render-only).
  const weather = weatherAt(t);
  stage.cloud = weather.cloud;
  stage.setTime(t);
  WEATHER_UNIFORMS.uSnow.value = weather.cover;
  WEATHER_UNIFORMS.uWet.value = weather.wet;
  grassTint(weather.doy, WEATHER_UNIFORMS.uGrass.value);
  city.setSeason(weather.doy);
  people.weather = weather;
  const el = stage.renderer.domElement;
  precipitation.update(weather, stage.view, stage.unitsPerPixel() * Math.max(el.clientWidth, el.clientHeight) * 1.2, stage.renderer.getPixelRatio(), now);
  const zoom = stage.camera.zoom;
  const wantInteriors = zoom > 4;
  if (wantInteriors !== interiorsOn) {
    interiorsOn = wantInteriors;
    city.setInteriors(interiorsOn);
  }
  people.interiors = interiorsOn;
  people.interiorCentre.copy(stage.target);
  people.interiorRadius = 30 / Math.max(1, zoom / 4);
  city.updateInteriors(stage.target, people.interiorRadius + 4);
  people.update(t, zoom, now);
  if (selected) {
    const ri = statics.findIndex((s) => s.info.id === selected!.region);
    const pos = people.positionOf(ri, selected.agent);
    marker.visible = !!pos;
    if (pos) {
      marker.position.set(pos.x, pos.y + 0.9 + Math.sin(now / 250) * 0.06, pos.z);
      const sim = people.simPositionOf(ri, selected.agent);
      if (following && sim) stage.target.lerp(new THREE.Vector3(sim.x, 0, sim.z), 0.08);
    }
  } else {
    marker.visible = false;
  }
  updateSites();
  updatePlaces();
  trackActive(now);
  city.setNight(stage.night.value);
  sendView(now);
  $('time').textContent = formatClock(t);
  $('date').textContent = formatDate(t) + ' · ' + weatherLabel(weather, stage.night.value > 0.5) + (catchingUp ? ` · ${tr('catching up…')}` : '');
  stage.render();
}

// ---------------------------------------------------------------- language and settings

function formatDate(tick: number): string {
  const d = date(tick);
  if (getLang() === 'es') return `${upper(es.WEEKDAYS[d.weekday])}, ${d.day} de ${es.MONTHS[d.month - 1]}, año ${d.year}`;
  return `${WEEKDAYS[d.weekday]}, ${MONTHS[d.month - 1]} ${d.day}, Year ${d.year}`;
}
const upper = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

/** Texts written in index.html: the English original is kept in data-i18n. */
function translateStatic() {
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n!)));
  document.querySelectorAll<HTMLElement>('[data-i18n-label]').forEach((el) => el.setAttribute('aria-label', t(el.dataset.i18nLabel!)));
}

const settings = h('div', { id: 'settings', class: 'hidden', role: 'dialog' });
document.body.append(settings);
function renderSettings() {
  const sel = h('select', { id: 'lang-select', class: 'btn' }) as HTMLSelectElement;
  for (const l of LANGS) {
    const o = h('option', { value: l.id }, l.name) as HTMLOptionElement;
    sel.append(o);
  }
  sel.value = getLang();
  sel.addEventListener('change', () => setLang(sel.value as Lang));
  const close = h('button', { class: 'btn icon', 'aria-label': t('Close') }, '✕');
  close.addEventListener('click', () => settings.classList.add('hidden'));
  settings.replaceChildren(
    h('div', { class: 'settings-head' }, h('h2', {}, t('Settings')), close),
    h('label', { class: 'setting', for: 'lang-select' }, h('span', {}, t('Language')), sel),
    h('p', { class: 'muted small' }, t('More options will come here.')),
  );
}
renderSettings();
$('settings-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  settings.classList.toggle('hidden');
});
document.addEventListener('click', (e) => {
  if (!settings.classList.contains('hidden') && !settings.contains(e.target as Node) && e.target !== $('settings-btn')) settings.classList.add('hidden');
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') settings.classList.add('hidden');
});

translateStatic();
onLang(() => {
  translateStatic();
  renderSettings();
  $('notice').textContent = tc(notice);
  for (const el of placeEls.values()) el.remove();
  placeEls.clear();
  if (!manifest) return;
  buildTownBar();
  refreshSide();
  const cardOpen = !$('card').classList.contains('hidden');
  if (selected && !profile.classList.contains('hidden')) openProfile(selected.region, selected.agent);
  if (selected && cardOpen) openAgent(selected.region, selected.agent);
  else if (shownBuilding && cardOpen) openBuilding(shownBuilding.region, shownBuilding.building);
});
