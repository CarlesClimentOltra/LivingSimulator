// Static city meshes: ground (tile texture), buildings (instanced boxes with procedural
// windows that light up at night), roofs, trees and the highway between towns.

import * as THREE from 'three';
import { BUILDING_STRIDE, INCIDENT_STRIDE, SITE_STRIDE, type RegionStatic } from '../sim/protocol';
import { awningColor, Batch, FLAT_ROOF, facadeColor, pick, pickShape, roofColor, seasonalTree, styleAt } from './style';
import { landColor, terrain } from './terrain';
import { weatherize } from './weather';

export const FLOOR_H = 0.36;
/** Share of its plot a building covers on screen: the gap around blocks leaves room for
 * wide pavements, so streets and the people on them stay visible. */
export const FOOT = 0.8;
export const BASE_H = 0.15;

export interface BuildingDef {
  id: string;
  name: string;
  floors: number;
  dwellings: number;
  jobs: { profession: number; count: number }[];
  tags: number[];
  color: number;
  roof_color: number;
  roof: 'Flat' | 'Gabled' | 'None';
}

export interface Content {
  crimes?: { id: string; name: string; kind: string; severity: number }[];
  buildings: BuildingDef[];
  tags: string[];
  activities: { id: string; name: string; kind: string; doing: string }[];
}

/** Per region: building data the people renderer needs. */
export interface CityRegion {
  id: number;
  origin: [number, number];
  width: number;
  height: number;
  buildings: Uint32Array;
  /** Building index -> instance index in the body mesh, or -1. */
  bodyIndex: Int32Array;
  outdoor: Uint8Array;
}

function hash(x: number, y: number, s = 0): number {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const TILE_COLORS: Record<number, [number, number, number]> = {
  0: [158, 208, 124], // grass
  1: [132, 137, 146], // street
  2: [122, 127, 137], // avenue
  3: [96, 101, 112], // highway
  4: [120, 196, 226], // water
  5: [170, 152, 132], // bridge
  6: [166, 211, 134], // lot / garden
  7: [134, 198, 104], // park
  8: [222, 202, 138], // field
  9: [226, 218, 204], // plaza
  10: [158, 126, 88], // road works (dirt)
  11: [178, 152, 114], // building site
};
const PX = 4;

function isRoad(k: number) {
  return k === 1 || k === 2 || k === 3 || k === 5;
}

function groundTexture(tiles: Uint8Array, w: number, h: number): THREE.DataTexture {
  const data = new Uint8Array(w * PX * h * PX * 4);
  const W = w * PX;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : tiles[y * w + x]);
  for (let ty = 0; ty < h; ty++) {
    for (let tx = 0; tx < w; tx++) {
      const k = tiles[ty * w + tx];
      const base = TILE_COLORS[k] ?? TILE_COLORS[0];
      const v = k === 0 || k === 7 ? (hash(tx, ty) - 0.5) * 6 : k === 4 ? (hash(tx, ty, 3) - 0.5) * 8 : 0;
      // Lots along a street get a pavement (buildings stand back from it).
      const pavement = k === 6 && (isRoad(at(tx - 1, ty)) || isRoad(at(tx + 1, ty)) || isRoad(at(tx, ty - 1)) || isRoad(at(tx, ty + 1)));
      const road = isRoad(k);
      const horiz = road && isRoad(at(tx - 1, ty)) && isRoad(at(tx + 1, ty));
      const vert = road && isRoad(at(tx, ty - 1)) && isRoad(at(tx, ty + 1));
      for (let py = 0; py < PX; py++) {
        for (let px = 0; px < PX; px++) {
          let [r, g, b] = base;
          if (road) {
            // Sidewalks along edges that border non-road tiles.
            const edge =
              (px === 0 && !isRoad(at(tx - 1, ty))) ||
              (px === PX - 1 && !isRoad(at(tx + 1, ty))) ||
              (py === 0 && !isRoad(at(tx, ty - 1))) ||
              (py === PX - 1 && !isRoad(at(tx, ty + 1)));
            if (edge && k !== 3) [r, g, b] = [226, 219, 206];
            // Zebra crossings on the street tiles next to a junction.
            const isJunction = (x: number, y: number) => isRoad(at(x, y)) && isRoad(at(x - 1, y)) && isRoad(at(x + 1, y)) && isRoad(at(x, y - 1)) && isRoad(at(x, y + 1));
            if (!edge && k !== 3) {
              if (horiz && !vert && (isJunction(tx - 1, ty) || isJunction(tx + 1, ty)) && px % 2 === 0) [r, g, b] = [240, 240, 236];
              if (vert && !horiz && (isJunction(tx, ty - 1) || isJunction(tx, ty + 1)) && py % 2 === 0) [r, g, b] = [240, 240, 236];
            }
            // Dashed white centre line on streets.
            if (k === 1 && horiz && !vert && py === 2 && px < 2 && tx % 2 === 0) [r, g, b] = [236, 236, 230];
            if (k === 1 && vert && !horiz && px === 2 && py < 2 && ty % 2 === 0) [r, g, b] = [236, 236, 230];
            // Dashed centre line on avenues and highways.
            if ((k === 2 || k === 3) && horiz && !vert && (py === 1 || py === 2) && px < 2 && tx % 2 === 0) [r, g, b] = [236, 220, 140];
            if ((k === 2 || k === 3) && vert && !horiz && (px === 1 || px === 2) && py < 2 && ty % 2 === 0) [r, g, b] = [236, 220, 140];
          } else if (pavement) {
            [r, g, b] = (px + py * 3) % 7 === 0 ? [214, 206, 192] : [226, 219, 206];
          } else if (k === 8) {
            if (py % 2 === 0) [r, g, b] = [196, 168, 98];
          } else if (k === 10 || k === 11) {
            // Dirt with tyre tracks; sites are fenced (orange site fence on their border).
            if ((px + py + tx) % 3 === 0) [r, g, b] = [r - 14, g - 12, b - 10];
            const fence =
              k === 11 &&
              ((px === 0 && at(tx - 1, ty) !== 11) ||
                (px === PX - 1 && at(tx + 1, ty) !== 11) ||
                (py === 0 && at(tx, ty - 1) !== 11) ||
                (py === PX - 1 && at(tx, ty + 1) !== 11));
            if (fence) [r, g, b] = (px + py) % 2 === 0 ? [236, 120, 40] : [245, 245, 240];
          }
          const i = ((ty * PX + py) * W + tx * PX + px) * 4;
          data[i] = Math.max(0, Math.min(255, r + v));
          data[i + 1] = Math.max(0, Math.min(255, g + v));
          data[i + 2] = Math.max(0, Math.min(255, b + v));
          data[i + 3] = 255;
        }
      }
    }
  }
  const tex = new THREE.DataTexture(data, W, h * PX, THREE.RGBAFormat);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * A grid of (nx+1) x (nz+1) vertices `step` apart from (x0, z0) on the sim plane, bent and
 * lifted onto the land (`y(i, j)`); uv spans the grid. Triangles split from the top-right
 * to the bottom-left corner of each cell (as `terrain.ground` assumes for the land).
 */
function terrainGrid(x0: number, z0: number, nx: number, nz: number, step: number, y: (i: number, j: number) => number, color?: (i: number, j: number, y: number, slope: number, out: THREE.Color) => void): THREE.BufferGeometry {
  const W = nx + 1;
  const pos = new Float32Array(W * (nz + 1) * 3);
  const uv = new Float32Array(W * (nz + 1) * 2);
  const ys = new Float32Array(W * (nz + 1));
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      const k = j * W + i;
      const [bx, bz] = terrain.bend(x0 + i * step, z0 + j * step);
      ys[k] = y(i, j);
      pos.set([bx, ys[k], bz], k * 3);
      uv.set([i / nx, j / nz], k * 2);
    }
  }
  const idx = new Uint32Array(nx * nz * 6);
  let n = 0;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
      idx.set([a, c, b, b, c, d], n);
      n += 6;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  if (color) {
    const col = new Float32Array(W * (nz + 1) * 3);
    const nrm = g.getAttribute('normal');
    const c = new THREE.Color();
    for (let k = 0; k < W * (nz + 1); k++) {
      color(k % W, Math.floor(k / W), ys[k], 1 - nrm.getY(k), c);
      col.set([c.r, c.g, c.b], k * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }
  return g;
}

function prism(): THREE.BufferGeometry {
  // Gabled roof: ridge along x, base 1x1 at y=0, height 1.
  const p = [
    // front & back triangles
    -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0.5,
    0.5, 0, -0.5, -0.5, 0, -0.5, 0, 1, -0.5,
  ];
  const g = new THREE.BufferGeometry();
  const v: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => v.push(...a, ...b, ...c);
  const A = [-0.5, 0, 0.5], B = [0.5, 0, 0.5], C = [0, 1, 0.5];
  const D = [-0.5, 0, -0.5], E = [0.5, 0, -0.5], F = [0, 1, -0.5];
  void p;
  // Ridge runs along z (front/back are the gables).
  tri(A, B, C);
  tri(E, D, F);
  tri(B, E, F); tri(B, F, C);
  tri(D, A, C); tri(D, C, F);
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function hipped(): THREE.BufferGeometry {
  // Hipped roof: base 1x1 at y=0, a short ridge along z at height 1, slopes on all sides.
  const g = new THREE.BufferGeometry();
  const v: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => v.push(...a, ...b, ...c);
  const A = [-0.5, 0, 0.5], B = [0.5, 0, 0.5], E = [0.5, 0, -0.5], D = [-0.5, 0, -0.5];
  const C = [0, 1, 0.22], F = [0, 1, -0.22];
  tri(A, B, C);
  tri(E, D, F);
  tri(B, E, F); tri(B, F, C);
  tri(D, A, C); tri(D, C, F);
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

/** Lambert material with procedural windows lit by `aLit` × night. */
function windowMaterial(night: { value: number }): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = night;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         attribute float aLit;
         varying float vLit;
         varying vec3 vWPos;
         varying vec3 vWNormal;
         varying float vSeed;
         varying float vBaseY;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
         mat4 lsIM = modelMatrix * instanceMatrix;
         vWPos = (lsIM * vec4(transformed, 1.0)).xyz;
         // Heights are measured from the building's own ground (it may stand on a hill).
         vBaseY = (lsIM * vec4(0.0, 0.0, 0.0, 1.0)).y;
         vWPos.y -= vBaseY;
         vWNormal = normalize(mat3(lsIM) * objectNormal);
         vLit = aLit;
         vSeed = float(gl_InstanceID);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uNight;
         varying float vLit;
         varying vec3 vWPos;
         varying vec3 vWNormal;
         varying float vSeed;
         varying float vBaseY;
         float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
      )
      .replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
         // Cheap ambient occlusion: walls darken a little towards the ground.
         if (vWNormal.y < 0.5) gl_FragColor.rgb *= mix(0.78, 1.0, smoothstep(0.0, 1.6, vWPos.y));
         if (vWNormal.y < 0.5 && vWPos.y > ${BASE_H.toFixed(2)} + 0.05) {
           float along = abs(vWNormal.x) > 0.5 ? vWPos.z : vWPos.x;
           float fy = fract((vWPos.y - ${BASE_H.toFixed(2)}) / ${FLOOR_H.toFixed(2)});
           float fx = fract(along * 0.85);
           float win = step(0.28, fy) * step(fy, 0.8) * step(0.25, fx) * step(fx, 0.75);
           // Window frames: a lighter border around the glass.
           float frame = step(0.22, fy) * step(fy, 0.86) * step(0.19, fx) * step(fx, 0.81) * (1.0 - win);
           gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.97, 0.96, 0.93), frame * 0.55 * (1.0 - uNight));
           vec2 cell = vec2(floor(along * 0.85), floor((vWPos.y - ${BASE_H.toFixed(2)}) / ${FLOOR_H.toFixed(2)}));
           float on = step(h21(cell + vSeed * 0.123), vLit) * uNight;
           vec3 glass = mix(vec3(0.5, 0.62, 0.7), vec3(0.08, 0.1, 0.16), uNight);
           vec3 lit = vec3(1.0, 0.82, 0.45) * (0.85 + 0.3 * h21(cell * 1.7 + vSeed));
           vec3 c = mix(glass, lit, on);
           gl_FragColor.rgb = mix(gl_FragColor.rgb, c, win * 0.9);
         }`,
      );
  };
  return m;
}

export class City {
  readonly group = new THREE.Group();
  readonly regions: CityRegion[] = [];
  bodies!: THREE.InstancedMesh;
  /** body instance -> (region index << 20 | building) */
  bodyOwner: Int32Array = new Int32Array(0);
  private litAttr!: THREE.InstancedBufferAttribute;
  private bodyMat: THREE.MeshLambertMaterial;
  private roofs: THREE.InstancedMesh[] = [];
  /** Highways between towns (sim coordinates): fine for drawing, coarse for the terrain. */
  private roadPaths: { a: number; b: number; fine: Float32Array; coarse: Float32Array }[] = [];
  /** Floor slabs shown in the cutaway view. */
  private slabs!: THREE.InstancedMesh;
  private slabCentre = new THREE.Vector3(1e9, 0, 1e9);
  private slabRadius = 0;
  private interiors = false;
  private statics: RegionStatic[] = [];
  private expected: Float32Array = new Float32Array(0);
  /** Everything rebuilt when the map changes. */
  private layer = new THREE.Group();
  // Building sites.
  private siteData: Uint32Array[] = [];
  private lamps!: THREE.InstancedMesh;
  private lampMat = new THREE.MeshLambertMaterial({ color: 0xeeeeee, emissive: 0x000000 });
  /** Street lamps light up at dusk. */
  setNight(n: number) {
    const k = Math.max(0, Math.min(1, (n - 0.35) * 3));
    this.lampMat.emissive.setRGB(1.0 * k, 0.82 * k, 0.45 * k);
  }
  /** Every town of the world (from the manifest); towns without static data are drawn as
   * simple silhouettes (impostors). */
  private meta: { id: number; origin: [number, number]; size: number; population: number }[] = [];
  setMeta(meta: { id: number; origin: [number, number]; size: number; population: number }[]) {
    this.meta = meta;
  }
  /** Highways between towns (from the manifest). */
  highways: { a: number; b: number; length_tiles: number }[] = [];
  // Incidents: a floating marker for a few hours, police tape around serious ones.
  private incidentData: { arr: Uint32Array; tick: number }[] = [];
  private incidentKey = '';
  private markers!: THREE.InstancedMesh;
  private tape!: THREE.InstancedMesh;
  private siteKey = '';
  siteBodies: THREE.InstancedMesh;
  /** site instance -> (region index << 20 | building) */
  siteOwner: Int32Array;
  private siteRoofsG: THREE.InstancedMesh;
  private siteRoofsF: THREE.InstancedMesh;
  private scaffolds: THREE.InstancedMesh;
  private cranes: THREE.InstancedMesh;

  constructor(readonly content: Content, night: { value: number }) {
    this.bodyMat = windowMaterial(night);
    this.group.add(this.layer);
    this.markers = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.45, 0), new THREE.MeshBasicMaterial({ color: 0xffffff }), 256);
    this.tape = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffd600 }), 1024);
    this.markers.setColorAt(0, new THREE.Color(0xffffff));
    for (const im of [this.markers, this.tape]) {
      im.count = 0;
      im.frustumCulled = false;
      this.group.add(im);
    }
    const N = 512;
    const box = () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const lambert = () => new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.siteBodies = new THREE.InstancedMesh(box(), lambert(), N);
    this.siteOwner = new Int32Array(N);
    this.siteRoofsG = new THREE.InstancedMesh(prism(), lambert(), N);
    this.siteRoofsF = new THREE.InstancedMesh(box(), lambert(), N);
    // Scaffolding: a wire lattice around the structure.
    this.scaffolds = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1, 4, 4, 4).translate(0, 0.5, 0),
      new THREE.MeshBasicMaterial({ color: 0x8d6e63, wireframe: true }),
      N,
    );
    // Tower cranes: mast + jib + counterweight, as unit boxes placed per crane.
    this.cranes = new THREE.InstancedMesh(box(), new THREE.MeshLambertMaterial({ color: 0xffc107 }), N * 3);
    for (const im of [this.siteBodies, this.siteRoofsG, this.siteRoofsF]) im.setColorAt(0, new THREE.Color(0xffffff));
    for (const im of [this.siteBodies, this.siteRoofsG, this.siteRoofsF, this.scaffolds, this.cranes]) {
      im.count = 0;
      im.frustumCulled = false;
      this.group.add(im);
    }
  }

  /** Throws the static meshes away and builds them again from new data. */
  rebuild(statics: RegionStatic[]) {
    this.layer.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (mat && mat !== this.bodyMat) {
        for (const m of Array.isArray(mat) ? mat : [mat]) {
          (m as THREE.MeshLambertMaterial).map?.dispose();
          m.dispose();
        }
      }
    });
    this.layer.clear();
    this.treeSets.length = 0;
    this.regions.length = 0;
    this.slabCentre.set(1e9, 0, 1e9);
    this.build(statics);
    const interiors = this.interiors;
    this.interiors = !interiors;
    this.setInteriors(interiors);
    this.siteKey = '';
    this.incidentKey = '';
    this.drawIncidents();
    this.drawSites();
  }

  /**
   * Recent incidents (from every tick): a marker floats over the place for six hours, and
   * serious offences are taped off while the case is open (up to a day).
   */
  setIncidents(region: number, arr: Uint32Array, tick: number) {
    if (region < 0) return;
    this.incidentData[region] = { arr, tick };
    // Redraw when the list changes or every simulated hour (markers expire).
    const key = this.incidentData.map((d) => (d ? `${d.arr.join(',')}@${Math.floor(d.tick / 60)}` : '')).join('|');
    if (key === this.incidentKey) return;
    this.incidentKey = key;
    this.drawIncidents();
  }

  private drawIncidents() {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const col = new THREE.Color();
    const crimes = this.content.crimes ?? [];
    const colours: Record<string, number> = { Shoplifting: 0xffd54f, Burglary: 0xff9800, Assault: 0xf4511e, Fraud: 0xab47bc, Homicide: 0xb71c1c };
    let mi = 0, ti = 0;
    const mCap = 256, tCap = 1024;
    this.incidentData.forEach((d, ri) => {
      const s = this.statics[ri];
      if (!d || !s) return;
      const [ox, oz] = s.info.origin;
      for (let o = 0; o + INCIDENT_STRIDE <= d.arr.length; o += INCIDENT_STRIDE) {
        const [b, crime, tick, status] = [d.arr[o], d.arr[o + 1], d.arr[o + 2], d.arr[o + 3]];
        const age = d.tick - tick;
        const bo = b * BUILDING_STRIDE;
        if (bo + 8 >= s.buildings.length) continue;
        const cd = crimes[crime];
        const def = this.content.buildings[s.buildings[bo]];
        const [x, y, bw, bd] = [s.buildings[bo + 1], s.buildings[bo + 2], s.buildings[bo + 3], s.buildings[bo + 4]];
        const top = def && def.roof !== 'None' ? BASE_H + def.floors * FLOOR_H + 1.2 : 1.4;
        if (age < 360 && mi < mCap) {
          m.compose(v.set(ox + x + bw / 2, top, oz + y + bd / 2), q, sc.set(1, 1.5, 1));
          this.markers.setMatrixAt(mi, m);
          this.markers.setColorAt(mi++, col.setHex(colours[cd?.kind ?? ''] ?? 0xffffff));
        }
        // Tape around the lot of serious offences while the police are on the case.
        if ((cd?.severity ?? 0) >= 4 && age < 1440 && status <= 2 && ti + 4 <= tCap) {
          const [lx, ly, lw, lh] = [s.buildings[bo + 5], s.buildings[bo + 6], s.buildings[bo + 7], s.buildings[bo + 8]];
          const x0 = ox + lx - 0.2, z0 = oz + ly - 0.2, x1 = ox + lx + lw + 0.2, z1 = oz + ly + lh + 0.2;
          const h = 0.32;
          for (const [cx, cz, sx, sz] of [
            [(x0 + x1) / 2, z0, x1 - x0, 0.04],
            [(x0 + x1) / 2, z1, x1 - x0, 0.04],
            [x0, (z0 + z1) / 2, 0.04, z1 - z0],
            [x1, (z0 + z1) / 2, 0.04, z1 - z0],
          ]) {
            m.compose(v.set(cx, h, cz), q, sc.set(sx, 0.06, sz));
            this.tape.setMatrixAt(ti++, m);
          }
        }
      }
    });
    this.markers.count = mi;
    this.tape.count = ti;
    for (const im of [this.markers, this.tape]) {
      terrain.placeInstances(im);
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }

  /** Building sites of a region (from every tick); redrawn only when they change. */
  setSites(region: number, sites: Uint32Array) {
    if (region < 0) return;
    this.siteData[region] = sites;
    const key = this.siteData.map((s) => (s ? s.join(',') : '')).join('|');
    if (key === this.siteKey) return;
    this.siteKey = key;
    this.drawSites();
  }

  /** Building sites with their overall progress, where they are drawn (for labels). */
  sitePoints(): { region: number; building: number; x: number; y: number; z: number; permille: number }[] {
    const out: { region: number; building: number; x: number; y: number; z: number; permille: number }[] = [];
    this.siteData.forEach((arr, ri) => {
      const s = this.statics[ri];
      if (!arr || !s) return;
      const [ox, oz] = s.info.origin;
      for (let o = 0; o + SITE_STRIDE <= arr.length; o += SITE_STRIDE) {
        const bo = arr[o] * BUILDING_STRIDE;
        if (bo + 4 >= s.buildings.length) continue;
        const d = this.content.buildings[arr[o + 1]];
        const [x, y, bw, bd] = [s.buildings[bo + 1], s.buildings[bo + 2], s.buildings[bo + 3], s.buildings[bo + 4]];
        const permille = arr[o + 5];
        const full = d && d.roof !== 'None' ? BASE_H + d.floors * FLOOR_H : 0.3;
        const p = terrain.place(ox + x + bw / 2, full * Math.max(0.2, permille / 1000) + 0.8, oz + y + bd / 2, new THREE.Vector3());
        out.push({ region: s.info.id, building: arr[o], x: p.x, y: p.y, z: p.z, permille });
      }
    });
    return out;
  }

  private drawSites() {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const col = new THREE.Color();
    const v = new THREE.Vector3();
    const sc = new THREE.Vector3();
    let bi = 0, gi = 0, fi = 0, si = 0, ci = 0;
    const cap = this.siteOwner.length;
    this.siteData.forEach((arr, ri) => {
      const s = this.statics[ri];
      if (!arr || !s) return;
      const [ox, oz] = s.info.origin;
      for (let o = 0; o + SITE_STRIDE <= arr.length && bi < cap; o += SITE_STRIDE) {
        const [b, target, phase, local] = [arr[o], arr[o + 1], arr[o + 2], arr[o + 3] / 1000];
        const bo = b * BUILDING_STRIDE;
        if (bo + 4 >= s.buildings.length) continue;
        const d = this.content.buildings[target];
        if (!d || d.roof === 'None') continue; // parks: only the dirt and the fence
        const [x, y, bw, bd] = [s.buildings[bo + 1], s.buildings[bo + 2], s.buildings[bo + 3], s.buildings[bo + 4]];
        const cx = ox + x + bw / 2;
        const cz = oz + y + bd / 2;
        const full = BASE_H + d.floors * FLOOR_H;
        let h: number;
        if (phase === 1) {
          h = 0.04 + BASE_H * local;
          col.setHex(0x9e9e9e);
        } else if (phase === 2) {
          h = BASE_H + d.floors * FLOOR_H * Math.max(0.12, local);
          col.setHex(0xbdb5a6);
        } else {
          h = full;
          col.setHex(0xbdb5a6).lerp(new THREE.Color(d.color), Math.min(1, local * 1.4));
        }
        m.compose(v.set(cx, 0, cz), q, sc.set(bw * FOOT, h, bd * FOOT));
        this.siteBodies.setMatrixAt(bi, m);
        this.siteBodies.setColorAt(bi, col);
        this.siteOwner[bi++] = (ri << 20) | b;
        if (phase >= 2 && !(phase === 3 && local > 0.85)) {
          m.compose(v.set(cx, 0, cz), q, sc.set(bw * 1.08, h + 0.25, bd * 1.08));
          this.scaffolds.setMatrixAt(si++, m);
        }
        if (phase === 3 && local > 0.5) {
          col.setHex(d.roof_color);
          if (d.roof === 'Gabled') {
            m.compose(v.set(cx, full, cz), q, sc.set(bw * FOOT * 1.085, Math.min(bw, bd) * 0.45, bd * FOOT * 1.085));
            this.siteRoofsG.setMatrixAt(gi, m);
            this.siteRoofsG.setColorAt(gi++, col);
          } else {
            m.compose(v.set(cx, full, cz), q, sc.set(bw * FOOT * 1.03, 0.08, bd * FOOT * 1.03));
            this.siteRoofsF.setMatrixAt(fi, m);
            this.siteRoofsF.setColorAt(fi++, col);
          }
        }
        // A tower crane next to tall buildings while the structure goes up.
        if (d.floors >= 3 && phase >= 2 && ci + 3 <= cap * 3) {
          const mx = cx + bw / 2 + 0.7;
          const mz = cz - bd / 2 + 0.5;
          const top = full + 1.6;
          const jib = Math.max(bw, bd) + 1.5;
          m.compose(v.set(mx, 0, mz), q, sc.set(0.22, top, 0.22));
          this.cranes.setMatrixAt(ci++, m);
          m.compose(v.set(mx - jib / 2 + 0.6, top, mz), q, sc.set(jib, 0.16, 0.18));
          this.cranes.setMatrixAt(ci++, m);
          m.compose(v.set(mx + 1.0, top - 0.25, mz), q, sc.set(0.5, 0.3, 0.32));
          this.cranes.setMatrixAt(ci++, m);
        }
      }
    });
    const counts: [THREE.InstancedMesh, number][] = [[this.siteBodies, bi], [this.siteRoofsG, gi], [this.siteRoofsF, fi], [this.scaffolds, si], [this.cranes, ci]];
    for (const [im, n] of counts) {
      im.count = n;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      terrain.placeInstances(im);
    }
  }

  build(statics: RegionStatic[]) {
    const c = this.content;
    const tagId = (t: string) => c.tags.indexOf(t);
    const outdoorTags = [tagId('park'), tagId('farm')].filter((x) => x >= 0);
    const siteTag = tagId('site');
    // The land first: towns, highways and mountains decide every height (terrain.ts).
    terrain.setTowns([
      ...this.meta,
      ...statics.filter((s) => !this.meta.some((m) => m.id === s.info.id)).map((s) => ({ id: s.info.id, origin: s.info.origin, size: Math.max(s.info.width, s.info.height), population: s.info.population })),
    ]);
    this.roadPaths = this.highwayPaths(statics);
    terrain.setRoads(this.roadPaths.map((p) => p.coarse));
    this.addLand(statics);
    for (const s of statics) terrain.setRegion(s.info.id, s.info.origin, s.info.width, s.info.height, s.buildings, BUILDING_STRIDE);
    let totalBodies = 0;
    let gabled = 0;
    let flat = 0;
    for (const s of statics) {
      for (let i = 0; i < s.buildings.length; i += BUILDING_STRIDE) {
        const d = c.buildings[s.buildings[i]];
        if (d.roof === 'None') continue;
        totalBodies++;
        if (d.roof === 'Gabled') gabled++;
        else flat++;
      }
    }
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.bodies = new THREE.InstancedMesh(box, this.bodyMat, totalBodies);
    this.litAttr = new THREE.InstancedBufferAttribute(new Float32Array(totalBodies), 1);
    this.bodies.geometry.setAttribute('aLit', this.litAttr);
    this.bodyOwner = new Int32Array(totalBodies);
    this.expected = new Float32Array(totalBodies);
    const roofsG = new THREE.InstancedMesh(prism(), weatherize(new THREE.MeshLambertMaterial({ color: 0xffffff })), Math.max(1, gabled));
    const roofsH = new THREE.InstancedMesh(hipped(), weatherize(new THREE.MeshLambertMaterial({ color: 0xffffff })), Math.max(1, gabled));
    const roofsF = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), weatherize(new THREE.MeshLambertMaterial({ color: 0xffffff })), Math.max(1, flat + gabled));
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const col = new THREE.Color();
    let bi = 0, gi = 0, fi = 0, hi = 0;
    const rq = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    // Details (see style.ts): plinths and shop fronts, cornices, awnings, rooftop props.
    const unitBox = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const lambert = () => new THREE.MeshLambertMaterial({ color: 0xffffff });
    const plinths = new Batch(unitBox, lambert());
    const cornices = new Batch(unitBox, lambert());
    const awnings = new Batch(new THREE.BoxGeometry(1, 1, 1).translate(0, 0, 0.5), lambert());
    const balconies = new Batch(unitBox, lambert());
    const props = new Batch(unitBox, lambert());
    const tanks = new Batch(new THREE.CylinderGeometry(0.5, 0.5, 1, 10).translate(0, 0.5, 0), lambert());
    const commercial = ['shop', 'restaurant', 'cafe', 'bar', 'gym', 'cinema', 'real_estate'].map(tagId).filter((x) => x >= 0);
    // Street furniture and parks.
    const poles = new Batch(new THREE.BoxGeometry(0.06, 1, 0.06).translate(0, 0.5, 0), lambert());
    const benches = new Batch(unitBox, lambert());
    const paths = new Batch(unitBox, lambert());
    const basins = new Batch(new THREE.CylinderGeometry(0.5, 0.5, 1, 16).translate(0, 0.5, 0), lambert());
    const water = new Batch(new THREE.CylinderGeometry(0.5, 0.5, 1, 16).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x1a3a4a }));
    const lampHeads: THREE.Matrix4[] = [];
    // Pavement life: café terraces and bus stops.
    const tables = new Batch(new THREE.CylinderGeometry(0.5, 0.5, 1, 8).translate(0, 0.5, 0), lambert());
    const umbrellas = new Batch(new THREE.ConeGeometry(0.5, 1, 8).translate(0, 0.5, 0), lambert());
    const shelters = new Batch(unitBox, lambert());
    const terrace = ['cafe', 'restaurant', 'bar'].map(tagId).filter((x) => x >= 0);
    const parkTag = tagId('park');
    const farmTag = tagId('farm');
    const ordinaryTags = ['office'].map(tagId).filter((x) => x >= 0);
    const trees: [number, number, number][] = [];
    const panels: THREE.Matrix4[] = [];

    statics.forEach((s, ri) => {
      const { width: w, height: h, origin } = s.info;
      // Solar panels on most flat roofs once the town has the technology (Phase 7).
      const solar = (s.info.techs ?? []).includes('solar_roofs');
      const [ox, oz] = origin;
      // Ground.
      const map = terrain.regionMap(s.info.id)!;
      const ground = new THREE.Mesh(
        terrainGrid(ox, oz, w, h, 1, (i, j) => map.c[j * (w + 1) + i]),
        weatherize(new THREE.MeshLambertMaterial({ map: groundTexture(s.tiles, w, h) })),
      );
      ground.receiveShadow = true;
      this.layer.add(ground);
      const n = s.buildings.length / BUILDING_STRIDE;
      const region: CityRegion = { id: s.info.id, origin, width: w, height: h, buildings: s.buildings, bodyIndex: new Int32Array(n).fill(-1), outdoor: new Uint8Array(n) };
      for (let b = 0; b < n; b++) {
        const o = b * BUILDING_STRIDE;
        const d = c.buildings[s.buildings[o]];
        const [x, y, bw, bd] = [s.buildings[o + 1], s.buildings[o + 2], s.buildings[o + 3], s.buildings[o + 4]];
        if (d.tags.some((t) => outdoorTags.includes(t))) region.outdoor[b] = 1;
        if (siteTag >= 0 && d.tags.includes(siteTag)) region.outdoor[b] = 2;
        if (d.roof === 'None') {
          // Parks and plazas: crossing paths, benches and, in the middle, a fountain.
          if (parkTag >= 0 && d.tags.includes(parkTag) && !(farmTag >= 0 && d.tags.includes(farmTag))) {
            const [lx, ly, lw, lh] = [s.buildings[o + 5], s.buildings[o + 6], s.buildings[o + 7], s.buildings[o + 8]];
            const pcx = ox + lx + lw / 2, pcz = oz + ly + lh / 2;
            const plaza = d.id === 'plaza';
            const pathCol = 0xe6dccb;
            if (!plaza) {
              paths.add(pcx, 0.005, pcz, lw * 0.96, 0.01, 0.9, pathCol);
              paths.add(pcx, 0.005, pcz, 0.9, 0.01, lh * 0.96, pathCol);
              const diag = Math.hypot(lw, lh) * 0.46;
              paths.add(pcx, 0.004, pcz, diag, 0.01, 0.7, pathCol, Math.atan2(lh, lw));
              paths.add(pcx, 0.004, pcz, diag, 0.01, 0.7, pathCol, -Math.atan2(lh, lw));
            }
            const fr = plaza ? 1.2 : Math.min(lw, lh) * 0.14;
            basins.add(pcx, 0, pcz, fr * 2.2, 0.22, fr * 2.2, 0xcfc6b8);
            water.add(pcx, 0.02, pcz, fr * 1.9, 0.22, fr * 1.9, 0x7cc6e0);
            basins.add(pcx, 0, pcz, 0.25, 0.6, 0.25, 0xcfc6b8);
            // Benches around the fountain.
            for (let k = 0; k < 4; k++) {
              const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
              const rr = fr * 1.1 + 1.0;
              benches.add(pcx + Math.cos(a) * rr, 0, pcz + Math.sin(a) * rr, 0.9, 0.18, 0.3, 0x8d6e63, -a + Math.PI / 2);
            }
          }
          continue;
        }
        const height = BASE_H + d.floors * FLOOR_H;
        const cx = ox + x + bw / 2;
        const cz = oz + y + bd / 2;
        m.compose(new THREE.Vector3(cx, 0, cz), q, new THREE.Vector3(bw * FOOT, height, bd * FOOT));
        this.bodies.setMatrixAt(bi, m);
        const shopFront = d.tags.some((t) => commercial.includes(t));
        const ordinary = d.roof === 'Flat' && (d.dwellings > 0 || d.tags.some((t) => ordinaryTags.includes(t)));
        // Neighbourhood style (see style.ts): homes and offices take its walls and roofs.
        const st = styleAt(s.info.id, x, y, d.floors, hash);
        const styled = st.id !== 'classic' && (ordinary || d.dwellings > 0);
        if (styled) col.setHex(pick(st.walls, hash(b, s.info.id, 9)));
        else facadeColor(d.color, hash(b, ri, 9), ordinary, col);
        this.bodies.setColorAt(bi, col);
        const facade = col.getHex();
        // Which side faces the street (the lot's frontage): north if the building sits at
        // the top of its lot.
        const north = y === s.buildings[o + 6];
        const fz = north ? cz - (bd * FOOT) / 2 : cz + (bd * FOOT) / 2;
        if (d.roof === 'Flat' && d.floors >= 2) {
          // Ground floor: shop windows for businesses, a stone plinth for homes.
          const plinthH = BASE_H + FLOOR_H * 0.95;
          const big = d.floors >= 3 && d.dwellings > 0 && hash(b, ri, 21) < 0.45;
          const shopLike = shopFront || big;
          plinths.add(cx, 0, cz, bw * FOOT * 1.016, plinthH, bd * FOOT * 1.016, shopLike ? 0x55676c : col.clone().multiplyScalar(0.86).getHex());
          if (shopLike) {
            const w = bw * (0.55 + hash(b, ri, 22) * 0.3);
            awnings.add(cx, BASE_H + FLOOR_H * 0.98, fz, w, 0.05, 0.55, awningColor(hash(b, ri, 23)), north ? Math.PI : 0, 0.35);
          }
          // Cornice and a parapet around the roof terrace.
          const light = col.clone().lerp(new THREE.Color(styled ? st.trim : 0xffffff), 0.45).getHex();
          cornices.add(cx, height - 0.04, cz, bw * FOOT * 1.037, 0.1, bd * FOOT * 1.037, light);
          const [pw, pd, t, ph] = [bw * FOOT * 1.037, bd * FOOT * 1.037, 0.14, 0.2];
          cornices.add(cx, height, cz - pd / 2 + t / 2, pw, ph, t, light);
          cornices.add(cx, height, cz + pd / 2 - t / 2, pw, ph, t, light);
          cornices.add(cx - pw / 2 + t / 2, height, cz, t, ph, pd, light);
          cornices.add(cx + pw / 2 - t / 2, height, cz, t, ph, pd, light);
          // Balconies on the street side of apartment blocks, one per floor above the shops.
          if (d.dwellings > 0 && d.floors >= 3 && hash(b, s.info.id, 24) < st.balconies) {
            const out = north ? -1 : 1;
            const bwid = bw * FOOT * (0.35 + hash(b, s.info.id, 25) * 0.45);
            const rail = st.id === 'modern' ? 0x9fb4c0 : st.trim;
            for (let f = 1; f < d.floors; f++) {
              const yb = BASE_H + f * FLOOR_H + 0.02;
              balconies.add(cx, yb, fz + out * 0.22, bwid, 0.06, 0.44, light);
              balconies.add(cx, yb + 0.06, fz + out * 0.42, bwid, 0.2, 0.04, rail);
            }
          }
          // Rooftop: a water tank, machines and the stair hut on taller blocks.
          if (d.floors >= 3) {
            const top = height + 0.06;
            const rx = (k: number) => cx + (hash(b, ri, 40 + k) - 0.5) * bw * 0.55;
            const rz = (k: number) => cz + (hash(b, ri, 50 + k) - 0.5) * bd * 0.55;
            if (hash(b, ri, 30) < 0.6) {
              tanks.add(rx(0), top + 0.25, rz(0), 0.7, 0.6, 0.7, 0x9c8f84);
              props.add(rx(0), top, rz(0), 0.5, 0.25, 0.5, 0x6f6660);
            }
            const n = 1 + Math.floor(hash(b, ri, 31) * 3);
            for (let k = 1; k <= n; k++) props.add(rx(k), top, rz(k), 0.42, 0.22, 0.32, 0xd3d6d8);
            props.add(rx(9), top, rz(9), 0.8, 0.45, 0.7, col.setHex(FLAT_ROOF).multiplyScalar(0.88).getHex());
          }
        }
        // A terrace on the pavement in front of cafés, restaurants and bars.
        if (d.tags.some((t) => terrace.includes(t))) {
          const out = north ? -1 : 1;
          const n = Math.max(2, Math.min(4, Math.floor(bw * FOOT / 1.1)));
          for (let k = 0; k < n; k++) {
            const tx = cx + (k - (n - 1) / 2) * 1.05;
            const tz = fz + out * (0.55 + (k % 2) * 0.1);
            tables.add(tx, 0, tz, 0.3, 0.24, 0.3, 0xf2f0ea);
            poles.add(tx, 0, tz, 0.6, 0.62, 0.6, 0xe8e4dc);
            umbrellas.add(tx, 0.55, tz, 0.75, 0.18, 0.75, awningColor(hash(b, ri, 23)));
          }
        }
        // Low businesses (one storey or pitched roof) still get an awning.
        if (shopFront && !(d.roof === 'Flat' && d.floors >= 2)) {
          awnings.add(cx, BASE_H + FLOOR_H * 0.9, fz, bw * 0.7, 0.05, 0.4, awningColor(hash(b, ri, 23)), north ? Math.PI : 0, 0.45);
        }
        col.setHex(facade);
        this.bodyOwner[bi] = (ri << 20) | b;
        const jobs = d.jobs.reduce((a, j) => a + j.count, 0);
        this.expected[bi] = Math.max(1, d.dwellings * 1.6 + jobs * 0.5);
        region.bodyIndex[b] = bi++;
        const pitched = d.roof === 'Gabled';
        const styledRoof = pitched && !st.dataRoof;
        const shape = !pitched ? 'flat' : st.dataRoof ? 'gable' : pickShape(st.shapes, hash(b, s.info.id, 12));
        if (styledRoof && shape !== 'flat') col.setHex(pick(st.roofs, hash(b, s.info.id, 13))).offsetHSL(0, 0, (hash(b, ri, 11) - 0.5) * 0.05);
        else if (pitched && shape !== 'flat') roofColor(d.roof_color, col);
        else col.setHex(styled || pitched ? st.flatRoof : FLAT_ROOF).offsetHSL(0, 0, (hash(b, ri, 11) - 0.5) * 0.05);
        if (shape !== 'flat') {
          const rh = Math.min(bw, bd) * st.pitch;
          // Ridge along the street (brick, Mediterranean) or gable to the street.
          const along = st.id === 'brick' || st.id === 'mediterranean' || (st.id === 'nordic' && hash(b, s.info.id, 14) < 0.5);
          const sx = bw * FOOT * 1.085, sz = bd * FOOT * 1.085;
          if (along) m.compose(new THREE.Vector3(cx, height, cz), rq, new THREE.Vector3(sz, rh, sx));
          else m.compose(new THREE.Vector3(cx, height, cz), q, new THREE.Vector3(sx, rh, sz));
          const im = shape === 'hip' ? roofsH : roofsG;
          const k = shape === 'hip' ? hi++ : gi++;
          im.setMatrixAt(k, m);
          im.setColorAt(k, col);
          // A chimney on some houses.
          if (d.dwellings > 0 && hash(b, s.info.id, 15) < st.chimneys) {
            const side = hash(b, s.info.id, 16) < 0.5 ? -1 : 1;
            const off = Math.min(bw, bd) * FOOT * 0.22 * side;
            const [chx, chz] = along ? [cx + off, cz] : [cx, cz + off];
            props.add(chx, height + rh * 0.3, chz, 0.32, rh * 0.75 + 0.2, 0.32, st.id === 'nordic' ? 0xe9e4da : 0x8a4c3c);
          }
        } else if (pitched) {
          // A flat roof on a house: a terrace with a low parapet.
          m.compose(new THREE.Vector3(cx, height, cz), q, new THREE.Vector3(bw * FOOT * 1.03, 0.08, bd * FOOT * 1.03));
          roofsF.setMatrixAt(fi, m);
          roofsF.setColorAt(fi++, col);
          const pc = new THREE.Color(st.trim).getHex();
          const [pw, pd, t, ph] = [bw * FOOT * 1.04, bd * FOOT * 1.04, 0.1, 0.16];
          cornices.add(cx, height, cz - pd / 2 + t / 2, pw, ph, t, pc);
          cornices.add(cx, height, cz + pd / 2 - t / 2, pw, ph, t, pc);
          cornices.add(cx - pw / 2 + t / 2, height, cz, t, ph, pd, pc);
          cornices.add(cx + pw / 2 - t / 2, height, cz, t, ph, pd, pc);
        } else {
          m.compose(new THREE.Vector3(cx, height, cz), q, new THREE.Vector3(bw * FOOT * 1.03, 0.08, bd * FOOT * 1.03));
          roofsF.setMatrixAt(fi, m);
          roofsF.setColorAt(fi++, col);
          if (solar && hash(b, ri, 31) < 0.6) {
            // Two rows of panels in the middle of the terrace.
            const pw = bw * FOOT * 0.6, pd = bd * FOOT * 0.18;
            panels.push(new THREE.Matrix4().compose(new THREE.Vector3(cx, height + 0.08, cz - bd * FOOT * 0.14), q, new THREE.Vector3(pw, 0.04, pd)));
            panels.push(new THREE.Matrix4().compose(new THREE.Vector3(cx, height + 0.08, cz + bd * FOOT * 0.14), q, new THREE.Vector3(pw, 0.04, pd)));
          }
        }
      }
      // Bus stops along avenues, once the town has its electric buses.
      if ((s.info.techs ?? []).includes('electric_buses')) {
        for (let ty = 1; ty < h - 1; ty++) {
          for (let tx = 1; tx < w - 1; tx++) {
            if (s.tiles[ty * w + tx] !== 6) continue;
            const av = (x: number, y: number) => s.tiles[y * w + x] === 2;
            const alongX = av(tx, ty - 1) || av(tx, ty + 1);
            const alongZ = !alongX && (av(tx - 1, ty) || av(tx + 1, ty));
            if (!(alongX && tx % 11 === 5) && !(alongZ && ty % 11 === 5)) continue;
            const sx = ox + tx + 0.5, sz = oz + ty + 0.5;
            const rot = alongX ? 0 : Math.PI / 2;
            const back = alongX ? (av(tx, ty - 1) ? 0.3 : -0.3) : av(tx - 1, ty) ? 0.3 : -0.3;
            const [bx, bz] = alongX ? [sx, sz + back] : [sx + back, sz];
            shelters.add(bx, 0.62, bz, 1.0, 0.05, 0.45, 0x4a7fb5, rot);
            shelters.add(bx + (alongX ? 0 : back * 0.6), 0, bz + (alongX ? back * 0.6 : 0), alongX ? 1.0 : 0.04, 0.6, alongX ? 0.04 : 1.0, 0xcfe3ea);
          }
        }
      }
      // Street lamps on the pavements, every few tiles along the street.
      for (let ty = 1; ty < h - 1; ty++) {
        for (let tx = 1; tx < w - 1; tx++) {
          if (s.tiles[ty * w + tx] !== 6) continue;
          const road = (x: number, y: number) => { const k = s.tiles[y * w + x]; return k === 1 || k === 2; };
          const alongX = road(tx, ty - 1) || road(tx, ty + 1);
          const alongZ = road(tx - 1, ty) || road(tx + 1, ty);
          if (!(alongX && tx % 4 === 0) && !(alongZ && !alongX && ty % 4 === 0)) continue;
          // Near the kerb side of the tile.
          const kx = road(tx - 1, ty) ? 0.2 : road(tx + 1, ty) ? 0.8 : 0.5;
          const kz = road(tx, ty - 1) ? 0.2 : road(tx, ty + 1) ? 0.8 : 0.5;
          poles.add(ox + tx + kx, 0, oz + ty + kz, 1, 0.95, 1, 0x5f6670);
          lampHeads.push(new THREE.Matrix4().compose(new THREE.Vector3(ox + tx + kx, 0.95, oz + ty + kz), q, new THREE.Vector3(0.16, 0.08, 0.16)));
        }
      }
      // Trees: parks, gardens and countryside.
      for (let ty = 0; ty < h; ty++) {
        for (let tx = 0; tx < w; tx++) {
          const k = s.tiles[ty * w + tx];
          const r = hash(tx, ty, ri + 77);
          const p = k === 7 ? 0.16 : k === 0 ? 0.035 : 0;
          if (r < p) trees.push([ox + tx + 0.5 + (hash(tx, ty, 5) - 0.5) * 0.6, oz + ty + 0.5 + (hash(tx, ty, 6) - 0.5) * 0.6, hash(tx, ty, 8)]);
        }
      }
      this.regions.push(region);
    });
    this.bodies.count = bi;
    roofsG.count = gi;
    roofsH.count = hi;
    roofsF.count = fi;
    for (const im of [this.bodies, roofsG, roofsH, roofsF]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      this.layer.add(im);
    }
    // Solar panels (Phase 7): dark glass over part of the flat roofs.
    const solarPanels = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ color: 0x4a6fa5 }), Math.max(1, panels.length));
    panels.forEach((pm, k) => solarPanels.setMatrixAt(k, pm));
    solarPanels.count = panels.length;
    solarPanels.instanceMatrix.needsUpdate = true;
    solarPanels.computeBoundingSphere();
    this.layer.add(solarPanels);
    const details = [plinths, cornices, awnings, props, tanks, balconies].map((x) => x.mesh(true));
    for (const im of details) this.layer.add(im);
    for (const bt of [poles, benches, basins, water, tables, umbrellas, shelters]) this.layer.add(bt.mesh(true));
    this.layer.add(paths.mesh(false));
    // Lamp heads glow at night (see setNight).
    this.lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.lampMat, Math.max(1, lampHeads.length));
    lampHeads.forEach((lm, k) => this.lamps.setMatrixAt(k, lm));
    this.lamps.count = lampHeads.length;
    this.lamps.instanceMatrix.needsUpdate = true;
    this.lamps.computeBoundingSphere();
    this.layer.add(this.lamps);
    for (const im of [this.bodies, roofsG, roofsH, roofsF]) {
      im.castShadow = true;
      im.receiveShadow = true;
    }
    // Rooftop props hide with the roofs in the cutaway view.
    this.roofs = [roofsG, roofsH, roofsF, solarPanels, details[3], details[4]];
    this.statics = statics;
    this.slabs = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshLambertMaterial({ color: 0xd7c4a3, transparent: true, opacity: 0.38, depthWrite: false }),
      6000,
    );
    this.slabs.count = 0;
    this.slabs.frustumCulled = false;
    this.layer.add(this.slabs);
    this.addTrees(trees);
    this.addHighways(statics);
    this.addWoods(statics);
    this.addImpostors(statics);
    // Everything built on the flat plane goes onto the land (trees: in colourTrees).
    for (const o of this.layer.children) {
      if (o instanceof THREE.InstancedMesh && !o.userData.onLand && o !== this.slabs) {
        terrain.placeInstances(o);
        o.userData.onLand = true;
      }
    }
  }

  /**
   * Far towns (not downloaded): a cluster of grey blocks on the lawn whose
   * number follows the population, enough to read the world map from far away.
   */
  private addImpostors(statics: RegionStatic[]) {
    const far = this.meta.filter((m) => !statics.some((s) => s.info.id === m.id));
    if (!far.length) return;
    const blocks: THREE.Matrix4[] = [];
    const q = new THREE.Quaternion();
    for (const m of far) {
      const n = Math.min(400, Math.max(12, Math.round(m.population / 40)));
      const spread = Math.min(m.size * 0.45, 25 + Math.sqrt(n) * 7);
      for (let k = 0; k < n; k++) {
        const r = Math.sqrt(hash(m.id, k, 61)) * spread;
        const a = hash(m.id, k, 62) * Math.PI * 2;
        const hgt = 0.6 + hash(m.id, k, 63) * hash(m.id, k, 64) * (6 * (1 - r / spread) + 1);
        blocks.push(
          new THREE.Matrix4().compose(
            new THREE.Vector3(m.origin[0] + m.size / 2 + Math.cos(a) * r, 0, m.origin[1] + m.size / 2 + Math.sin(a) * r),
            q,
            new THREE.Vector3(4, hgt, 4),
          ),
        );
      }
    }
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ color: 0xb0bec5 }), Math.max(1, blocks.length));
    blocks.forEach((b, k) => im.setMatrixAt(k, b));
    im.count = blocks.length;
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    this.layer.add(im);
  }

  /** Trees, recoloured as the seasons pass. */
  private treeSets: { crowns: THREE.InstancedMesh; trees: [number, number, number, number?][] }[] = [];
  private seasonDay = -1;
  setSeason(doy: number) {
    const day = Math.floor(doy);
    if (day === this.seasonDay) return;
    this.seasonDay = day;
    for (const s of this.treeSets) this.colourTrees(s.crowns, s.trees);
  }

  private colourTrees(crowns: THREE.InstancedMesh, trees: [number, number, number, number?][]) {
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const day = Math.max(0, this.seasonDay);
    trees.forEach(([x, z, r, k = 1], i) => {
      const full = (0.75 + r * 0.6) * k;
      const s = full * seasonalTree(r, day, col);
      // The crown shrinks towards the trunk top when bare.
      m.compose(v.set(x, 0.9 * full * (1 - s / full), z), q, sc.set(s, s, s));
      crowns.setMatrixAt(i, m);
      crowns.setColorAt(i, col);
    });
    crowns.instanceMatrix.needsUpdate = true;
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    terrain.placeInstances(crowns);
    crowns.userData.onLand = true;
  }

  private addTrees(trees: [number, number, number, number?][]) {
    const crowns = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.5, 0).translate(0, 0.9, 0), weatherize(new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true })), trees.length);
    const trunks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.4, 0.12).translate(0, 0.2, 0), new THREE.MeshLambertMaterial({ color: 0x7a5236 }), trees.length);
    const m = new THREE.Matrix4();
    const col = new THREE.Color();
    const q = new THREE.Quaternion();
    trees.forEach(([x, z, r, k], i) => {
      const s = (0.75 + r * 0.6) * (k ?? 1);
      m.compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(s, s, s));
      crowns.setMatrixAt(i, m);
      trunks.setMatrixAt(i, m);
      crowns.setColorAt(i, col.setHex(0xffffff));
    });
    this.colourTrees(crowns, trees);
    this.treeSets.push({ crowns, trees });
    for (const im of [crowns, trunks]) {
      im.castShadow = true;
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      this.layer.add(im);
    }
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
  }

  /**
   * Highways between towns: from each town's exit straight out for a while, then a smooth
   * winding curve across the country (Catmull-Rom through a few jittered points).
   */
  private highwayPaths(statics: RegionStatic[]): { a: number; b: number; fine: Float32Array; coarse: Float32Array }[] {
    const exit = (from: number, to: number) => {
      const s = statics.find((x) => x.info.id === from);
      const g = s?.info.gateways.find((x) => x.to_region === to);
      if (!s || !g || g.x === undefined || g.y === undefined) return null;
      const x = s.info.origin[0] + g.x + 0.5, z = s.info.origin[1] + g.y + 0.5;
      // Outwards: across the nearest edge of the town.
      const [ox, oz] = s.info.origin;
      const d = [x - ox, ox + s.info.width - x, z - oz, oz + s.info.height - z];
      const k = d.indexOf(Math.min(...d));
      const out = [[-1, 0], [1, 0], [0, -1], [0, 1]][k];
      return { x, z, ox: out[0], oz: out[1] };
    };
    const paths: { a: number; b: number; fine: Float32Array; coarse: Float32Array }[] = [];
    for (const hw of this.highways) {
      const a = exit(hw.a, hw.b);
      const b = exit(hw.b, hw.a);
      if (!a || !b) continue;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const lead = Math.min(60, len * 0.15);
      const ctrl: [number, number][] = [
        [a.x, a.z],
        [a.x + a.ox * lead, a.z + a.oz * lead],
      ];
      const [sx, sz] = [a.x + a.ox * lead, a.z + a.oz * lead];
      const [ex, ez] = [b.x + b.ox * lead, b.z + b.oz * lead];
      const dl = Math.hypot(ex - sx, ez - sz) || 1;
      const [nx, nz] = [-(ez - sz) / dl, (ex - sx) / dl];
      const bends = Math.max(1, Math.round(dl / 220));
      for (let k = 1; k <= bends; k++) {
        const t = k / (bends + 1);
        const off = (hash(hw.a * 31 + hw.b, k, 71) - 0.5) * Math.min(160, dl * 0.35);
        ctrl.push([sx + (ex - sx) * t + nx * off, sz + (ez - sz) * t + nz * off]);
      }
      ctrl.push([ex, ez], [b.x, b.z]);
      const curve = new THREE.CatmullRomCurve3(ctrl.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
      const total = curve.getLength();
      const fine = curve.getSpacedPoints(Math.max(8, Math.ceil(total / 3)));
      const coarse = curve.getSpacedPoints(Math.max(4, Math.ceil(total / 30)));
      paths.push({
        a: hw.a,
        b: hw.b,
        fine: Float32Array.from(fine.flatMap((p) => [p.x, p.z])),
        coarse: Float32Array.from(coarse.flatMap((p) => [p.x, p.z])),
      });
    }
    return paths;
  }

  /** The highways as ribbons on the land, and the maglev beside them (Phase 7). */
  private addHighways(statics: RegionStatic[]) {
    const maglev = (id: number) => (statics.find((x) => x.info.id === id)?.info.techs ?? []).includes('maglev');
    const pos: number[] = [];
    const idx: number[] = [];
    const posts: THREE.Matrix4[] = [];
    const beams: THREE.Matrix4[] = [];
    const v = new THREE.Vector3();
    for (const p of this.roadPaths) {
      const n = p.fine.length / 2;
      const rail = maglev(p.a) && maglev(p.b);
      for (let i = 0; i < n; i++) {
        const x = p.fine[i * 2], z = p.fine[i * 2 + 1];
        const j = Math.min(n - 1, i + 1), k = Math.max(0, i - 1);
        const tx = p.fine[j * 2] - p.fine[k * 2], tz = p.fine[j * 2 + 1] - p.fine[k * 2 + 1];
        const tl = Math.hypot(tx, tz) || 1;
        const [nx, nz] = [-tz / tl, tx / tl];
        const base = pos.length / 3;
        for (const side of [-1, 1]) {
          const px = x + nx * side * 0.6, pz = z + nz * side * 0.6;
          terrain.place(px, 0.12, pz, v);
          pos.push(v.x, v.y, v.z);
        }
        if (i > 0) idx.push(base - 2, base, base - 1, base - 1, base, base + 1);
        if (rail && i % 4 === 0 && i + 4 < n) {
          // A beam to the point four steps on, on posts.
          const x2 = p.fine[(i + 4) * 2] + nx * 2.2, z2 = p.fine[(i + 4) * 2 + 1] + nz * 2.2;
          const x1 = x + nx * 2.2, z1 = z + nz * 2.2;
          const len = Math.hypot(x2 - x1, z2 - z1);
          const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(z2 - z1, x2 - x1));
          beams.push(new THREE.Matrix4().compose(new THREE.Vector3((x1 + x2) / 2, 1.1, (z1 + z2) / 2), q, new THREE.Vector3(len, 0.18, 0.7)));
          posts.push(new THREE.Matrix4().compose(new THREE.Vector3(x1, 0.55, z1), q, new THREE.Vector3(0.25, 1.1, 0.25)));
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const road = new THREE.Mesh(g, weatherize(new THREE.MeshLambertMaterial({ color: 0x4a505c, side: THREE.DoubleSide })));
    road.receiveShadow = true;
    this.layer.add(road);
    if (beams.length) {
      const railMat = new THREE.MeshLambertMaterial({ color: 0xf5f5f5 });
      for (const list of [beams, posts]) {
        const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), railMat, list.length);
        list.forEach((m, k) => im.setMatrixAt(k, m));
        this.layer.add(im);
      }
    }
  }

  /**
   * Land around the towns: meadows rising into forested hills and rocky, snow-capped
   * mountains between the towns. This land is where towns will expand (Phase 4).
   */
  private addLand(statics: RegionStatic[]) {
    // Every town, downloaded or not.
    const rects = [
      ...statics.map((s) => [s.info.origin[0], s.info.origin[1], s.info.width, s.info.height]),
      ...this.meta.map((m) => [m.origin[0], m.origin[1], m.size, m.size]),
    ];
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z, w, h] of rects) {
      minX = Math.min(minX, x);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x + w);
      maxZ = Math.max(maxZ, z + h);
    }
    const margin = 1600;
    const step = 12;
    const x0 = Math.floor((minX - margin) / step) * step, z0 = Math.floor((minZ - margin) / step) * step;
    const nx = Math.ceil((maxX - minX + 2 * margin) / step), nz = Math.ceil((maxZ - minZ + 2 * margin) / step);
    const land = terrain.buildLand(x0, z0, nx * step, nz * step, step);
    const g = terrainGrid(x0, z0, nx, nz, step, (i, j) => land.y[j * land.nx + i], (i, j, y, slope, out) => landColor(y - terrain.base(x0 + i * step, z0 + j * step), slope, x0 + i * step, z0 + j * step, out));
    const mesh = new THREE.Mesh(g, weatherize(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })));
    mesh.receiveShadow = true;
    this.layer.add(mesh);
    this.landRects = rects;
    this.landBox = [minX, minZ, maxX, maxZ];
  }

  private landRects: number[][] = [];
  private landBox = [0, 0, 0, 0];

  /** Woods: clusters of trees in the countryside and forests on the hillsides. */
  private addWoods(_statics: RegionStatic[]) {
    const rects = this.landRects;
    const [minX, minZ, maxX, maxZ] = this.landBox;
    const trees: [number, number, number, number][] = [];
    const inside = (x: number, z: number) => rects.some(([rx, rz, w, h]) => x > rx - 6 && x < rx + w + 6 && z > rz - 6 && z < rz + h + 6);
    const onRoad = (x: number, z: number) =>
      this.roadPaths.some((p) => {
        for (let i = 0; i < p.coarse.length; i += 2) if (Math.abs(p.coarse[i] - x) < 18 && Math.abs(p.coarse[i + 1] - z) < 18) return true;
        return false;
      });
    for (let i = 0; i < 900; i++) {
      const cx = minX - 700 + hash(i, 1, 91) * (maxX - minX + 1400);
      const cz = minZ - 700 + hash(i, 2, 91) * (maxZ - minZ + 1400);
      if (inside(cx, cz)) continue;
      const y = terrain.ground(cx, cz) - terrain.base(cx, cz);
      // Forests on the lower slopes; bare rock and snow higher up; a few copses below.
      const forest = y > 8 && y < 62;
      if (!forest && hash(i, 5, 91) > 0.3) continue;
      const n = forest ? 40 + Math.floor(hash(i, 3, 91) * 70) : 8 + Math.floor(hash(i, 3, 91) * 25);
      const r = forest ? 14 + hash(i, 4, 91) * 22 : 4 + hash(i, 4, 91) * 10;
      for (let k = 0; k < n; k++) {
        const a = hash(i, k, 92) * Math.PI * 2;
        const rr = Math.sqrt(hash(i, k, 93)) * r;
        const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
        if (inside(x, z) || onRoad(x, z)) continue;
        const ty = terrain.ground(x, z) - terrain.base(x, z);
        if (ty > 72) continue;
        trees.push([x, z, forest ? hash(i, k, 94) * 0.3 : hash(i, k, 94), 1.8 + hash(i, k, 95) * 1.2]);
      }
    }
    this.addTrees(trees);
  }

  /** Updates lit windows from occupancy (awake occupants per building). */
  setOccupancy(region: number, occ: Uint32Array) {
    const r = this.regions[region];
    if (!r) return;
    const arr = this.litAttr.array as Float32Array;
    for (let b = 0; b < occ.length; b++) {
      const bi = r.bodyIndex[b];
      if (bi < 0) continue;
      const awake = occ[b] >>> 16;
      arr[bi] = awake === 0 ? 0 : Math.min(1, 0.25 + awake / this.expected[bi]);
    }
    this.litAttr.needsUpdate = true;
  }

  /**
   * Cutaway view when zoomed in: roofs disappear, walls become glass-like and each storey
   * gets a floor slab, so people can be seen on their own floor from above.
   */
  setInteriors(on: boolean) {
    if (on === this.interiors) return;
    this.interiors = on;
    this.bodyMat.transparent = on;
    this.bodyMat.opacity = on ? 0.2 : 1;
    this.bodyMat.depthWrite = !on;
    this.bodyMat.needsUpdate = true;
    for (const r of this.roofs) r.visible = !on;
    this.slabs.visible = on;
    if (!on) this.slabCentre.set(1e9, 0, 1e9);
  }

  /** Rebuilds floor slabs around the camera target when it has moved enough. */
  updateInteriors(centre: THREE.Vector3, radius: number) {
    if (!this.interiors) return;
    if (this.slabCentre.distanceTo(centre) < radius * 0.25 && Math.abs(this.slabRadius - radius) < radius * 0.2) return;
    this.slabCentre.copy(centre);
    this.slabRadius = radius;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scale = new THREE.Vector3();
    let n = 0;
    const cap = (this.slabs.instanceMatrix.array as Float32Array).length / 16;
    for (const s of this.statics) {
      const [ox, oz] = s.info.origin;
      for (let o = 0; o < s.buildings.length && n < cap; o += BUILDING_STRIDE) {
        const def = this.content.buildings[s.buildings[o]];
        if (def.roof === 'None') continue;
        const [x, y, bw, bd] = [s.buildings[o + 1], s.buildings[o + 2], s.buildings[o + 3], s.buildings[o + 4]];
        const cx = ox + x + bw / 2;
        const cz = oz + y + bd / 2;
        if (Math.abs(cx - centre.x) > radius || Math.abs(cz - centre.z) > radius) continue;
        for (let f = 0; f < def.floors && n < cap; f++) {
          pos.set(cx, BASE_H + f * FLOOR_H, cz);
          m.compose(pos, q, scale.set(bw * FOOT * 0.98, 0.035, bd * FOOT * 0.98));
          this.slabs.setMatrixAt(n++, m);
        }
      }
    }
    this.slabs.count = n;
    terrain.placeInstances(this.slabs);
  }
}
