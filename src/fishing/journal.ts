// Fang-Journal: localStorage mit try/catch und Schema-Prüfung (kaputte Werte fallen auf leer zurück).
import type { FishSpecies } from './species';
import { FISH_SPECIES } from './species';

export interface CatchRecord {
  count: number;
  best: number; // Bestlänge in Zentimetern
}

export interface Journal {
  catches: Record<string, CatchRecord>;
}

export const JOURNAL_KEY = 'stille-gewaesser.journal';

export function emptyJournal(): Journal {
  return { catches: {} };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Prüft ein geladenes Objekt und übernimmt nur gültige Einträge bekannter Arten. */
function sanitize(data: unknown): Journal {
  const out = emptyJournal();
  if (!isRecord(data) || !isRecord(data.catches)) return out;
  const known = new Set(FISH_SPECIES.map((s) => s.id));
  for (const [id, raw] of Object.entries(data.catches)) {
    if (!known.has(id) || !isRecord(raw)) continue;
    const count = raw.count;
    const best = raw.best;
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 1) continue;
    if (typeof best !== 'number' || !Number.isFinite(best) || best < 0) continue;
    out.catches[id] = {
      count: Math.min(1_000_000, Math.floor(count)),
      best: Math.min(1000, Math.round(best)),
    };
  }
  return out;
}

/** Lädt das Fang-Journal aus localStorage (try/catch). */
export function loadJournal(): Journal {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return emptyJournal();
    const raw = window.localStorage.getItem(JOURNAL_KEY);
    if (!raw) return emptyJournal();
    return sanitize(JSON.parse(raw));
  } catch {
    return emptyJournal();
  }
}

/** Verbucht einen Fang (Anzahl, Bestlänge in cm). */
export function recordCatch(j: Journal, species: FishSpecies, length: number): void {
  if (!Number.isFinite(length) || length <= 0) return;
  const cur = j.catches[species.id] ?? { count: 0, best: 0 };
  j.catches[species.id] = {
    count: cur.count + 1,
    best: Math.max(cur.best, Math.round(length)),
  };
}

/** Speichert in localStorage (try/catch). */
export function saveJournal(j: Journal): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(JOURNAL_KEY, JSON.stringify(j));
  } catch {
    /* Speicher gesperrt oder voll: Journal bleibt für diese Sitzung */
  }
}
