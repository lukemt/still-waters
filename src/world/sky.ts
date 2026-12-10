// Himmel: prozeduraler Dome (Gradient, Sonne/Mond, Sterne, Wolken), Licht und Umgebungs-Cubemap.
import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import type { Env, Quality } from '../core/types';

export interface Sky {
  update(env: Env): void;
  sunLight: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  envMap: THREE.Texture;
  skyColorAt(dir: THREE.Vector3): THREE.Color;
  /** Zusatz: Schattenauflösung zur Laufzeit wechseln. */
  setQuality(q: Quality): void;
  dispose(): void;
}

const DOME_RADIUS = 700;
const ENV_REFRESH_SEC = 1.0;
const SHADOW_HALF = 60; // Schattenbox ca. 120 m

// Palette in sRGB (0..1), direkt an den Shader gegeben (dort ohne Farbraumwandlung).
type V3 = THREE.Vector3;
function hex(h: number): V3 {
  return new THREE.Vector3(((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255);
}
const PAL = {
  day: { zen: hex(0x0b43ad), hor: hex(0xd2dfdc), ground: hex(0x77806c), glow: hex(0xfff0cc), sun: hex(0xfff4dc), cLit: hex(0xfffaf0), cDark: hex(0x8e9aaa) },
  dusk: { zen: hex(0x2b3166), hor: hex(0xff9a5a), ground: hex(0x3a2c2e), glow: hex(0xff9050), sun: hex(0xffa868), cLit: hex(0xffc08c), cDark: hex(0x5a4a66) },
  night: { zen: hex(0x03050f), hor: hex(0x141d3a), ground: hex(0x080c14), glow: hex(0x1d2a4e), sun: hex(0xc9d8ff), cLit: hex(0x22304f), cDark: hex(0x060912) },
};
const RAIN_CLOUD = hex(0x6a727e);
const RAIN_HOR = hex(0x8c949d);

type Palette = { zen: V3; hor: V3; ground: V3; glow: V3; sun: V3; cLit: V3; cDark: V3 };
const PAL_KEYS = ['zen', 'hor', 'ground', 'glow', 'sun', 'cLit', 'cDark'] as const;

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSun;
uniform vec3 uMoon;
uniform vec3 uZen;
uniform vec3 uHor;
uniform vec3 uGround;
uniform vec3 uGlow;
uniform vec3 uCLit;
uniform vec3 uCDark;
uniform float uDay;
uniform float uNight;
uniform float uStarVis;
uniform float uDusk;
uniform float uSunVis;
uniform float uCloud;
uniform float uRain;
uniform float uStorm;
uniform float uFlash;
uniform vec2 uWind;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm5(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.3);
    a *= 0.5;
  }
  return s / 0.96875;
}
float fbm4(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.3);
    a *= 0.5;
  }
  return s / 0.9375;
}

void main() {
  vec3 d = normalize(vDir);
  float h = d.y;

  // Gradient: Zenit -> Horizont, darunter Boden-Dunst
  vec3 col = mix(uHor, uZen, pow(clamp(h, 0.0, 1.0), 0.55));
  if (h < 0.0) col = mix(uHor, uGround, smoothstep(0.0, 0.14, -h));
  // Horizontband: bei Dämmerung breit und warm (Rosé/Orange), am Tag dezent
  col += uGlow * exp(-h * h * 30.0) * (0.10 + 0.5 * uDusk);
  col = mix(col, uSun * 1.05, exp(-h * h * 24.0) * uDusk * 0.5);
  // Dämmerung: warmes Orange-Rosa am Horizont, breiter Verlauf wie beim Sonnenuntergang
  vec3 rose = vec3(0.98, 0.46, 0.5);
  col += mix(uGlow, rose, 0.55) * exp(-h * h * 14.0) * uDusk * 0.32;
  col += vec3(0.99, 0.6, 0.36) * (1.0 - smoothstep(0.0, 0.1, h)) * smoothstep(-0.12, 0.0, h) * uDusk * 0.12;

  // Sonnen-/Mondglanz: Winkelabstand th zur Lichtquelle, exponentiell abfallendes Glühen,
  // heißer Kern in der Mitte, weiter Hof (Dämmerung)
  float sd = clamp(dot(d, uSunDir), -1.0, 1.0);
  float th = acos(sd);
  float sunK = uSunVis;
  col += uGlow * exp(-th / (0.16 + 0.1 * uDusk)) * (0.035 + 0.1 * uDusk) * sunK;
  col += uGlow * exp(-th / 0.035) * (0.22 + 0.3 * uDusk) * sunK;
  col += uSun * exp(-th / 0.012) * 0.9 * mix(0.6, 1.0, uDay) * sunK;
  col += mix(uGlow, uSun, uDay) * exp(-th / 0.085) * (0.035 + 0.09 * uDay) * sunK;
  // Weiter Halo (Lichtschleier um die Sonne, sanfter Exp-Abfall ueber ~10 Grad)
  col += mix(uGlow, uSun, uDay * 0.6) * exp(-th / 0.26) * (0.012 + 0.07 * uDay + 0.05 * uDusk) * sunK;

  // Scheibe: Sonne am Tag und in der Dämmerung, Mond bei Nacht (uSunDir ist nachts die Mondrichtung)
  // Nacht: Mond ~1.2 Grad Radius; Tag: Sonne ~1.6 Grad. Weicher Rand (Limb-Verlauf) statt harter Stufe.
  float discR = mix(0.0210, 0.0276, uDay);
  // Engerer Scheibenrand (AA-Breite ~4 % des Radius): klare Kante statt verwaschener Fläche
  float disc = (1.0 - smoothstep(discR * 0.84, discR * 1.04, th)) * sunK;
  vec3 moonTex = uMoon * (0.86 + 0.18 * fbm4(d.xz * 80.0 + d.y * 20.0));
  vec3 sunTex = mix(uSun * 1.0, vec3(1.0, 0.97, 0.9) * 0.95, uDay * (1.0 - 0.6 * uDusk));
  vec3 discCol = mix(moonTex * 1.05, sunTex, smoothstep(0.05, 0.5, uDay));
  // Rand leicht heller (Limb), Mitte etwas heißer
  discCol *= 1.0 + 0.12 * smoothstep(discR * 0.6, discR, th) * (1.0 - uNight * 0.5);
  // Tagsonne: HDR-Kern (über 1.0, wird zu Weiß geklemmt und vom Bloom aufgefangen), Rand bleibt warm
  float sunCore = 1.0 - clamp(th / discR, 0.0, 1.0);
  discCol *= mix(1.0, 1.0 + 2.4 * sunCore * sunCore, uDay * (1.0 - uNight));
  col = mix(col, discCol, disc);

  // Sterne und Milchstraße
  if (uStarVis > 0.01 && h > -0.02) {
    vec3 g = d * 240.0;
    vec3 cell = floor(g);
    float rnd = hash13(cell);
    // Sternendichte schwankt regional (weiche Wolkenfelder aus Rauschen)
    float dens = vnoise(d.xz * 2.2 + vec2(40.0, 13.0) + d.y * 2.0);
    float thr = mix(0.9928, 0.9984, smoothstep(0.2, 0.8, dens));
    float starMask = step(thr, rnd);
    float dist = length(fract(g) - 0.5);
    float s = smoothstep(0.42, 0.0, dist) * starMask;
    float tw = 0.7 + 0.3 * sin(uTime * (1.2 + rnd * 4.0) + rnd * 60.0);
    float bright = 0.45 + 0.55 * fract(rnd * 97.0);
    col += vec3(0.82, 0.88, 1.0) * s * tw * bright * uStarVis * smoothstep(-0.02, 0.2, h) * 1.6;
    float mw = exp(-pow(dot(d, normalize(vec3(0.55, 0.25, 0.8))) * 4.0, 2.0));
    col += vec3(0.075, 0.09, 0.13) * mw * (0.35 + fbm4(d.xz * 5.0 + 3.0)) * uStarVis;
  }

  // Wolken: fBm auf der Kuppel, Kanten zur Sonne hin beleuchtet
  if (uCloud > 0.01 && h > 0.01) {
    vec2 cuv = d.xz / (h + 0.18) * 1.4 + uWind * uTime * 0.008;
    // Domain-Warp: Wolkenkanten geschwungen statt gleichförmiger Blasen
    vec2 wq = cuv + 0.55 * vec2(vnoise(cuv * 0.5 + 3.1), vnoise(cuv * 0.5 - 7.7));
    // Verteilung über den Himmel: großflächige Felder mit Lücken (Wolkenmaske)
    float field = vnoise(cuv * 0.33 + vec2(11.0, 4.0));
    float n = fbm5(wq);
    float cov = mix(0.7, 0.28, clamp(uCloud, 0.0, 1.0)) - uStorm * 0.16 - (field - 0.5) * 0.24;
    // Harter Kontrast zwischen Wolke und Lücke
    float dens = smoothstep(cov, cov + 0.1, n);
    if (dens > 0.001) {
      vec2 lightOff = normalize(uSunDir.xz + vec2(1e-4)) * 0.06;
      float n2 = fbm4(wq + lightOff);
      // Lichtseite zur Sonne, Schattenseite dahinter (stärkerer Kontrast)
      float lit = clamp(0.5 + (n - n2) * 7.0, 0.0, 1.0);
      // Schatten-Unterseite: dichte Kerne und die sonnenabgewandte Seite werden dunkler
      float belly = smoothstep(0.0, 0.25, n - cov);
      vec3 cc = mix(uCDark * 0.78, uCLit, lit * 0.9 + 0.1);
      cc *= 1.0 - 0.3 * belly * (1.0 - lit);
      cc = mix(cc, uSun * 1.1, pow(sd, 4.0) * 0.5 * uSunVis);
      cc *= 1.0 - uStorm * 0.35;
      // Sturm: dunkelgraue Wolkendecke, Lichtkanten nur schwach
      vec3 stormCC = vec3(0.16, 0.18, 0.22) * (0.8 + 0.35 * lit);
      cc = mix(cc, stormCC, uStorm * 0.8);
      cc += vec3(0.86, 0.9, 1.0) * uFlash * (0.3 + 0.5 * lit);
      float fade = smoothstep(0.01, 0.2, h);
      // Deckung an Bewölkung und Sturm gekoppelt: sichtbare Wolkenfelder statt Dunst
      float a = dens * fade * clamp(0.12 + uCloud * 0.95 + uStorm * 0.35, 0.0, 1.0);
      col = mix(col, cc, a);
    }
  }

  // Geschlossene Decke bei Regen und Sturm: gleichmäßiger grauer Schleier, keine blauen Löcher
  float veil = smoothstep(0.01, 0.3, h) * clamp((uCloud - 0.45) * 2.2, 0.0, 1.0) * 0.6;
  col = mix(col, uCDark * (0.92 + 0.12 * uFlash), veil);

  // Gewitter und Regen: Himmel deutlich abdunkeln, leicht kühl
  col *= 1.0 - 0.10 * uRain - 0.42 * uStorm;
  col = mix(col, col * vec3(0.78, 0.86, 1.0), uStorm * 0.5);

  // Blitz erhellt den ganzen Himmel kurz
  col += vec3(0.62, 0.68, 0.82) * uFlash * 0.5;

  // Klarer Tag: Zenit etwas satter und tiefer blau (gegen graues Flachbild), nur ohne Wolken und Regen
  float satK = (1.0 - clamp(uCloud, 0.0, 1.0)) * smoothstep(0.0, 0.6, h) * uDay * (1.0 - uRain);
  float lumS = dot(col, vec3(0.299, 0.587, 0.114));
  col = max(mix(vec3(lumS), col, 1.0 + 0.3 * satK), vec3(0.0));

  // Regen: entsättigt, grauer Dunst am Horizont
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(lum), uRain * 0.3);
  col = mix(col, uHor * 0.85 + 0.06, uRain * 0.18 * smoothstep(0.35, 0.0, h));

  // Palette ist sRGB; der Render-Target ist linear und OutputPass kodiert zurück nach sRGB.
  col = pow(max(col, vec3(0.0)), vec3(2.2));
  gl_FragColor = vec4(col, 1.0);
}
`;

const HDRI_FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform sampler2D uMap;
void main() {
  vec3 d = normalize(vDir);
  vec2 uv = vec2(atan(d.z, d.x) / 6.2831853 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.1415927 + 0.5);
  gl_FragColor = vec4(texture2D(uMap, uv).rgb, 1.0);
}
`;

/** Lädt eine .hdr-Umgebung (equirectangular). Liefert null, wenn die Datei fehlt. */
export function loadHdri(url: string): Promise<THREE.Texture | null> {
  return new Promise((resolve) => {
    try {
      new RGBELoader().load(
        url,
        (tex) => {
          tex.mapping = THREE.EquirectangularReflectionMapping;
          resolve(tex);
        },
        undefined,
        () => resolve(null),
      );
    } catch {
      resolve(null);
    }
  });
}

export function createSky(
  scene: THREE.Scene,
  opts: { quality: Quality; hdri?: THREE.Texture },
): Sky {
  const uniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSun: { value: PAL.day.sun.clone() },
    uMoon: { value: PAL.night.sun.clone() },
    uZen: { value: PAL.day.zen.clone() },
    uHor: { value: PAL.day.hor.clone() },
    uGround: { value: PAL.day.ground.clone() },
    uGlow: { value: PAL.day.glow.clone() },
    uCLit: { value: PAL.day.cLit.clone() },
    uCDark: { value: PAL.day.cDark.clone() },
    uDay: { value: 1 },
    uNight: { value: 0 },
    uStarVis: { value: 0 },
    uDusk: { value: 0 },
    uSunVis: { value: 1 },
    uCloud: { value: 0 },
    uRain: { value: 0 },
    uStorm: { value: 0 },
    uFlash: { value: 0 },
    uWind: { value: new THREE.Vector2(1, 0) },
  };

  const skyMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  const domeGeo = new THREE.SphereGeometry(DOME_RADIUS, 48, 24);
  const dome = new THREE.Mesh(domeGeo, skyMat);
  dome.name = 'sky';
  dome.renderOrder = -1000;
  dome.frustumCulled = false;
  scene.add(dome);

  // Eigene Szene nur für die Umgebungs-Cubemap (Himmel im Ursprung)
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(domeGeo, skyMat));

  // HDRI-Variante: Cubemap einmal aus dem HDRI erzeugen
  const hdriScene = new THREE.Scene();
  let hdriMat: THREE.ShaderMaterial | null = null;
  if (opts.hdri) {
    hdriMat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: opts.hdri } },
      vertexShader: VERT,
      fragmentShader: HDRI_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
    });
    hdriScene.add(new THREE.Mesh(domeGeo, hdriMat));
  }

  // Stabile Umgebungs-Cubemap (gleiche Textur-Instanz über alle Aktualisierungen)
  const cubeRT = new THREE.WebGLCubeRenderTarget(256, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  const cubeCam = new THREE.CubeCamera(0.5, 1500, cubeRT);

  // Licht
  const sunLight = new THREE.DirectionalLight(0xfff1d8, 2.8);
  sunLight.castShadow = true;
  const mapSize = opts.quality === 'high' ? 2048 : 1024;
  sunLight.shadow.mapSize.set(mapSize, mapSize);
  const sc = sunLight.shadow.camera;
  sc.left = -SHADOW_HALF;
  sc.right = SHADOW_HALF;
  sc.top = SHADOW_HALF;
  sc.bottom = -SHADOW_HALF;
  sc.near = 1;
  sc.far = 360;
  sc.updateProjectionMatrix();
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.04;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemi = new THREE.HemisphereLight(0xbcd3e6, 0x3d4a33, 0.9);
  scene.add(hemi);

  // Luftperspektive: Ferne Berge und Vegetation mischen sich zur Horizontfarbe
  const haze = new THREE.Fog(0xbcdbeb, 170, 950);
  scene.fog = haze;

  const mixed = new THREE.Vector3();
  const fogTmp = new THREE.Vector3();
  let lastEnvTime = -1e9;
  let hdriBaked = false;

  function paletteAt(env: Env, out: Palette) {
    const dayK = clamp01(env.daylight) * (1 - 0.55 * clamp01(env.dawnDusk));
    const duskK = clamp01(env.dawnDusk) * 0.95;
    for (const key of PAL_KEYS) {
      const base = mixed.copy(PAL.night[key]).lerp(PAL.day[key], dayK);
      out[key].copy(base).lerp(PAL.dusk[key], duskK);
    }
    // Regen und Gewitter: Wolken grau, Himmel dunstig
    const r = clamp01(env.rain);
    out.cDark.lerp(RAIN_CLOUD, r * 0.6 + env.storm * 0.2);
    out.hor.lerp(RAIN_HOR, r * 0.45);
    out.zen.lerp(RAIN_CLOUD, r * 0.25);
  }
  const pal: Palette = {
    zen: PAL.day.zen.clone(),
    hor: PAL.day.hor.clone(),
    ground: PAL.day.ground.clone(),
    glow: PAL.day.glow.clone(),
    sun: PAL.day.sun.clone(),
    cLit: PAL.day.cLit.clone(),
    cDark: PAL.day.cDark.clone(),
  };

  function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  /** CPU-Spiegel des Himmels am Horizont (h = 0), sRGB: Horizontglühen, Regen- und Sturm-Dunkelung, Entsättigung. */
  function horizonFog(env: Env, out: V3): V3 {
    const rain = clamp01(env.rain);
    const storm = clamp01(env.storm);
    const dusk = clamp01(env.dawnDusk);
    out.copy(pal.hor);
    out.addScaledVector(pal.glow, 0.1 + 0.5 * dusk);
    out.multiplyScalar(1 - 0.1 * rain - 0.42 * storm);
    out.x *= 1 - 0.072 * storm;
    out.y *= 1 - 0.048 * storm;
    const lum = out.x * 0.299 + out.y * 0.587 + out.z * 0.114;
    out.lerp(new THREE.Vector3(lum, lum, lum), rain * 0.3);
    out.lerp(new THREE.Vector3(pal.hor.x * 0.85 + 0.06, pal.hor.y * 0.85 + 0.06, pal.hor.z * 0.85 + 0.06), rain * 0.18);
    return out;
  }

  function smooth(a: number, b: number, x: number): number {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }

  // Temporäre Objekte für skyColorAt (keine Allokation pro Aufruf)
  const skyTmpC = new THREE.Vector3();
  const skyOut = new THREE.Color();

  /** CPU-Näherung der Himmelsfarbe in Richtung dir (für Wasser, Fische, Effekte). */
  function skyColorAt(dir: THREE.Vector3): THREE.Color {
    const h = dir.y;
    const c = skyTmpC.copy(pal.hor).lerp(pal.zen, Math.pow(clamp01(h), 0.42));
    if (h < 0) c.copy(pal.hor).lerp(pal.ground, smooth(0, 0.14, -h));
    const sun = uniforms.uSunDir.value;
    const sd = Math.max(0, dir.x * sun.x + dir.y * sun.y + dir.z * sun.z);
    c.addScaledVector(pal.glow, Math.pow(sd, 5) * 0.42 * uniforms.uSunVis.value);
    return skyOut.setRGB(c.x, c.y, c.z, THREE.SRGBColorSpace);
  }

  const sunColorDay = new THREE.Color(0xfff1d8);
  const sunColorDusk = new THREE.Color(0xff9d5c);
  const moonColor = new THREE.Color(0x9fb4ff);
  const hemiSkyDay = new THREE.Color(0xbcd3e6);
  const hemiSkyNight = new THREE.Color(0x27365a);
  const hemiGroundDay = new THREE.Color(0x3d4a33);
  const hemiGroundNight = new THREE.Color(0x0d1119);
  const lightC = new THREE.Color();
  const stormLightC = new THREE.Color(0x9aabc4);
  const stormHemiC = new THREE.Color(0x7d8ea4);

  function bakeEnv(renderer: THREE.WebGLRenderer, scene2: THREE.Scene) {
    cubeCam.position.set(0, 0, 0);
    cubeCam.update(renderer, scene2);
  }

  const envMapTex = cubeRT.texture;

  return {
    sunLight,
    hemi,
    envMap: envMapTex,
    skyColorAt,
    update(env: Env) {
      const sunDir = env.sunDir;
      uniforms.uTime.value = env.time;
      uniforms.uSunDir.value.copy(sunDir).normalize();
      uniforms.uDay.value = clamp01(env.daylight);
      uniforms.uNight.value = 1 - clamp01(env.daylight);
      // Sterne erst nach Ende der Dämmerung, weicher Fade (daylight 0.16 .. 0.02)
      uniforms.uStarVis.value = 1 - smooth(0.02, 0.16, clamp01(env.daylight));
      uniforms.uDusk.value = clamp01(env.dawnDusk);
      uniforms.uSunVis.value = smooth(-0.06, 0.02, sunDir.y);
      // Regen und Gewitter: Wolkendecke geschlossen
      uniforms.uCloud.value = clamp01(Math.max(env.cloud, env.rain * 0.9, env.storm));
      uniforms.uRain.value = clamp01(env.rain);
      uniforms.uStorm.value = clamp01(env.storm);
      uniforms.uFlash.value = clamp01(env.flash);
      uniforms.uWind.value.set(env.windDir.x, env.windDir.y);

      paletteAt(env, pal);
      uniforms.uZen.value.copy(pal.zen);
      uniforms.uHor.value.copy(pal.hor);
      // Nebel = Horizontfarbe des Himmels (gleiche Kette wie im Shader bei h = 0), damit Dunst nie heller ist als der Himmel
      horizonFog(env, fogTmp);
      haze.color.setRGB(fogTmp.x, fogTmp.y, fogTmp.z, THREE.SRGBColorSpace);
      const fogK = clamp01(env.rain * 0.8 + env.storm * 0.4);
      haze.near = 170 * (1 - 0.55 * fogK);
      haze.far = 950 * (1 - 0.65 * fogK);
      uniforms.uGround.value.copy(pal.ground);
      uniforms.uGlow.value.copy(pal.glow);
      uniforms.uSun.value.copy(pal.sun);
      uniforms.uCLit.value.copy(pal.cLit);
      uniforms.uCDark.value.copy(pal.cDark);
      uniforms.uMoon.value.copy(PAL.night.sun);

      // Kuppel folgt der Kamera (Himmel wirkt unendlich weit weg)
      dome.position.copy(env.camera.position);

      // Sonnenlicht: Schattenbox folgt dem Spieler, Texel-Snapping gegen Flimmern
      const texel = (SHADOW_HALF * 2) / mapSize;
      const cx = Math.round(env.camera.position.x / texel) * texel;
      const cz = Math.round(env.camera.position.z / texel) * texel;
      sunLight.target.position.set(cx, 0, cz);
      sunLight.target.updateMatrixWorld();
      sunLight.position.set(cx + sunDir.x * 160, sunDir.y * 160, cz + sunDir.z * 160);
      sunLight.updateMatrixWorld();

      // Tageslicht: bei Sonnenauf-/untergang fast so stark wie am Tag, nur wärmer
      const sunUp = uniforms.uSunVis.value;
      const duskK = clamp01(env.dawnDusk);
      const warm = Math.max(clamp01(env.daylight), duskK * 0.9);
      lightC.copy(sunColorDay).lerp(sunColorDusk, duskK * 0.9);
      if (env.daylight < 0.5) lightC.lerp(moonColor, 1 - env.daylight * 2);
      // Sturm: Licht deutlich dunkler und kälter
      const stormK = clamp01(env.storm);
      lightC.lerp(stormLightC, stormK * 0.55);
      sunLight.color.copy(lightC);
      const cloudDim = 1 - 0.4 * clamp01(env.cloud) * (env.rain > 0.5 ? 1 : 0.4);
      sunLight.intensity = (0.5 + 2.3 * warm) * (0.2 + 0.8 * sunUp) * cloudDim * (1 - 0.5 * stormK);

      hemi.color.copy(hemiSkyNight).lerp(hemiSkyDay, warm).lerp(stormHemiC, stormK * 0.6);
      hemi.groundColor.copy(hemiGroundNight).lerp(hemiGroundDay, warm);
      hemi.intensity = (0.2 + 0.5 * warm) * (1 - 0.45 * stormK);

      // Umgebungs-Cubemap: etwa 1x pro Sekunde neu
      const now = env.time;
      if (opts.hdri && hdriMat) {
        if (!hdriBaked) {
          bakeEnv(env.renderer, hdriScene);
          hdriBaked = true;
        }
      } else if (now - lastEnvTime >= ENV_REFRESH_SEC) {
        lastEnvTime = now;
        bakeEnv(env.renderer, envScene);
      }
    },
    setQuality(q: Quality) {
      const size = q === 'high' ? 2048 : 1024;
      if (sunLight.shadow.mapSize.x === size) return;
      sunLight.shadow.mapSize.set(size, size);
      sunLight.shadow.map?.dispose();
      sunLight.shadow.map = null;
    },
    dispose() {
      if (scene.fog === haze) scene.fog = null;
      scene.remove(dome, sunLight, sunLight.target, hemi);
      domeGeo.dispose();
      skyMat.dispose();
      hdriMat?.dispose();
      cubeRT.dispose();
      sunLight.shadow.dispose();
    },
  };
}
