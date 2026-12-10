// Vegetation: Kiefern, Birken, Büsche, Gras, Schilf, Seerosen, Felsen.
// Alles als InstancedMesh, in räumliche Chunks zerlegt (Frustum-Culling), mit Wind-Sway im Vertex-Shader.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DOCK_POS, NO_REFLECT_LAYER } from '../core/constants';
import type { Env, Quality } from '../core/types';
import { hash3, rng, simplex2, simplex3 } from '../core/noise';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { heightAt, sampleBathymetry, shoreRadius } from './terrain';

export interface Vegetation {
  update(env: Env): void;
  dispose(): void;
}

interface Wind {
  uTime: { value: number };
  uWind: { value: number };
  uWindDir: { value: THREE.Vector2 };
}

/** Eine Instanz: Position (Meter), Drehung um Y, Skalierung, optional Neigung und Farbton (sRGB-Hex). */
interface Inst {
  x: number;
  y: number;
  z: number;
  ry: number;
  sx: number;
  sy: number;
  sz: number;
  tx?: number;
  tz?: number;
  tint?: number;
}

const tmpColor = new THREE.Color();

/** Ambient Occlusion am Ufer: Pflanzen nahe der Wasserlinie (kleine Höhe) werden dunkler. */
function aoTint(h: number, span: number): number {
  const ao = 0.5 + 0.5 * sm(0.0, span, h);
  return new THREE.Color(ao * 0.97, ao, ao * 0.95).getHex();
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function sm(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

// ---------- Wind-Sway (Vertex-Shader, ersetzt project_vertex) ----------

function swayProjectChunk(amp: number, flexH: number): string {
  return `
#ifdef USE_INSTANCING
  vec3 swOrigin = instanceMatrix[3].xyz;
#else
  vec3 swOrigin = vec3(0.0);
#endif
float swPh = swOrigin.x * 0.37 + swOrigin.z * 0.53;
float swH = clamp(transformed.y / ${flexH.toFixed(4)}, 0.0, 1.0);
float swF = pow(swH, 1.6) * ${amp.toFixed(4)};
float swGust = 0.55 * sin(uTime * 0.9 + swPh) + 0.3 * sin(uTime * 1.9 + swPh * 1.7 + 1.3) + 0.45 * sin(uTime * 0.31 + swPh * 0.6);
float swFlut = sin(uTime * 4.7 + swPh * 3.1 + transformed.y * 3.0) * 0.12;
float swS = (swGust + swFlut) * (0.3 + 0.7 * uWind) * swF;
vec4 mvPosition = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
mvPosition.xyz += vec3(uWindDir.x, 0.0, uWindDir.y) * swS;
mvPosition.y -= abs(swS) * 0.1 * swH;
mvPosition = modelViewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;
`;
}

function swayMaterial(
  params: THREE.MeshStandardMaterialParameters,
  wind: Wind,
  amp: number,
  flexH: number,
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial(params);
  const doubleSided = params.side === THREE.DoubleSide;
  // Konstanten sind im Shader-Text: eigener Cache-Key je Kombination
  mat.customProgramCacheKey = () => `sway:${amp}:${flexH}:${doubleSided ? 2 : 1}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = wind.uTime;
    shader.uniforms.uWind = wind.uWind;
    shader.uniforms.uWindDir = wind.uWindDir;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uTime;\nuniform float uWind;\nuniform vec2 uWindDir;',
      )
      .replace('#include <project_vertex>', swayProjectChunk(amp, flexH));
    if (doubleSided) {
      // Blätter sind flach mit Normale nach oben: die Rückseite nicht umklappen, sonst wird sie schwarz
      const nfb = THREE.ShaderChunk.normal_fragment_begin.replace(
        'float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;',
        'float faceDirection = 1.0;',
      );
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', nfb);
    }
  };
  return mat;
}

// ---------- Geometrie-Helfer ----------

/** Auf nicht-indexiert, Attribute position/normal/uv/color vereinheitlichen (Voraussetzung für Merge). */
function prepGeo(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src;
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  }
  const n = g.attributes.position.count;
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(n * 2).fill(0), 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(n * 3).fill(1), 3));
  return g;
}

/** Vertex-Farben über eine Funktion setzen (Werte linear über THREE.Color). */
function paint(g: THREE.BufferGeometry, fn: (x: number, y: number, z: number, c: THREE.Color) => void): void {
  const p = g.attributes.position as THREE.BufferAttribute;
  const col = g.attributes.color as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    fn(p.getX(i), p.getY(i), p.getZ(i), tmpColor);
    col.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);
  }
  col.needsUpdate = true;
}

/** Verformt Scheitel radial mit Rauschen (gleiche Position = gleiche Verschiebung, keine Risse). */
function lump(g: THREE.BufferGeometry, amp: number, seed: number): void {
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const l = v.length() || 1;
    const n = simplex3((v.x / l) * 2.2 + seed, (v.y / l) * 2.2, (v.z / l) * 2.2 - seed);
    const k = 1 + amp * n;
    p.setXYZ(i, v.x * k, v.y * k, v.z * k);
  }
  p.needsUpdate = true;
  g.computeVertexNormals();
}

/** Fels-Instanzen: gedämpftes Grau-Braun, leichte Schwankung. */
function ROCK_TINT(R: () => number): number {
  const v = 0.66 + 0.2 * R();
  return (Math.round(v * 255) << 16) | (Math.round(v * 0.97 * 255) << 8) | Math.round(v * 0.92 * 255);
}

/** Instanz-Farbton: leichte Abweichung von Grün (sRGB-Multiplikator nahe 1), damit kein Klon-Eindruck entsteht. */
function jitterTint(R: () => number): number {
  const r = 0.84 + 0.14 * R();
  const g = 0.9 + 0.1 * R();
  const b = 0.8 + 0.16 * R();
  return (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);
}

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const m = mergeGeometries(list, false);
  if (!m) throw new Error('mergeGeometries fehlgeschlagen');
  for (const g of list) g.dispose();
  return m;
}

/** Dreiecksstreifen aus Zeilen (x, y, halbe Breite w), in der XY-Ebene. */
function strip(rows: { x: number; y: number; w: number }[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const push = (x: number, y: number, z: number) => {
    pos.push(x, y, z);
    nrm.push(0, 1, 0);
    uv.push(0, 0);
    col.push(1, 1, 1);
  };
  for (let k = 0; k < rows.length - 1; k++) {
    const a = rows[k];
    const b = rows[k + 1];
    push(a.x - a.w, a.y, 0);
    push(a.x + a.w, a.y, 0);
    push(b.x - b.w, b.y, 0);
    push(a.x + a.w, a.y, 0);
    push(b.x + b.w, b.y, 0);
    push(b.x - b.w, b.y, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

// ---------- Modelle ----------

const _up = new THREE.Vector3(0, 1, 0);

/** Matrix: Ursprung `base`, Achse (+Y) entlang `dir` (normiert). */
function frameAlong(base: THREE.Vector3, dir: THREE.Vector3): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromUnitVectors(_up, dir);
  return new THREE.Matrix4().compose(base, q, new THREE.Vector3(1, 1, 1));
}

function buildPine(seed: number, tiers: number, H: number, widthK: number, lod = false): { trunk: THREE.BufferGeometry; crown: THREE.BufferGeometry } {
  const R = rng(seed);
  const trunk = prepGeo(new THREE.CylinderGeometry(0.14, 0.26, H * 0.55, lod ? 4 : 7, lod ? 1 : 4, false));
  trunk.translate(0, H * 0.275, 0);
  paint(trunk, (_x, y, _z, c) => {
    c.set(0xd2c6b2).multiplyScalar(0.8 + 0.2 * clamp01(1 - y / H));
  });

  // Krone: gestaffelte, unregelmäßige Kegelröcke (breite Silhouette statt Stängel-Äste).
  // Jeder Rock hängt an den Rändern nach unten aus, obere Röcke sind kleiner.
  const parts: THREE.BufferGeometry[] = [];
  const segs = lod ? 6 : 9;
  for (let i = 0; i < tiers; i++) {
    const t = i / Math.max(1, tiers - 1);
    const yb = H * (0.14 + 0.62 * t) + (R() - 0.5) * H * 0.025;
    const hgt = H * (0.42 - 0.2 * t) * (0.92 + 0.16 * R());
    const rad = H * 0.27 * widthK * (1 - 0.7 * t) * (0.88 + 0.24 * R());
    const g = prepGeo(new THREE.ConeGeometry(rad, hgt, segs, 1, false));
    const p = g.attributes.position as THREE.BufferAttribute;
    const ry = R() * Math.PI * 2;
    const cs = Math.cos(ry);
    const sn = Math.sin(ry);
    for (let v = 0; v < p.count; v++) {
      const x0 = p.getX(v);
      const z0 = p.getZ(v);
      const y0 = p.getY(v);
      // Kegel ist um 0 zentriert: Basis bei -hgt/2, Spitze bei +hgt/2
      const rim = y0 < -hgt * 0.45 ? 1 : 0;
      const rj = 1 + rim * (0.12 + 0.2 * R()) + (1 - rim) * 0.04 * (R() - 0.5);
      const x = x0 * rj;
      const z = z0 * rj;
      const y = y0 - rim * hgt * (0.06 + 0.12 * R());
      p.setXYZ(v, x * cs - z * sn, y, x * sn + z * cs);
    }
    p.needsUpdate = true;
    g.translate(0, yb + hgt / 2, 0);
    g.computeVertexNormals();
    const shade = 0.92 + 0.16 * R();
    paint(g, (_x, y, _z, c) => {
      // unten am Rock heller (Licht von oben trifft die Kante), oben dunkler und dichter
      const rel = clamp01((y - yb) / Math.max(hgt, 0.01));
      c.set(0x1c3a23).lerp(new THREE.Color(0x4f7d3e), 0.25 + 0.55 * (1 - rel)).multiplyScalar(shade);
    });
    parts.push(g);
  }
  const crown = merge(parts);
  return { trunk, crown };
}

/** Birke: Stamm mit Ästen, Laubkrone aus mehreren Blattclustern an diesen Ästen (kein Lollipop). */
function buildBirch(seed: number, H: number, lod = false): { trunk: THREE.BufferGeometry; crown: THREE.BufferGeometry } {
  const R = rng(seed);
  const stemParts: THREE.BufferGeometry[] = [];
  const stem = prepGeo(new THREE.CylinderGeometry(0.075, 0.12, H * 0.82, lod ? 5 : 7, lod ? 1 : 6, false));
  stem.translate(0, H * 0.41, 0);
  stemParts.push(stem);

  const parts: THREE.BufferGeometry[] = [];
  const clusters = lod ? 4 : 5 + Math.floor(R() * 2);
  for (let i = 0; i < clusters; i++) {
    const a = (i / clusters) * Math.PI * 2 + R() * 0.9;
    const dist = 0.9 + R() * 1.1;
    const rad = 0.75 + R() * 0.45;
    const yc = H * (0.6 + 0.2 * R());
    const center = new THREE.Vector3(Math.cos(a) * dist, yc, Math.sin(a) * dist);
    // Ast vom Stamm zur Krone (dünn, nach außen verjüngt)
    const base = new THREE.Vector3(0, H * (0.48 + 0.12 * R()), 0);
    const toC = center.clone().sub(base);
    const len = toC.length();
    const br = prepGeo(new THREE.CylinderGeometry(0.02, 0.05, len, lod ? 4 : 5, 1, false));
    br.translate(0, len / 2, 0);
    br.applyMatrix4(frameAlong(base, toC.normalize()));
    stemParts.push(br);

    const g = prepGeo(new THREE.IcosahedronGeometry(rad, lod ? 0 : 2));
    if (!lod) lump(g, 0.24, 1000 + i * 3.7);
    g.scale(1, 0.72 + R() * 0.3, 1);
    g.translate(center.x, center.y, center.z);
    const leafy = 0.88 + 0.24 * R();
    const hue = R();
    paint(g, (x, y, z, c) => {
      const n = hash3(x * 0.6, y * 0.6, z * 0.6);
      c.set(0x3f6a2c).lerp(new THREE.Color(0x7d9c3c), clamp01(n * 0.6 + hue * 0.3)).lerp(new THREE.Color(0xc2b24a), n > 0.9 ? 0.5 : 0);
      c.multiplyScalar(leafy);
    });
    parts.push(g);

    // Kleine Nebenkrone am Ast-Ende: bricht die Silhouette auf
    if (!lod) {
      const sub = prepGeo(new THREE.IcosahedronGeometry(rad * 0.6, 1));
      lump(sub, 0.25, 2000 + i * 5.1);
      sub.translate(center.x + Math.cos(a + 0.8) * 0.9, center.y + 0.5 + R() * 0.6, center.z + Math.sin(a + 0.8) * 0.9);
      paint(sub, (x, y, z, c) => {
        const n = hash3(x * 0.6, y * 0.6, z * 0.6);
        c.set(0x47742f).lerp(new THREE.Color(0x8aa642), n * 0.5).multiplyScalar(leafy * 0.97);
      });
      parts.push(sub);
    }
  }

  const trunk = merge(stemParts);
  paint(trunk, (x, y, z, c) => {
    const n = simplex3(x * 2.4, y * 3.2, z * 2.4);
    c.set(0xe8e5da).lerp(new THREE.Color(0x2f2e28), sm(0.25, 0.6, n) * 0.85);
  });
  const crown = merge(parts);
  return { trunk, crown };
}

// ---------- Blattkarten (alpha-getestete Quads mit Foto-Textur) ----------

const _cq = new THREE.Quaternion();
const _cq2 = new THREE.Quaternion();
const _cz = new THREE.Vector3(0, 0, 1);
const _cv = new THREE.Vector3();
const _cn = new THREE.Vector3();

/**
 * Sammelt Karten-Quads. Normalen zeigen von `shadeCenter` nach außen (mit Anteil nach oben):
 * die Krone schattiert dadurch als weiches Volumen statt als einzelne flache Ebenen.
 */
class CardBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  uv: number[] = [];
  col: number[] = [];

  /**
   * Quad: lokale Ecken (x in [x0,x1], y in [y0,y1]) in der XY-Ebene, dann per Quaternion gedreht und verschoben.
   * uv-Rechteck [u0,u1]x[v0,v1].
   */
  quad(
    x0: number, x1: number, y0: number, y1: number,
    q: THREE.Quaternion, at: THREE.Vector3,
    shadeCenter: THREE.Vector3, shadeR: number, upK: number,
    tint: THREE.Color, u0 = 0, u1 = 1, v0 = 0, v1 = 1,
  ): void {
    const corners: [number, number, number, number][] = [
      [x0, y0, u0, v0], [x1, y0, u1, v0], [x1, y1, u1, v1],
      [x0, y0, u0, v0], [x1, y1, u1, v1], [x0, y1, u0, v1],
    ];
    for (const [x, y, u, v] of corners) {
      _cv.set(x, y, 0).applyQuaternion(q).add(at);
      this.pos.push(_cv.x, _cv.y, _cv.z);
      _cn.copy(_cv).sub(shadeCenter);
      const d = _cn.length() / Math.max(shadeR, 0.001);
      _cn.normalize().multiplyScalar(1 - upK);
      _cn.y += upK;
      _cn.normalize();
      this.nrm.push(_cn.x, _cn.y, _cn.z);
      this.uv.push(u, v);
      // Innen dunkler (Selbstverschattung der Krone), außen voll
      const ao = 0.42 + 0.58 * sm(0.15, 1.0, d);
      this.col.push(tint.r * ao, tint.g * ao, tint.b * ao);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

/**
 * Birkenrinde als Canvas-Textur: weißgrau mit dunklen, waagerechten Lentizellen und Flecken.
 * u läuft um den Stamm, v entlang der Höhe.
 */
function makeBirchBark(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const W = 128;
  const H = 512;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d');
  if (!g) return null;
  const R = rng(777);
  g.fillStyle = '#e6e3da';
  g.fillRect(0, 0, W, H);
  // Leichte senkrechte Schattierung und Patina
  for (let i = 0; i < 260; i++) {
    const x = R() * W;
    const y = R() * H;
    g.fillStyle = `rgba(${150 + R() * 40},${145 + R() * 40},${130 + R() * 30},${0.08 + R() * 0.12})`;
    g.fillRect(x, y, 2 + R() * 10, 1 + R() * 6);
  }
  // Lentizellen: kurze, dunkle Querstriche
  for (let i = 0; i < 170; i++) {
    const x = R() * W;
    const y = R() * H;
    const w = 4 + R() * 26;
    const h = 1 + R() * 2.2;
    g.fillStyle = `rgba(30,28,24,${0.55 + R() * 0.4})`;
    g.fillRect(x, y, w, h);
    if (x + w > W) g.fillRect(x - W, y, w, h);
  }
  // Größere schwarze Rindenflecken (wie an Astansätzen)
  for (let i = 0; i < 14; i++) {
    const x = R() * W;
    const y = R() * H;
    const rx = 6 + R() * 16;
    const ry = 3 + R() * 9;
    g.fillStyle = `rgba(25,23,20,${0.6 + R() * 0.35})`;
    g.beginPath();
    g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 3);
  tex.anisotropy = 4;
  return tex;
}

/** Zufällige Einheitsrichtung. */
function randDir(R: () => number, out: THREE.Vector3): THREE.Vector3 {
  const z = R() * 2 - 1;
  const a = R() * Math.PI * 2;
  const s = Math.sqrt(1 - z * z);
  return out.set(Math.cos(a) * s, z, Math.sin(a) * s);
}

/** Birke mit Blattkarten-Krone: Stamm und Äste wie gehabt, Laub als gekreuzte Foto-Karten je Cluster. */
function buildBirchCards(seed: number, H: number, lod = false): { trunk: THREE.BufferGeometry; crown: THREE.BufferGeometry } {
  const R = rng(seed);
  const stemParts: THREE.BufferGeometry[] = [];
  const stem = prepGeo(new THREE.CylinderGeometry(0.07, 0.13, H * 0.86, lod ? 5 : 8, lod ? 1 : 6, false));
  stem.translate(0, H * 0.43, 0);
  stemParts.push(stem);

  const cb = new CardBuilder();
  const crownC = new THREE.Vector3(0, H * 0.7, 0);
  const crownR = 2.4;
  const clusters = lod ? 5 : 7 + Math.floor(R() * 2);
  const perCluster = lod ? 5 : 14;
  const n = new THREE.Vector3();
  const at = new THREE.Vector3();
  const tint = new THREE.Color();
  for (let i = 0; i < clusters; i++) {
    const a = (i / clusters) * Math.PI * 2 + R() * 0.8;
    // Obere Cluster näher am Stamm, untere weiter außen: lockere, nach oben spitze Birkenkrone
    const yc = H * (0.5 + 0.38 * (i / clusters) + 0.06 * R());
    const rel = (yc - H * 0.5) / (H * 0.45);
    const dist = (1.5 - 0.9 * rel) * (0.75 + 0.5 * R());
    const rad = (1.15 - 0.35 * rel) * (0.85 + 0.3 * R());
    const center = new THREE.Vector3(Math.cos(a) * dist, yc, Math.sin(a) * dist);
    // Ast vom Stamm zum Cluster
    const base = new THREE.Vector3(0, yc - 0.9 - 0.6 * R(), 0);
    const toC = center.clone().sub(base);
    const len = toC.length();
    const br = prepGeo(new THREE.CylinderGeometry(0.018, 0.045, len, lod ? 3 : 5, 1, false));
    br.translate(0, len / 2, 0);
    br.applyMatrix4(frameAlong(base, toC.normalize()));
    stemParts.push(br);

    for (let c = 0; c < perCluster; c++) {
      randDir(R, n);
      // Karten eher aufrecht und nach außen gedreht, nicht flach von oben
      n.y *= 0.6;
      n.normalize();
      _cq.setFromUnitVectors(_cz, n);
      _cq2.setFromAxisAngle(n, R() * Math.PI * 2);
      _cq.premultiply(_cq2);
      randDir(R, at).multiplyScalar(rad * 0.55 * Math.cbrt(R()));
      at.y *= 0.75;
      at.add(center);
      const s = rad * (1.15 + 0.45 * R()) * (lod ? 1.5 : 1);
      // Foto-Laub ist sehr hell: gedämpft und je Karte leicht variiert (oliv bis blaugrün)
      const hv = R();
      const lv = 0.78 + 0.22 * R();
      tint.setRGB(lv * (0.9 + 0.1 * hv), lv, lv * (0.85 + 0.15 * (1 - hv)));
      cb.quad(-s / 2, s / 2, -s / 2, s / 2, _cq, at, crownC, crownR + 1, 0.35, tint);
    }
  }
  // Spitze: ein paar kleinere Karten oben, damit die Krone nicht flach endet
  for (let c = 0; c < (lod ? 2 : 5); c++) {
    randDir(R, n);
    n.y *= 0.5;
    n.normalize();
    _cq.setFromUnitVectors(_cz, n);
    at.set((R() - 0.5) * 0.8, H * (0.9 + 0.08 * R()), (R() - 0.5) * 0.8);
    const s = 1.2 + 0.5 * R();
    tint.setRGB(0.92, 0.98, 0.86);
    cb.quad(-s / 2, s / 2, -s / 2, s / 2, _cq, at, crownC, crownR + 1, 0.35, tint);
  }

  const trunk = merge(stemParts);
  paint(trunk, (x, y, z, c) => {
    // Grundton hell; Muster kommt aus der Rinden-Textur. Stammfuß dunkel und rissig.
    const patch = simplex3(x * 3.0, y * 1.3, z * 3.0);
    c.set(0xf2f0ea).lerp(new THREE.Color(0x4a443a), sm(0.3, 0.8, patch) * 0.2 + (1 - sm(0.0, 1.4, y)) * 0.75);
  });
  return { trunk, crown: cb.build() };
}

/** Fichte aus Zweigkarten: Quirle radialer, hängender Äste um einen dunklen Kern. */
function buildPineCards(seed: number, H: number, widthK: number, lod = false): { trunk: THREE.BufferGeometry; crown: THREE.BufferGeometry } {
  const R = rng(seed);
  const trunk = prepGeo(new THREE.CylinderGeometry(0.06, 0.24, H * 0.98, lod ? 4 : 6, 1, false));
  trunk.translate(0, H * 0.49, 0);
  paint(trunk, (_x, y, _z, c) => {
    c.set(0x6b5a48).multiplyScalar(0.7 + 0.3 * clamp01(1 - y / H));
  });

  const cb = new CardBuilder();
  const tint = new THREE.Color();
  const at = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const shadeC = new THREE.Vector3(0, H * 0.5, 0);
  const whorls = lod ? 7 : 13;
  const baseY = H * 0.16;
  for (let w = 0; w < whorls; w++) {
    const t = w / (whorls - 1);
    const y = baseY + (H * 0.97 - baseY) * t + (R() - 0.5) * 0.15;
    const len = (H * 0.3 * widthK) * Math.pow(1 - t, 0.9) * (0.85 + 0.3 * R()) + 0.35;
    const k = lod ? 5 : 6 + Math.floor(R() * 3);
    const off = R() * Math.PI * 2;
    for (let b = 0; b < k; b++) {
      const a = off + (b / k) * Math.PI * 2 + (R() - 0.5) * 0.5;
      // Ast zeigt nach außen und hängt (oben flacher, unten stärker)
      const droop = 0.25 + 0.35 * (1 - t) + 0.15 * R();
      dir.set(Math.cos(a), -droop, Math.sin(a)).normalize();
      side.set(Math.sin(a), 0, -Math.cos(a));
      // Rechtshändige Basis: Kartennormale (dir x side) zeigt nach oben
      up.crossVectors(dir, side).normalize();
      side.crossVectors(up, dir).normalize();
      const roll = (R() - 0.5) * 0.7;
      side.applyAxisAngle(dir, roll);
      up.applyAxisAngle(dir, roll);
      m.makeBasis(dir, side, up);
      _cq.setFromRotationMatrix(m);
      at.set(Math.cos(a) * 0.05, y, Math.sin(a) * 0.05);
      const wdt = len * 0.62;
      const shade = 1.05 + 0.3 * t + 0.15 * R();
      tint.setRGB(shade * 0.95, shade, shade * 0.92);
      // Textur: Zweigansatz links, Achse bei v ~ 0.66
      cb.quad(0, len, -wdt * 0.72, wdt * 0.28, _cq, at, shadeC, H * 0.35, 0.3, tint, 0.0, 1.0, 0.04, 0.96);
    }
  }
  // Wipfel: zwei gekreuzte senkrechte Karten
  for (let c = 0; c < 2; c++) {
    const a = c * Math.PI * 0.5 + R();
    m.makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(Math.cos(a), 0, Math.sin(a)), new THREE.Vector3(Math.sin(a), 0, -Math.cos(a)));
    _cq.setFromRotationMatrix(m);
    at.set(0, H * 0.84, 0);
    tint.setRGB(1, 1, 0.95);
    cb.quad(0, H * 0.2, -0.5, 0.2, _cq, at, shadeC, H * 0.35, 0.3, tint, 0, 1, 0.04, 0.96);
  }
  const crown = cb.build();

  // Dunkler Kern (schmaler Kegel): schließt die Lücken zwischen den Quirlen
  const core = prepGeo(new THREE.ConeGeometry(H * 0.13 * widthK, H * 0.8, lod ? 5 : 7, 1, true));
  core.translate(0, H * 0.18 + H * 0.4, 0);
  paint(core, (_x, y, _z, c) => {
    c.set(0x2a4122).multiplyScalar(0.65 + 0.4 * clamp01((y - H * 0.18) / H));
  });
  return { trunk: merge([trunk, core]), crown };
}

/** Busch aus Blattkarten (gleiche Laub-Textur, dunkler): halbkugelige Wuchsform am Boden. */
function buildBushCards(seed: number): THREE.BufferGeometry {
  const R = rng(seed);
  const cb = new CardBuilder();
  const n = new THREE.Vector3();
  const at = new THREE.Vector3();
  const tint = new THREE.Color();
  const center = new THREE.Vector3(0, 0.35, 0);
  for (let c = 0; c < 16; c++) {
    randDir(R, n);
    n.y = Math.abs(n.y) * 0.7;
    n.normalize();
    _cq.setFromUnitVectors(_cz, n);
    _cq2.setFromAxisAngle(n, R() * Math.PI * 2);
    _cq.premultiply(_cq2);
    randDir(R, at).multiplyScalar(0.45 * Math.cbrt(R()));
    at.y = Math.abs(at.y) * 0.6 + 0.35;
    const sz = 0.75 + 0.35 * R();
    const lv = 0.55 + 0.2 * R();
    tint.setRGB(lv * 0.9, lv, lv * 0.82);
    cb.quad(-sz / 2, sz / 2, -sz / 2, sz / 2, _cq, at, center, 0.8, 0.45, tint);
  }
  return cb.build();
}

function buildBush(seed: number): THREE.BufferGeometry {
  const R = rng(seed);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + R();
    const g = prepGeo(new THREE.IcosahedronGeometry(0.46 + R() * 0.16, 1));
    g.scale(1, 0.75, 1);
    g.translate(Math.cos(a) * 0.3, 0.3, Math.sin(a) * 0.3);
    parts.push(g);
  }
  const g = merge(parts);
  paint(g, (x, y, z, c) => {
    const n = hash3(x * 1.7, y * 1.7, z * 1.7);
    c.set(0x2a4220).lerp(new THREE.Color(0x688a35), sm(0.0, 0.7, y) * 0.8).multiplyScalar(0.9 + 0.2 * n);
  });
  return g;
}

function buildGrassTuft(seed: number): THREE.BufferGeometry {
  const R = rng(seed);
  const blades: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const h = 0.42 + R() * 0.42;
    const bend = (R() - 0.5) * 0.28;
    const w = 0.03 + R() * 0.015;
    const g = strip([
      { x: 0, y: 0, w },
      { x: bend * 0.3, y: h * 0.5, w: w * 0.7 },
      { x: bend, y: h, w: 0 },
    ]);
    g.rotateY((i / 3) * Math.PI * 2 + R() * 0.8);
    blades.push(g);
  }
  const g = merge(blades);
  paint(g, (_x, y, _z, c) => {
    c.set(0x2e4c1c).lerp(new THREE.Color(0xa6b65a), clamp01(y / 0.8));
  });
  return g;
}

function buildReed(): { blade: THREE.BufferGeometry; head: THREE.BufferGeometry } {
  const rows: { x: number; y: number; w: number }[] = [];
  for (let k = 0; k <= 6; k++) {
    const t = k / 6;
    rows.push({ x: 0.12 * t * t, y: t, w: 0.022 * (1 - t) * (1 - t * 0.3) + 0.0025 });
  }
  const blade = strip(rows);
  paint(blade, (_x, y, _z, c) => {
    c.set(0x3f4f20).lerp(new THREE.Color(0xb3ad5c), clamp01(y) ** 1.4);
  });
  // Rohrkolben: länglicher Kolben (ca. 14 cm, 4.2 cm dick), am oberen Ende leicht zugespitzt
  const headBase = prepGeo(new THREE.SphereGeometry(0.021, 8, 6));
  headBase.scale(1, 3.3, 1);
  const headP = headBase.attributes.position as THREE.BufferAttribute;
  for (let v = 0; v < headP.count; v++) {
    const yy = headP.getY(v);
    headP.setX(v, headP.getX(v) * (1 - 0.25 * Math.max(0, yy) / 0.07));
    headP.setZ(v, headP.getZ(v) * (1 - 0.25 * Math.max(0, yy) / 0.07));
  }
  headP.needsUpdate = true;
  const head = headBase;
  head.translate(0.077, 0.86, 0);
  paint(head, (_x, _y, _z, c) => {
    c.set(0xa27445);
  });
  return { blade, head };
}

function buildRock(seed: number, detail: number): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const n = 0.2 * simplex3(v.x * 1.3 + seed, v.y * 1.3, v.z * 1.3) + 0.07 * simplex3(v.x * 3.4, v.y * 3.4 + seed, v.z * 3.4);
    const rr = 1 + n;
    let y = v.y * rr * (0.8 + 0.2 * simplex3(v.x * 0.7, seed, v.z * 0.7));
    if (y < -0.3) y = -0.3 + (y + 0.3) * 0.2; // unten flach, sitzt im Boden
    p.setXYZ(i, v.x * rr, y, v.z * rr);
  }
  p.needsUpdate = true;
  g.computeVertexNormals();
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(p.count * 2).fill(0), 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(p.count * 3).fill(1), 3));
  paint(g, (x, y, z, c) => {
    c.set(0x6d6a63).lerp(new THREE.Color(0x9a9689), (simplex3(x * 1.1, y * 1.1, z * 1.1) * 0.5 + 0.5) * 0.6);
    c.lerp(new THREE.Color(0x4f6236), sm(0.25, 0.7, y) * 0.6);
  });
  return g;
}

function buildLily(): THREE.BufferGeometry {
  // Einheitsradius, Ausschnitt (Kerbe) bei +X
  const gap = 0.5;
  const a1 = gap / 2;
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(Math.cos(a1), Math.sin(a1));
  shape.absarc(0, 0, 1, a1, a1 + Math.PI * 2 - gap, false);
  shape.lineTo(0, 0);
  const g = prepGeo(new THREE.ShapeGeometry(shape, 28));
  g.rotateX(-Math.PI / 2);
  return g;
}

function buildFlower(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const g = prepGeo(new THREE.SphereGeometry(0.075, 6, 4));
    g.scale(1, 0.22, 1.7);
    g.rotateY(-a);
    g.translate(Math.cos(a) * 0.06, 0.02, Math.sin(a) * 0.06);
    parts.push(g);
  }
  const center = prepGeo(new THREE.SphereGeometry(0.03, 6, 4));
  center.translate(0, 0.035, 0);
  parts.push(center);
  const g = merge(parts);
  paint(g, (x, y, z, c) => {
    const r = Math.hypot(x, z);
    if (y > 0.03 && r < 0.03) c.set(0xf2c94c);
    else c.set(0xf6e9f0).lerp(new THREE.Color(0xe59ab0), sm(0.02, 0.07, r) * 0.7);
  });
  return g;
}

// ---------- Chunking & Instancing ----------

interface Emitter {
  emit(items: Inst[], geo: THREE.BufferGeometry, mat: THREE.Material, cell: number, castShadow: boolean, noReflect?: boolean): void;
  geos: Set<THREE.BufferGeometry>;
  mats: Set<THREE.Material>;
  meshes: THREE.InstancedMesh[];
}

function makeEmitter(root: THREE.Group): Emitter {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  const meshes: THREE.InstancedMesh[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const e = new THREE.Euler();
  return {
    geos,
    mats,
    meshes,
    emit(items, geo, mat, cell, castShadow, noReflect = false) {
      if (items.length === 0) return;
      geos.add(geo);
      mats.add(mat);
      const buckets = new Map<string, Inst[]>();
      for (const it of items) {
        const key = `${Math.floor(it.x / cell)}:${Math.floor(it.z / cell)}`;
        const list = buckets.get(key);
        if (list) list.push(it);
        else buckets.set(key, [it]);
      }
      for (const list of buckets.values()) {
        const im = new THREE.InstancedMesh(geo, mat, list.length);
        const hasTint = list.some((it) => it.tint !== undefined);
        for (let i = 0; i < list.length; i++) {
          const it = list[i];
          e.set(it.tx ?? 0, it.ry, it.tz ?? 0, 'YXZ');
          q.setFromEuler(e);
          // Pro Instanz ±20 % Skalierung (xz und y getrennt, deterministisch aus der Position)
          const jxz = 0.8 + 0.4 * hash3(it.x * 0.91, it.z * 1.13, it.ry * 3.7);
          const jy = 0.8 + 0.4 * hash3(it.z * 0.77, it.x * 0.41, it.ry * 1.9 + 11.0);
          m.compose(p.set(it.x, it.y, it.z), q, s.set(it.sx * jxz, it.sy * jy, it.sz * jxz));
          im.setMatrixAt(i, m);
          if (hasTint) im.setColorAt(i, tmpColor.set(it.tint ?? 0xffffff));
        }
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        im.computeBoundingSphere();
        if (im.boundingSphere) im.boundingSphere.radius += 3;
        im.castShadow = castShadow;
        im.receiveShadow = castShadow;
        if (noReflect) im.layers.set(NO_REFLECT_LAYER);
        root.add(im);
        meshes.push(im);
      }
    },
  };
}

// ---------- Platzierung ----------

function slopeAt(x: number, z: number): number {
  const h = heightAt(x, z);
  const dx = Math.abs(heightAt(x + 1.5, z) - h);
  const dz = Math.abs(heightAt(x, z + 1.5) - h);
  return Math.max(dx, dz) / 1.5;
}

function gauss(R: () => number): number {
  const u = Math.max(1e-6, R());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(Math.PI * 2 * R());
}

// ---------- GLB-Modelle (Poly Haven, CC0): laden, je Material zusammenführen, Fuß auf y = 0 ----------

const MODEL_FILES = {
  shrub02: 'assets/models/shrub_02.glb',
  shrub04: 'assets/models/shrub_04.glb',
  grass: 'assets/models/grass_medium_01.glb',
  nettle: 'assets/models/nettle_plant.glb',
  log: 'assets/models/dead_tree_trunk_02.glb',
} as const;

type ModelKey = keyof typeof MODEL_FILES;

/** Basis-Skalierung: die Poly-Haven-Gräser sind nur ca. 13 cm hoch, Sträucher ca. 1.7 m. */
const KIT_SCALE: Record<ModelKey, number> = { shrub02: 0.75, shrub04: 2.6, grass: 3.2, nettle: 3.4, log: 1 };
/** Nahbereich am Steg (Meter): dort stehen GLB-Instanzen, weiter draußen die prozeduralen LOD-Modelle. */
const NEAR_R = 45;
const SHRUB_NEAR_R = 60;
// ?kitwait=ms verlängert das Warten (Headless-Messungen mit langsamem Software-Renderer)
const LOAD_TIMEOUT_MS = Number(new URLSearchParams(location.search).get('kitwait')) || 12000;
/** Kiefern (Kegel) nur im Hintergrund-Ring ab diesem Abstand zum Ursprung (Meter). */
const RING_R = 150;
/** Fichten näher als dieser Abstand zum Steg (Meter) bekommen die volle Zweigkarten-Variante. */
const PINE_NEAR_D = 110;
const PINE_SPECS: [number, number, number, number][] = [
  [101, 6, 12, 1.0],
  [202, 5, 10.5, 0.8],
  [303, 7, 13, 1.1],
  [606, 4, 11.5, 0.92],
  [707, 8, 14.5, 0.72],
];

/** Ein Material-Teil eines Modells: Geometrie in Modellkoordinaten (Fuß bei y = 0, Mitte bei x = z = 0). */
interface KitPart {
  geo: THREE.BufferGeometry;
  src: THREE.MeshStandardMaterial;
}

interface Kit {
  parts: KitPart[];
  /** Höhe in Modellkoordinaten (vor Instanz-Skalierung). */
  height: number;
}

type Kits = Partial<Record<ModelKey, Kit>>;

/** Modell-Szene in ein Kit wandeln: Teile mit gleichem Material werden zu einer Geometrie zusammengeführt. */
function bakeKit(root: THREE.Object3D): Kit | null {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const meshes: { geo: THREE.BufferGeometry; src: THREE.MeshStandardMaterial }[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!(mat instanceof THREE.MeshStandardMaterial)) return;
    const g = o.geometry.clone();
    g.applyMatrix4(o.matrixWorld.clone().premultiply(inv));
    meshes.push({ geo: g, src: mat });
  });
  if (meshes.length === 0) return null;
  const box = new THREE.Box3();
  for (const m of meshes) {
    m.geo.computeBoundingBox();
    if (m.geo.boundingBox) box.union(m.geo.boundingBox);
  }
  if (box.isEmpty()) return null;
  const cx = (box.min.x + box.max.x) / 2;
  const cz = (box.min.z + box.max.z) / 2;
  for (const m of meshes) m.geo.translate(-cx, -box.min.y, -cz);

  const bySrc = new Map<THREE.MeshStandardMaterial, THREE.BufferGeometry[]>();
  for (const m of meshes) {
    const g = prepGeo(m.geo);
    if (g !== m.geo) m.geo.dispose();
    const list = bySrc.get(m.src);
    if (list) list.push(g);
    else bySrc.set(m.src, [g]);
  }
  const parts: KitPart[] = [];
  for (const [src, list] of bySrc) parts.push({ geo: merge(list), src });
  return { parts, height: box.max.y - box.min.y };
}

/** Lädt alle Modelle parallel. Fehlende oder zu langsame Modelle fehlen im Ergebnis (Fallback). */
function loadKits(): Promise<Kits> {
  const base = (import.meta.env.BASE_URL as string | undefined) ?? './';
  const loader = new GLTFLoader();
  const kits: Kits = {};
  let sealed = false;
  const jobs = (Object.keys(MODEL_FILES) as ModelKey[]).map(
    (key) =>
      new Promise<void>((resolve) => {
        try {
          loader.load(
            `${base}${MODEL_FILES[key]}`,
            (gltf) => {
              if (!sealed) {
                try {
                  const kit = bakeKit(gltf.scene);
                  if (kit) kits[key] = kit;
                } catch {
                  /* Fallback: prozedurales Modell */
                }
              }
              resolve();
            },
            undefined,
            () => resolve(),
          );
        } catch {
          resolve();
        }
      }),
  );
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, LOAD_TIMEOUT_MS));
  return Promise.race([Promise.all(jobs), timeout]).then(() => {
    sealed = true;
    return kits;
  });
}

interface Foliage {
  leaf: THREE.Texture | null;
  fir: THREE.Texture | null;
}

/**
 * Mipmaps mit erhaltener Deckung: Beim normalen Verkleinern mittelt sich Alpha, ferne Kronen werden
 * durch den Alpha-Test licht. Hier wird Alpha je Stufe so skaliert, dass der Anteil der Pixel über der
 * Schwelle dem der Originalstufe entspricht.
 */
function coverageMips(img: HTMLImageElement | ImageBitmap, thr: number): HTMLCanvasElement[] | null {
  if (typeof document === 'undefined') return null;
  const levels: HTMLCanvasElement[] = [];
  let w = img.width;
  let h = img.height;
  const c0 = document.createElement('canvas');
  c0.width = w;
  c0.height = h;
  const g0 = c0.getContext('2d', { willReadFrequently: true });
  if (!g0) return null;
  g0.drawImage(img, 0, 0);
  const t = Math.round(thr * 255);
  const coverage = (d: Uint8ClampedArray): number => {
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] >= t) n++;
    return n / (d.length / 4);
  };
  const target = coverage(g0.getImageData(0, 0, w, h).data);
  levels.push(c0);
  let prev = c0;
  while (w > 1 || h > 1) {
    w = Math.max(1, w >> 1);
    h = Math.max(1, h >> 1);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.imageSmoothingQuality = 'high';
    g.drawImage(prev, 0, 0, w, h);
    const id = g.getImageData(0, 0, w, h);
    const d = id.data;
    // Histogramm: kleinster Alphawert a*, ab dem der Ziel-Anteil erreicht wird; dann a* auf die Schwelle heben
    const hist = new Uint32Array(256);
    for (let i = 3; i < d.length; i += 4) hist[d[i]]++;
    const need = target * (d.length / 4);
    let acc = 0;
    let aStar = 255;
    for (let a = 255; a > 0; a--) {
      acc += hist[a];
      if (acc >= need) {
        aStar = a;
        break;
      }
    }
    const k = aStar > 0 ? t / aStar : 1;
    if (k > 1.001) {
      for (let i = 3; i < d.length; i += 4) d[i] = Math.min(255, d[i] * k);
      g.putImageData(id, 0, 0);
    }
    levels.push(c);
    prev = c;
  }
  return levels;
}

/** Laub-Texturen (Foto-Sprites mit Alpha). Fehlschlag: null, dann prozedurale Kronen als Fallback. */
function loadFoliage(): Promise<Foliage> {
  const base = (import.meta.env.BASE_URL as string | undefined) ?? './';
  const loader = new THREE.TextureLoader();
  const one = (file: string) =>
    new Promise<THREE.Texture | null>((resolve) => {
      loader.load(
        `${base}assets/tex/${file}`,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 4;
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          try {
            const mips = coverageMips(tex.image as HTMLImageElement, 0.5);
            if (mips) {
              tex.mipmaps = mips;
              tex.generateMipmaps = false;
              tex.minFilter = THREE.LinearMipmapLinearFilter;
              tex.needsUpdate = true;
            }
          } catch {
            /* Standard-Mipmaps */
          }
          resolve(tex);
        },
        undefined,
        () => resolve(null),
      );
    });
  const timeout = new Promise<Foliage>((resolve) => setTimeout(() => resolve({ leaf: null, fir: null }), LOAD_TIMEOUT_MS));
  return Promise.race([Promise.all([one('leaf_birch.png'), one('branch_fir.png')]).then(([leaf, fir]) => ({ leaf, fir })), timeout]);
}

function disposeKits(kits: Kits): void {
  for (const key of Object.keys(kits) as ModelKey[]) {
    const kit = kits[key];
    if (!kit) continue;
    for (const part of kit.parts) {
      part.geo.dispose();
      const s = part.src;
      s.map?.dispose();
      s.normalMap?.dispose();
      s.roughnessMap?.dispose();
      s.metalnessMap?.dispose();
      s.dispose();
    }
  }
}

/** Dichte-Muster per Noise (Flecken statt Ring): 0.2..1, grob skaliert. */
function patchDensity(x: number, z: number, scale: number, off: number): number {
  return 0.2 + 0.8 * sm(-0.3, 0.5, simplex2(x * scale + off, z * scale - off * 0.7));
}

export function createVegetation(scene: THREE.Scene, opts: { quality: Quality }): Vegetation {
  const q = opts.quality;
  const k = q === 'low' ? 1 / 3 : q === 'medium' ? 0.66 : 1;

  const wind: Wind = {
    uTime: { value: 0 },
    uWind: { value: 0.3 },
    uWindDir: { value: new THREE.Vector2(1, 0) },
  };

  const root = new THREE.Group();
  root.name = 'vegetation';
  scene.add(root);
  const em = makeEmitter(root);
  const owned = new Set<THREE.Material>();
  let disposed = false;
  let loadedKits: Kits | null = null;

  // Optionale Rinden-Textur (Fallback: einfarbig)
  const barkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  const base = (import.meta.env.BASE_URL as string | undefined) ?? './';
  new THREE.TextureLoader().load(
    `${base}assets/tex/bark_diff.jpg`,
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(1, 2);
      barkMat.map = tex;
      barkMat.needsUpdate = true;
    },
    undefined,
    () => {
      /* Fallback: Stamm bleibt einfarbig */
    },
  );

  // ----- Materialien ohne Modellabhängigkeit -----
  const pineCrownMat = swayMaterial({ vertexColors: true, roughness: 0.85 }, wind, 0.22, 12);
  const birchCrownMat = swayMaterial({ vertexColors: true, roughness: 0.8 }, wind, 0.26, 9);
  const birchTrunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, map: makeBirchBark() });
  const reedMat = swayMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide }, wind, 0.3, 1.0);
  const headMat = swayMaterial({ vertexColors: true, roughness: 0.7 }, wind, 0.3, 1.0);
  const rockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  // Fels-Textur triplanar im Objektraum (Ikosaeder-UVs sind unbrauchbar); bis zum Laden einfarbig
  const rockTex: { value: THREE.Texture | null } = { value: null };
  const rockTriplanar = (shader: THREE.WebGLProgramParametersWithUniforms): void => {
    shader.uniforms.uRockMap = rockTex;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTpP;\nvarying vec3 vTpN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTpP = position * 0.9;\nvTpN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uRockMap;\nvarying vec3 vTpP;\nvarying vec3 vTpN;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        {
          vec3 bw = pow(abs(normalize(vTpN)), vec3(4.0));
          bw /= (bw.x + bw.y + bw.z);
          vec3 tx = texture2D(uRockMap, vTpP.zy).rgb;
          vec3 ty = texture2D(uRockMap, vTpP.xz).rgb;
          vec3 tz = texture2D(uRockMap, vTpP.xy).rgb;
          vec3 tp = tx * bw.x + ty * bw.y + tz * bw.z;
          // Textur ist sRGB: grob linearisieren; Oberseiten leicht moosig
          tp = pow(tp, vec3(2.2)) * 2.2;
          float moss = smoothstep(0.55, 0.9, normalize(vTpN).y) * 0.45;
          tp = mix(tp, tp * vec3(0.55, 0.8, 0.4), moss);
          diffuseColor.rgb *= tp;
        }`,
      );
  };
  new THREE.TextureLoader().load(
    `${base}assets/tex/rock_diff.jpg`,
    (tex) => {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 4;
      if (disposed) {
        tex.dispose();
        return;
      }
      rockTex.value = tex;
      // Shader-Patch erst mit geladener Textur aktivieren (sonst schwarze Felsen)
      rockMat.customProgramCacheKey = () => 'rock-triplanar';
      rockMat.onBeforeCompile = rockTriplanar;
      rockMat.needsUpdate = true;
    },
    undefined,
    () => {
      /* Fallback: einfarbiger Fels */
    },
  );
  const lilyMat = new THREE.MeshStandardMaterial({ roughness: 0.5, side: THREE.DoubleSide, metalness: 0 });
  const flowerMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 });
  for (const m of [barkMat, pineCrownMat, birchCrownMat, birchTrunkMat, reedMat, headMat, rockMat, lilyMat, flowerMat]) {
    owned.add(m);
  }

  /** Ein Modell als InstancedMesh je Material-Teil. Plant: Wind-Sway mit Amplitude, sonst starr. */
  function emitKit(kit: Kit, key: ModelKey, items: Inst[], cell: number, castShadow: boolean, amp: number, noReflect = false): void {
    if (items.length === 0) return;
    const b = KIT_SCALE[key];
    const scaled = items.map((it) => ({ ...it, sx: it.sx * b, sy: it.sy * b, sz: it.sz * b }));
    for (const part of kit.parts) {
      const s = part.src;
      const params = {
        map: s.map,
        normalMap: s.normalMap,
        normalScale: s.normalScale.clone(),
        alphaTest: s.alphaTest > 0 ? s.alphaTest : 0.45,
        side: THREE.DoubleSide,
        roughness: 0.9,
      };
      const mat = amp > 0 ? swayMaterial(params, wind, amp, kit.height) : new THREE.MeshStandardMaterial(params);
      owned.add(mat);
      em.emit(scaled, part.geo, mat, cell, castShadow, noReflect);
    }
  }

  function build(kits: Kits, foliage: Foliage): void {
    const R = rng(4242);
    // Eigener Zufallsstrom für Farbton-Jitter: die Platzierung (R) bleibt dadurch unverändert
    const RT = rng(9091);
    const LOD_DIST = 150;

    // ----- Bäume: Birken nah, Fichten im Hintergrund-Ring; mit Foto-Laubkarten, sonst prozedural -----
    const useLeaf = foliage.leaf !== null;
    const useFir = foliage.fir !== null;
    // Weiche Blattkanten über MSAA (nur 'high' rendert mit Multisampling)
    const a2c = q === 'high';
    const birch = useLeaf ? buildBirchCards(404, 8.5) : buildBirch(404, 8.5);
    const birchFar = useLeaf ? buildBirchCards(404, 8.5, true) : buildBirch(404, 8.5, true);
    const pineNear = PINE_SPECS.map(([sd, tiers, H, wk]) => (useFir ? buildPineCards(sd, H, wk) : buildPine(sd, tiers, H, wk, true)));
    const pineFar = PINE_SPECS.map(([sd, _tiers, H, wk]) => (useFir ? buildPineCards(sd, H, wk, true) : buildPine(sd, 4, H, wk, true)));
    for (const v of [...pineNear, ...pineFar]) {
      em.geos.add(v.trunk);
      em.geos.add(v.crown);
    }
    for (const g of [birch.trunk, birch.crown, birchFar.trunk, birchFar.crown]) em.geos.add(g);

    const leafMat = useLeaf
      ? swayMaterial({ map: foliage.leaf, alphaTest: 0.5, alphaToCoverage: a2c, side: THREE.DoubleSide, vertexColors: true, roughness: 0.85 }, wind, 0.26, 9)
      : birchCrownMat;
    const firMat = useFir
      ? swayMaterial({ map: foliage.fir, alphaTest: 0.45, alphaToCoverage: a2c, side: THREE.DoubleSide, vertexColors: true, roughness: 0.9 }, wind, 0.18, 14)
      : pineCrownMat;
    owned.add(leafMat);
    owned.add(firMat);

    const pinePl: Inst[][] = PINE_SPECS.map(() => []);
    const pinePlNear: Inst[][] = PINE_SPECS.map(() => []);
    const birchNear: Inst[] = [];
    const birchFarL: Inst[] = [];
    const pineTarget = Math.round(260 * k);
    const birchTarget = Math.round(200 * k);
    let pineN = 0;
    let birchN = 0;
    for (let a = 0; a < 60000 && (pineN < pineTarget || birchN < birchTarget); a++) {
      const x = (R() * 2 - 1) * 260;
      const z = (R() * 2 - 1) * 260;
      const r = Math.hypot(x, z);
      if (r < 90 || r > 260) continue;
      if (r < shoreRadius(Math.atan2(z, x)) + 6) continue;
      const dDock = Math.hypot(x - DOCK_POS.x, z - DOCK_POS.z);
      if (dDock < 22) continue;
      const h = heightAt(x, z);
      if (h < 0.4 || h > 19) continue;
      // Dichte per Noise (Waldflecken) und zum Rand hin ausdünnend
      if (R() > patchDensity(x, z, 0.021, 17.3) * (1 - sm(120, 260, r) * 0.6)) continue;
      const isPine = r >= RING_R && R() < 0.5;
      if (isPine) {
        if (pineN >= pineTarget || slopeAt(x, z) > 0.42) continue;
        const v = Math.floor(R() * PINE_SPECS.length);
        const s = 0.55 + 0.95 * R();
        const wK = s * (0.85 + 0.3 * R());
        // Leichte Neigung (bis ca. 3 Grad) und Stamm-Schiefe, damit keine Bäume exakt senkrecht stehen
        (dDock < PINE_NEAR_D ? pinePlNear : pinePl)[v].push({
          x, y: h - 0.2, z, ry: R() * Math.PI * 2, sx: wK, sy: s * (0.9 + 0.2 * RT()), sz: wK,
          tx: (RT() - 0.5) * 0.1, tz: (RT() - 0.5) * 0.1, tint: jitterTint(RT),
        });
        pineN++;
      } else {
        if (birchN >= birchTarget || slopeAt(x, z) > 0.35) continue;
        const s = 0.55 + 0.95 * R();
        const it: Inst = {
          x, y: h - 0.2, z, ry: R() * Math.PI * 2, sx: s * (0.85 + 0.3 * R()), sy: s * (0.9 + 0.25 * R()),
          sz: s * (0.85 + 0.3 * R()), tint: jitterTint(RT),
        };
        (dDock > LOD_DIST ? birchFarL : birchNear).push(it);
        birchN++;
      }
    }
    for (let v = 0; v < PINE_SPECS.length; v++) {
      em.emit(pinePlNear[v], pineNear[v].trunk, barkMat, 80, useFir);
      em.emit(pinePlNear[v], pineNear[v].crown, firMat, 80, useFir);
      em.emit(pinePl[v], pineFar[v].trunk, barkMat, 120, false);
      em.emit(pinePl[v], pineFar[v].crown, firMat, 120, false);
    }
    em.emit(birchNear, birch.trunk, birchTrunkMat, 80, true);
    em.emit(birchNear, birch.crown, leafMat, 80, true);
    em.emit(birchFarL, birchFar.trunk, birchTrunkMat, 120, false);
    em.emit(birchFarL, birchFar.crown, leafMat, 120, false);

    // ----- Totholz (GLB): wenige gefallene Stämme im Wald, starr -----
    if (kits.log) {
      const logs: Inst[] = [];
      for (let a = 0; a < 12000 && logs.length < 12; a++) {
        const x = (R() * 2 - 1) * 190;
        const z = (R() * 2 - 1) * 190;
        const r = Math.hypot(x, z);
        if (r < shoreRadius(Math.atan2(z, x)) + 8 || r > 185) continue;
        if (Math.hypot(x - DOCK_POS.x, z - DOCK_POS.z) < 40) continue;
        const h = heightAt(x, z);
        if (h < 0.5 || h > 8 || slopeAt(x, z) > 0.2) continue;
        if (R() > patchDensity(x, z, 0.021, 17.3)) continue;
        const s = 0.9 + 0.2 * R();
        logs.push({ x, y: h - 0.1, z, ry: R() * Math.PI * 2, sx: s, sy: s, sz: s });
      }
      emitKit(kits.log, 'log', logs, 60, true, 0);
    }

    // ----- Büsche: GLB im Nahbereich, prozedurale LOD-Büsche in der Ferne -----
    const bushGeo = useLeaf ? buildBushCards(505) : buildBush(505);
    const bushMat = useLeaf
      ? swayMaterial({ map: foliage.leaf, alphaTest: 0.5, alphaToCoverage: a2c, side: THREE.DoubleSide, vertexColors: true, roughness: 0.9 }, wind, 0.1, 1.4)
      : swayMaterial({ vertexColors: true, roughness: 0.9 }, wind, 0.1, 1.4);
    owned.add(bushMat);
    const shrubKeys = (['shrub02', 'shrub04'] as const).filter((key) => kits[key] !== undefined);
    const shrubPl: Inst[][] = shrubKeys.map(() => []);
    const shrubNearT = shrubKeys.length > 0 ? Math.round(64 * k) : 0;
    let shrubNearN = 0;
    for (let a = 0; a < 30000 && shrubNearN < shrubNearT; a++) {
      const x = DOCK_POS.x + (R() * 2 - 1) * SHRUB_NEAR_R;
      const z = DOCK_POS.z + (R() * 2 - 1) * SHRUB_NEAR_R;
      if (Math.hypot(x - DOCK_POS.x, z - DOCK_POS.z) > SHRUB_NEAR_R) continue;
      const r = Math.hypot(x, z);
      const shore = shoreRadius(Math.atan2(z, x));
      if (r < shore + 1.5 || r > 190) continue;
      if (Math.hypot(x - DOCK_POS.x, z - DOCK_POS.z) < 4) continue;
      const h = heightAt(x, z);
      if (h < 0.1 || h > 9 || slopeAt(x, z) > 0.6) continue;
      if (R() > patchDensity(x, z, 0.03, 31.7)) continue;
      const vi = Math.floor(R() * shrubKeys.length);
      const s = 0.6 + 1.0 * R();
      shrubPl[vi].push({ x, y: h - 0.05, z, ry: R() * Math.PI * 2, sx: s, sy: s * (0.8 + 0.4 * R()), sz: s, tint: jitterTint(RT) });
      shrubNearN++;
    }
    shrubKeys.forEach((key, i) => {
      const kit = kits[key];
      if (kit) emitKit(kit, key, shrubPl[i], 40, true, key === 'shrub02' ? 0.1 : 0.08);
    });

    const bushPl: Inst[] = [];
    const bushFarT = Math.round(380 * k);
    const bushMinD = shrubKeys.length > 0 ? SHRUB_NEAR_R : 0;
    for (let a = 0; a < 30000 && bushPl.length < bushFarT; a++) {
      const x = (R() * 2 - 1) * 170;
      const z = (R() * 2 - 1) * 170;
      const r = Math.hypot(x, z);
      const shore = shoreRadius(Math.atan2(z, x));
      if (r < shore + 1.5 || r > 190) continue;
      if (Math.hypot(x - DOCK_POS.x, z - DOCK_POS.z) < Math.max(4, bushMinD)) continue;
      const h = heightAt(x, z);
      if (h < 0.1 || h > 9) continue;
      if (R() > (0.5 + 0.5 * (1 - sm(5, 60, r - shore))) * patchDensity(x, z, 0.03, 31.7)) continue;
      if (slopeAt(x, z) > 0.6) continue;
      const s = 0.6 + 1.0 * R();
      bushPl.push({ x, y: h - 0.05, z, ry: R() * Math.PI * 2, sx: s, sy: s * (0.8 + 0.4 * R()), sz: s, tint: jitterTint(RT) });
    }
    em.emit(bushPl, bushGeo, bushMat, 40, true);
    em.geos.add(bushGeo);

    // ----- Gras: GLB im Nahbereich, prozedurale Büschel in der Ferne (3 Varianten) -----
    const tufts = [buildGrassTuft(601), buildGrassTuft(602), buildGrassTuft(603)];
    const grassMat = swayMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }, wind, 0.2, 0.8);
    owned.add(grassMat);
    const grassPl: Inst[][] = [[], [], []];
    const grassTarget = Math.round(22000 * k);
    const grassNearGLB = kits.grass !== undefined;
    let grassN = 0;
    for (let a = 0; a < 90000 && grassN < grassTarget; a++) {
      const x = (R() * 2 - 1) * 150;
      const z = (R() * 2 - 1) * 150;
      const r = Math.hypot(x, z);
      const shore = shoreRadius(Math.atan2(z, x));
      if (r < shore + 0.6 || r > 150) continue;
      const near = Math.hypot(x - DOCK_POS.x, z - DOCK_POS.z) < NEAR_R;
      if (near && grassNearGLB) continue;
      if (R() > (near ? 0.95 : 0.55) * patchDensity(x, z, 0.05, 5.1)) continue;
      const h = heightAt(x, z);
      if (h < 0.03 || h > 7) continue;
      const s = 0.8 + 0.45 * R();
      grassPl[Math.floor(R() * 3)].push({ x, y: h - 0.02, z, ry: R() * Math.PI * 2, sx: s, sy: s * (0.85 + 0.3 * R()), sz: s, tint: aoTint(h, 1.4) });
      grassN++;
    }
    for (let v = 0; v < 3; v++) {
      em.emit(grassPl[v], tufts[v], grassMat, 40, false, true);
      em.geos.add(tufts[v]);
    }
    if (kits.grass) {
      const grassNear: Inst[] = [];
      const nT = Math.round(110 * k);
      for (let a = 0; a < 40000 && grassNear.length < nT; a++) {
        const x = DOCK_POS.x + (R() * 2 - 1) * NEAR_R;
        const z = DOCK_POS.z + (R() * 2 - 1) * NEAR_R;
        if (Math.hypot(x - DOCK_POS.x, z - DOCK_POS.z) > NEAR_R) continue;
        const r = Math.hypot(x, z);
        if (r < shoreRadius(Math.atan2(z, x)) + 0.6 || r > 150) continue;
        const h = heightAt(x, z);
        if (h < 0.03 || h > 7) continue;
        if (R() > patchDensity(x, z, 0.05, 5.1)) continue;
        const s = 0.8 + 0.45 * R();
        grassNear.push({ x, y: h - 0.02, z, ry: R() * Math.PI * 2, sx: s, sy: s * (0.85 + 0.3 * R()), sz: s, tint: aoTint(h, 1.4) });
      }
      emitKit(kits.grass, 'grass', grassNear, 30, false, 0.12, true);
    }

    // ----- Schilf entlang der Uferlinie (dicht) -----
    const reeds = buildReed();
    const reedPl: Inst[] = [];
    const headPl: Inst[] = [];
    const clusterTarget = Math.round(1100 * k);
    let clusterN = 0;
    for (let c = 0; c < clusterTarget * 2 && clusterN < clusterTarget; c++) {
      const th = R() * Math.PI * 2;
      const rs = shoreRadius(th);
      const off = 0.1 + R() * 2.0;
      const cx = Math.cos(th) * (rs + off);
      const cz = Math.sin(th) * (rs + off);
      const hc = heightAt(cx, cz);
      if (hc < 0.03 || hc > 1.2) continue;
      clusterN++;
      const tx = -Math.sin(th);
      const tz = Math.cos(th);
      const n = 7 + Math.floor(R() * 7);
      for (let i = 0; i < n; i++) {
        const along = gauss(R) * 0.55;
        const radial = (R() - 0.5) * 0.7;
        const x = cx + tx * along + Math.cos(th) * radial;
        const z = cz + tz * along + Math.sin(th) * radial;
        const h = heightAt(x, z);
        if (h < 0.03 || h > 1.4) continue;
        const sy = 0.8 + 0.9 * R();
        const sx = 0.9 + 0.3 * R();
        const it: Inst = { x, y: h - 0.05, z, ry: R() * Math.PI * 2, sx, sy, sz: sx, tx: (R() - 0.5) * 0.3, tz: (R() - 0.5) * 0.3 };
        it.tint = aoTint(h, 1.1);
        reedPl.push(it);
        if (R() < 0.18) headPl.push({ ...it });
      }
    }
    em.emit(reedPl, reeds.blade, reedMat, 40, false);
    em.emit(headPl, reeds.head, headMat, 40, false);
    em.geos.add(reeds.blade);
    em.geos.add(reeds.head);

    // ----- Brennnessel (GLB) am Ufersaum, nur im Nahbereich -----
    if (kits.nettle) {
      const nettle: Inst[] = [];
      const nT = Math.round(50 * k);
      for (let a = 0; a < 40000 && nettle.length < nT; a++) {
        const x = DOCK_POS.x + (R() * 2 - 1) * NEAR_R;
        const z = DOCK_POS.z + (R() * 2 - 1) * NEAR_R;
        const r = Math.hypot(x, z);
        const dist = r - shoreRadius(Math.atan2(z, x));
        if (dist < 0.3 || dist > 4) continue;
        const h = heightAt(x, z);
        if (h < 0.05 || h > 1.2) continue;
        if (R() > patchDensity(x, z, 0.05, 5.1)) continue;
        const s = 0.8 + 0.4 * R();
        nettle.push({ x, y: h - 0.03, z, ry: R() * Math.PI * 2, sx: s, sy: s * (0.85 + 0.3 * R()), sz: s, tint: aoTint(h, 1.0) });
      }
      emitKit(kits.nettle, 'nettle', nettle, 30, false, 0.14, true);
    }

    // ----- Seerosen (auf dem Wasser, Ausschnitt, variierte Farben) -----
    const lily = buildLily();
    const flower = buildFlower();
    const lilyPl: Inst[] = [];
    const flowerPl: Inst[] = [];
    const lilyTarget = Math.round(240 * k);
    const palette = [0x2f6b34, 0x3c7a3b, 0x4f8a3c, 0x2a5e35, 0x5d8c44, 0x3a7046];
    const patches = Math.round(22 * k) + 4;
    for (let p = 0; p < patches && lilyPl.length < lilyTarget; p++) {
      const th = R() * Math.PI * 2;
      const rr = shoreRadius(th) * (0.4 + 0.42 * R());
      const cx = Math.cos(th) * rr;
      const cz = Math.sin(th) * rr;
      const bd = sampleBathymetry(cx, cz);
      if (bd < 0.8 || bd > 4) continue;
      const n = 10 + Math.floor(R() * 8);
      for (let i = 0; i < n && lilyPl.length < lilyTarget; i++) {
        const x = cx + gauss(R) * 2.4;
        const z = cz + gauss(R) * 2.4;
        const depth = sampleBathymetry(x, z);
        if (depth < 0.5 || depth > 4.5) continue;
        let ok = true;
        for (const other of lilyPl) {
          if ((other.x - x) ** 2 + (other.z - z) ** 2 < 0.85 * 0.85) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const pad = 0.24 + 0.3 * R();
        const col = palette[Math.floor(R() * palette.length)];
        lilyPl.push({ x, y: 0.012, z, ry: R() * Math.PI * 2, sx: pad, sy: pad, sz: pad, tint: col });
        if (R() < 0.22) flowerPl.push({ x, y: 0.012, z, ry: R() * Math.PI * 2, sx: 0.85 + 0.3 * R(), sy: 0.85 + 0.3 * R(), sz: 1, tint: undefined });
      }
    }
    em.emit(lilyPl, lily, lilyMat, 40, false);
    em.emit(flowerPl, flower, flowerMat, 40, false);
    em.geos.add(lily);
    em.geos.add(flower);

    // ----- Felsen (drei Varianten) -----
    const rocks = [buildRock(11, 1), buildRock(29, 1), buildRock(47, 1)];
    const rockPl: Inst[][] = [[], [], []];
    const rockTarget = Math.round(300 * k);
    let rockN = 0;
    for (let a = 0; a < 40000 && rockN < rockTarget; a++) {
      const x = (R() * 2 - 1) * 180;
      const z = (R() * 2 - 1) * 180;
      const r = Math.hypot(x, z);
      const shore = shoreRadius(Math.atan2(z, x));
      if (r < shore + 0.8 || r > 175) continue;
      const h = heightAt(x, z);
      if (h < 0.05 || h > 30) continue;
      if (R() > 0.35 + 0.65 * (1 - sm(8, 90, r - shore))) continue;
      if (slopeAt(x, z) > 0.8) continue;
      const big = R() < 0.03;
      const s = big ? 3 + R() * 1.5 : 0.35 + Math.pow(R(), 3) * 2.2;
      rockPl[Math.floor(R() * 3)].push({
        x,
        y: h - s * 0.22,
        z,
        ry: R() * Math.PI * 2,
        sx: s,
        sy: s * (0.7 + 0.3 * R()),
        sz: s * (0.85 + 0.3 * R()),
        tint: ROCK_TINT(RT),
      });
      rockN++;
    }
    for (let v = 0; v < 3; v++) {
      em.emit(rockPl[v], rocks[v], rockMat, 60, true);
      em.geos.add(rocks[v]);
    }
  }

  Promise.all([loadKits(), loadFoliage()]).then(([kits, foliage]) => {
    if (disposed) {
      disposeKits(kits);
      foliage.leaf?.dispose();
      foliage.fir?.dispose();
      return;
    }
    loadedKits = kits;
    build(kits, foliage);
  });

  return {
    update(env: Env) {
      // Schilf nachts und in der Dämmerung gedämpft (weniger gelb, dunkler)
      const dim = 0.5 + 0.5 * clamp01(env.daylight);
      reedMat.color.setRGB(dim * 0.9, dim * 0.95, dim);
      headMat.color.setRGB(dim * 0.9, dim * 0.92, dim * 0.95);
      wind.uTime.value = env.time;
      wind.uWind.value = clamp01(env.wind);
      wind.uWindDir.value.set(env.windDir.x, env.windDir.y);
    },
    dispose() {
      disposed = true;
      scene.remove(root);
      for (const im of em.meshes) im.dispose();
      for (const g of em.geos) g.dispose();
      const all = new Set<THREE.Material>([...owned, ...em.mats]);
      for (const m of all) {
        const tex = (m as THREE.MeshStandardMaterial).map;
        if (tex) tex.dispose();
        m.dispose();
      }
      if (loadedKits) disposeKits(loadedKits);
      rockTex.value?.dispose();
      em.meshes.length = 0;
    },
  };
}
