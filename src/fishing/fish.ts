// Prozedurale Fische: LatheGeometry-Körper mit Gradient-Farben, Flossen mit Vertex-Animation,
// Canvas-Muster, Schwarm-KI in weichen Kreisbahnen und Reaktion auf den Köder.
import * as THREE from 'three';
import type { Env, Quality } from '../core/types';
import { DOCK_POS, LAKE_RADIUS, NO_REFLECT_LAYER } from '../core/constants';
import { simplex2, rng } from '../core/noise';
import { FISH_SPECIES, SPECIES_LOOK, presenceFor, type FishSpecies, type SpeciesLook } from './species';

export type FishState = 'swim' | 'curious' | 'nibble' | 'hooked' | 'fleeing' | 'caught';

export interface FishInstance {
  species: FishSpecies;
  group: THREE.Group;
  pos: THREE.Vector3;
  state: FishState;
  length: number; // Meter
}

export interface FishPopulation {
  update(env: Env, lure: THREE.Vector3 | null, dt: number): void;
  nearestTo(p: THREE.Vector3, maxDist: number): FishInstance | null;
  /** Bester Kandidat für einen Biss: nahe, anwesend, im Zustand swim oder curious. */
  biteCandidate(lure: THREE.Vector3, maxDist: number): FishInstance | null;
  /** Zusatz: Schwarm sofort um einen Punkt im Wasser sammeln (z. B. Ruheposition der Pose). */
  gatherNear(p: THREE.Vector3, env: Env): void;
  readonly fish: FishInstance[];
  dispose(): void;
}

// ---------- kleine Helfer ----------

const TAU = Math.PI * 2;
const ROW_BEND = new Float32Array(64);
/**
 * Darstellungsfaktor auf die echte Länge: Fische liegen 1–3 m unter Wasser und 10–20 m vom Steg,
 * ein 25-cm-Fisch ist dort nur wenige Pixel groß. Leicht vergrößert, damit der Schwarm lesbar ist.
 * `inst.length` (Meter, Journal) bleibt unverändert.
 */
const FISH_VIEW_SCALE = 1.8;
const WAVE_K = TAU / 1.1; // Wellenzahl der Körperwelle (Körperlänge 1.1)

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}
function sstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= TAU;
  while (d < -Math.PI) d += TAU;
  return a + d * t;
}
function distXZ(a: THREE.Vector3, b: THREE.Vector3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Körperhöhen-Profil, u: 0 = Schwanzspitze, 1 = Schnauze. */
function profile(u: number, look: SpeciesLook): number {
  const eel = look.shape === 'eel';
  const tailK = eel ? 0.55 + 0.45 * sstep(0, 0.12, u) : 0.1 + 0.9 * sstep(0, 0.42, u);
  const n0 = look.shape === 'slim' ? 0.62 : 0.8;
  let noseK = 1;
  if (u > n0) {
    const q = (u - n0) / (1 - n0);
    noseK = Math.pow(Math.max(0, 1 - q * q), look.shape === 'slim' ? 0.7 : 0.5);
  }
  const bulge = 1 + look.bulge * 1.6 * Math.exp(-(((u - 0.45) / 0.3) ** 2));
  return Math.max(0.02, tailK * noseK * bulge);
}

// ---------- Vorlagen (pro Art einmal gebaut, pro Fisch geklont) ----------

interface FinTemplate {
  pos: Float32Array;
  kind: Uint8Array; // 0 Schwanz, 1 Rücken, 2 Brust
  w: Float32Array; // Abstand vom Ansatz 0..1
  side: Int8Array; // Brust: -1 / +1
  index: number[];
}

function buildBodyTemplate(sp: FishSpecies, look: SpeciesLook, segs: number, pts: number): THREE.BufferGeometry {
  const prof: THREE.Vector2[] = [];
  for (let i = 0; i <= pts; i++) {
    const u = i / pts;
    prof.push(new THREE.Vector2(Math.max(0.004, look.halfH * profile(u, look)), -0.5 + u));
  }
  const geo = new THREE.LatheGeometry(prof, segs);
  geo.scale(look.halfW / look.halfH, 1, 1); // seitlich abgeflacht
  geo.rotateX(Math.PI / 2); // Achse: y -> z, Kopf bei +z
  const pos = geo.attributes.position as THREE.BufferAttribute;
  // Bauch nur leicht aufgehellt, Rücken deutlich dunkler: der Körper hat von oben eine lesbare Silhouette
  // statt eines weißen Strichs (vorher 0.45 Weiß-Anteil am Bauch).
  const belly = new THREE.Color(sp.bodyColor).lerp(new THREE.Color(0xffffff), 0.22);
  const back = new THREE.Color(sp.bodyColor).multiplyScalar(0.62);
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const ny = pos.getY(i) / look.halfH;
    c.copy(belly).lerp(back, sstep(-0.5, 0.5, ny));
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function buildFinTemplate(look: SpeciesLook): FinTemplate {
  const pos: number[] = [];
  const kind: number[] = [];
  const w: number[] = [];
  const side: number[] = [];
  const index: number[] = [];
  const TAIL = 0.14;

  const grid = (
    nu: number,
    nv: number,
    f: (u: number, t: number) => [number, number, number],
    k: number,
    sd: number,
  ) => {
    const base = pos.length / 3;
    for (let i = 0; i <= nu; i++) {
      for (let j = 0; j <= nv; j++) {
        const u = i / nu;
        const [x, y, z] = f(u, j / nv);
        pos.push(x, y, z);
        kind.push(k);
        w.push(u);
        side.push(sd);
      }
    }
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const a = base + i * (nv + 1) + j;
        const b = a + (nv + 1);
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  };

  // Schwanzflosse (gegabelt), liegt in der Senkrechten entlang der Achse
  grid(
    6,
    8,
    (u, t) => {
      const v = 2 * t - 1;
      const half = look.tailH * (0.3 + 0.7 * u);
      const notch = 0.3 * (1 - Math.abs(v)) ** 2 * u;
      const z = -0.44 - TAIL * u * (1 - notch);
      return [0, v * half, z];
    },
    0,
    0,
  );

  // Rückenflosse
  const [dz0, dz1] = look.shape === 'eel' ? [-0.47, 0.42] : [-0.34, 0.18];
  grid(
    10,
    3,
    (u, t) => {
      const z = dz0 + (dz1 - dz0) * u;
      const h = look.dorsalH * Math.sin(Math.PI * (0.1 + 0.9 * u)) ** 0.8;
      const base = look.halfH * profile(clamp(z + 0.5, 0, 1), look) - 0.006;
      return [0, base + t * h, z];
    },
    1,
    0,
  );

  // Brustflossen (links und rechts)
  if (look.pectoral) {
    for (const s of [-1, 1]) {
      grid(
        3,
        3,
        (u, t) => {
          const v = 2 * t - 1;
          const z = 0.2 - 0.08 * u + v * 0.035 * Math.sin(Math.PI * (0.2 + 0.8 * u));
          const xb = s * look.halfW * profile(0.7, look) * 0.95;
          return [xb + s * 0.13 * u, -0.03 - 0.02 * u, z];
        },
        2,
        s,
      );
    }
  }

  return {
    pos: Float32Array.from(pos),
    kind: Uint8Array.from(kind),
    w: Float32Array.from(w),
    side: Int8Array.from(side),
    index,
  };
}

// ---------- Canvas-Muster (optional; ohne DOM entfällt die Textur) ----------

function makeCanvas(w: number, h: number): { c: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  return { c, ctx };
}

function canvasTexture(c: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

function blurOn(ctx: CanvasRenderingContext2D, px: number): void {
  try {
    ctx.filter = `blur(${px}px)`;
  } catch {
    /* ältere Browser: ohne Weichzeichnung */
  }
}

function patternTextures(
  pattern: FishSpecies['pattern'],
  rnd: () => number,
  lightSpots = false,
): { map: THREE.Texture | null; emissive: THREE.Texture | null } {
  const W = 256;
  const H = 512;
  const cv = makeCanvas(W, H);
  if (!cv) return { map: null, emissive: null };
  const { c, ctx } = cv;

  if (pattern === 'glow') {
    // Leuchtende Längslinien und Punkte, nur als Emission
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    blurOn(ctx, 1.5);
    for (let i = 0; i < 48; i++) {
      const x = rnd() * W;
      const y = rnd() * H;
      const len = 40 + rnd() * 160;
      ctx.strokeStyle = rnd() < 0.5 ? 'rgba(120,240,255,0.8)' : 'rgba(230,252,255,0.7)';
      ctx.lineWidth = 1 + rnd() * 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + len);
      ctx.stroke();
    }
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = 'rgba(160,245,255,0.9)';
      ctx.beginPath();
      ctx.arc(rnd() * W, rnd() * H, 1.5 + rnd() * 2.5, 0, TAU);
      ctx.fill();
    }
    blurOn(ctx, 0);
    return { map: null, emissive: canvasTexture(c) };
  }

  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);

  if (pattern === 'plain') {
    // zarte Schuppenbögen
    ctx.strokeStyle = 'rgba(0,0,0,0.07)';
    ctx.lineWidth = 1.2;
    for (let y = 0; y < H; y += 9) {
      for (let x = (y / 9) % 2 ? 0 : 8; x < W + 8; x += 16) {
        ctx.beginPath();
        ctx.arc(x, y, 8, 0.15 * Math.PI, 0.85 * Math.PI);
        ctx.stroke();
      }
    }
  } else if (pattern === 'spots') {
    for (let i = 0; i < 150; i++) {
      const x = rnd() * W;
      const y = rnd() * H;
      const r = 1.8 + rnd() * 3.4;
      ctx.fillStyle = lightSpots ? 'rgba(236,226,150,0.85)' : 'rgba(24,26,14,0.7)';
      for (const dx of [-W, 0, W]) {
        ctx.beginPath();
        ctx.arc(x + dx, y, r, 0, TAU);
        ctx.fill();
      }
    }
  } else if (pattern === 'stripes') {
    // Querbänder: konstantes v (Position entlang der Achse), kräftig dunkel wie beim Barsch
    blurOn(ctx, 1.5);
    for (let k = 0; k < 6; k++) {
      const y = ((k + 0.5) * H) / 6 + (rnd() - 0.5) * 8;
      const hb = 22 + rnd() * 8;
      ctx.fillStyle = 'rgba(20,22,10,0.88)';
      ctx.fillRect(0, y - hb / 2, W, hb);
    }
    blurOn(ctx, 0);
  } else if (pattern === 'koi') {
    blurOn(ctx, 3);
    const cols = ['#d7401e', '#e66a1f', '#1c1c1c', '#c63a1a', '#f2b000', '#e0552a'];
    for (let i = 0; i < 12; i++) {
      ctx.fillStyle = cols[Math.floor(rnd() * cols.length)];
      ctx.globalAlpha = 0.92;
      const x = rnd() * W;
      const y = rnd() * H;
      const rx = 30 + rnd() * 40;
      const ry = 22 + rnd() * 30;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, rnd() * Math.PI, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    blurOn(ctx, 0);
  } else if (pattern === 'eel') {
    blurOn(ctx, 4);
    for (let i = 0; i < 70; i++) {
      ctx.fillStyle = `rgba(40,48,24,${(0.15 + rnd() * 0.25).toFixed(2)})`;
      ctx.beginPath();
      ctx.ellipse(rnd() * W, rnd() * H, 6 + rnd() * 16, 6 + rnd() * 22, rnd() * Math.PI, 0, TAU);
      ctx.fill();
    }
    blurOn(ctx, 0);
  }
  return { map: canvasTexture(c), emissive: null };
}

function haloTexture(): THREE.Texture | null {
  const cv = makeCanvas(64, 64);
  if (!cv) return null;
  const g = cv.ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, 'rgba(210,252,255,0.95)');
  g.addColorStop(0.35, 'rgba(90,220,255,0.35)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  cv.ctx.fillStyle = g;
  cv.ctx.fillRect(0, 0, 64, 64);
  return canvasTexture(cv.c);
}

// ---------- Artenressourcen (Materialien, Geometrien, geteilt) ----------

interface SpeciesRes {
  sp: FishSpecies;
  look: SpeciesLook;
  body: THREE.BufferGeometry;
  fin: FinTemplate;
  finGeo: THREE.BufferGeometry; // Vorlage (wird pro Fisch geklont)
  bodyMat: THREE.MeshPhysicalMaterial;
  finMat: THREE.MeshPhysicalMaterial;
  eyeGeo: THREE.BufferGeometry;
  pupilGeo: THREE.BufferGeometry;
  eyeMat: THREE.MeshStandardMaterial;
  pupilMat: THREE.MeshStandardMaterial;
  haloMat: THREE.SpriteMaterial | null;
  textures: THREE.Texture[];
  rows: number; // Profil-Ringe des Körpers (z-Werte)
  rowIdx: Uint8Array; // je Körper-Vertex: Index seines Profil-Rings
}

function buildSpeciesRes(
  sp: FishSpecies,
  look: SpeciesLook,
  quality: Quality,
  rnd: () => number,
  haloTex: THREE.Texture | null,
): SpeciesRes {
  const segs = quality === 'low' ? 12 : quality === 'medium' ? 18 : 26;
  const pts = quality === 'low' ? 12 : quality === 'medium' ? 18 : 24;
  const body = buildBodyTemplate(sp, look, segs, pts);
  const fin = buildFinTemplate(look);
  const finGeo = new THREE.BufferGeometry();
  finGeo.setAttribute('position', new THREE.BufferAttribute(fin.pos.slice(), 3));
  finGeo.setIndex(fin.index);
  finGeo.computeVertexNormals();

  // Helle Tupfen auf dunklem Rücken (Hecht), sonst dunkle Tupfen
  const lum = new THREE.Color(sp.bodyColor).getHSL({ h: 0, s: 0, l: 0 }).l;
  const { map, emissive } = patternTextures(sp.pattern, rnd, lum < 0.4);
  const textures: THREE.Texture[] = [];
  if (map) textures.push(map);
  if (emissive) textures.push(emissive);

  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    vertexColors: true,
    map,
    roughness: 0.36,
    metalness: 0,
    clearcoat: 0.45,
    clearcoatRoughness: 0.28,
    iridescence: look.iridescent ? 0.65 : 0,
    iridescenceIOR: 1.3,
    iridescenceThicknessMinimum: 180,
    iridescenceThicknessMaximum: 420,
    sheen: look.sheen ? 0.55 : 0,
    sheenRoughness: 0.4,
    sheenColor: new THREE.Color(sp.finColor),
    // Nur ein Hauch Eigenleuchten (sonst glühen die Fische nachts); Leuchtarten behalten ihr Glühen
    emissive: look.glow ? new THREE.Color(0x6fe8ff) : new THREE.Color(sp.bodyColor),
    emissiveIntensity: look.glow ? 2.6 : 0.06,
    emissiveMap: emissive,
  });
  const finMat = new THREE.MeshPhysicalMaterial({
    color: sp.finColor,
    roughness: 0.5,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
    depthWrite: false,
    sheen: look.sheen ? 0.4 : 0,
    sheenColor: new THREE.Color(0xffffff),
    emissive: look.glow ? new THREE.Color(0x66e6ff) : new THREE.Color(sp.finColor),
    emissiveIntensity: look.glow ? 1.2 : 0.08,
  });

  // Augen: weißer Bulbus mit dunkler Pupille, je ein Mesh für beide Seiten
  const eyeX = look.halfW * profile(0.84, look) * 0.9;
  const eyeY = look.halfH * profile(0.84, look) * 0.18;
  const eyeR = Math.max(0.018, look.halfW * 0.5);
  const eyeGeo = mergeSpheres([
    [-eyeX, eyeY, 0.34, eyeR, 0],
    [eyeX, eyeY, 0.34, eyeR, 0],
  ]);
  const pupilGeo = mergeSpheres([
    [-eyeX - eyeR * 0.5, eyeY, 0.34 + eyeR * 0.6, eyeR * 0.45, 0],
    [eyeX + eyeR * 0.5, eyeY, 0.34 + eyeR * 0.6, eyeR * 0.45, 0],
  ]);
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ec, roughness: 0.25 });
  const pupilMat = new THREE.MeshStandardMaterial({ color: 0x0c0d0b, roughness: 0.35 });

  const bodyPos = body.attributes.position as THREE.BufferAttribute;
  const rowIdx = new Uint8Array(bodyPos.count);
  for (let i = 0; i < bodyPos.count; i++) {
    rowIdx[i] = Math.max(0, Math.min(pts, Math.round((bodyPos.getZ(i) + 0.5) * pts)));
  }

  return {
    rows: pts + 1,
    rowIdx,
    sp,
    look,
    body,
    fin,
    finGeo,
    bodyMat,
    finMat,
    eyeGeo,
    pupilGeo,
    eyeMat,
    pupilMat,
    haloMat:
      look.glow && haloTex
        ? new THREE.SpriteMaterial({
            map: haloTex,
            color: 0x6fe6ff,
            transparent: true,
            opacity: 0.6,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          })
        : null,
    textures,
  };
}

/** Zwei Kugeln als eine Geometrie. Eintrag: [x, y, z, r, _]. */
function mergeSpheres(list: Array<[number, number, number, number, number]>): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  for (const [x, y, z, r] of list) {
    const s = new THREE.SphereGeometry(r, 10, 8);
    const p = s.attributes.position as THREE.BufferAttribute;
    const n = s.attributes.normal as THREE.BufferAttribute;
    const base = pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i) + x, p.getY(i) + y, p.getZ(i) + z);
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
    }
    const ix = s.index;
    if (ix) for (let i = 0; i < ix.count; i++) idx.push(base + ix.getX(i));
    s.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

// ---------- Fischinstanz ----------

interface Rig {
  body: THREE.Mesh;
  bodyGeo: THREE.BufferGeometry;
  bodyBase: Float32Array;
  fins: THREE.Mesh;
  finGeo: THREE.BufferGeometry;
  finBase: Float32Array;
  group: THREE.Group;
  sprite: THREE.Sprite | null;
}

interface Rec {
  inst: FishInstance;
  res: SpeciesRes;
  rig: Rig;
  home: THREE.Vector2; // Schwarmzentrum (x, z)
  orbitR: number;
  orbitA: number;
  orbitW: number;
  depth: number; // positive Zieltiefe
  presence: number;
  seed: number;
  wagPhase: number;
  yaw: number;
  roll: number;
  pitch: number;
  vel: THREE.Vector3;
  tgt: THREE.Vector3;
  stateT: number;
  prev: FishState;
  cool: number;
  burstT: number;
  fightCd: number;
  scaleK: number; // 1 normal, fällt bei 'caught' auf 0
  dead: boolean;
}

interface Ctx {
  scene: THREE.Scene;
  sampleDepth: (x: number, z: number) => number;
  rnd: () => number;
  res: Map<string, SpeciesRes>;
  schoolCenters: Map<string, THREE.Vector2>;
}

function findHome(ctx: Ctx, near?: THREE.Vector2, spread = 6): THREE.Vector2 {
  for (let i = 0; i < 60; i++) {
    let x: number;
    let z: number;
    if (near) {
      x = near.x + (ctx.rnd() - 0.5) * 2 * spread;
      z = near.y + (ctx.rnd() - 0.5) * 2 * spread;
    } else {
      const a = ctx.rnd() * TAU;
      const r = Math.sqrt(ctx.rnd()) * LAKE_RADIUS * 0.75;
      x = Math.cos(a) * r;
      z = Math.sin(a) * r;
    }
    if (Math.hypot(x, z) < LAKE_RADIUS - 10 && ctx.sampleDepth(x, z) > 2.2) return new THREE.Vector2(x, z);
  }
  return new THREE.Vector2(0, 0);
}

function buildRig(res: SpeciesRes): Rig {
  const bodyGeo = res.body.clone();
  const bodyBase = Float32Array.from(res.body.attributes.position.array as Float32Array);
  const finGeo = res.finGeo.clone();
  const finBase = Float32Array.from(res.fin.pos);
  const body = new THREE.Mesh(bodyGeo, res.bodyMat);
  const fins = new THREE.Mesh(finGeo, res.finMat);
  const eyes = new THREE.Mesh(res.eyeGeo, res.eyeMat);
  const pupils = new THREE.Mesh(res.pupilGeo, res.pupilMat);
  const group = new THREE.Group();
  body.frustumCulled = false;
  fins.frustumCulled = false;
  group.add(body, fins, eyes, pupils);
  // Fische schwimmen unter der Oberfläche: in der Spiegelung würden sie nur weggeschnitten.
  for (const m of [body, fins, eyes, pupils]) m.layers.set(NO_REFLECT_LAYER);
  let sprite: THREE.Sprite | null = null;
  if (res.haloMat) {
    sprite = new THREE.Sprite(res.haloMat);
    const hs = res.look.glow ? 2.6 : 1.25; // Mondflosser: sichtbarer Lichthof
    sprite.scale.set(hs, hs, 1);
    sprite.position.set(0, 0.02, 0);
    group.add(sprite);
  }
  return { body, bodyGeo, bodyBase, fins, finGeo, finBase, group, sprite };
}

function spawnRec(ctx: Ctx, sp: FishSpecies): Rec {
  const res = ctx.res.get(sp.id);
  if (!res) throw new Error(`Art fehlt: ${sp.id}`);
  const rig = buildRig(res);
  ctx.scene.add(rig.group);

  const lenCm = sp.length[0] + (sp.length[1] - sp.length[0]) * ctx.rnd();
  const length = lenCm / 100;
  const rnd = ctx.rnd;
  const school = res.look.schooling > 0.4;
  let center = ctx.schoolCenters.get(sp.id);
  if (!center) {
    center = findHome(ctx);
    ctx.schoolCenters.set(sp.id, center);
  }
  const home = school ? findHome(ctx, center, 7) : findHome(ctx);

  const dLo = Math.max(0.3, sp.depth[0]);
  const dHi = Math.min(3, sp.depth[1]);
  const depth = dLo < dHi ? dLo + (dHi - dLo) * rnd() : Math.max(0.3, Math.min(3, dLo));

  const inst: FishInstance = {
    species: sp,
    group: rig.group,
    pos: new THREE.Vector3(home.x, -depth, home.y),
    state: 'swim',
    length,
  };
  rig.group.scale.setScalar(length);

  const rec: Rec = {
    inst,
    res,
    rig,
    home,
    orbitR: 2.5 + rnd() * 6,
    orbitA: rnd() * TAU,
    orbitW: (0.05 + rnd() * 0.08) * (rnd() < 0.5 ? 1 : -1),
    depth,
    presence: presenceFor(sp, { daylight: 0.5, dawnDusk: 0, rain: 0 }),
    seed: rnd() * 100,
    wagPhase: rnd() * TAU,
    yaw: rnd() * TAU,
    roll: 0,
    pitch: 0,
    vel: new THREE.Vector3(),
    tgt: new THREE.Vector3(),
    stateT: 0,
    prev: 'swim',
    cool: 0,
    burstT: 0,
    fightCd: 2 + rnd() * 2,
    scaleK: 1,
    dead: false,
  };
  rec.vel.set(Math.cos(rec.yaw) * res.look.speed, 0, Math.sin(rec.yaw) * res.look.speed);
  return rec;
}

// ---------- Population ----------

/** Verzögert gefülltes Gitter über der Tiefenfunktion (Gelände-Noise ist teuer). */
function makeDepthCache(sd: (x: number, z: number) => number): (x: number, z: number) => number {
  const CELL = 2.5;
  const HALF = 100;
  const N = Math.round((2 * HALF) / CELL) + 1;
  const memo = new Float32Array(N * N).fill(-1);
  const at = (i: number, j: number): number => {
    const k = j * N + i;
    let v = memo[k];
    if (v < 0) {
      v = sd(i * CELL - HALF, j * CELL - HALF);
      memo[k] = v;
    }
    return v;
  };
  return (x: number, z: number): number => {
    if (Math.abs(x) >= HALF || Math.abs(z) >= HALF) return sd(x, z);
    const gx = (x + HALF) / CELL;
    const gz = (z + HALF) / CELL;
    const i = Math.floor(gx);
    const j = Math.floor(gz);
    const fx = gx - i;
    const fz = gz - j;
    const a = at(i, j) * (1 - fx) + at(i + 1, j) * fx;
    const b = at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx;
    return a * (1 - fz) + b * fz;
  };
}

export function createFishPopulation(
  scene: THREE.Scene,
  opts: { quality: Quality; sampleDepth: (x: number, z: number) => number },
): FishPopulation {
  const rnd = rng(0x2f6e2b1);
  const haloTex = haloTexture();
  const sampleDepth = makeDepthCache(opts.sampleDepth);
  const ctx: Ctx = {
    scene,
    sampleDepth,
    rnd,
    res: new Map(),
    schoolCenters: new Map(),
  };
  for (const sp of FISH_SPECIES) {
    const look = SPECIES_LOOK[sp.id];
    if (!look) continue;
    ctx.res.set(sp.id, buildSpeciesRes(sp, look, opts.quality, rnd, haloTex));
  }

  const recs: Rec[] = [];
  const fishArr: FishInstance[] = [];
  for (const sp of FISH_SPECIES) {
    const look = SPECIES_LOOK[sp.id];
    if (!look || !ctx.res.has(sp.id)) continue;
    for (let i = 0; i < look.count; i++) {
      const rec = spawnRec(ctx, sp);
      recs.push(rec);
      fishArr.push(rec.inst);
    }
  }

  function removeRec(rec: Rec) {
    scene.remove(rec.rig.group);
    rec.rig.bodyGeo.dispose();
    rec.rig.finGeo.dispose();
  }

  /** Verformung: Körper-Schlängeln und Flossen-Wedeln direkt an den Vertices. */
  function deform(rec: Rec, dt: number, burst: boolean): void {
    const look = rec.res.look;
    const freq = (burst ? 2.6 : 1.0) + (look.speed / 0.8) * 0.9;
    rec.wagPhase += TAU * freq * dt;
    const ph = rec.wagPhase;
    const amp = look.amp;
    const bend = (z: number): number => {
      const f = Math.pow(clamp(0.5 - z, 0, 1), 1.4);
      return amp * f * Math.sin(ph - WAVE_K * (0.5 - z));
    };

    const bp = rec.rig.body.geometry.attributes.position as THREE.BufferAttribute;
    const base = rec.rig.bodyBase;
    const n = bp.count;
    const rowB = ROW_BEND;
    for (let j = 0; j < rec.res.rows; j++) rowB[j] = bend(-0.5 + j / (rec.res.rows - 1));
    const rowIdx = rec.res.rowIdx;
    for (let i = 0; i < n; i++) bp.setX(i, base[i * 3] + rowB[rowIdx[i]]);
    bp.needsUpdate = true;

    const fp = rec.rig.finGeo.attributes.position as THREE.BufferAttribute;
    const fb = rec.rig.finBase;
    const fin = rec.res.fin;
    for (let i = 0; i < fp.count; i++) {
      const bx = fb[i * 3];
      const by = fb[i * 3 + 1];
      const bz = fb[i * 3 + 2];
      const w = fin.w[i];
      const k = fin.kind[i];
      if (k === 0) {
        // Schwanz: Schwingung wächst zur Spitze hin
        fp.setXYZ(i, bx + bend(bz) * (1 + 0.9 * w) + 0.012 * w * Math.sin(ph * 0.9 + 0.8), by, bz);
      } else if (k === 1) {
        fp.setXYZ(i, bx + bend(bz) * 0.8 + 0.01 * w * Math.sin(ph * 0.6 + bz * 5), by, bz);
      } else {
        const s = fin.side[i];
        const flut = 0.03 * w * Math.sin(ph * 0.7 + rec.seed + s * 0.5);
        fp.setXYZ(i, bx + bend(bz) * 0.35, by + flut, bz + flut * 0.4 * s);
      }
    }
    fp.needsUpdate = true;
  }

  function stepRec(rec: Rec, env: Env, lure: THREE.Vector3 | null, dt: number): boolean {
    const inst = rec.inst;
    const look = rec.res.look;
    const sp = inst.species;
    const p = inst.pos;
    const t = env.time;

    if (inst.state !== rec.prev) {
      rec.prev = inst.state;
      rec.stateT = 0;
      rec.burstT = 0;
    }
    rec.stateT += dt;
    rec.cool = Math.max(0, rec.cool - dt);

    // Anwesenheit folgt der Tageszeit weich
    const want = presenceFor(sp, env);
    rec.presence += (want - rec.presence) * Math.min(1, dt * 0.35);

    const tgt = rec.tgt;
    let speed = look.speed * (0.8 + 0.3 * ((rec.seed * 0.37) % 1));
    let steer = 1.2;
    let hover = false;

    switch (inst.state) {
      case 'swim': {
        rec.orbitA += rec.orbitW * dt;
        const nx = simplex2(t * 0.04 + rec.seed, rec.seed * 1.7);
        const nz = simplex2(t * 0.04 - rec.seed, rec.seed * 2.3 + 5);
        const R = rec.orbitR * (1 + 0.25 * nx);
        tgt.set(
          rec.home.x + Math.cos(rec.orbitA) * R + nz * 3,
          0,
          rec.home.y + Math.sin(rec.orbitA) * R + nx * 3,
        );
        if (ctxBad(tgt)) {
          rec.orbitW = -rec.orbitW;
          rec.orbitA += Math.PI;
          tgt.set(p.x * 0.5, 0, p.z * 0.5);
        }
        speed = look.speed * (0.75 + 0.35 * (0.5 + 0.5 * nx));
        steer = 0.9;
        if (lure && rec.presence > 0.3 && rec.cool <= 0) {
          const d = distXZ(p, lure);
          if (d < look.lureRadius * 3.5) {
            const pr = look.lureRate * dt * rec.presence * (1 - d / (look.lureRadius * 4));
            if (Math.random() < pr) inst.state = 'curious';
          }
        }
        break;
      }
      case 'curious': {
        if (!lure || rec.stateT > 24) {
          inst.state = 'swim';
          rec.cool = 4;
          break;
        }
        const d = distXZ(p, lure);
        const ang = rec.seed * 6 + t * 0.5;
        const rr = d > 2 ? 0.2 : 0.9 + 0.25 * Math.sin(t * 1.3 + rec.seed);
        tgt.set(lure.x + Math.cos(ang) * rr, 0, lure.z + Math.sin(ang) * rr);
        speed = d > 2 ? 1.8 : 0.35;
        steer = 2;
        hover = d <= 2;
        break;
      }
      case 'nibble': {
        if (!lure) {
          inst.state = 'swim';
          rec.cool = 3;
          break;
        }
        const ang = t * 14 + rec.seed;
        const rr = 0.12 + 0.04 * Math.sin(t * 25);
        tgt.set(lure.x + Math.cos(ang) * rr, 0, lure.z + Math.sin(ang) * rr);
        speed = 0.9;
        steer = 4;
        if (rec.stateT > 1.6) inst.state = 'fleeing';
        break;
      }
      case 'hooked': {
        const dx = p.x - (lure ? lure.x : 0);
        const dz = p.z - (lure ? lure.z : 0);
        const dl = Math.hypot(dx, dz) || 1;
        tgt.set((lure ? lure.x : 0) + (dx / dl) * 5.5, 0, (lure ? lure.z : 0) + (dz / dl) * 5.5);
        speed = 2.8;
        steer = 3;
        if (rec.stateT > 1.1) inst.state = 'fleeing';
        break;
      }
      case 'fleeing': {
        if (!lure) {
          if (rec.stateT > 1.5) {
            inst.state = 'swim';
            rec.cool = 6;
          }
          tgt.set(rec.home.x, 0, rec.home.y);
          speed = 0.7;
          break;
        }
        rec.fightCd -= dt;
        if (rec.fightCd <= 0) {
          rec.burstT = 0.8;
          rec.fightCd = 2.2 + Math.random() * 2.5;
        }
        const burst = rec.burstT > 0;
        rec.burstT -= dt;
        const dx = p.x - lure.x;
        const dz = p.z - lure.z;
        const d = Math.hypot(dx, dz) || 1;
        const base = Math.atan2(dz, dx);
        const ang = base + 0.7 * simplex2(t * 0.5 + rec.seed, 3);
        const rr = d > 6.5 ? 2.5 : 4.5;
        tgt.set(lure.x + Math.cos(ang) * rr, 0, lure.z + Math.sin(ang) * rr);
        speed = burst ? 2.6 : 0.6;
        steer = burst ? 3.5 : 1.5;
        break;
      }
      case 'caught': {
        rec.scaleK = Math.max(0, 1 - rec.stateT / 0.8);
        tgt.copy(p);
        speed = 0.15;
        steer = 1;
        if (rec.stateT > 0.8) {
          rec.dead = true;
          return false;
        }
        break;
      }
    }

    // Grenzen: nicht ans Ufer, nicht in flaches Wasser
    const lim = LAKE_RADIUS - 6;
    const tl = Math.hypot(tgt.x, tgt.z);
    if (tl > lim) {
      tgt.x *= lim / tl;
      tgt.z *= lim / tl;
    }
    const sdT = sampleDepth(tgt.x, tgt.z);
    if (sdT < 1.0 && inst.state !== 'caught') {
      tgt.x = (tgt.x + rec.home.x) * 0.5;
      tgt.z = (tgt.z + rec.home.y) * 0.5;
    }

    // Geschwindigkeit steuern
    const dxT = tgt.x - p.x;
    const dzT = tgt.z - p.z;
    const dT = Math.hypot(dxT, dzT);
    const want_v = dT > 0.05 ? speed : 0;
    const vdx = dT > 0 ? (dxT / dT) * want_v : 0;
    const vdz = dT > 0 ? (dzT / dT) * want_v : 0;
    const k = Math.min(1, dt * steer);
    rec.vel.x += (vdx - rec.vel.x) * k;
    rec.vel.z += (vdz - rec.vel.z) * k;

    // Tiefe: sanft um die Zieltiefe, nie über Wasser und nicht auf dem Grund
    const sdHere = sampleDepth(p.x, p.z);
    const floorY = -Math.max(0.3, Math.min(rec.depth, sdHere - 0.5));
    const wobble = 0.1 * simplex2(t * 0.09 + rec.seed, rec.seed * 0.7);
    let ty = clamp(-rec.depth + wobble, floorY, -0.3);
    if (hover) ty = clamp(-0.8 + wobble, floorY, -0.3);
    rec.vel.y += ((ty - p.y) * 0.8 - rec.vel.y) * Math.min(1, dt * 2);
    if (inst.state === 'caught') rec.vel.y = 0.05;

    p.addScaledVector(rec.vel, dt);
    if (p.y > -0.3) p.y = -0.3;

    // Ausrichtung und Schräglage
    const spd = Math.hypot(rec.vel.x, rec.vel.z);
    if (spd > 0.03) {
      const yawNew = Math.atan2(rec.vel.x, rec.vel.z);
      const turn = lerpAngleDelta(rec.yaw, yawNew);
      rec.yaw = lerpAngle(rec.yaw, yawNew, Math.min(1, dt * 3));
      const rollT = clamp(-(turn / Math.max(dt, 1e-3)) * 0.06, -0.35, 0.35);
      rec.roll += (rollT - rec.roll) * Math.min(1, dt * 4);
    }
    const pitchT = clamp(-Math.atan2(rec.vel.y, Math.max(spd, 0.05)), -0.4, 0.4);
    rec.pitch += (pitchT - rec.pitch) * Math.min(1, dt * 3);

    // Anwesenheit: Ausblenden über Skalierung
    const vis = rec.presence * rec.scaleK;
    rec.rig.group.visible = vis > 0.01;
    rec.rig.group.position.copy(p);
    rec.rig.group.rotation.set(rec.pitch, rec.yaw, rec.roll, 'YXZ');
    // Anwesenheit schrumpft die Figur nur noch leicht (0.55..1), damit schwache Schwärme im Dämmerlicht nicht verschwinden.
    // Beim Fang schrumpft sie über scaleK auf 0.
    const grow = 0.55 + 0.45 * clamp(rec.presence, 0, 1);
    rec.rig.group.scale.setScalar(Math.max(0.001, FISH_VIEW_SCALE * inst.length * grow * rec.scaleK));

    if (rec.rig.group.visible) deform(rec, dt, inst.state === 'hooked' || (inst.state === 'fleeing' && rec.burstT > 0));
    return true;
  }

  function ctxBad(v: THREE.Vector3): boolean {
    return sampleDepth(v.x, v.z) < 1.0 || Math.hypot(v.x, v.z) > LAKE_RADIUS - 6;
  }

  function lerpAngleDelta(a: number, b: number): number {
    let d = b - a;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    return d;
  }

  // Schwarm am Köder: liegt die Pose im Wasser, sammelt sich ein Schwarm einer anwesenden Art in der Nähe,
  // damit im Blickfeld Fische zu sehen sind (einmal je Wurf, neu bei weitem Versetzen).
  let gatherX = Number.NaN;
  let gatherZ = Number.NaN;
  // Dock-Schwarm: bleibt in Sichtweite des Stegs (ca. 6–20 m), auch wenn der Köder weit draußen liegt.
  // Der Köder-Schwarm wird dann aus einer anderen Art gewählt, damit beide sichtbar bleiben.
  let dockSid: string | null = null;
  function gatherSchool(lure: THREE.Vector3, env: Env, dock = false): void {
    const cands = recs.filter(
      (r) => r.res.look.schooling > 0.4 && r.inst.species.id !== 'moonfin' && presenceFor(r.inst.species, env) > 0.5,
    );
    let pool = cands.length > 0 ? cands : recs.filter((r) => r.res.look.schooling > 0.4 && r.inst.species.id !== 'moonfin');
    if (!dock && dockSid) {
      const other = pool.filter((r) => r.inst.species.id !== dockSid);
      if (other.length > 0) pool = other;
    }
    if (pool.length === 0) return;
    let sid: string;
    if (dock) {
      // Dock-Schwarm: die Art mit der höchsten Anwesenheit (Tag: Barsch/Rotauge/Koi, Dämmerung: Karpfen)
      let best = pool[0];
      let bestP = -1;
      for (const r of pool) {
        const pr = presenceFor(r.inst.species, env) + rnd() * 0.05;
        if (pr > bestP) {
          bestP = pr;
          best = r;
        }
      }
      sid = best.inst.species.id;
      dockSid = sid;
    } else {
      sid = pool[Math.floor(rnd() * pool.length)].inst.species.id;
    }
    for (const r of recs) {
      if (r.inst.species.id !== sid || r.dead || r.inst.state !== 'swim') continue;
      for (let tries = 0; tries < 16; tries++) {
        const a = rnd() * TAU;
        const rr = 0.8 + rnd() * 3.0;
        const x = lure.x + Math.cos(a) * rr;
        const z = lure.z + Math.sin(a) * rr;
        const sd = sampleDepth(x, z);
        if (sd > 1.8) {
          r.home.set(x, z);
          // Schwarm erscheint sofort am neuen Platz (Schwimmen wäre sonst zu langsam).
          // 1..1.8 m unter der Oberfläche, aber mind. 0.6 m über dem Grund; so bleibt der Schwarm durch das Wasser lesbar.
          r.depth = Math.min(1.0 + rnd() * 0.8, sd - 0.6);
          r.inst.pos.set(x, -r.depth, z);
          r.orbitR = 0.8 + rnd() * 1.2;
          break;
        }
      }
      r.presence = Math.max(r.presence, 0.6);
    }
  }

  return {
    update(env: Env, lure: THREE.Vector3 | null, dt0: number) {
      const dt = clamp(dt0, 0, 0.1);
      if (dt <= 0) return;
      if (lure) {
        if (Number.isNaN(gatherX) || Math.hypot(lure.x - gatherX, lure.z - gatherZ) > 4) {
          gatherSchool(lure, env);
          gatherX = lure.x;
          gatherZ = lure.z;
        }
      } else {
        gatherX = Number.NaN;
        gatherZ = Number.NaN;
      }
      for (const rec of recs) stepRec(rec, env, lure, dt);
      // Abstand untereinander (weiches Schieben)
      for (let i = 0; i < recs.length; i++) {
        const a = recs[i];
        if (!a.rig.group.visible || a.inst.state === 'caught') continue;
        for (let j = i + 1; j < recs.length; j++) {
          const b = recs[j];
          if (!b.rig.group.visible || b.inst.state === 'caught') continue;
          const dx = a.inst.pos.x - b.inst.pos.x;
          const dz = a.inst.pos.z - b.inst.pos.z;
          const d2 = dx * dx + dz * dz;
          const minD = 0.9 * (a.inst.length + b.inst.length);
          if (d2 < minD * minD && d2 > 1e-6) {
            const d = Math.sqrt(d2);
            const push = ((minD - d) / minD) * dt * 2.5;
            a.inst.pos.x += (dx / d) * push;
            a.inst.pos.z += (dz / d) * push;
            b.inst.pos.x -= (dx / d) * push;
            b.inst.pos.z -= (dz / d) * push;
          }
        }
      }
      // Gefangene und entkommene Fische ersetzen (gleiche Art, neuer Platz)
      for (let i = recs.length - 1; i >= 0; i--) {
        const rec = recs[i];
        if (!rec.dead) continue;
        removeRec(rec);
        recs.splice(i, 1);
        const idx = fishArr.indexOf(rec.inst);
        if (idx >= 0) fishArr.splice(idx, 1);
        const nr = spawnRec(ctx, rec.inst.species);
        nr.rig.group.visible = false;
        nr.presence = 0;
        recs.push(nr);
        fishArr.push(nr.inst);
      }
      // Animierte Muster (Mondflosser pulsiert, geteilt je Art)
      const glow = ctx.res.get('moonfin');
      if (glow) glow.bodyMat.emissiveIntensity = 1.35 + 0.2 * Math.sin(env.time * 1.3);
    },

    nearestTo(p: THREE.Vector3, maxDist: number): FishInstance | null {
      let best: FishInstance | null = null;
      let bd = maxDist;
      for (const f of fishArr) {
        if (f.state === 'caught' || !f.group.visible) continue;
        const d = f.pos.distanceTo(p);
        if (d < bd) {
          bd = d;
          best = f;
        }
      }
      return best;
    },

    gatherNear(p: THREE.Vector3, env: Env): void {
      // Dock-Schwarm etwas näher an den Steg legen (ca. 6–10 m vom Standpunkt), wo Tiefe > 2 m liegt.
      const dx = DOCK_POS.x - p.x;
      const dz = DOCK_POS.z - p.z;
      const dl = Math.hypot(dx, dz) || 1;
      for (const off of [4, 3, 2, 0]) {
        const x = p.x + (dx / dl) * off;
        const z = p.z + (dz / dl) * off;
        if (sampleDepth(x, z) > 2.2) {
          gatherSchool(new THREE.Vector3(x, 0, z), env, true);
          return;
        }
      }
      gatherSchool(p, env, true);
    },

    biteCandidate(lure: THREE.Vector3, maxDist: number): FishInstance | null {
      let best: FishInstance | null = null;
      let bestScore = Infinity;
      for (const rec of recs) {
        const f = rec.inst;
        if (f.state !== 'swim' && f.state !== 'curious') continue;
        if (rec.presence < 0.3 || !rec.rig.group.visible) continue;
        const d = distXZ(f.pos, lure);
        if (d > maxDist) continue;
        if (Math.random() > rec.res.look.biteWeight * (0.5 + 0.5 * rec.presence)) continue;
        const score = d * (0.6 + 0.8 * Math.random()) * (1 + f.species.rarity * 0.8);
        if (score < bestScore) {
          bestScore = score;
          best = f;
        }
      }
      return best;
    },

    get fish() {
      return fishArr;
    },

    dispose() {
      for (const rec of recs) removeRec(rec);
      recs.length = 0;
      fishArr.length = 0;
      for (const res of ctx.res.values()) {
        res.body.dispose();
        res.finGeo.dispose();
        res.eyeGeo.dispose();
        res.pupilGeo.dispose();
        res.bodyMat.dispose();
        res.finMat.dispose();
        res.eyeMat.dispose();
        res.pupilMat.dispose();
        res.haloMat?.dispose();
        for (const t of res.textures) t.dispose();
      }
      ctx.res.clear();
      haloTex?.dispose();
    },
  };
}
