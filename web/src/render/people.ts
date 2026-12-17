// People and cars: instanced voxel figures, positions interpolated analytically along
// their trip routes (position = f(route, departure, arrival, now)).

import * as THREE from 'three';
import { terrain } from './terrain';

/** Moves a point of the sim plane onto the land (terrain.ts); returns the turned yaw. */
function onLand(pos: THREE.Vector3, yaw: number): number {
  const turn = terrain.turn(pos.x, pos.z);
  terrain.place(pos.x, pos.y, pos.z, pos);
  return yaw + turn;
}
import {
  AGENT_STRIDE,
  A_ACT,
  A_DEPART,
  A_FROM,
  A_HOUSEHOLD,
  A_INFO,
  A_PLACE,
  A_TO,
  A_UNTIL,
  BUILDING_STRIDE,
  F_ALIVE,
  F_CAR,
  F_FEMALE,
  NONE,
  R_AWAY,
  R_NONE,
  R_TRAVEL,
  routeKey,
  SERVICE_AMBULANCE,
  SERVICE_STRIDE,
} from '../sim/protocol';
import type { CityRegion, Content } from './city';
import { BASE_H, FLOOR_H, FOOT } from './city';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Weather } from '../sim/weather';

/** Four dark wheels for a vehicle of half-width `w` and half-length `l`. */
function wheels(w: number, l: number, r: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      parts.push(new THREE.BoxGeometry(0.07, r * 2, r * 2).translate(sx * w, r, sz * l));
    }
  }
  return mergeGeometries(parts)!;
}

/** Boxes with their own colours (vertex colours), merged: one draw call per vehicle type. */
function painted(parts: [number, number, number, number, number, number, number][]): THREE.BufferGeometry {
  const c = new THREE.Color();
  return mergeGeometries(
    parts.map(([w, h, d, x, y, z, hex]) => {
      const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      c.setHex(hex);
      const n = g.getAttribute('position').count;
      const cols = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) cols.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      return g;
    }),
  )!;
}

function paintedWheels(w: number, l: number, r: number): [number, number, number, number, number, number, number][] {
  const out: [number, number, number, number, number, number, number][] = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) out.push([0.07, r * 2, r * 2, sx * w, r, sz * l, 0x2b2b2e]);
  return out;
}

const GLASS = 0x9fc3d6;
/** Service vehicles, facing +z (front at +z). */
const SERVICE_GEOMETRY = [
  // 0 delivery van: white cab, cargo box (tinted per company by the instance colour).
  painted([
    [0.46, 0.48, 0.74, 0, 0.34, -0.12, 0xffffff],
    [0.44, 0.34, 0.3, 0, 0.27, 0.38, 0xf2f2f2],
    [0.38, 0.13, 0.02, 0, 0.35, 0.535, GLASS],
    ...paintedWheels(0.21, 0.36, 0.08),
  ]),
  // 1 rubbish lorry: green body, white cab.
  painted([
    [0.52, 0.52, 0.9, 0, 0.37, -0.16, 0x2e7d32],
    [0.5, 0.06, 0.92, 0, 0.64, -0.16, 0x1b5e20],
    [0.5, 0.38, 0.34, 0, 0.29, 0.46, 0xeeeeee],
    [0.44, 0.14, 0.02, 0, 0.38, 0.635, GLASS],
    ...paintedWheels(0.25, 0.44, 0.1),
  ]),
  // 2 taxi: yellow saloon with a roof sign.
  painted([
    [0.42, 0.16, 0.84, 0, 0.15, 0, 0xfbc02d],
    [0.36, 0.15, 0.4, 0, 0.3, -0.06, GLASS],
    [0.16, 0.06, 0.08, 0, 0.405, -0.04, 0xffffff],
    [0.43, 0.035, 0.6, 0, 0.17, 0, 0x212121],
    ...paintedWheels(0.2, 0.27, 0.075),
  ]),
  // 3 ambulance: white box van with a red band.
  painted([
    [0.48, 0.5, 0.72, 0, 0.35, -0.14, 0xffffff],
    [0.46, 0.36, 0.3, 0, 0.28, 0.37, 0xffffff],
    [0.49, 0.07, 1.03, 0, 0.3, 0.01, 0xd32f2f],
    [0.4, 0.13, 0.02, 0, 0.37, 0.525, GLASS],
    ...paintedWheels(0.22, 0.36, 0.08),
  ]),
];
const COMPANIES = [0xffffff, 0xffffff, 0x8d6e63, 0x1565c0, 0xc62828, 0xef6c00, 0x00897b];

/** Private cars: saloon, hatchback, SUV and minivan, as transforms of the same parts
 * (body, cabin, wheels). */
const CAR_SHAPES = (() => {
  const shape = (body: number[], cabin: number[], wheel: number[]) =>
    [body, cabin, wheel].map(([sx, sy, sz, y, z]) => new THREE.Matrix4().makeTranslation(0, y, z).multiply(new THREE.Matrix4().makeScale(sx, sy, sz)));
  return [
    shape([1, 1, 1, 0, 0], [1, 1, 1, 0, 0], [1, 1, 1, 0, 0]),
    shape([1, 1.05, 0.8, 0, 0], [1, 1.05, 1, 0, 0.03], [1, 1, 0.8, 0, 0]),
    shape([1.06, 1.55, 1.08, 0, 0], [1.05, 1.15, 1.25, 0.09, 0.02], [1.06, 1.3, 1.08, 0, 0]),
    shape([1.06, 1.7, 1.12, 0, 0], [1.04, 1.5, 1.7, 0.07, 0.02], [1.06, 1.2, 1.12, 0, 0]),
  ];
})();

/** Bicycle (wheels along z), the rider sits on top. */
const BIKE = painted([
  [0.025, 0.17, 0.17, 0, 0.085, 0.17, 0x222222],
  [0.025, 0.17, 0.17, 0, 0.085, -0.17, 0x222222],
  [0.03, 0.03, 0.34, 0, 0.15, 0, 0xffffff],
  [0.16, 0.025, 0.025, 0, 0.22, 0.14, 0x333333],
]);
const BIKES = [0xc62828, 0x1565c0, 0x2e7d32, 0x212121, 0xf9a825, 0x6a1b9a, 0x00838f];

/** Several boxes merged into one geometry. */
function boxes(parts: [number, number, number, number, number, number][]): THREE.BufferGeometry {
  return mergeGeometries(parts.map(([w, h, d, x, y, z]) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)))!;
}

// Figures: the head is 0.15 × 0.14 × 0.14 centred at y = 0.44, facing +z.
/** Hair styles: short, long (to the shoulders), ponytail. */
const HAIR_SHORT = boxes([
  [0.165, 0.05, 0.155, 0, 0.525, 0],
  [0.165, 0.09, 0.03, 0, 0.475, -0.075],
  [0.02, 0.06, 0.1, 0.08, 0.49, -0.02],
  [0.02, 0.06, 0.1, -0.08, 0.49, -0.02],
]);
const HAIR_LONG = boxes([
  [0.165, 0.05, 0.155, 0, 0.525, 0],
  [0.17, 0.21, 0.035, 0, 0.425, -0.078],
  [0.022, 0.15, 0.11, 0.083, 0.45, -0.02],
  [0.022, 0.15, 0.11, -0.083, 0.45, -0.02],
]);
const HAIR_TAIL = boxes([
  [0.165, 0.05, 0.155, 0, 0.525, 0],
  [0.165, 0.09, 0.03, 0, 0.475, -0.075],
  [0.05, 0.13, 0.045, 0, 0.43, -0.105],
]);
const EYES = boxes([
  [0.026, 0.03, 0.012, 0.035, 0.452, 0.071],
  [0.026, 0.03, 0.012, -0.035, 0.452, 0.071],
]);
const ARMS = boxes([
  [0.045, 0.17, 0.07, 0.123, 0.265, 0],
  [0.045, 0.17, 0.07, -0.123, 0.265, 0],
]);
const SHOES = boxes([
  [0.07, 0.035, 0.125, 0.043, 0.018, 0.012],
  [0.07, 0.035, 0.125, -0.043, 0.018, 0.012],
]);
// Clothes and accessories (drawn over the basic figure).
const SKIRT = boxes([[0.21, 0.12, 0.14, 0, 0.135, 0]]);
const SHORTS = boxes([[0.168, 0.075, 0.106, 0, 0.13, 0]]);
const COAT = boxes([
  [0.216, 0.29, 0.135, 0, 0.225, 0],
  [0.05, 0.16, 0.075, 0.126, 0.27, 0],
  [0.05, 0.16, 0.075, -0.126, 0.27, 0],
]);
const CAP = boxes([
  [0.165, 0.045, 0.16, 0, 0.535, 0],
  [0.12, 0.012, 0.07, 0, 0.515, 0.105],
]);
const BRIMMED_HAT = boxes([
  [0.25, 0.012, 0.24, 0, 0.518, 0],
  [0.15, 0.075, 0.15, 0, 0.56, 0],
]);
const BEANIE = boxes([[0.17, 0.075, 0.16, 0, 0.535, -0.005]]);
const GLASSES = boxes([
  [0.05, 0.035, 0.008, 0.035, 0.452, 0.076],
  [0.05, 0.035, 0.008, -0.035, 0.452, 0.076],
  [0.03, 0.01, 0.008, 0, 0.46, 0.076],
]);
const UMBRELLA = boxes([
  [0.36, 0.03, 0.36, 0.04, 0.68, 0],
  [0.22, 0.04, 0.22, 0.04, 0.71, 0],
  [0.02, 0.26, 0.02, 0.1, 0.55, 0],
]);
const UMBRELLAS = [0x263238, 0xc62828, 0x1565c0, 0xf9a825, 0x6a1b9a, 0x2e7d32, 0xad1457, 0x37474f];
const BACKPACK = boxes([[0.15, 0.16, 0.065, 0, 0.27, -0.095]]);
const COATS = [0x2c3e50, 0x8d6e4f, 0x5d6d7e, 0x7b241c, 0x1b4f72, 0x4a4a4a];
const SKIRTS = [0x283593, 0x6a1b9a, 0x37474f, 0xad1457, 0x5d4037, 0x00695c];
const HATS = [0x263238, 0x795548, 0xb71c1c, 0x1565c0, 0x33691e, 0xf9a825, 0x6d4c41];
const BAGS = [0xe53935, 0x1e88e5, 0xfdd835, 0x43a047, 0x8e24aa, 0xfb8c00];

/** One instanced mesh filled anew every frame. */
class Layer {
  readonly mesh: THREE.InstancedMesh;
  n = 0;
  private c = new THREE.Color();
  constructor(geometry: THREE.BufferGeometry, capacity: number, color = 0xffffff, basic = false) {
    const mat = basic ? new THREE.MeshBasicMaterial({ color }) : new THREE.MeshLambertMaterial({ color });
    this.mesh = new THREE.InstancedMesh(geometry, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }
  add(m: THREE.Matrix4, color?: number) {
    if (this.n >= this.mesh.instanceMatrix.count) return;
    this.mesh.setMatrixAt(this.n, m);
    if (color !== undefined) this.mesh.setColorAt(this.n, this.c.setHex(color));
    this.n++;
  }
  begin() {
    this.n = 0;
  }
  end() {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

const HAIR_COLOURS = [0x2b1d14, 0x2b1d14, 0x4a2f1b, 0x4a2f1b, 0x7b4a24, 0xd8b36a, 0xc99a52, 0xa0461d];
const PANTS = [0x2f4a6d, 0x37474f, 0x263238, 0x8d7b65, 0x4e5b6e, 0x5d4037];

interface Route {
  pts: Float32Array; // world x, z pairs
  cum: Float32Array; // cumulative length
}

const SHIRTS = [0xe53935, 0x1e88e5, 0x43a047, 0xfdd835, 0x8e24aa, 0xfb8c00, 0x00acc1, 0xf06292, 0x6d4c41, 0xeeeeee, 0x3949ab, 0x7cb342];
const SKINS = [0xf5d0b0, 0xe0ac80, 0xc68642, 0x8d5524, 0xf1c27d, 0xffdbac];
const CARS = [0xd32f2f, 0x1976d2, 0xfbc02d, 0xffffff, 0x424242, 0x388e3c, 0x7b1fa2, 0xf57c00];

function hash(a: number, b = 0): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** How someone looks (same rules as the 3D figure), for the portrait on their profile. */
export interface Appearance {
  skin: number;
  shirt: number;
  pants: number;
  hair: number;
  /** 0 short, 1 long, 2 ponytail. */
  hairStyle: number;
  bald: boolean;
  glasses: boolean;
  age: number;
  female: boolean;
}

export function appearance(id: number, info: number): Appearance {
  const age = (info >>> 8) & 0xff;
  const seed = info >>> 16;
  const female = (info & F_FEMALE) !== 0;
  const r = hash(id, 32);
  let hair = HAIR_COLOURS[Math.floor(hash(id, 34) * HAIR_COLOURS.length)];
  if (age > 72) hair = 0xe9e5dc;
  else if (age > 55 && hash(id, 35) < 0.6) hair = 0xa8a8a6;
  return {
    skin: SKINS[(seed >> 4) % SKINS.length],
    shirt: SHIRTS[seed % SHIRTS.length],
    pants: PANTS[Math.floor(hash(id, 31) * PANTS.length)],
    hair,
    hairStyle: female ? (r < 0.5 ? 1 : r < 0.8 ? 2 : 0) : r < 0.06 ? 1 : 0,
    bald: !female && age > 45 && hash(id, 33) < 0.25,
    glasses: age >= 8 && hash(id, 46) < (age > 45 ? 0.45 : 0.18),
    age,
    female,
  };
}

export interface Pick {
  region: number;
  agent: number;
}

export class People {
  readonly group = new THREE.Group();
  private routes = new Map<string, Route>();
  private dyn = new Map<number, Uint32Array>();
  private legs: THREE.InstancedMesh;
  // Faces and hair (from medium distance), arms and shoes (close up).
  private hair: THREE.InstancedMesh[] = [];
  private eyes!: THREE.InstancedMesh;
  private arms!: THREE.InstancedMesh;
  private shoes!: THREE.InstancedMesh;
  // Clothes over the figure (medium distance) and small accessories (close up).
  private skirts!: Layer;
  private shorts!: Layer;
  private coats!: Layer;
  private hats: Layer[] = [];
  private glasses!: Layer;
  private backpacks!: Layer;
  private umbrellas!: Layer;
  /** The current weather (set by the frame loop): umbrellas, coats, hats and shorts follow it. */
  weather: Weather | null = null;
  private bodies: THREE.InstancedMesh;
  private heads: THREE.InstancedMesh;
  private cars: THREE.InstancedMesh;
  private cabins: THREE.InstancedMesh;
  private points: THREE.Points;
  /** Beds, sofas, TVs and desks for people seen inside buildings. */
  private furniture: THREE.InstancedMesh;
  private pointPos: Float32Array;
  /** body instance -> region << 24 | agent */
  bodyOwner: Int32Array;
  carOwner: Int32Array;
  private capacity: number;
  private kindOf: string[];
  /** Positions of agents by key (for following and the selection marker). */
  readonly lastPos = new Map<number, THREE.Vector3>();
  private readonly lastSim = new Map<number, THREE.Vector3>();
  interiors = false;
  interiorCentre = new THREE.Vector3();
  interiorRadius = 45;

  constructor(private content: Content, private regions: CityRegion[], capacity: number) {
    this.capacity = capacity;
    this.kindOf = content.activities.map((a) => a.kind);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.legs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.16, 0.16, 0.1).translate(0, 0.08, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), capacity);
    this.bodies = new THREE.InstancedMesh(new THREE.BoxGeometry(0.2, 0.2, 0.12).translate(0, 0.26, 0), mat, capacity);
    this.heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.15, 0.14, 0.14).translate(0, 0.44, 0), mat.clone(), capacity);
    this.hair = [HAIR_SHORT, HAIR_LONG, HAIR_TAIL].map((g) => new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ color: 0xffffff }), capacity));
    this.eyes = new THREE.InstancedMesh(EYES, new THREE.MeshBasicMaterial({ color: 0x1f1f24 }), capacity);
    this.arms = new THREE.InstancedMesh(ARMS, new THREE.MeshLambertMaterial({ color: 0xffffff }), capacity);
    this.shoes = new THREE.InstancedMesh(SHOES, new THREE.MeshLambertMaterial({ color: 0x2a2a2e }), capacity);
    this.skirts = new Layer(SKIRT, capacity);
    this.shorts = new Layer(SHORTS, capacity);
    this.coats = new Layer(COAT, capacity);
    this.hats = [CAP, BRIMMED_HAT, BEANIE].map((g) => new Layer(g, capacity));
    this.glasses = new Layer(GLASSES, capacity, 0xffffff, true);
    this.backpacks = new Layer(BACKPACK, capacity);
    this.umbrellas = new Layer(UMBRELLA, capacity);
    this.bikes = new Layer(BIKE, capacity);
    (this.bikes.mesh.material as THREE.MeshLambertMaterial).vertexColors = true;
    for (const l of [this.skirts, this.shorts, this.coats, ...this.hats, this.glasses, this.backpacks, this.umbrellas, this.bikes]) this.group.add(l.mesh);
    for (const im of [...this.hair, this.eyes, this.arms, this.shoes]) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      im.count = 0;
      this.group.add(im);
    }
    // Cars: a low body, a glass cabin set back from the bonnet, and four wheels.
    this.cars = new THREE.InstancedMesh(new THREE.BoxGeometry(0.42, 0.16, 0.84).translate(0, 0.15, 0), mat.clone(), Math.ceil(capacity / 4));
    this.cabins = new THREE.InstancedMesh(new THREE.BoxGeometry(0.36, 0.15, 0.4).translate(0, 0.3, -0.06), new THREE.MeshLambertMaterial({ color: 0xbcd9e8 }), Math.ceil(capacity / 4));
    this.carWheels = new THREE.InstancedMesh(wheels(0.2, 0.27, 0.075), new THREE.MeshLambertMaterial({ color: 0x2b2b2e }), Math.ceil(capacity / 4));
    this.bodyOwner = new Int32Array(capacity);
    this.carOwner = new Int32Array(Math.ceil(capacity / 4));
    for (const im of [this.legs, this.bodies, this.heads, this.cars, this.cabins, this.carWheels]) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      // Instances move every frame: use a huge bounding sphere so raycasting always tests them.
      im.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
      im.count = 0;
      this.group.add(im);
    }
    this.furniture = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), capacity * 2);
    this.furniture.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.furniture.frustumCulled = false;
    this.furniture.count = 0;
    this.group.add(this.furniture);
    this.pointPos = new Float32Array(capacity * 3);
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.pointPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(pg, new THREE.PointsMaterial({ color: 0xfff3c4, size: 3, sizeAttenuation: false }));
    this.points.frustumCulled = false;
    this.group.add(this.points);
  }

  addRoutes(routes: { key: string; pts: Int32Array }[]) {
    for (const r of routes) {
      const region = Number(r.key.split('/')[0]);
      const reg = this.regions.find((x) => x.id === region);
      if (!reg) continue;
      const n = r.pts.length / 2;
      const pts = new Float32Array(n * 2);
      const cum = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pts[i * 2] = reg.origin[0] + r.pts[i * 2] / 2;
        pts[i * 2 + 1] = reg.origin[1] + r.pts[i * 2 + 1] / 2;
        if (i > 0) cum[i] = cum[i - 1] + Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
      }
      this.routes.set(r.key, { pts, cum });
    }
  }

  private patrols = new Map<number, Uint32Array>();
  private police!: THREE.InstancedMesh;
  private policeTop!: THREE.InstancedMesh;
  private policeLights!: THREE.InstancedMesh;

  /** Police patrol legs of a region (from the worker, every tick). */
  setPatrols(region: number, legs: Uint32Array, buses?: Uint32Array, service?: Uint32Array) {
    this.patrols.set(region, legs);
    if (buses) this.buses.set(region, buses);
    if (service) this.service.set(region, service);
  }
  private service = new Map<number, Uint32Array>();
  private serviceMeshes: THREE.InstancedMesh[] = [];
  private serviceLights!: THREE.InstancedMesh;
  private bikes!: Layer;

  private makeService() {
    this.serviceMeshes = SERVICE_GEOMETRY.map((g) => new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }), 64));
    this.serviceLights = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.06, 0.1).translate(0, 0.63, 0.32), new THREE.MeshBasicMaterial({ color: 0xffffff }), 16);
    for (const im of [...this.serviceMeshes, this.serviceLights]) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      im.count = 0;
      this.group.add(im);
    }
    this.serviceMeshes[0].setColorAt(0, new THREE.Color(0xffffff));
    this.serviceLights.setColorAt(0, new THREE.Color(0xffffff));
  }

  /** Vans, rubbish lorries, taxis and ambulances along their legs. */
  private updateService(t: number, realMs: number) {
    if (!this.serviceMeshes.length) this.makeService();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const col = new THREE.Color();
    const n = [0, 0, 0, 0];
    let lights = 0;
    for (const reg of this.regions) {
      const legs = this.service.get(reg.id);
      if (!legs) continue;
      for (let i = 0; i + SERVICE_STRIDE - 1 < legs.length; i += SERVICE_STRIDE) {
        const [from, to, dep, arr, kind] = [legs[i], legs[i + 1], legs[i + 2], legs[i + 3], legs[i + 4]];
        if (t < dep || t > arr + 1) continue;
        const rt = this.routes.get(`${reg.id}/${routeKey(from, to, true)}`);
        if (!rt) continue;
        const type = Math.min(3, kind);
        if (n[type] >= 64) continue;
        const f = Math.min(1, Math.max(0, (t - dep) / Math.max(1, arr - dep)));
        q.setFromAxisAngle(up, onLand(pos, this.along(rt, f, 0.2, pos)));
        m.compose(pos, q, one);
        const im = this.serviceMeshes[type];
        if (type === 0) im.setColorAt(n[0], col.setHex(COMPANIES[Math.floor(hash(from, 70) * COMPANIES.length)]));
        im.setMatrixAt(n[type]++, m);
        if (kind === SERVICE_AMBULANCE && lights < 16) {
          this.serviceLights.setMatrixAt(lights, m);
          this.serviceLights.setColorAt(lights++, col.setHex(Math.floor(realMs / 250 + i) % 2 === 0 ? 0xe53935 : 0x1e88e5));
        }
      }
    }
    this.serviceMeshes.forEach((im, k) => {
      im.count = n[k];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    });
    this.serviceLights.count = lights;
    this.serviceLights.instanceMatrix.needsUpdate = true;
    if (this.serviceLights.instanceColor) this.serviceLights.instanceColor.needsUpdate = true;
  }
  private buses = new Map<number, Uint32Array>();
  private carWheels!: THREE.InstancedMesh;
  private busWheels!: THREE.InstancedMesh;
  private busMesh!: THREE.InstancedMesh;
  private busWindows!: THREE.InstancedMesh;

  private makePolice() {
    const n = 64;
    this.police = new THREE.InstancedMesh(new THREE.BoxGeometry(0.44, 0.2, 0.84).translate(0, 0.14, 0), new THREE.MeshLambertMaterial({ color: 0xf5f5f5 }), n);
    this.policeTop = new THREE.InstancedMesh(new THREE.BoxGeometry(0.38, 0.16, 0.44).translate(0, 0.31, -0.04), new THREE.MeshLambertMaterial({ color: 0x1a237e }), n);
    this.policeLights = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.06, 0.1).translate(0, 0.42, -0.04), new THREE.MeshBasicMaterial({ color: 0xffffff }), n);
    for (const im of [this.police, this.policeTop, this.policeLights]) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      im.count = 0;
      this.group.add(im);
    }
    this.policeLights.setColorAt(0, new THREE.Color(0xffffff));
    // Electric buses: long green-and-white boxes with a band of windows.
    this.busMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.4, 1.7).translate(0, 0.3, 0), new THREE.MeshLambertMaterial({ color: 0x43a047 }), 64);
    // A band of windows along the sides and a large windscreen at the front.
    this.busWindows = new THREE.InstancedMesh(
      mergeGeometries([new THREE.BoxGeometry(0.52, 0.14, 1.4).translate(0, 0.4, -0.05), new THREE.BoxGeometry(0.44, 0.2, 0.04).translate(0, 0.38, 0.84)])!,
      new THREE.MeshLambertMaterial({ color: 0xd8eef0 }),
      64,
    );
    this.busWheels = new THREE.InstancedMesh(wheels(0.24, 0.55, 0.1), new THREE.MeshLambertMaterial({ color: 0x2b2b2e }), 64);
    for (const im of [this.busMesh, this.busWindows, this.busWheels]) {
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      im.count = 0;
      this.group.add(im);
    }
  }

  private updateBuses(t: number) {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    let n = 0;
    for (const reg of this.regions) {
      const legs = this.buses.get(reg.id);
      if (!legs) continue;
      for (let i = 0; i + 3 < legs.length && n < 64; i += 4) {
        const [from, to, dep, arr] = [legs[i], legs[i + 1], legs[i + 2], legs[i + 3]];
        if (from === to) continue;
        const rt = this.routes.get(`${reg.id}/${routeKey(from, to, true)}`);
        if (!rt) continue;
        const f = Math.min(1, Math.max(0, (t - dep) / Math.max(1, arr - dep)));
        q.setFromAxisAngle(up, onLand(pos, this.along(rt, f, 0.25, pos)));
        m.compose(pos, q, one);
        this.busMesh.setMatrixAt(n, m);
        this.busWheels.setMatrixAt(n, m);
        this.busWindows.setMatrixAt(n++, m);
      }
    }
    for (const im of [this.busMesh, this.busWindows, this.busWheels]) {
      im.count = n;
      im.instanceMatrix.needsUpdate = true;
    }
  }

  /** Police cars along their patrol legs; lights flash on the way to an incident. */
  private updatePolice(t: number, realMs: number) {
    if (!this.police) this.makePolice();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const col = new THREE.Color();
    const cap = (this.police.instanceMatrix.array as Float32Array).length / 16;
    let n = 0;
    for (const reg of this.regions) {
      const legs = this.patrols.get(reg.id);
      if (!legs) continue;
      for (let i = 0; i + 3 < legs.length && n < cap; i += 4) {
        const [from, to, dep, arr] = [legs[i], legs[i + 1], legs[i + 2], legs[i + 3]];
        if (from === to) continue;
        const rt = this.routes.get(`${reg.id}/${routeKey(from, to, true)}`);
        if (!rt) continue;
        const f = Math.min(1, Math.max(0, (t - dep) / Math.max(1, arr - dep)));
        const yaw = onLand(pos, this.along(rt, f, 0.2, pos));
        q.setFromAxisAngle(up, yaw);
        m.compose(pos, q, one);
        this.police.setMatrixAt(n, m);
        this.policeTop.setMatrixAt(n, m);
        this.policeLights.setMatrixAt(n, m);
        const flash = Math.floor(realMs / 300 + i) % 2 === 0;
        this.policeLights.setColorAt(n, col.setHex(flash ? 0xe53935 : 0x1e88e5));
        n++;
      }
    }
    for (const im of [this.police, this.policeTop, this.policeLights]) {
      im.count = n;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }

  /** Forgets route shapes (the street network or the map changed). */
  clearRoutes() {
    this.routes.clear();
  }

  setAgents(region: number, agents: Uint32Array) {
    this.dyn.set(region, agents);
  }

  agents(region: number): Uint32Array | undefined {
    return this.dyn.get(region);
  }

  /** Position along a route at fraction f, with a lateral offset; writes into out. */
  private along(rt: Route, f: number, side: number, out: THREE.Vector3): number {
    const total = rt.cum[rt.cum.length - 1];
    const d = Math.min(total, Math.max(0, f * total));
    let lo = 0;
    let hi = rt.cum.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (rt.cum[mid] <= d) lo = mid;
      else hi = mid;
    }
    const seg = rt.cum[hi] - rt.cum[lo] || 1;
    const k = (d - rt.cum[lo]) / seg;
    const x0 = rt.pts[lo * 2], z0 = rt.pts[lo * 2 + 1], x1 = rt.pts[hi * 2], z1 = rt.pts[hi * 2 + 1];
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz) || 1;
    // Keep to the right; no offset on the short door segments at both ends.
    const inner = lo > 0 && hi < rt.cum.length - 1 ? side : 0;
    out.set(x0 + dx * k - (dz / len) * inner, 0, z0 + dz * k + (dx / len) * inner);
    return Math.atan2(dx, dz);
  }

  /**
   * Where someone stands inside (or in the grounds of) a building. Members of a household
   * share a floor and an apartment; everyone else is spread over the floors.
   */
  private buildingSpot(reg: CityRegion, b: number, id: number, household: number, out: THREE.Vector3, floors: number, dwellings: number): number {
    const o = b * BUILDING_STRIDE;
    const outdoor = reg.outdoor[b] !== 0;
    const [x, y, w, d] = outdoor
      ? [reg.buildings[o + 5], reg.buildings[o + 6], reg.buildings[o + 7], reg.buildings[o + 8]]
      : [reg.buildings[o + 1], reg.buildings[o + 2], reg.buildings[o + 3], reg.buildings[o + 4]];
    const home = dwellings > 0 && household !== NONE;
    const key = home ? household : id;
    let fx = 0.2 + hash(key, 1) * 0.6;
    let fz = 0.2 + hash(key, 2) * 0.6;
    if (home) {
      // Family members close together inside their flat.
      fx = Math.min(0.9, Math.max(0.1, fx + (hash(id, 5) - 0.5) * 0.25));
      fz = Math.min(0.9, Math.max(0.1, fz + (hash(id, 6) - 0.5) * 0.25));
    }
    if (!outdoor) {
      // Inside the walls as drawn (buildings cover FOOT of their plot).
      fx = 0.5 + (fx - 0.5) * FOOT;
      fz = 0.5 + (fz - 0.5) * FOOT;
    }
    const def = this.content.buildings[reg.buildings[o]];
    if (outdoor && def.roof === 'None' && reg.outdoor[b] === 1 && !def.id.includes('farm') && !def.id.includes('allot')) {
      // Parks and plazas have a fountain in the middle: stand around it, not in it.
      const keep = (def.id === 'plaza' ? 1.75 : Math.min(w, d) * 0.14 * 1.25 + 0.35) / Math.min(w, d);
      // Spread everyone over the ring between the fountain and the edge of the lot.
      const dx = fx - 0.5, dz = fz - 0.5;
      const r = Math.min(0.42, Math.hypot(dx, dz));
      const a = r > 1e-6 ? Math.atan2(dz, dx) : hash(key, 7) * Math.PI * 2;
      const rr = keep + 0.02 + (r / 0.42) * Math.max(0, 0.46 - keep - 0.02);
      fx = 0.5 + Math.cos(a) * rr;
      fz = 0.5 + Math.sin(a) * rr;
    }
    const floor = outdoor ? 0 : Math.floor(hash(key, 3) * floors);
    out.set(reg.origin[0] + x + fx * w, (outdoor ? 0 : BASE_H + 0.035) + floor * FLOOR_H, reg.origin[1] + y + fz * d);
    return Math.floor(hash(key, 4) * 4) * (Math.PI / 2);
  }

  /**
   * Rebuilds instance matrices for time `t` (fractional tick). `zoom` selects the level of
   * detail: points when far, voxel figures when near.
   */
  update(t: number, zoom: number, realMs: number) {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    const far = zoom < 0.9;
    // Level of detail: hair and faces from medium distance, arms and shoes close up.
    const showHair = zoom >= 1.3;
    const showDetail = zoom >= 2;
    const hairN = [0, 0, 0];
    let nd = 0;
    const layers = [this.skirts, this.shorts, this.coats, ...this.hats, this.glasses, this.backpacks, this.umbrellas, this.bikes];
    // Bicycles stay at home in the rain and the snow.
    const dry = (this.weather?.rain ?? 0) < 0.05 && (this.weather?.snow ?? 0) < 0.05 && (this.weather?.cover ?? 0) < 0.3;
    const local = new THREE.Matrix4();
    const temp = this.weather?.temp ?? 15;
    const raining = (this.weather?.rain ?? 0) > 0.08;
    const sunny = (this.weather?.cloud ?? 0.3) < 0.4 && temp > 15;
    for (const l of layers) l.begin();
    let ni = 0;
    let ci = 0;
    let pi = 0;
    let fi = 0;
    const lying = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    this.lastPos.clear();
    this.lastSim.clear();
    this.regions.forEach((reg, ri) => {
      const a = this.dyn.get(reg.id);
      if (!a) return;
      for (let i = 0, id = 0; i < a.length; i += AGENT_STRIDE, id++) {
        const act = a[i + A_ACT];
        const info = a[i + A_INFO];
        if (act === R_NONE || act === R_AWAY || (info & F_ALIVE) === 0) continue;
        const age = (info >>> 8) & 0xff;
        const seed = info >>> 16;
        let yaw = 0;
        let pose = 0; // 0 stand/walk, 1 sit, 2 lie
        let car = false;
        let walking = false;
        let onSite = false;
        let furnish = false;
        let indoor = false;
        if (act === R_TRAVEL) {
          car = (info & F_CAR) !== 0;
          const rt = this.routes.get(`${reg.id}/${routeKey(a[i + A_FROM], a[i + A_TO], car)}`);
          if (!rt) continue;
          const dep = a[i + A_DEPART];
          const arr = a[i + A_UNTIL];
          const f = (t - dep) / Math.max(1, arr - dep);
          yaw = this.along(rt, f, car ? 0.2 : 0.4, pos);
          walking = !car;
        } else {
          const place = a[i + A_PLACE];
          if (place === NONE) continue;
          const def = this.content.buildings[reg.buildings[place * BUILDING_STRIDE]];
          const outdoor = reg.outdoor[place] !== 0;
          onSite = reg.outdoor[place] === 2;
          indoor = !outdoor;
          if (!outdoor) {
            if (!this.interiors || far) continue;
            const bx = reg.origin[0] + reg.buildings[place * BUILDING_STRIDE + 1];
            const bz = reg.origin[1] + reg.buildings[place * BUILDING_STRIDE + 2];
            if (Math.abs(bx - this.interiorCentre.x) > this.interiorRadius || Math.abs(bz - this.interiorCentre.z) > this.interiorRadius) continue;
            const kind = this.kindOf[act] ?? '';
            pose = kind === 'Sleep' ? 2 : kind === 'Work' || kind === 'School' || kind === 'Relax' || kind === 'EatHome' || kind === 'EatOut' ? 1 : 0;
          }
          yaw = this.buildingSpot(reg, place, id, a[i + A_HOUSEHOLD], pos, def.floors, def.dwellings);
          furnish = pose > 0 || (!outdoor && this.interiors);
        }
        const key = (ri << 24) | id;
        this.lastSim.set(key, pos.clone());
        yaw = onLand(pos, yaw);
        if (furnish) fi = this.addFurniture(fi, pose, this.kindOf[act] ?? '', pos, yaw, a[i + A_HOUSEHOLD]);
        this.lastPos.set(key, pos.clone());
        if (far) {
          if (pi < this.capacity) {
            this.pointPos[pi * 3] = pos.x;
            this.pointPos[pi * 3 + 1] = pos.y + 0.3;
            this.pointPos[pi * 3 + 2] = pos.z;
            pi++;
          }
          continue;
        }
        if (car) {
          if (ci >= this.carOwner.length) continue;
          q.setFromAxisAngle(up, yaw);
          m.compose(pos, q, s.set(1, 1, 1));
          // A car model per person: saloon, hatchback, SUV or minivan.
          const ch = hash(id, 61);
          const shape = CAR_SHAPES[ch < 0.45 ? 0 : ch < 0.7 ? 1 : ch < 0.9 ? 2 : 3];
          this.cars.setMatrixAt(ci, local.multiplyMatrices(m, shape[0]));
          this.cabins.setMatrixAt(ci, local.multiplyMatrices(m, shape[1]));
          this.carWheels.setMatrixAt(ci, local.multiplyMatrices(m, shape[2]));
          this.cars.setColorAt(ci, col.setHex(CARS[seed % CARS.length]));
          this.carOwner[ci++] = key;
          continue;
        }
        if (ni >= this.capacity) continue;
        // Indoors, figures fit under the next floor (a storey is lower than a person).
        const scale = (age < 6 ? 0.55 : age < 13 ? 0.72 : age < 16 ? 0.88 : 1) * (indoor ? 0.6 : 1);
        // Some people cycle instead of walking (on dry days): a bike under them.
        const cycling = walking && dry && age >= 12 && age <= 70 && hash(id, 62) < 0.2;
        if (cycling) {
          q.setFromAxisAngle(up, yaw);
          if (!far && zoom >= 1.3) this.bikes.add(m.compose(pos, q, s.set(scale, scale, scale)), BIKES[Math.floor(hash(id, 63) * BIKES.length)]);
          pos.y += 0.13 * scale;
        } else if (walking) pos.y += Math.abs(Math.sin(realMs / 110 + id)) * 0.04;
        if (pose === 2) {
          q.setFromAxisAngle(up, yaw).multiply(lying);
          pos.y += 0.2;
        } else {
          q.setFromAxisAngle(up, yaw);
        }
        m.compose(pos, q, s.set(scale, pose === 1 ? scale * 0.78 : scale, scale));
        this.bodies.setMatrixAt(ni, m);
        this.heads.setMatrixAt(ni, m);
        this.legs.setMatrixAt(ni, m);
        // Builders on a site wear high-visibility vests and yellow helmets.
        const shirt = onSite ? 0xff8f00 : SHIRTS[seed % SHIRTS.length];
        this.bodies.setColorAt(ni, col.setHex(shirt));
        this.heads.setColorAt(ni, col.setHex(SKINS[(seed >> 4) % SKINS.length]));
        // Outfit: trousers, shorts or a skirt/dress; some wear a coat, a hat, glasses or carry
        // a backpack. Chosen per person (hash of the agent id), so it never changes.
        const female = (info & F_FEMALE) !== 0;
        const skin = SKINS[(seed >> 4) % SKINS.length];
        const o = hash(id, 40);
        // Shorts only when it is warm, more of them when it is hot.
        const shortsShare = temp < 16 ? 0 : temp > 22 ? (age < 16 ? 0.6 : 0.4) : age < 16 ? 0.4 : 0.12;
        const lower = age < 4 ? 0 : female && o < 0.38 ? (o < 0.15 ? 3 : 2) : !female && o < shortsShare ? 1 : 0;
        // lower: 0 trousers, 1 shorts, 2 skirt, 3 dress (skirt in the shirt's colour)
        this.legs.setColorAt(ni, col.setHex(age < 6 && lower === 0 ? shirt : lower === 0 ? PANTS[Math.floor(hash(id, 31) * PANTS.length)] : skin));
        if (showHair && !onSite) {
          if (lower === 1) this.shorts.add(m, PANTS[Math.floor(hash(id, 31) * PANTS.length)]);
          if (lower >= 2) this.skirts.add(m, lower === 3 ? shirt : SKIRTS[Math.floor(hash(id, 41) * SKIRTS.length)]);
          // Coats when it is cold (each person feels the cold at their own temperature).
          if (age >= 16 && !indoor && temp < 4 + 10 * hash(id, 42)) this.coats.add(m, COATS[Math.floor(hash(id, 43) * COATS.length)]);
          const h = hash(id, 44);
          const cold = temp < 5;
          const hot = sunny && temp > 22;
          if (!indoor && h < (cold ? 0.45 : hot ? 0.35 : 0.2)) {
            // Older people favour brimmed hats, the young caps; beanies for anyone, and for
            // most when it is cold; sun hats and caps on hot days.
            const kind = cold
              ? age > 55 && h < 0.1 ? 1 : 2
              : hot
                ? age > 55 || h > 0.2 ? 1 : 0
                : age > 55 ? (h < 0.12 ? 1 : 2) : age < 30 ? (h < 0.13 ? 0 : 2) : Math.floor(h * 15) % 3;
            this.hats[kind].add(m, kind === 1 ? [0x5d4037, 0x37474f, 0xd7ccc8][Math.floor(hash(id, 45) * 3)] : HATS[Math.floor(hash(id, 45) * HATS.length)]);
          }
        }
        if (showHair && !onSite && !indoor && raining && age >= 10 && hash(id, 50) < 0.65) {
          this.umbrellas.add(m, UMBRELLAS[Math.floor(hash(id, 51) * UMBRELLAS.length)]);
        }
        if (showDetail && !onSite) {
          const g = hash(id, 46);
          const shades = sunny && !indoor;
          if (age >= 8 && g < (age > 45 ? 0.45 : 0.18)) this.glasses.add(m, hash(id, 47) < (shades ? 0.6 : 0.1) && !indoor ? 0x111318 : 0x3e2723);
          else if (shades && age >= 12 && g < 0.5) this.glasses.add(m, 0x111318);
          if (age >= 6 && age <= 24 && hash(id, 48) < 0.55 && !indoor) this.backpacks.add(m, BAGS[Math.floor(hash(id, 49) * BAGS.length)]);
        }
        if (showHair) {
          // A style and a colour per person, greying with age; builders wear a helmet.
          const r = hash(id, 32);
          let style = female ? (r < 0.5 ? 1 : r < 0.8 ? 2 : 0) : r < 0.06 ? 1 : 0;
          const bald = !female && age > 45 && hash(id, 33) < 0.25 && !onSite;
          if (onSite) style = 0;
          let hc = HAIR_COLOURS[Math.floor(hash(id, 34) * HAIR_COLOURS.length)];
          if (age > 72) hc = 0xe9e5dc;
          else if (age > 55 && hash(id, 35) < 0.6) hc = 0xa8a8a6;
          if (onSite) hc = 0xffd600;
          if (!bald) {
            const im = this.hair[style];
            im.setMatrixAt(hairN[style], m);
            im.setColorAt(hairN[style]++, col.setHex(hc));
          }
          this.eyes.setMatrixAt(nd, m);
          if (showDetail) {
            this.arms.setMatrixAt(nd, m);
            this.arms.setColorAt(nd, col.setHex(shirt));
            this.shoes.setMatrixAt(nd, m);
          }
          nd++;
        }
        this.bodyOwner[ni++] = key;
      }
    });
    for (const im of [this.legs, this.bodies, this.heads]) {
      im.count = ni;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    this.hair.forEach((im, k) => {
      im.count = hairN[k];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    });
    for (const l of layers) l.end();
    this.eyes.count = nd;
    this.arms.count = showDetail ? nd : 0;
    this.shoes.count = showDetail ? nd : 0;
    for (const im of [this.eyes, this.arms, this.shoes]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    for (const im of [this.cars, this.cabins, this.carWheels]) {
      im.count = ci;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    this.furniture.count = fi;
    this.furniture.instanceMatrix.needsUpdate = true;
    if (this.furniture.instanceColor) this.furniture.instanceColor.needsUpdate = true;
    this.updatePolice(t, realMs);
    this.updateBuses(t);
    this.updateService(t, realMs);
    this.points.visible = far;
    this.points.geometry.setDrawRange(0, pi);
    (this.points.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Furniture under a person seen inside: bed, sofa + TV, desk + screen, table. */
  private addFurniture(fi: number, pose: number, kind: string, pos: THREE.Vector3, yaw: number, household: number): number {
    const cap = (this.furniture.instanceMatrix.array as Float32Array).length / 16 - 2;
    if (fi >= cap || pose === 0) return fi;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const col = new THREE.Color();
    const put = (dx: number, dz: number, y: number, sx: number, sy: number, sz: number, color: number) => {
      const off = new THREE.Vector3(dx, 0, dz).applyQuaternion(q);
      m.compose(new THREE.Vector3(pos.x + off.x, y, pos.z + off.z), q, new THREE.Vector3(sx, sy, sz));
      this.furniture.setMatrixAt(fi, m);
      this.furniture.setColorAt(fi, col.setHex(color));
      fi++;
    };
    const y0 = pos.y;
    if (kind === 'Sleep') {
      put(0, 0, y0, 0.36, 0.14, 0.62, [0x90caf9, 0xf8bbd0, 0xc5e1a5, 0xffe082][household % 4]);
      put(0, 0.27, y0 + 0.14, 0.3, 0.05, 0.1, 0xffffff); // pillow
    } else if (kind === 'Relax') {
      put(0, -0.04, y0, 0.46, 0.14, 0.2, 0x8d6e63); // sofa
      put(0, 0.42, y0, 0.36, 0.26, 0.05, 0x212121); // TV
    } else if (kind === 'Work' || kind === 'School') {
      put(0, 0.2, y0, 0.44, 0.2, 0.24, 0xa1887f); // desk
      put(0, 0.27, y0 + 0.2, 0.2, 0.13, 0.03, 0x37474f); // screen
    } else {
      put(0, 0.22, y0, 0.32, 0.18, 0.32, 0xbcaaa4); // table
    }
    return fi;
  }

  pick(ray: THREE.Raycaster): Pick | null {
    const hits = ray.intersectObjects([this.bodies, this.heads, this.cars, this.cabins], false);
    for (const h of hits) {
      if (h.instanceId === undefined) continue;
      const owner = h.object === this.cars || h.object === this.cabins ? this.carOwner[h.instanceId] : this.bodyOwner[h.instanceId];
      return { region: this.regions[owner >>> 24].id, agent: owner & 0xffffff };
    }
    return null;
  }

  /** Where the agent is drawn. */
  positionOf(regionIndex: number, agent: number): THREE.Vector3 | undefined {
    return this.lastPos.get((regionIndex << 24) | agent);
  }

  /** Where the agent is on the flat sim plane (for the camera target). */
  simPositionOf(regionIndex: number, agent: number): THREE.Vector3 | undefined {
    return this.lastSim.get((regionIndex << 24) | agent);
  }
}
