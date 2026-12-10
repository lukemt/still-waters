// Fischarten: Stammdaten (DESIGN.md) und Verhaltens-/Modell-Werte für fish.ts.
// Einheiten: `length` in Zentimetern (Anzeige, Journal), FishInstance.length in Metern (Welt).
import type * as THREE from 'three';
import type { Env } from '../core/types';

export interface FishSpecies {
  id: string;
  name: string;
  latin: string;
  length: [number, number]; // Zentimeter
  rarity: number; // 0..1, höher = seltener
  bodyColor: THREE.ColorRepresentation;
  finColor: THREE.ColorRepresentation;
  pattern: 'plain' | 'spots' | 'stripes' | 'koi' | 'glow' | 'eel';
  dayAffinity: 'day' | 'dusk' | 'night' | 'rain' | 'any';
  depth: [number, number]; // Meter unter Wasser
}

export const FISH_SPECIES: FishSpecies[] = [
  {
    id: 'perch', name: 'Barsch', latin: 'Perca fluviatilis', length: [15, 40], rarity: 0.2,
    bodyColor: 0xc9a44a, finColor: 0xd8642a, pattern: 'stripes', dayAffinity: 'day', depth: [0.5, 4],
  },
  {
    id: 'roach', name: 'Rotauge', latin: 'Rutilus rutilus', length: [12, 35], rarity: 0.1,
    bodyColor: 0x98a2a8, finColor: 0xc2402a, pattern: 'plain', dayAffinity: 'day', depth: [0.5, 3],
  },
  {
    id: 'trout', name: 'Forelle', latin: 'Salmo trutta', length: [25, 60], rarity: 0.45,
    bodyColor: 0x8a9a6a, finColor: 0xd9a0a0, pattern: 'spots', dayAffinity: 'dusk', depth: [1, 3],
  },
  {
    id: 'carp', name: 'Karpfen', latin: 'Cyprinus carpio', length: [40, 90], rarity: 0.3,
    bodyColor: 0xb08a4a, finColor: 0x6b5a3a, pattern: 'plain', dayAffinity: 'dusk', depth: [1.5, 5],
  },
  {
    id: 'koi', name: 'Koi', latin: 'Cyprinus rubrofuscus', length: [30, 70], rarity: 0.75,
    bodyColor: 0xf4f0e6, finColor: 0xe0552a, pattern: 'koi', dayAffinity: 'day', depth: [0.3, 1.5],
  },
  {
    id: 'pike', name: 'Hecht', latin: 'Esox lucius', length: [50, 110], rarity: 0.6,
    bodyColor: 0x5a6b3a, finColor: 0x8a8a4a, pattern: 'spots', dayAffinity: 'any', depth: [2, 6],
  },
  {
    id: 'moonfin', name: 'Mondflosser', latin: 'Selene piscis', length: [20, 45], rarity: 0.9,
    bodyColor: 0x7fd8ff, finColor: 0xbff4ff, pattern: 'glow', dayAffinity: 'night', depth: [0.3, 2],
  },
  {
    id: 'eel', name: 'Aal', latin: 'Anguilla anguilla', length: [40, 100], rarity: 0.5,
    bodyColor: 0x3a4a2a, finColor: 0x2a3a22, pattern: 'eel', dayAffinity: 'rain', depth: [1, 4],
  },
];

/** Modell- und Verhaltenswerte je Art (Körperform in Einheiten der Länge = 1). */
export interface SpeciesLook {
  shape: 'torpedo' | 'slim' | 'deep' | 'eel';
  halfH: number; // halbe Körperhöhe (Länge = 1)
  halfW: number; // halbe Körperbreite
  bulge: number; // Rücken-/Bauchwölbung 0..0.25
  amp: number; // Schwimm-Schlängelung (Meter, relativ)
  speed: number; // Reisegeschwindigkeit m/s (bei Länge 1 m skaliert, siehe fish.ts)
  schooling: number; // 0..1, Schwarmneigung
  lureRadius: number; // Meter, Köder-Wahrnehmung
  lureRate: number; // 1/s, Interesse-Rate bei Anwesenheit
  biteWeight: number; // 0..1, Anteil an Bissen
  count: number; // Anzahl im See
  dorsalH: number; // Rückenflossenhöhe (relativ)
  tailH: number; // Schwanzflossen-Halbhöhe (relativ)
  pectoral: boolean;
  iridescent: boolean;
  sheen: boolean;
  glow: boolean;
}

export const SPECIES_LOOK: Record<string, SpeciesLook> = {
  perch: {
    shape: 'deep', halfH: 0.13, halfW: 0.065, bulge: 0.1, amp: 0.05, speed: 0.5, schooling: 0.6,
    lureRadius: 9, lureRate: 0.22, biteWeight: 0.9, count: 7, dorsalH: 0.2, tailH: 0.14,
    pectoral: true, iridescent: false, sheen: false, glow: false,
  },
  roach: {
    shape: 'deep', halfH: 0.12, halfW: 0.055, bulge: 0.1, amp: 0.045, speed: 0.45, schooling: 0.9,
    lureRadius: 8, lureRate: 0.2, biteWeight: 0.85, count: 7, dorsalH: 0.09, tailH: 0.12,
    pectoral: true, iridescent: false, sheen: false, glow: false,
  },
  trout: {
    shape: 'torpedo', halfH: 0.1, halfW: 0.07, bulge: 0.05, amp: 0.06, speed: 0.75, schooling: 0.2,
    lureRadius: 8, lureRate: 0.12, biteWeight: 0.6, count: 5, dorsalH: 0.07, tailH: 0.12,
    pectoral: true, iridescent: true, sheen: false, glow: false,
  },
  carp: {
    shape: 'deep', halfH: 0.2, halfW: 0.1, bulge: 0.18, amp: 0.04, speed: 0.3, schooling: 0.5,
    lureRadius: 10, lureRate: 0.18, biteWeight: 0.7, count: 4, dorsalH: 0.14, tailH: 0.13,
    pectoral: true, iridescent: false, sheen: false, glow: false,
  },
  koi: {
    shape: 'deep', halfH: 0.17, halfW: 0.095, bulge: 0.14, amp: 0.045, speed: 0.35, schooling: 0.7,
    lureRadius: 10, lureRate: 0.14, biteWeight: 0.8, count: 5, dorsalH: 0.08, tailH: 0.12,
    pectoral: true, iridescent: false, sheen: true, glow: false,
  },
  pike: {
    shape: 'slim', halfH: 0.085, halfW: 0.06, bulge: 0.02, amp: 0.07, speed: 0.8, schooling: 0,
    lureRadius: 6, lureRate: 0.08, biteWeight: 0.5, count: 3, dorsalH: 0.07, tailH: 0.14,
    pectoral: false, iridescent: false, sheen: false, glow: false,
  },
  moonfin: {
    shape: 'deep', halfH: 0.16, halfW: 0.07, bulge: 0.12, amp: 0.06, speed: 0.35, schooling: 0.8,
    lureRadius: 9, lureRate: 0.16, biteWeight: 0.4, count: 4, dorsalH: 0.35, tailH: 0.42,
    pectoral: true, iridescent: true, sheen: true, glow: true,
  },
  eel: {
    shape: 'eel', halfH: 0.035, halfW: 0.035, bulge: 0, amp: 0.16, speed: 0.4, schooling: 0,
    lureRadius: 5, lureRate: 0.1, biteWeight: 0.3, count: 2, dorsalH: 0.05, tailH: 0.05,
    pectoral: false, iridescent: false, sheen: false, glow: false,
  },
};

export function speciesById(id: string): FishSpecies | undefined {
  return FISH_SPECIES.find((s) => s.id === id);
}

/**
 * Anwesenheit 0..1 einer Art bei gegebener Tageszeit und Wetter.
 * 0 = nicht sichtbar (zieht sich in tiefes Wasser zurück), 1 = voll präsent.
 */
export function presenceFor(sp: FishSpecies, env: Pick<Env, 'daylight' | 'dawnDusk' | 'rain'>): number {
  const d = clamp01(env.daylight);
  const k = clamp01(env.dawnDusk);
  const r = clamp01(env.rain);
  if (sp.id === 'pike') return 0.45 + 0.55 * k; // hält sich in der Dämmerung nahe am Ufer auf
  if (sp.id === 'moonfin') return 0.03 + 0.97 * clamp01((0.75 - d) * 2.5); // nur Nacht
  switch (sp.dayAffinity) {
    case 'day':
      return 0.08 + 0.92 * d;
    case 'dusk':
      return 0.12 + 0.88 * k;
    case 'night':
      return 0.03 + 0.97 * clamp01((0.75 - d) * 2.5);
    case 'rain':
      return 0.02 + 0.98 * r; // Aale kommen mit dem Regen
    default:
      return 0.85 + 0.15 * d;
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
