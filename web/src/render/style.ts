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
