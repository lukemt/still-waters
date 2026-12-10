import * as THREE from 'three';
import type { Env, Quality } from '../core/types';
import { WATER_Y, REFLECT_ONLY_LAYER } from '../core/constants';

export interface Water {
  mesh: THREE.Mesh;
  update(env: Env): void;
  renderReflection(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void;
  dispose(): void;
  /** Zusatz: Qualität zur Laufzeit wechseln (Segmente, Wellen-Oktaven, Spiegelung). */
  setQuality(q: Quality): void;
}

/** Kantenlänge der Wasserfläche (Meter). */
const WATER_SIZE = 400;
/** Radius, ab dem die Fläche weich ausblendet (Meter). */
const FADE_START = 175;
const FADE_END = 198;

interface QualityParams {
  segments: number;
  fineWaves: number;
  noiseLayers: number;
  reflection: boolean;
}

const PARAMS: Record<Quality, QualityParams> = {
  low: { segments: 96, fineWaves: 2, noiseLayers: 0, reflection: false },
  medium: { segments: 160, fineWaves: 4, noiseLayers: 1, reflection: true },
  high: { segments: 224, fineWaves: 6, noiseLayers: 2, reflection: true },
};

// ---------------------------------------------------------------------------
// Shader
// ---------------------------------------------------------------------------

const VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform float uAmp;
uniform vec2 uWindDir;
uniform mat4 uTexMatrix;

varying vec3 vWorld;
varying vec2 vRest;
varying float vRad;
varying float vCamDist;
varying vec4 vRefl;

vec2 rot(vec2 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

// Vier sanfte Gerstner-Wellen (Hauptwellen, Wind-ausgerichtet).
vec3 gerstner(vec2 p, float t) {
  vec3 disp = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec2 d = rot(uWindDir, -0.825 + fi * 0.55);
    float wl = 24.0 * pow(0.6, fi);
    float k = 6.2831853 / wl;
    float a = 0.11 * pow(0.6, fi) * uAmp;
    float w = sqrt(9.81 * k) * 0.85;
    float ph = k * dot(d, p) - w * t;
    disp.xz += d * (0.22 / (4.0 * k)) * cos(ph);
    disp.y += a * sin(ph);
  }
  return disp;
}

void main() {
  vec3 rest = (modelMatrix * vec4(position, 1.0)).xyz;
  vec3 wp = rest + gerstner(rest.xz, uTime);
  vWorld = wp;
  vRest = rest.xz;
  vRad = length(rest.xz);
  vCamDist = length(wp - cameraPosition);
  vRefl = uTexMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uWind;
uniform float uAmp;
uniform float uRain;
uniform float uStorm;
uniform float uFlash;
uniform float uLight;
uniform float uCloud;
uniform float uReflOn;
uniform float uGlitter;
uniform float uNight;
uniform int uFine;
uniform int uNoise;
uniform vec2 uWindDir;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyZen;
uniform vec3 uSkyHor;
uniform vec3 uShallow;
uniform vec3 uDeep;
uniform vec3 uFoamCol;
uniform sampler2D uBathy;
uniform sampler2D uRefl;

varying vec3 vWorld;
varying vec2 vRest;
varying float vRad;
varying float vCamDist;
varying vec4 vRefl;

vec2 rot(vec2 v, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

// --- Simplex 2D (Ashima/Gustavson), Wertebereich ca. -1..1 -----------------
vec3 mod289v3(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec2 mod289v2(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec3 permute3(vec3 x) { return mod289v3(((x * 34.0) + 1.0) * x); }

float snoise(vec2 v) {
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy));
  vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz;
  x12.xy -= i1;
  i = mod289v2(i);
  vec3 p = permute3(permute3(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
  m = m * m;
  m = m * m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0;
  vec3 h = abs(x) - 0.5;
  vec3 ox = floor(x + 0.5);
  vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
  vec3 g;
  g.x = a0.x * x0.x + h.x * x0.y;
  g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Gradient einer Wellensumme (Richtungswellen), Rest-Koordinaten.
vec2 waveGrad(vec2 p, float t, int n, float wl0, float a0, float wlDecay, float aDecay, float spread, float off) {
  vec2 g = vec2(0.0);
  for (int i = 0; i < 8; i++) {
    if (i >= n) break;
    float fi = float(i);
    vec2 d = rot(uWindDir, off + fi * spread);
    float wl = wl0 * pow(wlDecay, fi);
    float k = 6.2831853 / wl;
    float a = a0 * pow(aDecay, fi);
    float w = sqrt(9.81 * k) * 0.85;
    float ph = k * dot(d, p) - w * t;
    g += d * (a * k * cos(ph));
  }
  return g;
}

// Gradient eines Simplex-Rauschfelds (für prozedurale Normal-Map).
vec2 noiseGrad(vec2 p) {
  float e = 0.04;
  float c = snoise(p);
  return vec2(snoise(p + vec2(e, 0.0)) - c, snoise(p + vec2(0.0, e)) - c) / e;
}

vec3 skyColor(vec3 d) {
  float up = clamp(d.y, 0.0, 1.0);
  vec3 c = mix(uSkyHor, uSkyZen, pow(up, 0.45));
  float sd = max(dot(d, uSunDir), 0.0);
  c += uSunCol * (pow(sd, 1500.0) * 10.0 + pow(sd, 24.0) * 0.2);
  return c;
}

// Regen-Ringe: Zellen mit Hash, jede Zelle hat Tropfen-Events mit Zeitversatz.
float rainRings(vec2 p, float t, float rain) {
  if (rain < 0.002) return 0.0;
  float acc = 0.0;
  for (int L = 0; L < 2; L++) {
    float cs = (L == 0) ? 0.85 : 1.5;
    float maxR = (L == 0) ? 0.30 : 0.50;
    // Gedrehtes, versetztes Raster: keine achsenparallele Stempel-Anordnung
    vec2 pr = vec2(p.x * 0.9397 - p.y * 0.3420, p.x * 0.3420 + p.y * 0.9397) + float(L) * vec2(3.1, -1.7);
    vec2 q = pr / cs;
    vec2 id = floor(q);
    vec2 f = fract(q);
    float h = hash21(id + float(L) * 31.7);
    float period = 2.0 + h * 3.6;
    float tt = t + hash21(id * 1.31 + 7.1 + float(L)) * period;
    float k = floor(tt / period);
    float age = tt - k * period;
    float life = 1.2 + 0.8 * hash21(vec2(h, k + float(L)));
    if (age < life) {
      float g = hash21(vec2(k * 0.713 + float(L), h * 97.0) + id * 0.73);
      if (g < rain) {
        // Zentrum irregulär in der Zelle, Radius, Strichstärke und Alpha je Ereignis zufällig
        vec2 c = vec2(hash21(vec2(k + 0.5, id.x + 3.1)), hash21(vec2(id.y + 1.7, k + 1.5)));
        c = 0.2 + 0.6 * c;
        float rmax = maxR * (0.55 + 0.9 * hash21(vec2(k + 0.3, id.x * 1.7 + id.y)));
        float rm = rmax * pow(age / life, 0.6);
        float dm = length(f - c) * cs;
        float wdt = 0.03 + 0.035 * hash21(vec2(id.y + 0.9, k + 2.0));
        float ring = exp(-pow((dm - rm) / wdt, 2.0));
        float amp = 0.25 + 0.75 * hash21(vec2(k + 4.0, id.x - id.y + float(L)));
        acc += ring * pow(1.0 - age / life, 1.5) * 0.45 * amp;
      }
    }
  }
  return acc;
}

void main() {
  // Tiefe unter Wasser aus der Bathymetrie (R = Tiefe / 8 m, 0 = Land).
  vec2 buv = (vRest + 200.0) / 400.0;
  float depth = texture2D(uBathy, buv).r * 8.0;
  float deepMix = smoothstep(0.2, 3.2, depth);
  float shoreMask = smoothstep(0.0, 0.35, depth) * (1.0 - smoothstep(0.3, 1.9, depth));
  // Seemitte: tieferer, dunklerer Wasserton (ab ca. 2.5 m Tiefe)
  float centreK = smoothstep(2.5, 6.0, depth);

  // --- Normale: Hauptwellen + feine Oktaven + Rausch-Normal-Map -----------
  float nearF = 1.0 - smoothstep(40.0, 140.0, vCamDist);
  // Hochfrequente Anteile verschwinden früh mit der Distanz (sonst Moiré/Ringe durch Aliasing)
  float fineF = 1.0 - smoothstep(9.0, 42.0, vCamDist);
  float noiseF = 1.0 - smoothstep(16.0, 70.0, vCamDist);
  // Domain-Warp: bricht die gleichmäßigen Streifen der Richtungswellen auf
  vec2 warp = vec2(snoise(vRest * 0.021 + vec2(uTime * 0.012, 0.0)), snoise(vRest * 0.021 + vec2(4.7, 1.3 - uTime * 0.01)));
  vec2 pw = vRest + warp * 4.5;
  // Hauptwellen weicher (Steigung halbiert), Sekundärwellen mit längerer Wellenlänge.
  vec2 G = waveGrad(pw, uTime, 4, 30.0, 0.055 * uAmp, 0.6, 0.6, 0.55, -0.825);
  G += waveGrad(pw * 0.6, uTime * 1.07, 2, 13.0, 0.009 * uAmp, 0.7, 0.7, 0.9, 0.6) * (0.6 + 0.4 * warp.x);
  float fineAmp = 0.0045 * (0.5 + 0.9 * uWind + 0.6 * uRain);
  G += waveGrad(pw, uTime, uFine, 7.3, fineAmp, 0.8, 0.8, 2.39996, 0.0) * fineF;
  if (uNoise > 0) {
    // Große, weiche Skala und geringe Amplitude: keine sichtbaren Ringe oder Maserung.
    vec2 q1 = vRest * 0.19 + uWindDir * uTime * 0.03;
    G += noiseGrad(q1) * 0.0035 * (0.5 + 0.8 * uWind) * noiseF;
  }
  if (uNoise > 1) {
    vec2 q2 = vRest * 0.42 + vec2(-uTime * 0.04, uTime * 0.03);
    G += noiseGrad(q2) * 0.0013 * noiseF * (0.8 + 0.6 * uRain);
  }
  vec3 N = normalize(vec3(-G.x, 1.0, -G.y));

  // --- Blickrichtung, Fresnel (Schlick) ----------------------------------
  vec3 V = normalize(cameraPosition - vWorld);
  float NdV = clamp(dot(N, V), 0.0, 1.0);
  // Fresnel etwas zurückgenommen: sonst wird die Fläche bei flachem Blick milchig-hell.
  float F = 0.02 + 0.42 * pow(1.0 - NdV, 5.0);

  // --- Spiegelung: planare Reflexion oder prozeduraler Himmel -------------
  vec3 R = reflect(-V, N);
  vec3 refl = skyColor(vec3(R.x, abs(R.y), R.z));
  if (uReflOn > 0.5) {
    vec2 ruv = vRefl.xy / max(vRefl.w, 0.0001);
    ruv += N.xz * 0.045;
    ruv = clamp(ruv, vec2(0.001), vec2(0.999));
    vec4 rt = texture2D(uRefl, ruv);
    // Abdeckung binär: Alpha-to-Coverage-Laub schreibt gebrochenes Alpha (ohne MSAA), die Farbe ist trotzdem gültig
    refl = mix(refl, rt.rgb, smoothstep(0.0, 0.04, rt.a));
  }
  // Nacht: Spiegelung der dunklen Himmelsfarbe gedämpft, damit die Schlieren nicht beleuchtet wirken.
  // Tag: stärkere Himmelsspiegelung (Spiegel-Anteil), Nacht gedämpft
  refl *= mix(0.92, 0.34, uNight);
  refl += vec3(uFlash * 0.45);

  // --- Körperfarbe nach Tiefe ---------------------------------------------
  vec3 body = mix(uShallow, uDeep, deepMix);
  body = mix(body, body * vec3(0.55, 0.8, 0.95), centreK);
  // Uferzone: weicher Übergang vom Land über hellen Kies-/Sandgrund zum Wasser (kein dunkler Streifen)
  float shoreTint = (1.0 - smoothstep(0.0, 1.6, depth)) * 0.5;
  body = mix(body, vec3(0.33, 0.42, 0.40) * (0.75 + 0.35 * uLight), shoreTint);
  body *= 0.12 + 0.88 * uLight;

  // --- Sonnen-/Mondglitzer (Blinn-Phong) ---------------------------------
  // Sonnen- bzw. Mondrichtung (nachts ist sunDir die Mondrichtung): Kern plus breiter Pfad.
  vec3 H = normalize(uSunDir + V);
  float nh = max(dot(N, H), 0.0);
  // Weicherer Glanzkern und schwächerer Feinanteil: sonst zeichnen die Normalenkonturen helle Linien ins Nahwasser.
  // Kern und Hof gedämpft: Glitzer bleibt Akzent statt weißer Fläche
  float glit = pow(nh, 260.0) * 0.85 + pow(nh, 40.0) * 0.05;
  // Mondpfad: breiter, gedämpfter Streifen unter dem Mond (nur bei Nacht).
  float moonPath = (pow(nh, 90.0) * 0.55 + pow(nh, 14.0) * 0.05) * uNight;
  vec3 glitter = uSunCol * (glit * uGlitter * (1.0 - 0.6 * uStorm) * (0.2 + 0.4 * fineF) + moonPath * (1.0 - 0.6 * uStorm) * (0.5 + 0.5 * fineF));

  // --- Ufer-Schaum (Band an der Wasserlinie, aufgebrochen) und Schaumkronen ---
  float shoreFoam = 0.0;
  if (depth < 0.9) {
    vec2 fp = vRest;
    // Gedrehte und versetzte Koordinaten: das Aufbrechen wirkt nicht kachelig
    vec2 fr = vec2(fp.x * 0.8660 - fp.y * 0.5, fp.x * 0.5 + fp.y * 0.8660) + vec2(12.3, -4.1);
    float warp = snoise(fr * 0.35 + vec2(uTime * 0.05, 0.0));
    float w1 = snoise(fr * 0.95 + vec2(uTime * 0.12, -uTime * 0.07) + 2.5 * warp);
    float w2 = snoise(fp * 2.1 + vec2(-uTime * 0.09, uTime * 0.05) + 3.7);
    float breakup = smoothstep(-0.45, 0.55, 0.6 * w1 + 0.4 * w2);
    // Halbe Breite (Band bis ca. 0.22 m Tiefe), weicher Ausklang zur Mitte, Deckkraft max. 0.35
    // Nur schmaler Streifen direkt an der Wasserlinie (ca. 0.12 m Tiefe)
    float band = smoothstep(0.0, 0.03, depth) * (1.0 - smoothstep(0.05, 0.4, depth));
    shoreFoam = band * breakup * breakup * 0.28;
    // Nacht: Ufer-Glanz (Caustic-Äquivalent) um ca. 40 % schwächer
    shoreFoam *= 1.0 - 0.4 * uNight;
  }
  float whitecap = 0.0;
  if (uWind > 0.45 || uStorm > 0.2) {
    // Schaumkronen als Streifen in Windrichtung (Koordinaten im Windsystem).
    vec2 perp = vec2(-uWindDir.y, uWindDir.x);
    vec2 wq = vec2(dot(vRest, uWindDir), dot(vRest, perp));
    // Niedrigere Frequenz, zweite Oktave schwächer: Gischt als weiche Flocken statt Pixelraster
    float cn = 0.75 * snoise(vec2(wq.x * 0.42 - uTime * 0.5, wq.y * 1.1))
             + 0.25 * snoise(vec2(wq.x * 0.9 - uTime * 0.8, wq.y * 2.0 + 3.1));
    float th = mix(0.7, 0.25, clamp((uWind - 0.45) / 0.5, 0.0, 1.0)) - 0.12 * uStorm;
    float windK = max(smoothstep(0.45, 0.8, uWind), uStorm);
    // Schaum nur auf Wellenkämmen (Auslenkung nach oben aus den Gerstner-Wellen).
    float crest = smoothstep(0.02, 0.14 + 0.08 * uStorm, vWorld.y);
    // Weicher Übergang (Maske 0.4 breit) statt harter Kante
    whitecap = smoothstep(th, th + 0.4, cn) * windK * crest * nearF;
  }
  // Sturm-Schaumfelder: großflächige Flecken, nur leicht und auf Kämmen.
  float stormFoam = 0.0;
  if (uStorm > 0.05) {
    // Gedrehte und versetzte Felder mit Noise-Breakup: keine sichtbare Kachelung
    vec2 sr = vec2(vRest.x * 0.7071 + vRest.y * 0.7071, -vRest.x * 0.7071 + vRest.y * 0.7071) + vec2(31.0, 7.0);
    float sp = snoise(sr * 0.03 + vec2(uTime * 0.02, -uTime * 0.015));
    float sb = snoise(sr * 0.2 - vec2(uTime * 0.06, 0.0));
    float sx = snoise(vRest * 0.61 + vec2(uTime * 0.11, 2.0));
    // Feiner Aufbruch der Ränder: verhindert zellenartige, scharf begrenzte Blobs
    float sf = snoise(vRest * 1.9 + vec2(-uTime * 0.17, uTime * 0.12) + 5.3);
    float crestS = smoothstep(0.04, 0.2, vWorld.y);
    // Breites, weiches Band (0.12..0.8) statt harter Stufe; Feinanteil streut den Rand
    float sn = sp + 0.2 * sb + 0.15 * sx + 0.12 * sf;
    float sEdge = smoothstep(0.0, 0.95, sn);
    // Zerfaserung: feine Noise-Schwelle löst die Felder in Fetzen auf, dazu Schleier in Windrichtung
    float fray = smoothstep(-0.15, 0.75, sf + 0.45 * sx + 0.25 * sb);
    float streak = 0.75 + 0.25 * snoise(vec2(dot(vRest, uWindDir) * 0.8 - uTime * 0.9, dot(vRest, vec2(-uWindDir.y, uWindDir.x)) * 3.0));
    stormFoam = sEdge * fray * streak * uStorm * crestS * nearF;
  }
  float foam = clamp(shoreFoam + whitecap * 0.7 + stormFoam * 0.35, 0.0, 1.0);

  // --- Regen-Ringe ---------------------------------------------------------
  float rings = rainRings(vRest, uTime, uRain) * nearF;

  // --- Zusammensetzen (physikalisch motiviert) ------------------------------
  // Trübung nach Beer-Lambert: Weglänge des Blicks durch das Wasser bis zum Grund.
  // Steiler Blick am Steg: kurzer Weg, Grund und Fische sichtbar. Flacher Blick in die Ferne:
  // langer Weg, das Wasser wird zum dunklen, deckenden Körper.
  float viewSin = max(normalize(cameraPosition - vWorld).y, 0.025);
  float optical = depth / viewSin;
  float opacity = 1.0 - exp(-0.32 * optical);
  opacity = max(opacity, smoothstep(25.0, 90.0, vCamDist));
  // Spiegelanteil: Schlick bis 1.0, nur leicht gedeckelt (sonst milchig bei sehr flachem Blick).
  float Fm = clamp(F * 1.7 + 0.03, 0.0, 0.74) * (1.0 - 0.35 * uNight);
  // Vormultiplizierte Farbe: Spiegelung + gedämpfter Körper; Alpha = was den Grund verdeckt.
  vec3 pre = refl * Fm + body * (1.0 - Fm) * opacity + glitter;
  float alpha = Fm + (1.0 - Fm) * opacity;
  vec3 col = pre / max(alpha, 0.001);
  col = mix(col, uFoamCol * (0.35 + 0.65 * uLight), foam);
  col += vec3(rings) * (0.07 + 0.3 * uLight) * vec3(0.8, 0.88, 1.0);
  // Ferner See: dezenter Dunst zur Horizontfarbe (Luftperspektive), Spiegelung bleibt sichtbar.
  float farVar = 0.5 + 0.5 * snoise(vRest * 0.03 + vec2(uTime * 0.01, -uTime * 0.007) + 9.1);
  vec3 farCol = (uSkyHor * 0.9 + vec3(0.035, 0.05, 0.075) * uNight) * (0.92 + 0.16 * farVar);
  col = mix(col, farCol, smoothstep(60.0, 190.0, vCamDist) * 0.35);

  alpha = clamp(max(alpha, foam * 0.95), 0.0, 1.0);
  alpha *= 1.0 - smoothstep(${FADE_START.toFixed(1)}, ${FADE_END.toFixed(1)}, vRad);

  gl_FragColor = vec4(col, alpha);
}
`;

// ---------------------------------------------------------------------------
// Helfer
// ---------------------------------------------------------------------------

const DAY = {
  zen: new THREE.Color('#0b43ad'),
  hor: new THREE.Color('#d2dfdc'),
  sun: new THREE.Color('#fff1d8'),
};
const DUSK = {
  zen: new THREE.Color('#4b4f86'),
  hor: new THREE.Color('#f5a77c'),
  sun: new THREE.Color('#ffb27a'),
};
const NIGHT = {
  zen: new THREE.Color('#050916'),
  hor: new THREE.Color('#1a2644'),
  sun: new THREE.Color('#7f9bd6'),
};
const OVERCAST = new THREE.Color('#8d969c');
// Sturmlicht: kühles, dunkles Blaugrau (Glitzer und Licht werden kälter)
const STORM_COOL = new THREE.Color('#8fa0b6');
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
// Stilles Gewässer: gedämpftes Grün-Grau am Ufer, dunkles Blau-Grau zur Tiefe
const SHALLOW = new THREE.Color('#2f7270');
const DEEP = new THREE.Color('#05263a');
const FOAM = new THREE.Color('#f2f7f9');

const tmpZen = new THREE.Color();
const tmpHor = new THREE.Color();
const tmpSun = new THREE.Color();

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _up = new THREE.Vector3();
const _size = new THREE.Vector2();
const _plane = new THREE.Plane();
const _normal = new THREE.Vector3();
const _origin = new THREE.Vector3();
const _clip = new THREE.Vector4();
const _q = new THREE.Vector4();
const _texM = new THREE.Matrix4();
const _clearCol = new THREE.Color();

function makeGeometry(segments: number): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(WATER_SIZE, WATER_SIZE, segments, segments);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

// ---------------------------------------------------------------------------
// Öffentliche API
// ---------------------------------------------------------------------------

/** Wasseroberfläche (Shader), Ufer-Schaum, Regen-Ringe, Spiegelung. */
export function createWater(
  scene: THREE.Scene,
  opts: { quality: Quality; bathymetry: THREE.DataTexture; envMap: THREE.Texture },
): Water {
  let quality: Quality = opts.quality;
  let params = PARAMS[quality];

  const reflectionRT = new THREE.WebGLRenderTarget(4, 4, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
  });
  const virtualCamera = new THREE.PerspectiveCamera();
  virtualCamera.layers.enable(REFLECT_ONLY_LAYER);

  const uniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uWind: { value: 0.1 },
    uAmp: { value: 0.8 },
    uWindDir: { value: new THREE.Vector2(1, 0) },
    uRain: { value: 0 },
    uStorm: { value: 0 },
    uFlash: { value: 0 },
    uLight: { value: 1 },
    uCloud: { value: 0 },
    uReflOn: { value: params.reflection ? 1 : 0 },
    uGlitter: { value: 1 },
    uNight: { value: 0 },
    uFine: { value: params.fineWaves },
    uNoise: { value: params.noiseLayers },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunCol: { value: new THREE.Color('#fff1d8') },
    uSkyZen: { value: new THREE.Color('#2c6cb3') },
    uSkyHor: { value: new THREE.Color('#c4dde9') },
    uShallow: { value: SHALLOW.clone() },
    uDeep: { value: DEEP.clone() },
    uFoamCol: { value: FOAM.clone() },
    uBathy: { value: opts.bathymetry },
    uRefl: { value: reflectionRT.texture },
    uTexMatrix: { value: new THREE.Matrix4() },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: true,
  });

  const mesh = new THREE.Mesh(makeGeometry(params.segments), material);
  mesh.position.y = WATER_Y;
  mesh.frustumCulled = false;
  mesh.name = 'water';
  scene.add(mesh);

  function applyQuality(q: Quality): void {
    quality = q;
    params = PARAMS[q];
    uniforms.uReflOn.value = params.reflection ? 1 : 0;
    uniforms.uFine.value = params.fineWaves;
    uniforms.uNoise.value = params.noiseLayers;
    const old = mesh.geometry;
    if (old.parameters?.widthSegments !== params.segments) {
      mesh.geometry = makeGeometry(params.segments);
      old.dispose();
    }
  }

  return {
    mesh,

    update(env: Env): void {
      uniforms.uTime.value = env.time;
      uniforms.uWind.value = env.wind;
      uniforms.uAmp.value = 0.65 + 1.15 * env.wind + 0.9 * env.storm;
      const wl = Math.hypot(env.windDir.x, env.windDir.y);
      if (wl > 0.01) (uniforms.uWindDir.value as THREE.Vector2).set(env.windDir.x / wl, env.windDir.y / wl);
      uniforms.uRain.value = env.rain;
      uniforms.uStorm.value = env.storm;
      uniforms.uFlash.value = env.flash;
      uniforms.uCloud.value = env.cloud;
      (uniforms.uSunDir.value as THREE.Vector3).copy(env.sunDir);

      const d = env.daylight;
      const dusk = env.dawnDusk;
      const overcast = Math.max(env.cloud * 0.7, env.storm) * 0.8;

      // Himmelsfarben (linear) aus Tageszeit, Dämmerung und Bewölkung.
      tmpZen.copy(NIGHT.zen).lerp(DAY.zen, d).lerp(DUSK.zen, dusk * 0.6);
      tmpHor.copy(NIGHT.hor).lerp(DAY.hor, d).lerp(DUSK.hor, dusk * 0.9);
      tmpZen.lerp(OVERCAST, overcast * 0.6);
      tmpHor.lerp(OVERCAST, overcast);
      // Sturm: Himmel deutlich dunkler und kälter (wie der Himmelsshader)
      const stormDark = 1 - 0.4 * clamp01(env.storm);
      tmpZen.multiplyScalar(stormDark);
      tmpHor.multiplyScalar(stormDark);
      (uniforms.uSkyZen.value as THREE.Color).copy(tmpZen);
      (uniforms.uSkyHor.value as THREE.Color).copy(tmpHor);

      // Nacht: Mondfarbe (sunDir = Mondrichtung) für den Glitzer, etwas kräftiger als zuvor.
      tmpSun.copy(NIGHT.sun).multiplyScalar(0.75).lerp(DAY.sun, d).lerp(DUSK.sun, dusk * 0.7);
      tmpSun.lerp(STORM_COOL, clamp01(env.storm) * 0.55);
      (uniforms.uSunCol.value as THREE.Color).copy(tmpSun);

      uniforms.uLight.value = Math.max(0.08, 0.06 + 0.94 * d) * (1 - 0.35 * env.cloud) * (1 - 0.45 * env.storm);
      // Sonnen-/Mondglitzer gedämpft: bei Nacht nur ein schmaler Mondpfad, keine hellen Flecken.
      uniforms.uGlitter.value = 0.25 + 0.45 * d;
      uniforms.uNight.value = Math.min(1, Math.max(0, 1 - d));
    },

    renderReflection(
      renderer: THREE.WebGLRenderer,
      scene: THREE.Scene,
      camera: THREE.PerspectiveCamera,
    ): void {
      if (!params.reflection) return;
      camera.updateMatrixWorld();
      const camPos = _v1.setFromMatrixPosition(camera.matrixWorld);
      if (camPos.y <= WATER_Y + 0.05) return;

      // Half-Res-Ziel an die Puffergröße koppeln.
      renderer.getDrawingBufferSize(_size);
      // Halbe Puffergröße, aber höchstens ca. 1024 px breit: die Spiegelung wird ohnehin von Wellen verzerrt.
      const rs = Math.min(0.5, 1024 / Math.max(1, _size.x));
      const w = Math.max(2, Math.floor(_size.x * rs));
      const h = Math.max(2, Math.floor(_size.y * rs));
      if (reflectionRT.width !== w || reflectionRT.height !== h) reflectionRT.setSize(w, h);

      // Virtuelle Kamera: Spiegelung an der Wasserebene y = WATER_Y.
      const mirrorY = 2 * WATER_Y;
      const dir = camera.getWorldDirection(_v2);
      const target = _v3.copy(camPos).add(dir);
      virtualCamera.position.set(camPos.x, mirrorY - camPos.y, camPos.z);
      _up.set(0, 1, 0).applyQuaternion(camera.quaternion);
      virtualCamera.up.set(_up.x, -_up.y, _up.z);
      virtualCamera.lookAt(_v4.set(target.x, mirrorY - target.y, target.z));
      virtualCamera.near = camera.near;
      virtualCamera.far = camera.far;
      virtualCamera.projectionMatrix.copy(camera.projectionMatrix);
      virtualCamera.updateMatrixWorld(true);

      // Oblique Nahebene (Lengyel): nur Geometrie oberhalb des Wassers.
      _normal.set(0, 1, 0);
      _origin.set(0, WATER_Y, 0);
      _plane.setFromNormalAndCoplanarPoint(_normal, _origin);
      _plane.applyMatrix4(virtualCamera.matrixWorldInverse);
      _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
      const pm = virtualCamera.projectionMatrix.elements;
      _q.x = (Math.sign(_clip.x) + pm[8]) / pm[0];
      _q.y = (Math.sign(_clip.y) + pm[9]) / pm[5];
      _q.z = -1.0;
      _q.w = (1.0 + pm[10]) / pm[14];
      _clip.multiplyScalar(2.0 / _clip.dot(_q));
      pm[2] = _clip.x;
      pm[6] = _clip.y;
      pm[10] = _clip.z + 1.0;
      pm[14] = _clip.w;

      // Projektion der Reflexion für den Wasser-Shader (Bias-Matrix).
      _texM.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
      _texM.multiply(virtualCamera.projectionMatrix);
      _texM.multiply(virtualCamera.matrixWorldInverse);
      (uniforms.uTexMatrix.value as THREE.Matrix4).copy(_texM);

      const prevTarget = renderer.getRenderTarget();
      const prevAutoUpdate = renderer.shadowMap.autoUpdate;
      const prevClearAlpha = renderer.getClearAlpha();
      renderer.getClearColor(_clearCol);
      mesh.visible = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(reflectionRT);
      renderer.render(scene, virtualCamera);
      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(_clearCol, prevClearAlpha);
      renderer.shadowMap.autoUpdate = prevAutoUpdate;
      mesh.visible = true;
    },

    setQuality(q: Quality): void {
      applyQuality(q);
    },

    dispose(): void {
      scene.remove(mesh);
      mesh.geometry.dispose();
      material.dispose();
      reflectionRT.dispose();
    },
  };
}
