// Visual style: a soft, pastel palette and the small details that make a block look lived
// in (cornices, shop fronts with awnings, rooftop tanks and machines). Pure functions of
// the building data and a hash, so every visitor sees the same city.

import * as THREE from 'three';

/** Facade colours of apartment blocks and offices: cream, peach, rose, mint, lavender… */
const FACADES = [0xf1e4cf, 0xf2d3c2, 0xeed2d0, 0xd6e6d4, 0xdcd7ea, 0xe9dcc0, 0xe3e1dc, 0xf3e7c9, 0xd9e3ea];
/** Awnings over shop fronts. */
const AWNINGS = [0xd9534f, 0x3c9d6b, 0xe08a3c, 0x4a7fb5, 0xb85c8a];

export const FLAT_ROOF = 0xd6cdbf;

/**
 * Facade colour: the building's own colour softened towards a pastel; ordinary blocks
 * (homes, offices) pick one of the pastel facades so streets look varied.
 */
export function facadeColor(base: number, seed: number, ordinary: boolean, out: THREE.Color): THREE.Color {
  if (ordinary) return out.setHex(FACADES[Math.floor(seed * FACADES.length) % FACADES.length]);
  const hsl = { h: 0, s: 0, l: 0 };
  out.setHex(base).getHSL(hsl);
  return out.setHSL(hsl.h, Math.min(hsl.s, 0.45) * 0.85, 0.62 + hsl.l * 0.25);
}

/** Pitched roofs: the same hue, a little lighter and less saturated. */
export function roofColor(base: number, out: THREE.Color): THREE.Color {
  const hsl = { h: 0, s: 0, l: 0 };
  out.setHex(base).getHSL(hsl);
  return out.setHSL(hsl.h, hsl.s * 0.75, Math.min(0.62, hsl.l * 0.9 + 0.12));
}

export function awningColor(seed: number): number {
  return AWNINGS[Math.floor(seed * AWNINGS.length) % AWNINGS.length];
}

/** Trees: rounded crowns in fresh greens, with the odd flowering (lavender) tree. */
export function treeColor(r: number, out: THREE.Color): THREE.Color {
  if (r > 0.86) return out.setHSL(0.76, 0.35, 0.66);
  return out.setHSL(0.27 + r * 0.07, 0.42, 0.42 + r * 0.12);
}

const tmpA = new THREE.Color();
const tmpB = new THREE.Color();
function clamp01(x: number) {
  return Math.min(1, Math.max(0, x));
}

/**
 * Trees through the year (day of year 0–364). About a third are evergreens; the rest leaf
 * out in spring (some in blossom), turn yellow, orange and red in autumn and stand bare
 * (a smaller brown crown) in winter. Returns the crown's scale factor; sets `out`.
 */
export function seasonalTree(r: number, doy: number, out: THREE.Color): number {
  if (r < 0.3) {
    out.setHSL(0.36, 0.36, 0.28 + r * 0.25);
    return 1;
  }
  const d = ((doy % 365) + 365) % 365;
  const bare = tmpA.setHSL(0.07, 0.16, 0.4 + r * 0.1);
  const green = treeColor(r, tmpB);
  // Each tree a few days earlier or later than its neighbours.
  const j = (r - 0.65) * 20;
  if (d < 75 + j || d >= 345 + j) {
    out.copy(bare);
    return 0.62;
  }
  if (d < 112 + j) {
    const k = clamp01((d - 75 - j) / 30);
    if (r > 0.8 && d > 82 + j) {
      // Blossom: pink or white, before the leaves.
      out.setHSL(r > 0.92 ? 0.12 : 0.94, r > 0.92 ? 0.3 : 0.55, r > 0.92 ? 0.92 : 0.8);
      return 0.95;
    }
    out.copy(bare).lerp(tmpB.setHSL(0.24, 0.55, 0.56), k);
    return 0.62 + 0.36 * k;
  }
  if (d < 255 + j) {
    out.copy(green);
    return 1;
  }
  const autumn = r > 0.78 ? tmpA.setHSL(0.0, 0.7, 0.4) : tmpA.setHSL(r > 0.55 ? 0.06 : 0.12, 0.72, 0.5);
  if (d < 310 + j) {
    out.copy(green).lerp(autumn, clamp01((d - 255 - j) / 40));
    return 1;
  }
  // Leaves fall.
  const k = clamp01((d - 310 - j) / 30);
  out.copy(autumn).lerp(tmpB.setHSL(0.07, 0.16, 0.4 + r * 0.1), k);
  return 1 - 0.38 * k;
}

/** Collects instances of one detail mesh while the city is built. */
export class Batch {
  readonly matrices: THREE.Matrix4[] = [];
  readonly colors: number[] = [];
  constructor(
    private geometry: THREE.BufferGeometry,
    private material: THREE.Material,
  ) {}
  add(x: number, y: number, z: number, sx: number, sy: number, sz: number, color = 0xffffff, rotY = 0, rotX = 0) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rotX, rotY, 0, 'YXZ'));
    this.matrices.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz)));
    this.colors.push(color);
  }
  mesh(shadows: boolean): THREE.InstancedMesh {
    const im = new THREE.InstancedMesh(this.geometry, this.material, Math.max(1, this.matrices.length));
    const c = new THREE.Color();
    this.matrices.forEach((m, i) => {
      im.setMatrixAt(i, m);
      im.setColorAt(i, c.setHex(this.colors[i]));
    });
    im.count = this.matrices.length;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = shadows;
    im.receiveShadow = shadows;
    im.computeBoundingSphere();
    return im;
  }
}

// ---------------------------------------------------------------- architectural styles

/** Roof shapes of pitched-roof buildings. */
export type RoofShape = 'gable' | 'hip' | 'flat';

/** A neighbourhood style: wall and roof palettes and how houses are roofed. */
export interface ArchStyle {
  id: string;
  walls: number[];
  roofs: number[];
  /** Roof shapes of houses, picked by weight. */
  shapes: [RoofShape, number][];
  /** Roof height relative to the shorter side of the building. */
  pitch: number;
  /** Cornices and window trims. */
  trim: number;
  /** Balconies on apartment blocks (share of blocks). */
  balconies: number;
  /** Chimneys on houses (share of houses). */
  chimneys: number;
  /** Flat roofs (terraces) of the style's homes and offices. */
  flatRoof: number;
  /** Uses the building's own roof colour from the data (the original look). */
  dataRoof?: boolean;
}

export const STYLES: ArchStyle[] = [
  // The original pastel town.
  { id: 'classic', walls: FACADES, roofs: [], shapes: [['gable', 1]], pitch: 0.45, trim: 0xffffff, balconies: 0.2, chimneys: 0.3, flatRoof: FLAT_ROOF, dataRoof: true },
  // Whitewashed and ochre walls, terracotta hipped roofs, many balconies.
  {
    id: 'mediterranean',
    walls: [0xf7f3ea, 0xf2e8d2, 0xefdcb2, 0xf5e3c4, 0xe9cfa6, 0xf4efe4],
    roofs: [0xc8643c, 0xb95b37, 0xd27a4c, 0xc06e46],
    shapes: [['hip', 3], ['gable', 1], ['flat', 1]],
    pitch: 0.3,
    trim: 0xfaf6ee,
    balconies: 0.75,
    chimneys: 0.1,
    flatRoof: 0xefe8dc,
  },
  // Painted wooden houses (falu red, ochre, blue, green, white) under steep dark roofs.
  {
    id: 'nordic',
    walls: [0xa9483a, 0xdcb252, 0x6f8fa6, 0x7f9b6c, 0xf0ede4, 0xb85c49, 0xe3c983],
    roofs: [0x56616b, 0x5f544b, 0x4c5e53, 0x70503f],
    shapes: [['gable', 1]],
    pitch: 0.8,
    trim: 0xf6f4ee,
    balconies: 0.1,
    chimneys: 0.5,
    flatRoof: 0x9a938b,
  },
  // Red-brick terraces with slate roofs and white trims.
  {
    id: 'brick',
    walls: [0xa65a42, 0x95503d, 0xb76d52, 0x9e6148, 0x8a4c3c],
    roofs: [0x5a6069, 0x4e555d, 0x666a70],
    shapes: [['gable', 3], ['hip', 1]],
    pitch: 0.55,
    trim: 0xf1ece4,
    balconies: 0.15,
    chimneys: 0.8,
    flatRoof: 0xa39486,
  },
  // White, grey and dark-panel boxes with flat roofs and long balconies.
  {
    id: 'modern',
    walls: [0xf4f4f1, 0xe2e5e7, 0xcdd3d8, 0x55616b, 0xe8e0d4, 0x9aa5ad],
    roofs: [0x7d8790, 0x66717b, 0x8a7f74],
    shapes: [['flat', 1], ['hip', 2]],
    pitch: 0.22,
    trim: 0xdfe3e6,
    balconies: 0.6,
    chimneys: 0,
    flatRoof: 0xcdd2d6,
  },
];

/**
 * The style of the neighbourhood around a tile. Each town has a style of its own that
 * covers about half of it; the rest is a patchwork of districts (24x24 tiles) in other
 * styles, and the tall blocks of the centre lean modern.
 */
export function styleAt(region: number, tx: number, ty: number, floors: number, hash: (a: number, b: number, c?: number) => number): ArchStyle {
  const home = 1 + Math.floor(hash(region, 7, 501) * (STYLES.length - 1));
  const dx = Math.floor(tx / 24), dz = Math.floor(ty / 24);
  const r = hash(dx + region * 131, dz, 502);
  if (floors >= 6 && r < 0.7) return STYLES[4];
  if (r < 0.5) return STYLES[home];
  return STYLES[Math.floor(hash(dx + region * 131, dz, 503) * STYLES.length) % STYLES.length];
}

/** Picks one item of a palette, or a weighted shape, from a hash in [0, 1). */
export function pick<T>(list: T[], r: number): T {
  return list[Math.floor(r * list.length) % list.length];
}
export function pickShape(shapes: [RoofShape, number][], r: number): RoofShape {
  const total = shapes.reduce((a, [, w]) => a + w, 0);
  let x = r * total;
  for (const [s, w] of shapes) {
    if ((x -= w) < 0) return s;
  }
  return shapes[0][0];
}
