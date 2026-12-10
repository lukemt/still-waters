// Gelände: See-Becken, sanftes Ufer, flaches Südufer mit Steg-Bereich, ferne Berge.
import * as THREE from 'three';
import { LAKE_RADIUS, NO_REFLECT_LAYER, REFLECT_ONLY_LAYER } from '../core/constants';
import type { Quality } from '../core/types';
import { fbm2, simplex2 } from '../core/noise';

export interface TextureSet {
  diff?: THREE.Texture;
  nor?: THREE.Texture;
  rough?: THREE.Texture;
}

export interface Terrain {
  mesh: THREE.Mesh;
  bathymetry: THREE.DataTexture;
}

const BATHY_SIZE = 512;
const BATHY_HALF = 200;
const MESH_HALF = 300;
const BATHY_MAX_DEPTH = 8; // Meter, entspricht R = 1.0 in der Textur

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Glatte Stufe 0..1 zwischen a und b. */
function sm(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Uferradius des Sees in Richtung `ang` (Meter). Form per Noise verzerrt, winkelstetig. */
export function shoreRadius(ang: number): number {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return LAKE_RADIUS * (1 + 0.13 * fbm2(c * 1.6 + 2.3, s * 1.6 - 4.1, 3, 2) + 0.05 * simplex2(c * 2.6 + 7, s * 2.6 - 3) + 0.022 * simplex2(c * 5.3 - 2, s * 5.3 + 9));
}

/** Seeboden: Tiefe wächst vom Ufer (0) zur Mitte (ca. 6.5 m). */
function bottomH(x: number, z: number, d: number): number {
  const t = sm(0, 26, -d);
  const depth = 6.5 * Math.pow(t, 1.2);
  const detail = t > 0 ? 1.1 * fbm2(x * 0.045, z * 0.045, 3, 5) * t : 0;
  return -depth + detail;
}

/** Land: Ufer, Hügel, Südufer-Flachland, ferne Berge (max. +40 m). */
function landH(x: number, z: number, d: number, r: number): number {
  // Südufer flach: Mischung zu einer ruhigen Ebene um den Steg
  const southK =
    sm(45, 75, z + 7 * simplex2(x * 0.06, z * 0.06)) * (1 - sm(55, 95, Math.abs(x) + 9 * simplex2(z * 0.05, x * 0.05 + 3)));

  let land = 0.55 * sm(0, 10, d);
  const hillN = fbm2(x * 0.011, z * 0.011, 4, 31);
  land += Math.pow(Math.max(0, hillN + 0.1), 1.3) * 13 * sm(6, 50, d);

  if (r > 85) {
    land += 14 * sm(85, 190, r) * Math.max(0, fbm2(x * 0.02, z * 0.02, 4, 47)) * 1.6;
    land += 40 * Math.pow(sm(120, 300, r), 1.5) * (0.6 + 0.4 * (0.5 + 0.5 * fbm2(x * 0.006, z * 0.006, 3, 41)));
  }

  if (southK > 0) {
    const flatT = 0.25 + 0.7 * sm(-1, 10, d) + 0.22 * fbm2(x * 0.07, z * 0.07, 2, 9);
    land += (flatT - land) * southK;
  }

  // feine Bodenwellen nahe am Wasser
  land += 0.15 * simplex2(x * 0.15, z * 0.15) * sm(0.5, 6, d);
  return Math.min(land, 40);
}

/** Geländehöhe in Metern. Seeboden < 0, Ufer um 0 bis +0.6, Hügel und ferne Berge bis +40. Deterministisch. */
export function heightAt(x: number, z: number): number {
  const r = Math.sqrt(x * x + z * z);
  const d = r - shoreRadius(Math.atan2(z, x)); // < 0 = Wasser
  if (d < -2.5) return bottomH(x, z, d);
  const land = landH(x, z, d, r);
  if (d > 2.5) return land;
  const bottom = bottomH(x, z, d);
  return bottom + (land - bottom) * sm(-2.5, 2.5, d);
}

/** Tiefe in Metern unter Wasser (>= 0). */
export function sampleBathymetry(x: number, z: number): number {
  // Weit am Ufer (d > 2.5 m) ist das Gelände nie unter Wasser: teuren Land-Pfad überspringen.
  const d = Math.sqrt(x * x + z * z) - shoreRadius(Math.atan2(z, x));
  if (d > 2.5) return 0;
  return Math.max(0, -heightAt(x, z));
}

// Farbpalette (sRGB-Hex, über THREE.Color nach linear gewandelt).
const C = {
  mud: new THREE.Color(0x3a3d30),
  deep: new THREE.Color(0x141e20),
  gravelWet: new THREE.Color(0x6b6656),
  shingle: new THREE.Color(0x9a9383),
  moss: new THREE.Color(0x4d6a34),
  grass: new THREE.Color(0x5f8f3a),
  dryGrass: new THREE.Color(0x8f8f4a),
  rock: new THREE.Color(0x6e6b65),
  sand: new THREE.Color(0xb9aa86),
  mountain: new THREE.Color(0x6f7c88),
  mountainLow: new THREE.Color(0x3f4f42),
  mountainTop: new THREE.Color(0x8e9aa6),
};
const scratch = new THREE.Color();

function terrainColor(x: number, z: number, h: number, slope: number, out: THREE.Color): THREE.Color {
  if (h < 0) {
    const depth = -h;
    out.copy(C.mud).lerp(C.deep, sm(0.5, 5, depth));
    out.lerp(C.gravelWet, 1 - sm(0.1, 1.4, depth));
    // flaches Wasser: heller Sand-/Kiesgrund, der ins dunklere Becken übergeht
    out.lerp(C.sand, (1 - sm(0.3, 1.6, depth)) * 0.55);
    return out;
  }
  const n = fbm2(x * 0.03, z * 0.03, 3, 77);
  // Ufer-Übergang: feuchter Kies und Sand unmittelbar über der Wasserlinie
  const wet = 1 - sm(0.05, 0.9, h);
  out.copy(C.grass);
  out.lerp(C.moss, sm(0.1, 0.5, n) * 0.7);
  out.lerp(C.dryGrass, sm(0.3, 0.75, -n) * 0.45);
  out.lerp(C.shingle, 1 - sm(0.05, 0.55, h));
  out.lerp(C.sand, wet * 0.6);
  // großflächige Farbflecken statt körniger Wiederholung
  out.multiplyScalar(0.92 + 0.12 * simplex2(x * 0.05 + 11, z * 0.05 - 4));
  out.lerp(C.rock, sm(0.3, 0.52, slope));
  // Berge: Farbverlauf von dunklem, feuchtem Grün am Fuß über Blaugrau bis zur Kuppe
  out.lerp(C.mountainLow, sm(10, 24, h) * 0.85);
  out.lerp(C.mountain, sm(18, 34, h) * 0.8);
  out.lerp(C.mountainTop, sm(32, 42, h) * 0.45 * (0.8 + 0.2 * simplex2(x * 0.01, z * 0.01)));
  return out;
}

function makeBathymetry(): THREE.DataTexture {
  const N = BATHY_SIZE;
  const data = new Uint8Array(N * N * 4);
  const step = (2 * BATHY_HALF) / N;
  for (let j = 0; j < N; j++) {
    const z = -BATHY_HALF + (j + 0.5) * step;
    for (let i = 0; i < N; i++) {
      const x = -BATHY_HALF + (i + 0.5) * step;
      const v = clamp01(sampleBathymetry(x, z) / BATHY_MAX_DEPTH);
      const idx = (j * N + i) * 4;
      data[idx] = Math.round(v * 255);
      data[idx + 1] = 0;
      data[idx + 2] = 0;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.name = 'bathymetry';
  tex.needsUpdate = true;
  return tex;
}

function buildTerrainGeometry(segs: number): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(MESH_HALF * 2, MESH_HALF * 2, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, heightAt(x, z));
    uv.setXY(i, x / 34, z / 34);
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  geo.computeVertexNormals();

  const normal = geo.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = pos.getY(i);
    const slope = 1 - clamp01(normal.getY(i));
    terrainColor(x, z, h, slope, scratch);
    colors[i * 3] = scratch.r;
    colors[i * 3 + 1] = scratch.g;
    colors[i * 3 + 2] = scratch.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

export function createTerrain(
  scene: THREE.Scene,
  opts: { quality: Quality; textures?: Partial<Record<'ground' | 'bark' | 'rock', TextureSet>> },
): Terrain {
  const segs = opts.quality === 'low' ? 200 : opts.quality === 'medium' ? 260 : 340;
  const geo = buildTerrainGeometry(segs);

  const ground = opts.textures?.ground;
  const rockTex = opts.textures?.rock?.diff ?? makeFallbackRock();
  for (const t of [ground?.diff, ground?.nor, rockTex]) {
    if (t) {
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
    }
  }

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.93,
    metalness: 0,
    map: ground?.diff ?? null,
    normalMap: ground?.nor ?? null,
  });
  if (mat.normalMap) mat.normalScale.set(0.45, 0.45);
  // Steile Hänge zeigen Fels (Triplanar-artig über Welt-XZ, billig und ohne Nähte)
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRock = { value: rockTex };
    // Dunst: die Farbe des Nebels (Horizontfarbe, vom Himmel gesetzt) wird über Scene-Fog geteilt
    shader.uniforms.uHazeCol = { value: scene.fog instanceof THREE.Fog ? scene.fog.color : new THREE.Color(0xbcdbeb) };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWN;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWN = normalize(mat3(modelMatrix) * objectNormal);',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWN;\nuniform sampler2D uRock;\nuniform vec3 uHazeCol;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float steepK = smoothstep(0.36, 0.6, 1.0 - clamp(vWN.y, 0.0, 1.0));
        vec3 rockC = texture2D(uRock, vWPos.xz / 9.0).rgb * vec3(0.92, 0.9, 0.88);
        diffuseColor.rgb = mix(diffuseColor.rgb, rockC, steepK * 0.8);`,
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        // Ferne Berge: Luftdunst mit Höhe, sie verblassen zur Horizontfarbe statt scharf ausgeschnitten zu wirken
        float mHaze = smoothstep(110.0, 280.0, length(vWPos.xz)) * smoothstep(3.0, 30.0, vWPos.y) * 0.6;
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeCol, mHaze);`,
      );
  };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'terrain';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  // Die Spiegelung sieht nur Ufer und Hänge, unscharf und verzerrt: dort reicht ein grobes Netz.
  // Das feine Netz zeichnet nur die Hauptkamera, das grobe nur die Spiegelkamera.
  mesh.layers.set(NO_REFLECT_LAYER);
  const reflMesh = new THREE.Mesh(buildTerrainGeometry(Math.min(segs, 150)), mat);
  reflMesh.name = 'terrain-reflection';
  reflMesh.layers.set(REFLECT_ONLY_LAYER);
  reflMesh.receiveShadow = true;
  mesh.add(reflMesh);
  scene.add(mesh);

  return { mesh, bathymetry: makeBathymetry() };
}

let fallbackRock: THREE.DataTexture | null = null;
function makeFallbackRock(): THREE.DataTexture {
  if (!fallbackRock) {
    fallbackRock = new THREE.DataTexture(new Uint8Array([118, 114, 108, 255]), 1, 1);
    fallbackRock.needsUpdate = true;
  }
  return fallbackRock;
}
