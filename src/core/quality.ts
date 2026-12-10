import type { Quality } from './types';

export interface Governor {
  quality: Quality;
  pixelRatio: number;
  tick(dtMs: number): void;
  setQuality(q: Quality): void;
}

/**
 * Obergrenze der Pixel-Dichte je Stufe. Retina (DPR 2) mit vollem Postprocessing und MSAA ist auf
 * Notebook-GPUs (z. B. M2) zu teuer; 1.5 ist nach Korn und Bloom praktisch nicht von 2 zu unterscheiden.
 */
const DPR_CAP: Record<Quality, number> = { low: 1.0, medium: 1.25, high: 1.5 };
/** Auflösungsfaktor relativ zur gedeckelten Dichte. Nie über 1: kein Supersampling. */
const START_SCALE: Record<Quality, number> = { low: 1.0, medium: 1.0, high: 1.0 };
const MIN_SCALE = 0.6;
const MAX_SCALE = 1.0;
/** Messfenster für FPS (ms). */
const WINDOW_MS = 500;
/** Senken, wenn FPS über diese Zeit (ms) unter 50 liegen. */
const SLOW_HOLD_MS = 2000;
/** Anheben, wenn FPS über diese Zeit (ms) stabil über 58 liegen. */
const FAST_HOLD_MS = 10000;
/** Ruhezeit nach jeder Änderung (ms). */
const COOLDOWN_MS = 3000;

function baseDpr(q: Quality): number {
  if (typeof window === 'undefined') return 1;
  return Math.min(window.devicePixelRatio || 1, DPR_CAP[q]);
}

/**
 * Qualitätsstufen und adaptive Auflösung (0.6..1.0 × gedeckelte devicePixelRatio).
 * Die Stufe selbst bleibt beim Aufrufer; der Governor regelt nur die Pixel-Dichte.
 */
export function createGovernor(initial: Quality): Governor {
  let dpr = baseDpr(initial);
  let quality: Quality = initial;
  let scale = START_SCALE[initial];
  let pixelRatio = dpr * scale;

  let windowAcc = 0;
  let windowFrames = 0;
  let slowMs = 0;
  let fastMs = 0;
  let cooldown = 0;

  function apply(): void {
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
    pixelRatio = dpr * scale;
  }

  function resetTimers(): void {
    windowAcc = 0;
    windowFrames = 0;
    slowMs = 0;
    fastMs = 0;
  }

  return {
    get quality() {
      return quality;
    },
    get pixelRatio() {
      return pixelRatio;
    },
    tick(dtMs: number): void {
      // Tab im Hintergrund oder Hänger: nicht werten.
      if (!(dtMs > 0) || dtMs > 500) return;
      if (cooldown > 0) cooldown -= dtMs;

      windowAcc += dtMs;
      windowFrames += 1;
      if (windowAcc < WINDOW_MS) return;

      const fps = (windowFrames * 1000) / windowAcc;
      const span = windowAcc;
      windowAcc = 0;
      windowFrames = 0;

      if (fps < 50) {
        slowMs += span;
        fastMs = 0;
        if (slowMs >= SLOW_HOLD_MS && scale > MIN_SCALE && cooldown <= 0) {
          scale -= 0.1;
          apply();
          slowMs = 0;
          cooldown = COOLDOWN_MS;
        }
      } else if (fps > 58) {
        fastMs += span;
        slowMs = 0;
        if (fastMs >= FAST_HOLD_MS && scale < MAX_SCALE && cooldown <= 0) {
          scale += 0.05;
          apply();
          fastMs = 0;
          cooldown = COOLDOWN_MS;
        }
      } else {
        slowMs = 0;
        fastMs = 0;
      }
    },
    setQuality(q: Quality): void {
      quality = q;
      dpr = baseDpr(q);
      scale = START_SCALE[q];
      cooldown = 0;
      resetTimers();
      apply();
    },
  };
}
