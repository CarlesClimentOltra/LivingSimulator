// Weather and seasons, derived from the simulated time alone: every viewer sees the same
// sky at the same moment, and nothing has to be stored or downloaded. Render-only for
// now: the simulation itself does not react to the weather.

import { TICKS_PER_DAY } from './time';

const START_MINUTE = 360;
const YEAR_DAYS = 365;

export type Season = 'spring' | 'summer' | 'autumn' | 'winter';

export interface Weather {
  /** Day of the year, fractional (0 = January 1st). */
  doy: number;
  season: Season;
  /** Air temperature, °C. */
  temp: number;
  /** 0 clear … 1 overcast. */
  cloud: number;
  /** Rain falling now, 0 … 1. */
  rain: number;
  /** Snow falling now, 0 … 1. */
  snow: number;
  /** Snow lying on the ground, 0 … 1. */
  cover: number;
  /** Wet streets (rain now or in the last hours), 0 … 1. */
  wet: number;
}

function h(n: number, s: number): number {
  let x = Math.imul(n ^ Math.imul(s, 0x9e3779b1), 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/** Smooth value noise over time (minutes), one knot every `period` minutes. */
function noise(t: number, period: number, s: number): number {
  const u = t / period;
  const i = Math.floor(u);
  const f = u - i;
  const k = f * f * (3 - 2 * f);
  return h(i, s) * (1 - k) + h(i + 1, s) * k;
}

function smoothstep(a: number, b: number, x: number): number {
  const c = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return c * c * (3 - 2 * c);
}

export function seasonOf(doy: number): Season {
  const d = doy % YEAR_DAYS;
  if (d < 59 || d >= 334) return 'winter';
  if (d < 151) return 'spring';
  if (d < 243) return 'summer';
  return 'autumn';
}

interface Sky {
  doy: number;
  temp: number;
  cloud: number;
  precip: number;
}

/** The sky at an absolute minute (minutes since Year 1, January 1st, 00:00). */
function sky(abs: number): Sky {
  const doy = (abs / TICKS_PER_DAY) % YEAR_DAYS;
  const hour = (abs % TICKS_PER_DAY) / 60;
  const year = (2 * Math.PI * (doy - 20)) / YEAR_DAYS;
  // Mild climate: about 3 °C in late January, 23 °C in late July, warmest mid-afternoon.
  let temp = 13 - 10 * Math.cos(year) + 4.5 * Math.sin((2 * Math.PI * (hour - 9)) / 24);
  // Warm and cold spells lasting a few days.
  temp += (noise(abs, TICKS_PER_DAY * 3, 1) - 0.5) * 9 + (noise(abs, 360, 4) - 0.5) * 2;
  // Fronts pass over half a day; showers come and go within hours. Drier summers.
  const wet = 0.55 + 0.12 * Math.cos((2 * Math.PI * (doy - 15)) / YEAR_DAYS);
  const cloud = Math.min(1, Math.max(0, 0.62 * noise(abs, 720, 2) + 0.38 * noise(abs, 150, 3) + (wet - 0.55)));
  const precip = smoothstep(0.62, 0.82, cloud);
  // Clouds keep days cooler and nights warmer.
  temp -= cloud * 2 * Math.sin((2 * Math.PI * (hour - 9)) / 24);
  return { doy, temp, cloud, precip };
}

let cacheHour = -1;
let cacheCover = 0;
let cacheWet = 0;

/** Snow lying on the ground and wet streets, from the last four days of weather. */
function history(abs: number): { cover: number; wet: number } {
  const hour = Math.floor(abs / 60);
  if (hour !== cacheHour) {
    let cover = 0;
    let wet = 0;
    for (let k = 96; k >= 1; k--) {
      const s = sky((hour - k) * 60);
      const snowing = s.temp < 1.5;
      if (snowing) cover += s.precip * 0.12;
      else cover -= Math.max(0, s.temp) * 0.006 + s.precip * 0.05 + 0.004;
      cover = Math.min(1, Math.max(0, cover));
      wet = Math.max(snowing ? 0 : s.precip, wet - (0.08 + Math.max(0, s.temp) * 0.01));
    }
    cacheHour = hour;
    cacheCover = cover;
    cacheWet = wet;
  }
  return { cover: cacheCover, wet: cacheWet };
}

const overrides = new URLSearchParams(location.search);

/** The weather at a fractional sim tick. `?weather=clear|rain|snow` and `?doy=N` force it
 * (handy for screenshots). */
export function weatherAt(t: number): Weather {
  let abs = t + START_MINUTE;
  const doyOverride = overrides.get('doy');
  if (doyOverride !== null) {
    abs = (Math.floor(abs / (TICKS_PER_DAY * YEAR_DAYS)) * YEAR_DAYS + Number(doyOverride)) * TICKS_PER_DAY + (abs % TICKS_PER_DAY);
  }
  const s = sky(abs);
  const { cover, wet } = history(abs);
  const w: Weather = {
    doy: s.doy,
    season: seasonOf(s.doy),
    temp: s.temp,
    cloud: s.cloud,
    rain: s.temp < 1.5 ? 0 : s.precip,
    snow: s.temp < 1.5 ? s.precip : 0,
    cover,
    wet: Math.max(wet, s.temp < 1.5 ? 0 : s.precip),
  };
  const forced = overrides.get('weather');
  if (forced === 'clear') Object.assign(w, { cloud: 0.1, rain: 0, snow: 0, wet: 0, cover: 0 });
  if (forced === 'rain') Object.assign(w, { cloud: 0.9, rain: 0.8, snow: 0, wet: 1, cover: 0, temp: Math.max(w.temp, 9) });
  if (forced === 'snow') Object.assign(w, { cloud: 0.85, rain: 0, snow: 0.7, wet: 0, cover: 1, temp: Math.min(w.temp, -2) });
  return w;
}

/** A short label for the clock: an icon and the temperature. */
export function weatherLabel(w: Weather, night: boolean): string {
  const icon =
    w.snow > 0.05 ? '🌨' : w.rain > 0.6 ? '⛈' : w.rain > 0.05 ? '🌧' : w.cloud > 0.6 ? '☁' : w.cloud > 0.35 ? (night ? '☁' : '⛅') : night ? '🌙' : '☀';
  return `${icon} ${Math.round(w.temp)} °C`;
}
