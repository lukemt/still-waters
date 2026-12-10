// Angel-Zustandsmaschine: Kraft laden, werfen, warten, Biss, Anhieb, einholen, Fang oder Entkommen.
// Die Tageszeit und das Wetter bestimmen die Bisschance. Kein Game-Over, kein Zeitdruck.
import type * as THREE from 'three';
import type { Env } from '../core/types';
import type { Input } from '../core/input';
import type { Rod } from './rod';
import type { FishPopulation, FishInstance } from './fish';
import type { Journal } from './journal';
import { recordCatch, saveJournal } from './journal';
import type { HUD } from '../ui/hud';
import type { Ambience } from '../audio/audio';
import { DOCK_POS, MAX_CAST, WATER_Y } from '../core/constants';
import { sampleBathymetry } from '../world/terrain';

export type SessionState =
  | 'idle'
  | 'charging'
  | 'flying'
  | 'waiting'
  | 'bite'
  | 'hooking'
  | 'reeling'
  | 'caught'
  | 'escaped';

export interface FishingSession {
  state: SessionState;
  update(env: Env, dt: number, input: Input): void;
  forceBite(): void; // nur Debug
  /** Erweiterung: Spannung für rod.update (0..1). */
  readonly tension: number;
  /** Erweiterung: Köderposition für fish.update, null solange die Pose nicht im Wasser ist. */
  readonly lure: THREE.Vector3 | null;
}

export interface FishingSessionDeps {
  rod: Rod;
  fish: FishPopulation;
  journal: Journal;
  hud: HUD;
  audio: Ambience;
  raycastWater: (ndc: THREE.Vector2) => THREE.Vector3 | null;
}

const CHARGE_TIME = 1.5; // Sekunden bis volle Kraft
const BITE_WINDOW = 0.9; // Sekunden für den Anhieb
const HOOK_TIME = 0.35;
const GREEN_LO = 0.35;
const GREEN_HI = 0.7;
const GREEN_NEEDED = 3; // kumulierte Sekunden im grünen Bereich
const RED_LIMIT = 20; // kumulierte Sekunden im roten Bereich bis zum Entkommen
const RUPTURE_TIME = 0.8; // Spannung am Anschlag, dann reißt die Schnur
const WAIT_START = 5; // frühester Biss
const WAIT_END = 25; // danach beißt nichts mehr
const ROLL_EVERY = 1;

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

/** Bisschance pro Versuch: Dämmerung, Regen und Sturm erhöhen sie. */
function biteChance(env: Env): number {
  const p = 0.42 + 0.3 * clamp(env.dawnDusk, 0, 1) + 0.3 * clamp(env.rain, 0, 1) + 0.1 * clamp(env.storm, 0, 1);
  return clamp(p, 0, 0.92);
}

/** Angel-Zustandsmaschine: Wurf, Warten, Biss, Anhieb, Einholen, Fang. */
export function createFishingSession(deps: FishingSessionDeps): FishingSession {
  const { rod, fish, journal, hud, audio, raycastWater } = deps;

  let state: SessionState = 'idle';
  let wasHeld = false;
  let power = 0;
  let chargeT = 0;
  let castPower = 0;
  let waitT = 0;
  let nextRollAt = WAIT_START;
  let pending: FishInstance | null = null;
  let pendingT = 0;
  let biteT = 0;
  let biter: FishInstance | null = null;
  let hookT = 0;
  let fightT = 0;
  let tension = 0.45;
  let green = 0;
  let red = 0;
  let rupture = 0;
  let burstLeft = 0;
  let burstCd = 3;
  const phA = Math.random() * 6.28;
  const phB = Math.random() * 6.28;
  let resultT = 0;
  let lastStatus = '';
  let forceNext = false;

  function setStatus(text: string) {
    if (text === lastStatus) return;
    lastStatus = text;
    hud.setStatus(text);
  }

  function toIdle(text: string) {
    state = 'idle';
    power = 0;
    hud.setPower(null);
    hud.setTension(null);
    setStatus(text);
  }

  function retractAll() {
    rod.setDip(0);
    rod.retract();
    if (biter && biter.state !== 'caught') biter.state = 'fleeing';
    biter = null;
    pending = null;
  }

  function startBite(f: FishInstance) {
    biter = f;
    f.state = 'nibble';
    state = 'bite';
    biteT = 0;
    audio.playSplash(0.5);
    rod.ring(0.9);
    setStatus('Biss! Jetzt anhauen');
  }

  function hook() {
    if (!biter) return;
    state = 'hooking';
    hookT = 0;
    biter.state = 'hooked';
    rod.setDip(0.6);
    rod.ring(0.6);
    audio.playChime();
    setStatus('Angehakt. Halten zum Einholen');
  }

  function startReel() {
    state = 'reeling';
    tension = 0.45;
    green = 0;
    red = 0;
    rupture = 0;
    fightT = 0;
    burstLeft = 0;
    burstCd = 3 + Math.random() * 2;
    hud.setTension(tension);
    setStatus('Einholen. Die Spannung im grünen Bereich halten');
  }

  function catchFish(f: FishInstance) {
    state = 'caught';
    resultT = 0;
    const lenCm = Math.max(1, Math.round(f.length * 100));
    const prev = journal.catches[f.species.id];
    const isNewBest = !prev || lenCm > prev.best;
    recordCatch(journal, f.species, lenCm);
    saveJournal(journal);
    audio.playCatch();
    hud.showCatch(f.species, lenCm, isNewBest);
    f.state = 'caught';
    rod.setDip(0);
    rod.retract();
    hud.setTension(null);
    hud.setPower(null);
    biter = null;
    setStatus(`Gefangen: ${f.species.name}`);
  }

  function escape(text: string) {
    state = 'escaped';
    resultT = 0;
    if (biter) biter.state = 'fleeing';
    biter = null;
    rod.setDip(0);
    rod.retract();
    hud.setTension(null);
    setStatus(text);
  }

  function doCast(p: number, input: Input) {
    const target = raycastWater(input.pointerNdc);
    hud.setPower(null);
    if (!target) {
      toIdle('Kein Wasser unter dem Zeiger');
      return;
    }
    const ox = DOCK_POS.x;
    const oz = DOCK_POS.z;
    let dx = target.x - ox;
    let dz = target.z - oz;
    const d = Math.hypot(dx, dz);
    if (d < 2) {
      toIdle('Zu nah. Weiter hinauszielen');
      return;
    }
    const reach = Math.max(3, p * MAX_CAST);
    const dist = Math.min(d, reach);
    dx = (dx / d) * dist;
    dz = (dz / d) * dist;
    const lx = ox + dx;
    const lz = oz + dz;
    if (sampleBathymetry(lx, lz) < 0.3) {
      toIdle('Dort ist kein Wasser');
      return;
    }
    castPower = p;
    rod.cast(target.set(lx, WATER_Y, lz));
    state = 'flying';
    setStatus('Wurf');
  }

  setStatus('Maus halten zum Laden, loslassen zum Werfen');

  return {
    get state() {
      return state;
    },

    get tension() {
      if (state === 'reeling') return tension;
      if (state === 'hooking') return 0.45;
      return 0;
    },

    get lure() {
      if (state === 'waiting' || state === 'bite' || state === 'hooking' || state === 'reeling') {
        return rod.bobberPos;
      }
      return null;
    },

    update(env: Env, dt: number, input: Input) {
      const hold = input.held || input.key('Space');
      const pressed = input.pressedThisFrame || input.keyPressed('Space');
      const released = wasHeld && !hold;
      wasHeld = hold;
      const step = clamp(dt, 0, 0.1);

      switch (state) {
        case 'idle': {
          if (hold) {
            state = 'charging';
            chargeT = 0;
            power = 0;
            setStatus('Loslassen zum Werfen');
          }
          break;
        }

        case 'charging': {
          chargeT += step;
          power = clamp(chargeT / CHARGE_TIME, 0, 1);
          hud.setPower(power);
          if (released) doCast(power, input);
          break;
        }

        case 'flying': {
          if (rod.mode === 'floating') {
            state = 'waiting';
            waitT = 0;
            nextRollAt = WAIT_START;
            pending = null;
            audio.playSplash(castPower);
            setStatus('Warte auf einen Biss');
          }
          break;
        }

        case 'waiting': {
          waitT += step;
          if (pending) {
            pendingT += step;
            const gone = pending.state !== 'curious' && pending.state !== 'swim';
            if (gone || pendingT > 22) {
              pending = null;
            } else if (Math.hypot(pending.pos.x - rod.bobberPos.x, pending.pos.z - rod.bobberPos.z) < 1.3) {
              const f = pending;
              pending = null;
              startBite(f);
              break;
            }
          }
          if (pressed) {
            retractAll();
            toIdle('Angel eingeholt');
            break;
          }
          if (forceNext) {
            forceNext = false;
            const f = fish.biteCandidate(rod.bobberPos, 30) ?? fish.fish[0] ?? null;
            if (f) {
              startBite(f);
              break;
            }
          }
          if (!pending && waitT >= nextRollAt && waitT <= WAIT_END) {
            nextRollAt = waitT + ROLL_EVERY;
            if (Math.random() < biteChance(env)) {
              const c = fish.biteCandidate(rod.bobberPos, 30);
              if (c) {
                if (c.state === 'swim') c.state = 'curious';
                pending = c;
                pendingT = 0;
              }
            }
          }
          if (waitT >= WAIT_END) {
            retractAll();
            toIdle('Nichts beißt. Der See ist still');
          }
          break;
        }

        case 'bite': {
          biteT += step;
          rod.setDip(clamp(biteT / 0.22, 0, 1) * 0.9);
          if (pressed) {
            hook();
          } else if (biteT > BITE_WINDOW) {
            if (biter) biter.state = 'fleeing';
            biter = null;
            rod.setDip(0);
            state = 'waiting';
            nextRollAt = waitT + 2;
            setStatus('Der Fisch war schneller');
          }
          break;
        }

        case 'hooking': {
          hookT += step;
          if (hookT >= HOOK_TIME) startReel();
          break;
        }

        case 'reeling': {
          if (!biter) {
            retractAll();
            toIdle('Die Leine ist leer');
            break;
          }
          fightT += step;
          if (burstLeft <= 0) {
            burstCd -= step;
            if (burstCd <= 0) {
              burstLeft = 0.9;
              burstCd = 3.5 + Math.random() * 3;
            }
          } else {
            burstLeft -= step;
          }
          const wob = 0.5 + 0.22 * Math.sin(fightT * 0.9 + phA) + 0.12 * Math.sin(fightT * 2.3 + phB);
          const pull = clamp(wob + (burstLeft > 0 ? 0.32 : 0), 0, 1);
          tension += ((hold ? 0.46 : -0.32) + (pull - 0.5) * 1.1) * step;
          tension = clamp(tension, 0, 1);
          rupture = tension >= 0.97 ? rupture + step : Math.max(0, rupture - step);
          if (tension >= GREEN_LO && tension <= GREEN_HI) green += step;
          else red += step;
          rod.reel(hold ? 0.8 : 0.05);
          hud.setTension(tension);
          if (green >= GREEN_NEEDED) {
            catchFish(biter);
          } else if (rupture >= RUPTURE_TIME) {
            escape('Die Schnur ist gerissen');
          } else if (red >= RED_LIMIT) {
            escape('Der Fisch ist entkommen');
          }
          break;
        }

        case 'caught':
        case 'escaped': {
          resultT += step;
          const limit = state === 'caught' ? 4 : 2.8;
          if (resultT >= limit) toIdle('Angel bereit. Maus halten zum Laden');
          break;
        }
      }

    },

    forceBite() {
      forceNext = true;
      if (state === 'waiting') {
        forceNext = false;
        const f = fish.biteCandidate(rod.bobberPos, 30) ?? fish.fish[0] ?? null;
        if (f) startBite(f);
      }
    },
  };
}
