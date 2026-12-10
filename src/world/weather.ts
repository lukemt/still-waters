import * as THREE from 'three';
import type { Env, Quality, WeatherState } from '../core/types';

export interface Weather {
  state: WeatherState;
  update(env: Env): Partial<Env>;
  setState(s: WeatherState): void;
  dispose(): void;
}

/** Zielwerte je Zustand. */
const TARGETS: Record<WeatherState, { cloud: number; rain: number; storm: number; wind: number }> = {
  clear: { cloud: 0.05, rain: 0, storm: 0, wind: 0.12 },
  cloudy: { cloud: 0.7, rain: 0, storm: 0, wind: 0.3 },
  rain: { cloud: 1.0, rain: 1, storm: 0, wind: 0.5 },
  storm: { cloud: 1, rain: 1, storm: 1, wind: 0.95 },
  clearing: { cloud: 0.5, rain: 0, storm: 0, wind: 0.25 },
};

/** Dauer je Zustand in Sekunden (Zufallsbereich). */
const DURATION: Record<WeatherState, [number, number]> = {
  clear: [180, 360],
  cloudy: [40, 90],
  rain: [60, 120],
  storm: [30, 60],
  clearing: [40, 70],
};

/** Anstiegs-/Abklingraten (1/s) für die weichen Übergänge. */
const RATE = {
  cloudUp: 0.25,
  cloudDown: 0.12,
  rainUp: 0.3,
  rainDown: 0.1,
  stormUp: 0.5,
  stormDown: 0.25,
  windUp: 0.2,
  windDown: 0.05,
};

const RAIN_COUNT: Record<Quality, number> = { low: 4500, medium: 8000, high: 12000 };
const RAIN_BOX = 36;
const RAIN_HEIGHT = 12;

const BOLT_HEIGHT = 380;
const BOLT_MIN_DIST = 1000;
const BOLT_MAX_DIST = 3000;
const SOUND_SPEED = 343;

function rand(a: number, b: number): number {
  return a + Math.random() * (b - a);
}

function approach(cur: number, target: number, rateUp: number, rateDown: number, dt: number): number {
  const rate = target > cur ? rateUp : rateDown;
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}

function nextState(s: WeatherState): WeatherState {
  switch (s) {
    case 'clear':
      return 'cloudy';
    case 'cloudy':
      return Math.random() < 0.6 ? 'rain' : 'clear';
    case 'rain':
      return Math.random() < 0.35 ? 'storm' : 'clearing';
    case 'storm':
      return 'clearing';
    case 'clearing':
      return Math.random() < 0.7 ? 'clear' : 'cloudy';
  }
}

// ---------------------------------------------------------------------------
// Regen: LineSegments, Streaks im Vertex-Shader animiert
// ---------------------------------------------------------------------------

const RAIN_VERTEX = /* glsl */ `
attribute vec4 aSeed;
attribute float aEnd;
uniform float uTime;
uniform float uRain;
uniform float uBox;
uniform float uHeight;
uniform float uLen;
uniform vec3 uCam;
uniform vec2 uDrift;
uniform vec2 uSlant;
varying float vA;

void main() {
  float B = uBox;
  float fx = mod(aSeed.x * B + uDrift.x, B) - B * 0.5;
  float fz = mod(aSeed.z * B + uDrift.y, B) - B * 0.5;
  float speed = 9.0 + 4.0 * aSeed.w;
  float fall = mod(aSeed.y * uHeight - uTime * speed, uHeight);
  vec3 head = vec3(uCam.x + fx, uCam.y - 1.6 + fall, uCam.z + fz);
  // Neigung je Tropfen zufällig gestreut (keine parallelen Haarlinien)
  vec2 jit = (aSeed.xy - 0.5) * (0.1 + 0.16 * uRain);
  vec3 down = normalize(vec3(uSlant.x + jit.x, -1.0, uSlant.y + jit.y));
  // Länge pro Tropfen variiert (0.55..1.45 x uLen), damit keine gleichen Haarlinien entstehen
  float len = uLen * (0.4 + 1.25 * aSeed.w);
  vec3 p = head - down * len * aEnd;

  float dist = length(vec2(fx, fz));
  float edge = 1.0 - smoothstep(B * 0.36, B * 0.5, dist);
  float nearR = smoothstep(0.8, 3.0, dist);
  // Tiefenstaffelung: Fernfeld dünner und schwächer
  float far = smoothstep(B * 0.12, B * 0.45, dist);
  float ground = smoothstep(0.0, 0.4, p.y);
  float fadeTop = 1.0 - smoothstep(uHeight * 0.85, uHeight, fall);
  float fadeBot = smoothstep(0.0, uHeight * 0.08, fall);
  float bright = 0.35 + 0.65 * fract(aSeed.x * 7.31 + aSeed.y * 3.17);
  // Alpha je Tropfen stark gestreut: wenige deutliche Streifen, viele schwache
  float alphaJit = 0.35 + 0.65 * pow(aSeed.z, 1.6);
  vA = uRain * (0.08 + 0.92 * aSeed.z) * alphaJit * bright * (1.0 - 0.6 * far) * edge * nearR * ground * fadeTop * fadeBot;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const RAIN_FRAGMENT = /* glsl */ `
varying float vA;
void main() {
  gl_FragColor = vec4(vec3(0.82, 0.87, 0.94), vA * 0.9);
}
`;

// ---------------------------------------------------------------------------
// Blitz: Zick-Zack-Band (Ribbon), additiv
// ---------------------------------------------------------------------------

const BOLT_VERTEX = /* glsl */ `
attribute vec3 aPrev;
attribute vec3 aNext;
attribute float aSide;
attribute float aW;
void main() {
  vec3 dir = aNext - aPrev;
  float dl = length(dir);
  vec3 d2 = dl > 1e-4 ? dir / dl : vec3(0.0, 1.0, 0.0);
  vec3 toCam = normalize(cameraPosition - position);
  vec3 s = cross(d2, toCam);
  float sl = length(s);
  s = sl > 1e-4 ? s / sl : vec3(1.0, 0.0, 0.0);
  vec3 p = position + s * aSide * aW;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const BOLT_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
void main() {
  gl_FragColor = vec4(uColor * 1.5, uAlpha);
}
`;

interface Polyline {
  pts: THREE.Vector3[];
}

/** Nebenast mit Verzweigungsstufe (0 = am Hauptkanal, 2 = feinste Stufe). */
interface BoltBranch extends Polyline {
  level: number;
}

/** Ribbon-Linie: `width` als Grundbreite, optional `widths` je Punkt (Verjüngung). */
interface RibbonLine {
  pts: THREE.Vector3[];
  width: number;
  widths?: number[];
}

/** Mittelpunkt-Verschiebung (Midpoint-Displacement): Zick-Zack mit Knicken auf allen Skalen. */
function subdividePath(start: THREE.Vector3[], amp0: number, iters: number, decay: number): THREE.Vector3[] {
  let pts = start;
  let amp = amp0;
  for (let it = 0; it < iters; it++) {
    const next: THREE.Vector3[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      next.push(a);
      const seg = a.distanceTo(b);
      const mid = a.clone().lerp(b, 0.5);
      mid.x += rand(-1, 1) * seg * amp;
      mid.z += rand(-1, 1) * seg * amp;
      mid.y += rand(-1, 1) * seg * amp * 0.3;
      next.push(mid);
    }
    next.push(pts[pts.length - 1]);
    pts = next;
    amp *= decay;
  }
  return pts;
}

/** Verzweigung: läuft schräg nach unten, verästelt sich bis Stufe 2. */
function growBranch(start: THREE.Vector3, level: number, out: BoltBranch[]): void {
  const az = rand(0, Math.PI * 2);
  const len = level === 0 ? rand(70, 160) : rand(30, 80);
  const tilt = rand(0.5, 0.9) * len;
  const tip = start.clone().add(new THREE.Vector3(Math.cos(az) * tilt, -len, Math.sin(az) * tilt));
  const pts = subdividePath([start.clone(), tip], 0.22, 3, 0.6);
  out.push({ pts, level });
  if (level < 2) {
    const n = pts.length;
    for (let k = 1; k < n - 2; k += 2) {
      if (Math.random() < (level === 0 ? 0.45 : 0.3)) growBranch(pts[k].clone(), level + 1, out);
    }
  }
}

/** Blitzpfad: Hauptkanal (Midpoint-Displacement) plus verzweigte Nebenäste. */
function buildBoltPaths(top: THREE.Vector3, bottom: THREE.Vector3): { main: Polyline; branches: BoltBranch[] } {
  const pts = subdividePath([top.clone(), bottom.clone()], 0.2, 7, 0.6);
  const branches: BoltBranch[] = [];
  const count = 6 + Math.floor(Math.random() * 4);
  for (let k = 0; k < count; k++) {
    const idx = Math.floor(rand(pts.length * 0.12, pts.length * 0.9));
    growBranch(pts[idx].clone(), 0, branches);
  }
  return { main: { pts }, branches };
}

/** Breiten entlang eines Pfades: oben breiter, nach unten dünner. */
function taperWidths(n: number, w: number, k: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(w * (1 - k * (i / Math.max(1, n - 1))));
  return out;
}

/** Ribbon-Geometrie: je Punkt zwei Vertices (Seite -1/+1), Breite pro Vertex (optional pro Punkt). */
function buildRibbon(lines: RibbonLine[]): THREE.BufferGeometry {
  let vertCount = 0;
  let idxCount = 0;
  for (const l of lines) {
    vertCount += l.pts.length * 2;
    idxCount += (l.pts.length - 1) * 6;
  }
  const position = new Float32Array(vertCount * 3);
  const aPrev = new Float32Array(vertCount * 3);
  const aNext = new Float32Array(vertCount * 3);
  const aSide = new Float32Array(vertCount);
  const aW = new Float32Array(vertCount);
  const index = new Uint32Array(idxCount);

  let v = 0;
  let ii = 0;
  for (const l of lines) {
    const n = l.pts.length;
    const base = v;
    for (let i = 0; i < n; i++) {
      const p = l.pts[i];
      const pr = l.pts[Math.max(i - 1, 0)];
      const nx = l.pts[Math.min(i + 1, n - 1)];
      for (let s = 0; s < 2; s++) {
        const vi = v + s;
        position.set([p.x, p.y, p.z], vi * 3);
        aPrev.set([pr.x, pr.y, pr.z], vi * 3);
        aNext.set([nx.x, nx.y, nx.z], vi * 3);
        aSide[vi] = s === 0 ? -1 : 1;
        aW[vi] = l.widths ? l.widths[i] : l.width;
      }
      v += 2;
    }
    for (let i = 0; i < n - 1; i++) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      index.set([a, b, c, b, d, c], ii);
      ii += 6;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('aPrev', new THREE.BufferAttribute(aPrev, 3));
  geo.setAttribute('aNext', new THREE.BufferAttribute(aNext, 3));
  geo.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
  geo.setAttribute('aW', new THREE.BufferAttribute(aW, 1));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}

interface Bolt {
  group: THREE.Group;
  core: THREE.Mesh;
  halo: THREE.Mesh;
  coreMat: THREE.ShaderMaterial;
  haloMat: THREE.ShaderMaterial;
  age: number;
  life: number;
  intensity: number;
  seed: number;
}

// ---------------------------------------------------------------------------
// Öffentliche API
// ---------------------------------------------------------------------------

/** Wetter-Zustandsmaschine, Regen, Blitze, Donner-Events. */
export function createWeather(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  opts: {
    quality: Quality;
    onThunder?: (delaySec: number, intensity: number) => void;
    forced?: WeatherState;
  },
): Weather {
  const locked = opts.forced !== undefined;
  let state: WeatherState = opts.forced ?? 'clear';
  let stateTimer = locked ? Infinity : rand(...DURATION[state]);
  let strikeTimer = state === 'storm' ? 0.4 : 0;

  // Geglättete Werte (werden in update() an das Zielprofil angenähert).
  const start = TARGETS[state];
  let cloud = start.cloud;
  let rain = start.rain;
  let storm = start.storm;
  let wind = start.wind;
  let windShown = wind;
  let drift = new THREE.Vector2();

  const group = new THREE.Group();
  group.name = 'weather';
  scene.add(group);

  // --- Regen ----------------------------------------------------------------
  const rainCount = RAIN_COUNT[opts.quality];
  const rainGeo = new THREE.BufferGeometry();
  const seeds = new Float32Array(rainCount * 2 * 4);
  const ends = new Float32Array(rainCount * 2);
  for (let i = 0; i < rainCount; i++) {
    const sx = Math.random();
    const sy = Math.random();
    const sz = Math.random();
    const sw = Math.random();
    for (let s = 0; s < 2; s++) {
      const vi = i * 2 + s;
      seeds.set([sx, sy, sz, sw], vi * 4);
      ends[vi] = s;
    }
  }
  rainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(rainCount * 2 * 3), 3));
  rainGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  rainGeo.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1));
  rainGeo.setDrawRange(0, 0);

  const rainUniforms = {
    uTime: { value: 0 },
    uRain: { value: rain },
    uBox: { value: RAIN_BOX },
    uHeight: { value: RAIN_HEIGHT },
    uLen: { value: 2.1 },
    uCam: { value: new THREE.Vector3() },
    uDrift: { value: new THREE.Vector2() },
    uSlant: { value: new THREE.Vector2() },
  };
  const rainMat = new THREE.ShaderMaterial({
    uniforms: rainUniforms,
    vertexShader: RAIN_VERTEX,
    fragmentShader: RAIN_FRAGMENT,
    transparent: true,
    depthWrite: false,
  });
  const rainMesh = new THREE.LineSegments(rainGeo, rainMat);
  rainMesh.frustumCulled = false;
  rainMesh.visible = false;
  rainMesh.name = 'rain';
  group.add(rainMesh);

  // --- Blitze ---------------------------------------------------------------
  const bolts: Bolt[] = [];
  let flashNow = 0;

  // Wolkenlicht: großer weicher Lichtfleck (Billboard) hinter dem Blitz, nur während des Blitzes sichtbar
  const glowPos = new THREE.Vector3();
  const glowMat = new THREE.ShaderMaterial({
    uniforms: { uAlpha: { value: 0 }, uColor: { value: new THREE.Color(0.62, 0.72, 1.0) } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uAlpha;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        vec2 d = (vUv - 0.5) * 2.0;
        float r2 = dot(d, d);
        float g = exp(-r2 * 3.2) * (1.0 - smoothstep(0.6, 1.0, r2));
        gl_FragColor = vec4(uColor * g * uAlpha, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), glowMat);
  glow.name = 'bolt-glow';
  glow.frustumCulled = false;
  glow.visible = false;
  group.add(glow);

  function strike(cam: THREE.PerspectiveCamera): void {
    const intensity = rand(0.6, 1.0);
    // Entfernung für den Donner (3–9 s); der Blitz selbst liegt sichtbar näher.
    const soundDist = rand(BOLT_MIN_DIST, BOLT_MAX_DIST);
    const delaySec = soundDist / SOUND_SPEED;

    const fwd = cam.getWorldDirection(new THREE.Vector3());
    const baseAz = Math.atan2(fwd.z, fwd.x);
    const az = Math.random() < 0.7 ? baseAz + rand(-1.0, 1.0) : rand(0, Math.PI * 2);
    const visDist = rand(480, 760);
    const bx = cam.position.x + Math.cos(az) * visDist;
    const bz = cam.position.z + Math.sin(az) * visDist;
    const top = new THREE.Vector3(bx, BOLT_HEIGHT, bz);
    const bottom = new THREE.Vector3(bx, 0, bz);

    const { main, branches } = buildBoltPaths(top, bottom);
    // Dünner Hauptkanal (Breite wächst kaum mit der Entfernung)
    const width = Math.max(0.55, 0.0008 * visDist);
    const n0 = main.pts.length;
    const coreLines: RibbonLine[] = [{ pts: main.pts, width, widths: taperWidths(n0, width, 0.65) }];
    const haloLines: RibbonLine[] = [{ pts: main.pts, width: width * 6, widths: taperWidths(n0, width * 6, 0.65) }];
    for (const b of branches) {
      const bw = width * (b.level === 0 ? 0.42 : b.level === 1 ? 0.27 : 0.16);
      const nb = b.pts.length;
      coreLines.push({ pts: b.pts, width: bw, widths: taperWidths(nb, bw, 0.75) });
      haloLines.push({ pts: b.pts, width: bw * 2.6, widths: taperWidths(nb, bw * 2.6, 0.75) });
    }
    // Wolkenlicht: weiche Aufhellung der Wolkendecke um den Einschlagpunkt (folgt dem Blitz, s. updateBolts)
    glowPos.set(bx, BOLT_HEIGHT * 0.8, bz);

    const coreMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0.9, 0.94, 1.0) }, uAlpha: { value: 0 } },
      vertexShader: BOLT_VERTEX,
      fragmentShader: BOLT_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const haloMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0.55, 0.65, 1.0) }, uAlpha: { value: 0 } },
      vertexShader: BOLT_VERTEX,
      fragmentShader: BOLT_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const core = new THREE.Mesh(buildRibbon(coreLines), coreMat);
    const halo = new THREE.Mesh(buildRibbon(haloLines), haloMat);
    core.frustumCulled = false;
    halo.frustumCulled = false;
    const bGroup = new THREE.Group();
    bGroup.add(halo, core);
    group.add(bGroup);

    bolts.push({
      group: bGroup,
      core,
      halo,
      coreMat,
      haloMat,
      age: 0,
      life: rand(1.0, 3.0),
      intensity,
      seed: Math.random() * 1000,
    });

    opts.onThunder?.(delaySec, intensity);
  }

  function disposeBolt(b: Bolt): void {
    group.remove(b.group);
    b.core.geometry.dispose();
    b.halo.geometry.dispose();
    b.coreMat.dispose();
    b.haloMat.dispose();
  }

  function updateBolts(dt: number, cam: THREE.PerspectiveCamera): number {
    let maxEnv = 0;
    for (let i = bolts.length - 1; i >= 0; i--) {
      const b = bolts[i];
      b.age += dt;
      if (b.age >= b.life) {
        disposeBolt(b);
        bolts.splice(i, 1);
        continue;
      }
      // Flackern: kurzer Vollblitz, danach stotternd und schnell abklingend.
      const cell = Math.floor(b.age * 22 + b.seed);
      const h = Math.abs(Math.sin(cell * 12.9898 + b.seed) * 43758.5453) % 1;
      const stutter = b.age < 0.1 ? 1 : h > 0.3 ? 1 : 0.2;
      // Schnelleres Abklingen: Nachleuchten nur kurz
      const env = Math.exp(-b.age * 2.4) * stutter * b.intensity * 0.8;
      b.coreMat.uniforms.uAlpha.value = env;
      b.haloMat.uniforms.uAlpha.value = env * 0.1;
      maxEnv = Math.max(maxEnv, env);
    }
    // Wolkenlicht folgt dem letzten Einschlag und flackert mit dem Blitz (schneller Abfall)
    glow.visible = maxEnv > 0.01;
    if (glow.visible) {
      glow.position.copy(glowPos);
      glow.quaternion.copy(cam.quaternion);
      glow.scale.setScalar(1100);
      glowMat.uniforms.uAlpha.value = 0.2 * maxEnv;
    }
    // Blitz-Helligkeit für Himmel und Wasser gedämpft
    return Math.min(1, maxEnv * 0.7);
  }

  // --- Öffentliche Methoden ---------------------------------------------------

  function setState(s: WeatherState): void {
    state = s;
    stateTimer = locked ? Infinity : rand(...DURATION[s]);
    // Sturm: erster Blitz sofort (kurz nach dem Wechsel), damit Bilder den Blitz zeigen
    strikeTimer = s === 'storm' ? 0.05 : 0;
  }

  function update(env: Env): Partial<Env> {
    const dt = Math.min(Math.max(env.dt, 0), 0.1);
    const t = TARGETS[state];

    // Zustandsmaschine (nur ohne erzwungenen Zustand).
    if (!locked) {
      stateTimer -= dt;
      if (stateTimer <= 0) {
        setState(nextState(state));
      }
    }
    if (state === 'storm') {
      strikeTimer -= dt;
      if (strikeTimer <= 0) {
        strike(env.camera);
        strikeTimer = rand(4, 12);
      }
    }

    // Weiche Übergänge der Werte.
    cloud = approach(cloud, t.cloud, RATE.cloudUp, RATE.cloudDown, dt);
    rain = approach(rain, t.rain, RATE.rainUp, RATE.rainDown, dt);
    storm = approach(storm, t.storm, RATE.stormUp, RATE.stormDown, dt);
    wind = approach(wind, t.wind, RATE.windUp, RATE.windDown, dt);

    // Böen: langsame Schwankung um den geglätteten Wind.
    const gust = 0.07 * Math.sin(env.time * 0.31) + 0.04 * Math.sin(env.time * 0.93 + 1.7);
    windShown = Math.min(1, Math.max(0, wind + gust * (0.4 + wind)));

    // Blitze.
    flashNow = updateBolts(dt, env.camera);

    // Regen-Visuals.
    const cam = env.camera;
    const windX = env.windDir.x;
    const windZ = env.windDir.y;
    drift.x = (drift.x + windX * (2 + 6 * wind) * dt) % RAIN_BOX;
    drift.y = (drift.y + windZ * (2 + 6 * wind) * dt) % RAIN_BOX;
    rainUniforms.uTime.value = env.time;
    rainUniforms.uRain.value = rain;
    rainUniforms.uCam.value.copy(cam.position);
    rainUniforms.uDrift.value.copy(drift);
    rainUniforms.uSlant.value.set(windX * (0.12 + 0.25 * wind), windZ * (0.12 + 0.25 * wind));
    rainMesh.visible = rain > 0.01;
    rainGeo.setDrawRange(0, Math.floor(rainCount * (0.2 + 0.8 * rain)) * 2);

    return {
      rain,
      cloud,
      storm,
      wind: windShown,
      flash: flashNow,
      weather: state,
    };
  }

  return {
    get state() {
      return state;
    },
    update,
    setState,
    dispose(): void {
      for (const b of bolts) disposeBolt(b);
      bolts.length = 0;
      glow.geometry.dispose();
      glowMat.dispose();
      scene.remove(group);
      rainGeo.dispose();
      rainMat.dispose();
    },
  };
}
