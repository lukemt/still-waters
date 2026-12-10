// Kamera-Steuerung am Steg: Umschauen (rechte Maustaste ziehen, Pfeile/A/D für Yaw, W/S für Pitch),
// Zoom (Mausrad, FOV), Sitzen/Stehen (Taste C) und langsames Gehen entlang des Stegs (Shift + A/D oder Pfeile).
// Die Kamera setzt nur die Ansicht. Wurf und Raycast lesen die jeweils aktuelle Kamera.
//
// Konventionen: yaw in Radiant, negativ = links, positiv = rechts. pitch in Radiant, positiv = nach oben.
// Die Kamera schaut im Ausgangszustand (yaw 0) nach -z, also zur Seemitte.
import * as THREE from 'three';
import type { Input } from './input';

export type Posture = 'sit' | 'stand';

export interface CameraControlsOptions {
  /** Steg-Position (Fußpunkt des Spielers, Meter). Gehen verschiebt entlang x um diesen Punkt. */
  base: THREE.Vector3;
  /** Start-Blick in Radiant. Standard 0. */
  yaw?: number;
  /** Start-Neigung in Radiant. Standard -0.1 (leicht nach unten). */
  pitch?: number;
  /** Start-Sichtfeld in Grad. Standard 58. */
  fov?: number;
  /** Start-Haltung. Standard 'stand'. */
  posture?: Posture;
  /** Start-Versatz entlang des Stegs (x, Meter). Standard 0. */
  walk?: number;
}

export interface CameraControls {
  /** Frame-Update. dt in Sekunden (wird auf 0.1 gekappt). Setzt Position und Blick der Kamera. */
  update(dt: number): void;
  setPosture(p: Posture): void;
  readonly posture: Posture;
  /** Aktueller (geglätteter) Blick in Radiant. */
  readonly yaw: number;
  /** Aktuelle (geglättete) Neigung in Radiant. */
  readonly pitch: number;
  /** Aktuelles Sichtfeld in Grad. */
  readonly fov: number;
  /** Versatz entlang des Stegs (Meter). */
  readonly walk: number;
  /** Blick sofort setzen (Radiant, wird begrenzt). Für Start-Parameter und Debug. */
  setView(yaw: number, pitch: number): void;
  /** Meditation: etwas stärkeres Atmen. */
  setMeditation(on: boolean): void;
  /** Zurück zum Start-Zustand (sofort). */
  reset(): void;
  dispose(): void;
}

const DEG = Math.PI / 180;
const YAW_LIMIT = 110 * DEG;
const PITCH_MIN = -55 * DEG;
const PITCH_MAX = 30 * DEG;
const FOV_MIN = 32;
const FOV_MAX = 70;
const FOV_DEFAULT = 58;
const PITCH_DEFAULT = -0.03;

/** Augenhöhe über dem Steg (DOCK_POS.y), Meter. */
const EYE_STAND = 1.7;
const EYE_SIT = 1.15;
/** Sitzen: Kopf etwas näher zum Wasser (-z), Meter. */
const SIT_TOWARD_WATER = 0.35;
/** Während des Wechsels senkt sich der Blick kurz (Radiant). */
const SIT_GAZE_DIP = 0.06;
const POSTURE_TIME = 0.6;

const WALK_LIMIT = 9;
const WALK_SPEED = 2.0;

/** Ziehen mit der rechten Maustaste: Radiant pro Pixel (Standard-Ego-Empfindlichkeit). */
const DRAG_SENS = 0.0025;
/** Tastatur-Blick: Radiant pro Sekunde. */
const KEY_YAW_RATE = 1.0;
const KEY_PITCH_RATE = 0.7;
/** Mausrad: Grad FOV pro Pixel Scroll. */
const WHEEL_FOV = 0.035;

/** Glättungsraten (1/s) für weiche Interpolation. */
const LOOK_RATE = 12;
const WALK_RATE = 7;
const FOV_RATE = 8;

/** Atem-Schwanken: Position wie bisher, Blick nur leicht. Meditation: 1.6-fach. */
const BREATH_X = 0.02;
const BREATH_Y = 0.035;
const BREATH_YAW = 0.012;
const BREATH_PITCH = 0.003;
const MEDITATION_BREATH = 1.6;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clampYaw = (v: number): number => clamp(v, -YAW_LIMIT, YAW_LIMIT);
const clampPitch = (v: number): number => clamp(v, PITCH_MIN, PITCH_MAX);
const smoothstep = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
/** Exponentielle Annäherung, frame-rate-unabhängig. */
const approach = (cur: number, target: number, dt: number, rate: number): number =>
  cur + (target - cur) * (1 - Math.exp(-rate * dt));

export function createCameraControls(
  camera: THREE.PerspectiveCamera,
  input: Input,
  opts: CameraControlsOptions,
): CameraControls {
  const base = opts.base;
  const defaults = {
    yaw: clampYaw(opts.yaw ?? 0),
    pitch: clampPitch(opts.pitch ?? PITCH_DEFAULT),
    fov: clamp(opts.fov ?? FOV_DEFAULT, FOV_MIN, FOV_MAX),
    sit: (opts.posture ?? 'stand') === 'sit' ? 1 : 0,
    walk: clamp(opts.walk ?? 0, -WALK_LIMIT, WALK_LIMIT),
  };

  // Ziele (Eingabe) und geglättete Werte (Anzeige)
  let yawT = defaults.yaw;
  let pitchT = defaults.pitch;
  let yaw = defaults.yaw;
  let pitch = defaults.pitch;
  let fovT = defaults.fov;
  let fov = defaults.fov;
  let walkT = defaults.walk;
  let walk = defaults.walk;
  /** Haltungsziel: 0 = Stehen, 1 = Sitzen. sitT läuft linear dorthin, die Kurve ist Ease-In-Out. */
  let sitTarget = defaults.sit;
  let sitT = defaults.sit;
  let meditating = false;
  let time = 0;
  let disposed = false;

  camera.rotation.order = 'YXZ';

  function apply(): void {
    const k = smoothstep(sitT);
    const m = meditating ? MEDITATION_BREATH : 1;
    const bx = BREATH_X * m * Math.sin(time * 0.21);
    const by = BREATH_Y * m * Math.sin(time * 0.45);
    const byaw = BREATH_YAW * m * Math.sin(time * 0.05);
    const bpitch = BREATH_PITCH * m * Math.sin(time * 0.11);
    // Senken des Blicks nur während des Wechsels (0 an beiden Enden)
    const dip = SIT_GAZE_DIP * Math.sin(Math.PI * sitT);

    const eye = EYE_STAND + (EYE_SIT - EYE_STAND) * k;
    camera.position.set(base.x + walk + bx, base.y + eye + by, base.z - SIT_TOWARD_WATER * k);
    // Euler (YXZ): erst Yaw um Y, dann Pitch um X. Yaw wird negiert, weil -z der Ausgangsblick ist.
    camera.rotation.set(pitch - dip + bpitch, -(yaw + byaw), 0);

    if (Math.abs(camera.fov - fov) > 1e-4) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
  }

  const controls: CameraControls = {
    update(dtRaw: number): void {
      if (disposed) return;
      const dt = clamp(dtRaw, 0, 0.1);
      time += dt;

      const shift = input.key('ShiftLeft') || input.key('ShiftRight');
      const left = input.key('KeyA') || input.key('ArrowLeft');
      const right = input.key('KeyD') || input.key('ArrowRight');
      const dir = (right ? 1 : 0) - (left ? 1 : 0);

      if (shift) {
        // Gehen entlang des Stegs (x), kein Blick-Yaw mit den Pfeilen
        walkT = clamp(walkT + dir * WALK_SPEED * dt, -WALK_LIMIT, WALK_LIMIT);
      } else {
        yawT += dir * KEY_YAW_RATE * dt;
      }
      const up = input.key('KeyW') ? 1 : 0;
      const down = input.key('KeyS') ? 1 : 0;
      pitchT += (up - down) * KEY_PITCH_RATE * dt;

      if (input.rightHeld) {
        yawT += input.pointerDelta.x * DRAG_SENS;
        pitchT -= input.pointerDelta.y * DRAG_SENS;
      }
      if (input.wheelDelta !== 0) {
        fovT = clamp(fovT + input.wheelDelta * WHEEL_FOV, FOV_MIN, FOV_MAX);
      }

      yawT = clampYaw(yawT);
      pitchT = clampPitch(pitchT);
      yaw = approach(yaw, yawT, dt, LOOK_RATE);
      pitch = approach(pitch, pitchT, dt, LOOK_RATE);
      walk = approach(walk, walkT, dt, WALK_RATE);
      fov = approach(fov, fovT, dt, FOV_RATE);

      // Haltungswechsel: linear über POSTURE_TIME, Kurve per smoothstep in apply()
      const step = dt / POSTURE_TIME;
      if (sitT < sitTarget) sitT = Math.min(sitTarget, sitT + step);
      else if (sitT > sitTarget) sitT = Math.max(sitTarget, sitT - step);

      apply();
    },

    setPosture(p: Posture): void {
      sitTarget = p === 'sit' ? 1 : 0;
    },

    get posture(): Posture {
      return sitTarget === 1 ? 'sit' : 'stand';
    },

    get yaw(): number {
      return yaw;
    },

    get pitch(): number {
      return pitch;
    },

    get fov(): number {
      return fov;
    },

    get walk(): number {
      return walk;
    },

    setView(y: number, p: number): void {
      yawT = clampYaw(y);
      pitchT = clampPitch(p);
      yaw = yawT;
      pitch = pitchT;
      apply();
    },

    setMeditation(on: boolean): void {
      meditating = on;
    },

    reset(): void {
      yawT = defaults.yaw;
      pitchT = defaults.pitch;
      yaw = yawT;
      pitch = pitchT;
      fovT = defaults.fov;
      fov = fovT;
      walkT = defaults.walk;
      walk = walkT;
      sitTarget = defaults.sit;
      sitT = defaults.sit;
      apply();
    },

    dispose(): void {
      disposed = true;
    },
  };

  apply();
  return controls;
}
