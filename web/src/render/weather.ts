// Weather on screen: falling rain and snow, snow lying on roofs, ground and trees, wet
// streets and seasonal grass. See sim/weather.ts for where the weather comes from.

import * as THREE from 'three';
import type { Weather } from '../sim/weather';

/** Shared by every material passed to `weatherize`. */
export const WEATHER_UNIFORMS = {
  uSnow: { value: 0 },
  uWet: { value: 0 },
  uGrass: { value: new THREE.Vector3(1, 1, 1) },
};

/**
 * Makes a Lambert material show the weather: upward faces turn white under snow (roads
 * less, as they are cleared), everything darkens a little when wet, and grassy colours
 * follow the season.
 */
export function weatherize<M extends THREE.Material>(mat: M): M {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    Object.assign(shader.uniforms, WEATHER_UNIFORMS);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vUp;')
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vec3 wUp = objectNormal;
        #ifdef USE_INSTANCING
          // Normals go through the inverse transpose (instances are scaled unevenly).
          wUp = transpose(inverse(mat3(instanceMatrix))) * wUp;
        #endif
        vUp = normalize(mat3(modelMatrix) * wUp).y;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vUp;\nuniform float uSnow;\nuniform float uWet;\nuniform vec3 uGrass;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 c = diffuseColor.rgb;
          float grassy = step(c.r * 1.05, c.g) * step(c.b * 1.1, c.g);
          c = mix(c, c * uGrass, grassy);
          float lum = dot(c, vec3(0.3, 0.59, 0.11));
          float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
          float road = (1.0 - step(0.06, sat)) * (1.0 - step(0.32, lum));
          float water = step(c.r * 1.6, c.b) * step(c.g * 1.15, c.b);
          float s = uSnow * smoothstep(0.3, 0.65, vUp) * (1.0 - 0.7 * road) * (1.0 - water);
          c = mix(c, vec3(0.93, 0.95, 0.99), s);
          c *= 1.0 - 0.22 * uWet * (1.0 - s) * (0.4 + 0.6 * road);
          diffuseColor.rgb = c;
        }`,
      );
  };
  mat.needsUpdate = true;
  return mat;
}

/** Grass colour multiplier through the year (day of year → RGB), interpolated. */
const GRASS: [number, [number, number, number]][] = [
  [0, [1.05, 0.76, 0.6]], // winter: faded
  [75, [0.95, 0.98, 0.82]], // early spring: fresh
  [130, [0.94, 1.05, 0.9]], // spring
  [200, [1.12, 0.98, 0.7]], // summer: drying
  [260, [1.2, 0.95, 0.62]], // late summer
  [305, [1.25, 0.9, 0.6]], // autumn: ochre
  [345, [1.05, 0.82, 0.64]],
  [365, [1.05, 0.76, 0.6]],
];

export function grassTint(doy: number, out: THREE.Vector3): THREE.Vector3 {
  const d = ((doy % 365) + 365) % 365;
  for (let i = 1; i < GRASS.length; i++) {
    const [d1, c1] = GRASS[i];
    const [d0, c0] = GRASS[i - 1];
    if (d <= d1) {
      const k = (d - d0) / (d1 - d0);
      return out.set(c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k);
    }
  }
  return out.set(1, 1, 1);
}

const PRECIP_VERT = `
  uniform float uTime;
  uniform float uSize;
  uniform float uAmount;
  uniform float uSnowMode;
  uniform vec3 uCentre;
  uniform float uPixel;
  attribute vec4 aSeed;
  attribute float aEnd;
  varying float vEnd;
  void main() {
    vEnd = aEnd;
    if (aSeed.w > uAmount) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    float H = uSize * 0.5;
    // Anchored to the world (drops do not slide when the camera pans), wrapped around it.
    float x0 = uCentre.x - uSize * 0.5;
    float z0 = uCentre.z - uSize * 0.5;
    vec3 p;
    p.x = x0 + mod(aSeed.x * uSize - x0, uSize);
    p.z = z0 + mod(aSeed.z * uSize - z0, uSize);
    float speed = mix(H * 1.7, H * 0.16, uSnowMode);
    p.y = H - mod(aSeed.y * H + uTime * speed * (0.8 + 0.4 * aSeed.w), H);
    if (uSnowMode > 0.5) {
      p.x += sin(uTime * 1.3 + aSeed.y * 40.0) * uSize * 0.004;
      p.z += cos(uTime * 1.1 + aSeed.x * 40.0) * uSize * 0.004;
    } else {
      // Slanted streaks: the top end is up-wind.
      p += aEnd * vec3(0.12, 1.0, 0.05) * uSize * 0.022;
    }
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
    gl_PointSize = uPixel * (2.0 + 1.5 * aSeed.w);
  }
`;

/** Rain streaks and snowflakes around the camera; drawn entirely on the GPU. */
export class Precipitation {
  readonly group = new THREE.Group();
  private uniforms = {
    uTime: { value: 0 },
    uSize: { value: 100 },
    uAmount: { value: 0 },
    uSnowMode: { value: 0 },
    uCentre: { value: new THREE.Vector3() },
    uPixel: { value: 1 },
  };
  private rain: THREE.LineSegments;
  private snow: THREE.Points;

  constructor(drops = 5000) {
    const rand = (n: number) => {
      // Deterministic layout (no Math.random): same drops on every load.
      const x = Math.sin(n * 12.9898) * 43758.5453;
      return x - Math.floor(x);
    };
    const seeds = new Float32Array(drops * 2 * 4);
    const ends = new Float32Array(drops * 2);
    for (let i = 0; i < drops; i++) {
      for (let e = 0; e < 2; e++) {
        const o = (i * 2 + e) * 4;
        seeds[o] = rand(i * 4 + 1);
        seeds[o + 1] = rand(i * 4 + 2);
        seeds[o + 2] = rand(i * 4 + 3);
        seeds[o + 3] = rand(i * 4 + 4);
        ends[i * 2 + e] = e;
      }
    }
    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.BufferAttribute(new Float32Array(drops * 2 * 3), 3));
    lines.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    lines.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1));
    this.rain = new THREE.LineSegments(
      lines,
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: PRECIP_VERT,
        fragmentShader: `varying float vEnd; void main() { gl_FragColor = vec4(0.78, 0.84, 0.95, 0.25 + 0.4 * vEnd); }`,
        transparent: true,
        depthWrite: false,
      }),
    );
    // Snow: one point per flake (every other vertex of the same seeds).
    const flakes = new THREE.BufferGeometry();
    const fs = new Float32Array(drops * 4);
    for (let i = 0; i < drops; i++) fs.set(seeds.subarray(i * 8, i * 8 + 4), i * 4);
    flakes.setAttribute('position', new THREE.BufferAttribute(new Float32Array(drops * 3), 3));
    flakes.setAttribute('aSeed', new THREE.BufferAttribute(fs, 4));
    flakes.setAttribute('aEnd', new THREE.BufferAttribute(new Float32Array(drops), 1));
    this.snow = new THREE.Points(
      flakes,
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: PRECIP_VERT,
        fragmentShader: `void main() { vec2 d = gl_PointCoord - 0.5; if (dot(d, d) > 0.25) discard; gl_FragColor = vec4(1.0, 1.0, 1.0, 0.9); }`,
        transparent: true,
        depthWrite: false,
      }),
    );
    for (const o of [this.rain, this.snow]) {
      o.frustumCulled = false;
      o.renderOrder = 10;
      this.group.add(o);
    }
  }

  /** `size`: world units across the visible area. */
  update(w: Weather, centre: THREE.Vector3, size: number, pixelRatio: number, realMs: number) {
    const snowing = w.snow > w.rain;
    const amount = snowing ? w.snow : w.rain;
    this.uniforms.uAmount.value = Math.min(1, amount * 1.1);
    this.uniforms.uSnowMode.value = snowing ? 1 : 0;
    this.uniforms.uTime.value = (realMs % 3_600_000) / 1000;
    this.uniforms.uCentre.value.copy(centre);
    this.uniforms.uSize.value = size;
    this.uniforms.uPixel.value = pixelRatio;
    this.rain.visible = amount > 0.01 && !snowing;
    this.snow.visible = amount > 0.01 && snowing;
  }
}
