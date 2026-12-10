// Integration: Renderer, Szene, Assets, Modul-Verdrahtung, Frame-Loop, Tasten, Debug-Hooks.
import * as THREE from 'three';
import './style.css';
import { DOCK_POS, WATER_Y, NO_REFLECT_LAYER } from './core/constants';
import type { Env, Quality, WeatherState } from './core/types';
import { createInput } from './core/input';
import { createCameraControls, type Posture } from './core/camera-controls';
import { createGovernor } from './core/quality';
import { registerDebug } from './core/debug';
import { createSky, loadHdri } from './world/sky';
import { createTerrain, sampleBathymetry, type TextureSet } from './world/terrain';
import { createWater } from './world/water';
import { createVegetation } from './world/vegetation';
import { createWeather } from './world/weather';
import { createPostFX } from './world/postfx';
import { FISH_SPECIES } from './fishing/species';
import { createFishPopulation } from './fishing/fish';
import { createRod } from './fishing/rod';
import { createFishingSession } from './fishing/session';
import { loadJournal } from './fishing/journal';
import { createHUD, type HudAction } from './ui/hud';
import { createTitle } from './ui/title';
import { createJournalView } from './ui/journal-view';
import { createAmbience } from './audio/audio';

// ---------------------------------------------------------------------------
// Konstanten
// ---------------------------------------------------------------------------

const BASE = import.meta.env.BASE_URL;
const START_HOUR = 5.8;
/** Spielzeit: voller Tag (24 h) in 8 Minuten. */
const HOUR_PER_SEC = 24 / 480;
/** Tageslauf: Sonnenaufgang ~5.2 Uhr, Länge des Tages 14.6 h, Nacht 9.4 h. */
const DAY_START = 5.2;
const DAY_LEN = 14.6;
const NIGHT_LEN = 9.4;
const QUALITY_ORDER: Quality[] = ['low', 'medium', 'high'];
const WEATHER_STATES: WeatherState[] = ['clear', 'cloudy', 'rain', 'storm', 'clearing'];
const WEATHER_LABEL: Record<WeatherState, string> = {
  clear: 'Klar',
  cloudy: 'Bewölkt',
  rain: 'Regen',
  storm: 'Gewitter',
  clearing: 'Aufklaren',
};
const KEY_ACTIONS: Array<[string, HudAction]> = [
  ['KeyJ', 'journal'],
  ['KeyB', 'meditate'],
  ['KeyM', 'mute'],
  ['KeyQ', 'quality'],
  ['KeyC', 'posture'],
];
const TEXTURE_SETS = ['ground', 'bark', 'rock'] as const;

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

function wrapHour(h: number): number {
  return ((h % 24) + 24) % 24;
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function clockText(hour: number): string {
  const mins = Math.floor(wrapHour(hour) * 60) % 1440;
  return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)} Uhr`;
}

function parseQuality(v: string | null): Quality | null {
  return v === 'low' || v === 'medium' || v === 'high' ? v : null;
}

function parseWeather(v: string | null): WeatherState | null {
  return v !== null && (WEATHER_STATES as string[]).includes(v) ? (v as WeatherState) : null;
}

function parsePosture(v: string | null): Posture | null {
  return v === 'sit' || v === 'stand' ? v : null;
}

/** Zahl aus einem URL-Parameter, sonst undefined. */
function parseNumber(v: string | null): number | undefined {
  if (v === null) return undefined;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Sonnen- bzw. Mondrichtung, Tageslicht und Dämmerung aus der Uhrzeit. */
function applyTimeOfDay(env: Env): void {
  const u = (((env.hour - DAY_START) % 24) + 24) % 24;
  const dir = env.sunDir;
  let sunEl: number;
  // Bogen so gelegt, dass Auf- und Untergang links/rechts im Blickfeld stehen
  // (Blick nach -z). Die Höhe ist gedämpft, damit die Sonne am Mittag noch oben im Bild steht.
  if (u < DAY_LEN) {
    const a = (Math.PI * u) / DAY_LEN;
    sunEl = Math.sin(a);
    dir.set(Math.cos(a) * 0.45, sunEl * 0.33, -0.95);
  } else {
    // Nacht: Mondrichtung, Sonne unter dem Horizont.
    const a = (Math.PI * (u - DAY_LEN)) / NIGHT_LEN;
    sunEl = -Math.sin(a);
    dir.set(-Math.cos(a) * 0.45, Math.sin(a) * 0.42, -0.95);
  }
  dir.normalize();
  env.daylight = smooth(-0.12, 0.22, sunEl);
  env.dawnDusk = Math.exp((sunEl * sunEl) / -0.035);
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const host = document.getElementById('app');
  const ui = document.getElementById('ui');
  if (!host || !ui) throw new Error('#app oder #ui fehlt');

  const params = new URLSearchParams(window.location.search);
  let quality: Quality = parseQuality(params.get('quality')) ?? 'medium';
  const hourParam = parseFloat(params.get('hour') ?? '');
  const startHour = Number.isFinite(hourParam) ? wrapHour(hourParam) : START_HOUR;
  const weatherParam = parseWeather(params.get('weather'));
  // Start-Blick: yaw in Grad (negativ = links), pitch in Radiant, fov in Grad, walk in Metern
  const yawDeg = parseNumber(params.get('yaw'));
  const pitchParam = parseNumber(params.get('pitch'));
  const fovParam = parseNumber(params.get('fov'));
  const walkParam = parseNumber(params.get('walk'));
  const postureParam = parsePosture(params.get('posture'));

  // Renderer
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 0.8;
  renderer.shadowMap.enabled = true;
  // Schatten nur jeden zweiten Frame neu zeichnen: Szene ist ruhig, Licht wandert langsam.
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  host.replaceChildren(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 1500);
  camera.layers.enable(NO_REFLECT_LAYER);

  // Assets mit Fallback (Ladefortschritt im Overlay)
  const boot = document.createElement('div');
  boot.className = 'boot';
  const TOTAL_ASSETS = 1 + TEXTURE_SETS.length * 3;
  let loadedAssets = 0;
  const setBoot = (): void => {
    boot.textContent = `Lade Gewässer … ${loadedAssets}/${TOTAL_ASSETS}`;
  };
  ui.append(boot);
  setBoot();
  const assetDone = (): void => {
    loadedAssets++;
    setBoot();
  };
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const texLoader = new THREE.TextureLoader();

  const loadTexture = (url: string, srgb: boolean): Promise<THREE.Texture | null> =>
    new Promise<THREE.Texture | null>((resolve) => {
      try {
        texLoader.load(
          url,
          (t) => {
            if (srgb) t.colorSpace = THREE.SRGBColorSpace;
            t.anisotropy = maxAniso;
            resolve(t);
          },
          undefined,
          () => resolve(null),
        );
      } catch {
        resolve(null);
      }
    }).finally(assetDone);

  const loadTextureSets = async (): Promise<Partial<Record<'ground' | 'bark' | 'rock', TextureSet>>> => {
    const out: Partial<Record<'ground' | 'bark' | 'rock', TextureSet>> = {};
    await Promise.all(
      TEXTURE_SETS.map(async (name) => {
        const [diff, nor, rough] = await Promise.all([
          loadTexture(`${BASE}assets/tex/${name}_diff.jpg`, true),
          loadTexture(`${BASE}assets/tex/${name}_nor.jpg`, false),
          loadTexture(`${BASE}assets/tex/${name}_rough.jpg`, false),
        ]);
        const set: TextureSet = {};
        if (diff) set.diff = diff;
        if (nor) set.nor = nor;
        if (rough) set.rough = rough;
        out[name] = set;
      }),
    );
    return out;
  };

  const [hdri, textures] = await Promise.all([
    loadHdri(`${BASE}assets/env/lake_dawn.hdr`).finally(assetDone),
    loadTextureSets(),
  ]);
  boot.remove();

  // Szene (Reihenfolge laut Vertrag)
  const sky = createSky(scene, { quality, hdri: hdri ?? undefined });
  let terrain = createTerrain(scene, { quality, textures });
  let water = createWater(scene, { quality, bathymetry: terrain.bathymetry, envMap: sky.envMap });
  let vegetation = createVegetation(scene, { quality });

  let ambience: ReturnType<typeof createAmbience> | null = null;
  const weather = createWeather(scene, camera, {
    quality,
    onThunder: (delay, intensity) => ambience?.playThunder(delay, intensity),
    ...(weatherParam ? { forced: weatherParam } : {}),
  });

  const fish = createFishPopulation(scene, { quality, sampleDepth: sampleBathymetry });
  const rod = createRod(scene, camera);
  const journal = loadJournal();
  const hud = createHUD(ui);

  let titleOpen = true;
  let started = false;
  let muted = false;
  let meditating = false;

  const title = createTitle(ui, () => handleStart());
  const journalView = createJournalView(ui, () => journal, () => FISH_SPECIES);
  ambience = createAmbience();
  const input = createInput(renderer.domElement);
  // Kamera: Start stehend, Blick zur Seemitte (yaw 0, leicht nach unten)
  const controls = createCameraControls(camera, input, {
    base: DOCK_POS,
    ...(yawDeg !== undefined ? { yaw: (yawDeg * Math.PI) / 180 } : {}),
    ...(pitchParam !== undefined ? { pitch: pitchParam } : {}),
    ...(fovParam !== undefined ? { fov: fovParam } : {}),
    ...(postureParam ? { posture: postureParam } : {}),
    ...(walkParam !== undefined ? { walk: walkParam } : {}),
  });
  const gov = createGovernor(quality);
  const postfx = createPostFX(renderer, scene, camera, { quality });

  const raycastPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -WATER_Y);
  const raycaster = new THREE.Raycaster();
  const raycastWater = (ndc: THREE.Vector2): THREE.Vector3 | null => {
    raycaster.setFromCamera(ndc, camera);
    const hit = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(raycastPlane, hit)) return null;
    // Nur Wasser (Bathymetrie > 0.3 m), kein Land und kein Ufer.
    if (sampleBathymetry(hit.x, hit.z) < 0.3) return null;
    return hit;
  };

  const session = createFishingSession({
    rod,
    fish,
    journal,
    hud,
    audio: ambience,
    raycastWater,
  });

  // Umgebung
  const env: Env = {
    time: 0,
    dt: 0,
    hour: startHour,
    sunDir: new THREE.Vector3(0, 1, 0),
    daylight: 0,
    dawnDusk: 0,
    windDir: new THREE.Vector2(1, 0),
    wind: 0.2,
    rain: 0,
    cloud: 0.05,
    storm: 0,
    flash: 0,
    weather: 'clear',
    quality,
    camera,
    renderer,
    scene,
  };
  applyTimeOfDay(env);
  // Schwarm unter der ruhenden Pose, damit im Blickfeld Fische sichtbar sind (nach Tageszeit)
  fish.gatherNear(rod.restPos, env);
  if (weatherParam) weather.setState(weatherParam);

  // Größe und Auflösung
  let appliedPR = -1;
  const applySize = (): void => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    appliedPR = gov.pixelRatio;
    renderer.setPixelRatio(appliedPR);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    postfx.setSize(w, h, appliedPR);
  };
  applySize();
  window.addEventListener('resize', applySize);

  // Aktionen (Tasten und HUD)
  const setMutedState = (m: boolean): void => {
    muted = m;
    ambience?.setMuted(m);
    hud.setMuted(m);
  };
  const setQualityLevel = (q: Quality): void => {
    quality = q;
    env.quality = q;
    gov.setQuality(q);
    postfx.setQuality(q);
    sky.setQuality(q);
    // Gelände, Wasser und Vegetation neu aufbauen (Segmente, Bestandsdichte, Spiegelung).
    const oldTerrain = terrain;
    const oldWater = water;
    const oldVegetation = vegetation;
    terrain = createTerrain(scene, { quality: q, textures });
    water = createWater(scene, { quality: q, bathymetry: terrain.bathymetry, envMap: sky.envMap });
    vegetation = createVegetation(scene, { quality: q });
    oldWater.dispose();
    oldVegetation.dispose();
    scene.remove(oldTerrain.mesh);
    oldTerrain.mesh.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    oldTerrain.bathymetry.dispose();
    hud.setQuality(q);
    applySize();
  };
  const performAction = (a: HudAction): void => {
    switch (a) {
      case 'journal':
        journalView.toggle();
        break;
      case 'mute':
        setMutedState(!muted);
        break;
      case 'meditate':
        meditating = !meditating;
        hud.setMeditation(meditating);
        controls.setMeditation(meditating);
        break;
      case 'posture':
        controls.setPosture(controls.posture === 'sit' ? 'stand' : 'sit');
        break;
      case 'quality': {
        const idx = QUALITY_ORDER.indexOf(quality);
        setQualityLevel(QUALITY_ORDER[(idx + 1) % QUALITY_ORDER.length] ?? 'medium');
        break;
      }
    }
  };
  hud.onAction(performAction);
  hud.setMuted(muted);
  hud.setQuality(quality);
  hud.setMeditation(meditating);
  controls.setMeditation(meditating);

  function handleStart(): void {
    if (!started) {
      started = true;
      void ambience?.start().catch(() => undefined);
    }
    titleOpen = false;
    title.hide();
  }

  // Debug-Hooks
  registerDebug({
    setHour(h: number): void {
      env.hour = wrapHour(h);
    },
    setWeather(w: WeatherState): void {
      weather.setState(w);
    },
    forceBite(): void {
      session.forceBite();
    },
    setView(yaw: number, pitch: number): void {
      controls.setView(yaw, pitch);
    },
    setPosture(p: Posture): void {
      controls.setPosture(p);
    },
    heavy(): unknown {
      const acc = new Map<string, { tris: number; meshes: number; inst: number; layer: number; shadow: boolean }>();
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh) || !o.visible) return;
        const g = o.geometry as THREE.BufferGeometry;
        const tri = (g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3;
        const inst = o instanceof THREE.InstancedMesh ? o.count : 1;
        const mat = Array.isArray(o.material) ? o.material[0] : o.material;
        const key = `${o.parent?.name ?? ''}/${o.name || o.type}:${mat?.type ?? ''}:${Math.round(tri)}`;
        const e = acc.get(key) ?? { tris: 0, meshes: 0, inst: 0, layer: o.layers.mask, shadow: o.castShadow };
        e.tris += tri * inst;
        e.meshes += 1;
        e.inst += inst;
        acc.set(key, e);
      });
      return [...acc.entries()].sort((a, b) => b[1].tris - a[1].tris).slice(0, 15);
    },
    getState(): Record<string, unknown> {
      return {
        session: session.state,
        hour: Number(env.hour.toFixed(3)),
        weather: env.weather,
        quality,
        pixelRatio: appliedPR,
        render: lastInfo,
        fish: fish.fish.length,
        lure: session.lure ? [session.lure.x, session.lure.z].map((v) => Number(v.toFixed(1))) : null,
        fishNear: fish.fish
          .filter((f) => f.group.visible)
          .map((f) => `${f.species.id}@${f.pos.x.toFixed(1)},${f.pos.y.toFixed(2)},${f.pos.z.toFixed(1)}:${f.state}:s${f.group.scale.x.toFixed(2)}`)
          .slice(0, 24),
        title: titleOpen,
        muted,
        meditating,
        journalOpen: journalView.isOpen(),
        time: Number(env.time.toFixed(2)),
        posture: controls.posture,
        yaw: Number(controls.yaw.toFixed(4)),
        pitch: Number(controls.pitch.toFixed(4)),
        fov: Number(controls.fov.toFixed(2)),
        walk: Number(controls.walk.toFixed(3)),
      };
    },
  });

  // Frame-Loop
  renderer.info.autoReset = false;
  let lastInfo = { calls: 0, triangles: 0, refl: 0, shadow: false };
  let reflTris = 0;
  let shadowFrame = false;
  let frameNo = 0;
  let lastMs = -1;
  let lastClock = '';
  let lastWeather = '';

  const frame = (nowMs: number): void => {
    const rawDt = lastMs < 0 ? 1 / 60 : Math.max(0, (nowMs - lastMs) / 1000);
    lastMs = nowMs;
    const dt = Math.min(rawDt, 0.1);
    // Render-Statistik je Frame (alle Pässe zusammen), für ?debug
    lastInfo = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, refl: reflTris, shadow: shadowFrame };
    renderer.info.reset();

    gov.tick(rawDt * 1000);
    if (gov.pixelRatio !== appliedPR) applySize();

    env.dt = dt;
    env.time += dt;
    env.hour = wrapHour(env.hour + dt * HOUR_PER_SEC);
    applyTimeOfDay(env);

    // Kamera vor Wetter, Wurf und Raycast aktualisieren (updateMatrixWorld passiert in controls.update)
    controls.update(dt);

    const a = 0.7 + 0.6 * Math.sin(env.time * 0.031) + 0.2 * Math.sin(env.time * 0.113);
    env.windDir.set(Math.cos(a), Math.sin(a));

    Object.assign(env, weather.update(env));

    sky.update(env);
    vegetation.update(env);
    water.update(env);

    if (!titleOpen) session.update(env, dt, input);
    fish.update(env, session.lure, dt);
    rod.update(env, dt, session.tension);
    ambience?.update(env);

    const clock = clockText(env.hour);
    if (clock !== lastClock) {
      lastClock = clock;
      hud.setClock(clock);
    }
    const wLabel = WEATHER_LABEL[env.weather];
    if (wLabel !== lastWeather) {
      lastWeather = wLabel;
      hud.setWeather(wLabel);
    }

    // Tasten
    for (const [code, action] of KEY_ACTIONS) {
      if (input.keyPressed(code)) performAction(action);
    }
    if (input.keyPressed('Escape')) {
      if (titleOpen) {
        if (started) handleStart();
      } else {
        titleOpen = true;
        title.show();
      }
    }

    shadowFrame = (frameNo++ & 1) === 0;
    if (shadowFrame) renderer.shadowMap.needsUpdate = true;
    const t0 = renderer.info.render.triangles;
    water.renderReflection(renderer, scene, camera);
    reflTris = renderer.info.render.triangles - t0;
    postfx.render(env);
    input.endFrame();
  };

  renderer.setAnimationLoop(frame);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      renderer.setAnimationLoop(null);
    } else {
      lastMs = -1;
      renderer.setAnimationLoop(frame);
    }
  });
}

main().catch((err: unknown) => {
  console.error(err);
  const ui = document.getElementById('ui');
  if (ui) {
    const msg = document.createElement('div');
    msg.className = 'boot';
    msg.textContent = 'Der Start ist fehlgeschlagen. Bitte Seite neu laden.';
    ui.append(msg);
  }
});
