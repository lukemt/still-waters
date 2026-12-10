import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { Env, Quality } from '../core/types';

export interface PostFX {
  render(env: Env): void;
  setSize(w: number, h: number, pixelRatio: number): void;
  setQuality(q: Quality): void;
  dispose(): void;
}

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** Screen-space-Lichtstrahlen: radialer Weichzeichner der hellen Bereiche zur Sonne. */
const GOD_RAYS_FRAGMENT = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uSunUV;
uniform float uStrength;
uniform vec3 uTint;
varying vec2 vUv;
void main() {
  vec4 base = texture2D(tDiffuse, vUv);
  if (uStrength < 0.001) {
    gl_FragColor = base;
    return;
  }
  // Radial vom projizierten Sonnenpunkt: jede Probe liegt auf der Strecke Pixel -> Sonne.
  // Jitter pro Pixel bricht Bänder auf; Gewicht fällt mit dem Abstand zur Sonne ab.
  vec2 toSun = uSunUV - vUv;
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  vec2 stepUv = toSun * (0.5 / 24.0);
  vec2 coord = vUv + stepUv * jitter;
  float illum = 1.0;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 24; i++) {
    coord += stepUv;
    vec3 s = texture2D(tDiffuse, clamp(coord, 0.0, 1.0)).rgb;
    float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
    // Weicher Schwellwert: nur helle Himmelsbereiche und die Sonne selbst streuen
    float w = smoothstep(1.1, 3.0, lum);
    acc += s * w * illum;
    illum *= 0.9;
  }
  acc /= 24.0;
  gl_FragColor = vec4(base.rgb + acc * uTint * uStrength * 0.2, base.a);
}
`;

/** Farbkorrektur (linearer HDR-Raum): Lift, Split-Toning, Sättigung. */
const GRADE_FRAGMENT = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uSat;
uniform float uGain;
uniform vec3 uShadowTint;
uniform vec3 uHighTint;
uniform vec3 uLift;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tDiffuse, vUv).rgb * uGain;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float hi = smoothstep(0.08, 0.9, l);
  c *= mix(uShadowTint, uHighTint, hi);
  float l2 = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l2), c, uSat);
  c += uLift * (1.0 - hi);
  gl_FragColor = vec4(max(c, vec3(0.0)), 1.0);
}
`;

/** Nach dem Tonemapping (sRGB): Vignette und sehr leichtes Korn. */
const FINAL_FRAGMENT = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uTime;
uniform float uVignette;
uniform float uGrain;
varying vec2 vUv;
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 c = texture2D(tDiffuse, vUv).rgb;
  vec2 d = vUv - 0.5;
  float r = length(d) * 1.35;
  float v = 1.0 - smoothstep(0.45, 1.05, r);
  c *= mix(1.0 - uVignette, 1.0, v);
  float g = hash12(gl_FragCoord.xy + fract(uTime * 7.31) * 512.0) - 0.5;
  c += g * uGrain;
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

const _sun = new THREE.Vector3();
const _ndc = new THREE.Vector3();
const _fwd = new THREE.Vector3();

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/**
 * EffectComposer: Bloom, Farbkorrektur, Vignette, Korn, Lichtstrahlen.
 * 'low': nur RenderPass + OutputPass. 'medium': ohne MSAA. 'high': MSAA 4x.
 */
export function createPostFX(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  opts: { quality: Quality },
): PostFX {
  // AgX rollt Highlights weich aus (Mittag brennt nicht aus); Belichtung wird je Tageszeit nachgeführt.
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 0.82;

  let quality: Quality = opts.quality;
  let width = 1;
  let height = 1;
  let pixelRatio = 1;

  let composer: EffectComposer | null = null;
  let rt: THREE.WebGLRenderTarget | null = null;
  let godRays: ShaderPass | null = null;
  let bloom: UnrealBloomPass | null = null;
  let grade: ShaderPass | null = null;
  let finalPass: ShaderPass | null = null;

  function teardown(): void {
    composer?.dispose();
    composer = null;
    rt?.dispose();
    rt = null;
    bloom?.dispose();
    godRays?.material.dispose();
    grade?.material.dispose();
    finalPass?.material.dispose();
    bloom = null;
    godRays = null;
    grade = null;
    finalPass = null;
  }

  function build(): void {
    teardown();
    const samples = quality === 'high' ? 4 : 0;
    rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples });
    const c = new EffectComposer(renderer, rt);
    c.setPixelRatio(pixelRatio);
    c.setSize(width, height);
    c.addPass(new RenderPass(scene, camera));

    if (quality !== 'low') {
      godRays = new ShaderPass({
        uniforms: {
          tDiffuse: { value: null },
          uSunUV: { value: new THREE.Vector2(0.5, 0.5) },
          uStrength: { value: 0 },
          uTint: { value: new THREE.Vector3(1.0, 0.95, 0.85) },
        },
        vertexShader: VERTEX,
        fragmentShader: GOD_RAYS_FRAGMENT,
      });
      c.addPass(godRays);

      const strength = quality === 'high' ? 0.2 : 0.16;
      // Schwelle hoch: nur wirklich überbelichtete Stellen blühen (Sonnenscheibe nicht mehr ausgefressen)
      bloom = new UnrealBloomPass(new THREE.Vector2(width, height), strength, 0.4, 1.0);
      c.addPass(bloom);

      grade = new ShaderPass({
        uniforms: {
          tDiffuse: { value: null },
          uSat: { value: 1.05 },
          uGain: { value: 1.0 },
          uShadowTint: { value: new THREE.Vector3(0.94, 0.99, 1.06) },
          uHighTint: { value: new THREE.Vector3(1.04, 1.0, 0.95) },
          uLift: { value: new THREE.Vector3(0.004, 0.006, 0.012) },
        },
        vertexShader: VERTEX,
        fragmentShader: GRADE_FRAGMENT,
      });
      c.addPass(grade);
    }

    c.addPass(new OutputPass());

    if (quality !== 'low') {
      finalPass = new ShaderPass({
        uniforms: {
          tDiffuse: { value: null },
          uTime: { value: 0 },
          uVignette: { value: 0.42 },
          uGrain: { value: quality === 'high' ? 0.016 : 0.012 },
        },
        vertexShader: VERTEX,
        fragmentShader: FINAL_FRAGMENT,
      });
      c.addPass(finalPass);
    }

    composer = c;
  }

  build();

  function updateUniforms(env: Env): void {
    const daylight = clamp01(env.daylight);
    const night = 1 - daylight;

    // Belichtung: Mittag gedämpft, Nacht noch dunkler (Wasser wirkt nicht eisweiß).
    renderer.toneMappingExposure = 0.6 + 0.12 * daylight + 0.03 * env.dawnDusk - 0.04 * env.storm;

    if (godRays) {
      // Sonnenposition im Bild (UV), nur wenn die Sonne vor der Kamera steht.
      _sun.copy(camera.position).addScaledVector(env.sunDir, 800);
      _ndc.copy(_sun).project(camera);
      camera.getWorldDirection(_fwd);
      const facing = env.sunDir.dot(_fwd) > 0;
      const sunUp = clamp01(env.sunDir.y * 6.0);
      // Lichtstrahlen vor allem bei Auf- und Untergang, am Mittag nur zart
      const strength = facing
        ? 0.3 * daylight * sunUp * (1 - 0.85 * env.cloud) * (1 - 0.5 * env.storm) * (0.2 + 0.8 * env.dawnDusk)
        : 0;
      godRays.uniforms.uSunUV.value.set(_ndc.x * 0.5 + 0.5, _ndc.y * 0.5 + 0.5);
      godRays.uniforms.uStrength.value = strength;
      (godRays.uniforms.uTint.value as THREE.Vector3).set(1.0, 0.92 + 0.06 * env.dawnDusk, 0.82 + 0.1 * daylight);
    }

    if (bloom) {
      bloom.strength = (quality === 'high' ? 0.2 : 0.16) * (0.55 + 0.25 * daylight + 0.2 * env.dawnDusk);
    }

    if (grade) {
      const u = grade.uniforms;
      u.uSat.value = 1.08 - 0.1 * env.cloud - 0.15 * env.storm - 0.06 * night;
      u.uGain.value = 1 + 0.5 * env.flash;
      (u.uShadowTint.value as THREE.Vector3).set(
        0.94 * daylight + 0.82 * night,
        0.99 * daylight + 0.92 * night,
        1.06 * daylight + 1.18 * night,
      );
      (u.uHighTint.value as THREE.Vector3).set(
        1.04 + 0.08 * env.dawnDusk,
        1.0 - 0.04 * env.dawnDusk,
        0.95 - 0.11 * env.dawnDusk,
      );
      (u.uLift.value as THREE.Vector3).set(0.004, 0.006, 0.012).multiplyScalar(1 + night);
    }

    if (finalPass) {
      finalPass.uniforms.uTime.value = env.time;
    }
  }

  return {
    render(env: Env): void {
      if (!composer) return;
      updateUniforms(env);
      composer.render(env.dt);
    },

    setSize(w: number, h: number, pr: number): void {
      width = Math.max(1, Math.floor(w));
      height = Math.max(1, Math.floor(h));
      pixelRatio = pr;
      if (composer) {
        composer.setPixelRatio(pixelRatio);
        composer.setSize(width, height);
      }
    },

    setQuality(q: Quality): void {
      if (q === quality) return;
      quality = q;
      build();
    },

    dispose(): void {
      teardown();
    },
  };
}
