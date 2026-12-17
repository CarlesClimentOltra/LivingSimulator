// The shape of the land (render-only). The simulation lives on a flat grid of tiles; the
// renderer lays that grid over rolling land: gentle hills under the towns, some towns up
// on a plateau, mountains between them (kept away from the highways) and a slow,
// smooth bend of the whole plane so that long streets curve. Everything that is drawn
// goes through `place()`, so buildings, people, cars and labels all agree.
//
// Inside a town the ground height comes from a per-region map of tile corners in which
// every building lot is levelled (terraces): buildings stand on flat ground and the
// slope is taken by the streets between them.

import * as THREE from 'three';

export interface TownShape {
  id: number;
  origin: [number, number];
  size: number;
  population: number;
}

interface RegionMap {
  id: number;
  x0: number;
  z0: number;
  w: number;
  h: number;
  /** Heights of the (w+1) x (h+1) tile corners. */
  c: Float32Array;
}

interface Land {
  x0: number;
  z0: number;
  step: number;
  nx: number;
  nz: number;
  y: Float32Array;
}

function hash2(x: number, z: number, s: number): number {
  let h = (x * 374761393 + z * 668265263 + s * 982451653) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [0, 1]. */
function vnoise(x: number, z: number, s: number): number {
  const xi = Math.floor(x), zi = Math.floor(z);
  const fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(xi, zi, s), b = hash2(xi + 1, zi, s);
  const c = hash2(xi, zi + 1, s), d = hash2(xi + 1, zi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Peaks and ridges in [0, 1]. */
function ridges(x: number, z: number): number {
  let sum = 0, amp = 0.6, f = 1 / 280;
  for (let o = 0; o < 4; o++) {
    const n = 1 - Math.abs(2 * vnoise(x * f, z * f, 11 + o) - 1);
    sum += n * n * amp;
    amp *= 0.5;
    f *= 2.1;
  }
  return Math.pow(Math.min(1, sum / 1.05), 1.7);
}

/** Rolling hills everywhere (a few units high). */
function hills(x: number, z: number): number {
  return 2.4 * Math.sin(x * 0.019 + 1.3) * Math.sin(z * 0.016 + 0.4) + 1.2 * Math.sin((x + z) * 0.031 + 2.0) * Math.cos((x - z) * 0.024);
}

// Bend of the plane: a slow displacement (a few tiles) that turns straight streets into
// gentle curves without squeezing neighbouring buildings into each other.
function warpX(x: number, z: number): number {
  return 5 * Math.sin(z * 0.024 + 0.7) + 1.2 * Math.sin((x + z) * 0.05 + 1.1);
}
function warpZ(x: number, z: number): number {
  return 5 * Math.sin(x * 0.022 + 1.9) + 1.2 * Math.cos((x - z) * 0.047 + 0.3);
}

const MOUNTAIN_H = 130;

class Terrain {
  private towns: (TownShape & { elev: number })[] = [];
  private roads: Float32Array[] = [];
  private maps = new Map<number, RegionMap>();
  private land: Land | null = null;

  /** Towns (downloaded or not): the land around them stays low and gentle. */
  setTowns(towns: TownShape[]) {
    const biggest = towns.reduce((a, t) => (t.population > a ? t.population : a), 0);
    this.towns = towns.map((t) => {
      // About half of the smaller towns sit up on a plateau, like hill villages.
      const r = hash2(t.id, 7, 3);
      const elev = t.population >= biggest || r < 0.5 ? 0 : 22 + hash2(t.id, 9, 3) * 22;
      return { ...t, elev };
    });
    this.maps.clear();
    this.land = null;
  }

  /** Highways as polylines [x0, z0, x1, z1, …] (sim coordinates): kept out of the mountains. */
  setRoads(roads: Float32Array[]) {
    this.roads = roads;
  }

  private townDistance(x: number, z: number): { d: number; elev: number } {
    let d = Infinity;
    let elev = 0;
    for (const t of this.towns) {
      const dx = Math.max(t.origin[0] - x, 0, x - (t.origin[0] + t.size));
      const dz = Math.max(t.origin[1] - z, 0, z - (t.origin[1] + t.size));
      const dt = Math.hypot(dx, dz);
      d = Math.min(d, dt);
      elev = Math.max(elev, t.elev * (1 - smooth(12, 110, dt)));
    }
    return { d, elev };
  }

  private roadDistance(x: number, z: number, limit: number): number {
    let best = limit;
    for (const p of this.roads) {
      for (let i = 0; i + 3 < p.length; i += 2) {
        const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
        // Quick reject.
        if (Math.min(ax, bx) - best > x || Math.max(ax, bx) + best < x || Math.min(az, bz) - best > z || Math.max(az, bz) + best < z) continue;
        const vx = bx - ax, vz = bz - az;
        const l2 = vx * vx + vz * vz || 1;
        const t = Math.min(1, Math.max(0, ((x - ax) * vx + (z - az) * vz) / l2));
        best = Math.min(best, Math.hypot(x - ax - vx * t, z - az - vz * t));
      }
    }
    return best;
  }

  /** The height of the plateau a point belongs to (0 away from raised towns). */
  base(x: number, z: number): number {
    return this.townDistance(x, z).elev;
  }

  /** The natural height of the land at a point (before lots are levelled). */
  natural(x: number, z: number): number {
    const { d, elev } = this.townDistance(x, z);
    let y = hills(x, z) + elev;
    if (d > 40) {
      const mask = smooth(30, 190, d) * smooth(18, 130, this.roadDistance(x, z, 130));
      if (mask > 0) y += MOUNTAIN_H * mask * ridges(x, z);
    }
    return y;
  }

  /** Levels each building lot of a downloaded town (see the header). */
  setRegion(id: number, origin: [number, number], w: number, h: number, buildings: Uint32Array, stride: number) {
    const [x0, z0] = origin;
    const W = w + 1;
    const c = new Float32Array(W * (h + 1));
    for (let j = 0; j <= h; j++) for (let i = 0; i <= w; i++) c[j * W + i] = this.natural(x0 + i, z0 + j);
    const sum = new Float32Array(c.length);
    const cnt = new Uint8Array(c.length);
    const inner = new Uint8Array(c.length);
    for (let o = 0; o + stride <= buildings.length; o += stride) {
      const [lx, ly, lw, lh] = [buildings[o + 5], buildings[o + 6], buildings[o + 7], buildings[o + 8]];
      if (!lw || !lh || lx + lw > w || ly + lh > h) continue;
      let s = 0;
      for (const [i, j] of [[lx, ly], [lx + lw, ly], [lx, ly + lh], [lx + lw, ly + lh], [lx + (lw >> 1), ly + (lh >> 1)]]) s += c[j * W + i];
      const level = s / 5;
      for (let j = ly; j <= ly + lh; j++) {
        for (let i = lx; i <= lx + lw; i++) {
          const k = j * W + i;
          const edge = i === lx || j === ly || i === lx + lw || j === ly + lh;
          if (edge) {
            sum[k] += level;
            cnt[k]++;
          } else {
            inner[k] = 1;
            sum[k] = level;
            cnt[k] = 1;
          }
        }
      }
    }
    for (let k = 0; k < c.length; k++) if (cnt[k]) c[k] = inner[k] ? sum[k] : sum[k] / cnt[k];
    this.maps.set(id, { id, x0, z0, w, h, c });
  }

  /** The land outside the downloaded towns, as a grid (see `ground`). */
  buildLand(x0: number, z0: number, w: number, d: number, step: number): Land {
    const nx = Math.ceil(w / step) + 1, nz = Math.ceil(d / step) + 1;
    const y = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const x = x0 + i * step, z = z0 + j * step;
        let v = this.natural(x, z);
        // A little lower under the towns, which have their own ground.
        if (this.towns.some((t) => x > t.origin[0] - 1 && x < t.origin[0] + t.size + 1 && z > t.origin[1] - 1 && z < t.origin[1] + t.size + 1)) v -= 0.35;
        y[j * nx + i] = v;
      }
    }
    this.land = { x0, z0, step, nx, nz, y };
    return this.land;
  }

  regionMap(id: number): RegionMap | undefined {
    return this.maps.get(id);
  }

  /** Ground height at a point (sim coordinates). */
  ground(x: number, z: number): number {
    for (const m of this.maps.values()) {
      const fx = x - m.x0, fz = z - m.z0;
      if (fx < 0 || fz < 0 || fx > m.w || fz > m.h) continue;
      const i = Math.min(m.w - 1, Math.floor(fx)), j = Math.min(m.h - 1, Math.floor(fz));
      const u = fx - i, v = fz - j, W = m.w + 1;
      const a = m.c[j * W + i], b = m.c[j * W + i + 1], c = m.c[(j + 1) * W + i], d = m.c[(j + 1) * W + i + 1];
      return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
    const l = this.land;
    if (l) {
      const fx = (x - l.x0) / l.step, fz = (z - l.z0) / l.step;
      if (fx >= 0 && fz >= 0 && fx < l.nx - 1 && fz < l.nz - 1) {
        const i = Math.floor(fx), j = Math.floor(fz);
        const u = fx - i, v = fz - j;
        const a = l.y[j * l.nx + i], b = l.y[j * l.nx + i + 1], c = l.y[(j + 1) * l.nx + i], d = l.y[(j + 1) * l.nx + i + 1];
        // The land mesh's triangles (diagonal from top-right to bottom-left).
        return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
      }
    }
    return this.natural(x, z);
  }

  /** Where a point of the flat sim plane is drawn: bent and lifted onto the land. */
  place(x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(x + warpX(x, z), y + this.ground(x, z), z + warpZ(x, z));
  }

  /** Same, without the height (for vertices whose height is set separately). */
  bend(x: number, z: number): [number, number] {
    return [x + warpX(x, z), z + warpZ(x, z)];
  }

  /** How much the bend turns things at a point (radians, for `rotation.y`). */
  turn(x: number, z: number): number {
    const e = 0.5;
    const dx = 2 * e + warpX(x + e, z) - warpX(x - e, z);
    const dz = warpZ(x + e, z) - warpZ(x - e, z);
    return -Math.atan2(dz, dx);
  }

  /**
   * Moves the instances [0, count) of a mesh built on the flat plane onto the land: each
   * instance is bent, turned and lifted by the ground under its origin.
   */
  placeInstances(im: THREE.InstancedMesh, from = 0) {
    const m = new THREE.Matrix4();
    const r = new THREE.Matrix4();
    const e = m.elements;
    for (let i = from; i < im.count; i++) {
      im.getMatrixAt(i, m);
      const x = e[12], y = e[13], z = e[14];
      m.setPosition(0, 0, 0);
      m.premultiply(r.makeRotationY(this.turn(x, z)));
      m.setPosition(x + warpX(x, z), y + this.ground(x, z), z + warpZ(x, z));
      im.setMatrixAt(i, m);
    }
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
  }
}

export const terrain = new Terrain();

/** Ground colour of the open land by height and steepness: meadows, forest, rock, snow. */
export function landColor(y: number, slope: number, x: number, z: number, out: THREE.Color): THREE.Color {
  const n = vnoise(x / 40, z / 40, 5) - 0.5;
  const S = THREE.SRGBColorSpace;
  if (y > 96 + n * 16) return out.setRGB(0.94, 0.96, 0.99, S);
  const rock = smooth(0.6, 1.1, slope) + smooth(62, 88, y + n * 12);
  const forest = smooth(10, 22, y + n * 10) * (1 - smooth(50, 70, y + n * 10));
  out.setRGB(158 / 255, 208 / 255, 124 / 255, S);
  out.lerp(tmp.setRGB(84 / 255, 138 / 255, 74 / 255, S), forest * 0.85);
  out.lerp(tmp.setRGB(140 / 255, 130 / 255, 116 / 255, S), Math.min(1, rock));
  return out;
}
const tmp = new THREE.Color();
