// Test-Hooks für Playtest und Screenshots. Nur aktiv mit ?debug in der URL, sonst No-op.
import type { WeatherState } from './types';

export interface DebugAPI {
  setHour(h: number): void;
  setWeather(w: WeatherState): void;
  forceBite(): void;
  getState(): Record<string, unknown>;
  /** Optional: Blick setzen (yaw, pitch in Radiant). */
  setView?(yaw: number, pitch: number): void;
  /** Optional: schwerste Meshes (Dreiecke × Instanzen) für Performance-Analyse. */
  heavy?(): unknown;
  /** Optional: Haltung setzen ('sit' oder 'stand'). */
  setPosture?(p: 'sit' | 'stand'): void;
}

declare global {
  interface Window {
    __fishing?: { ready: true } & DebugAPI;
  }
}

/** true bei `?debug` in der URL. */
export function isDebug(): boolean {
  return new URLSearchParams(window.location.search).has('debug');
}

/** Setzt window.__fishing nur mit ?debug; ohne ?debug No-op. */
export function registerDebug(api: DebugAPI): void {
  if (!isDebug()) return;
  window.__fishing = { ready: true, ...api };
}
