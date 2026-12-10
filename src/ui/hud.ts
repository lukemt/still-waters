// HUD-Overlay: Status, Kraft-Ring, Spannungs-Balken, Uhr/Wetter, Fangkarte, Atem-Meditation.
// Alle Texte Deutsch. Reines DOM, keine Abhängigkeiten. Pointer-Events nur auf den Schaltflächen.
import type { FishSpecies } from '../fishing/species';
import type { Quality } from '../core/types';

export type HudAction = 'journal' | 'mute' | 'meditate' | 'quality' | 'posture';

export interface HUD {
  setStatus(text: string): void;
  setPower(v: number | null): void;
  setTension(v: number | null): void;
  setClock(text: string): void;
  setWeather(text: string): void;
  setMeditation(on: boolean): void;
  showCatch(species: FishSpecies, length: number, isNewBest: boolean): void;
  onAction(cb: (a: HudAction) => void): void;
  dispose(): void;
  /** Zusätzlich: Beschriftung der Ton-Schaltfläche. */
  setMuted(on: boolean): void;
  /** Zusätzlich: Beschriftung der Qualitäts-Schaltfläche. */
  setQuality(q: Quality): void;
}

const RING_R = 34;
const RING_C = 2 * Math.PI * RING_R;
const CATCH_MS = 6000;
const QUALITY_LABEL: Record<Quality, string> = { low: 'niedrig', medium: 'mittel', high: 'hoch' };

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function setLabel(b: HTMLElement, text: string): void {
  const l = b.querySelector('.hud-btn-label');
  if (l) l.textContent = text;
}

/** Tension-Zone: 0..1, grün zwischen 0.3 und 0.7. */
function tensionZone(v: number): string {
  if (v < 0.12) return 'slack';
  if (v < 0.3) return 'low';
  if (v <= 0.7) return 'ok';
  if (v <= 0.88) return 'high';
  return 'red';
}

/** HUD-Overlay im Wurzelelement (#ui). */
export function createHUD(root: HTMLElement): HUD {
  const doc = root.ownerDocument;
  const wrap = el(doc, 'div', 'hud');
  wrap.setAttribute('aria-live', 'polite');

  // Uhr und Wetter, oben links
  const clock = el(doc, 'div', 'hud-clock');
  const timeEl = el(doc, 'span', 'hud-time');
  const weatherEl = el(doc, 'span', 'hud-weather');
  clock.append(timeEl, weatherEl);

  // Aktionen, oben rechts
  const actions = el(doc, 'div', 'hud-actions');
  const listeners: Array<(a: HudAction) => void> = [];
  const btn = (label: string, key: string, action: HudAction): HTMLButtonElement => {
    const b = el(doc, 'button', 'hud-btn');
    b.type = 'button';
    b.setAttribute('aria-keyshortcuts', key);
    b.append(el(doc, 'span', 'hud-btn-label', label), el(doc, 'kbd', undefined, key));
    b.addEventListener('click', () => {
      for (const cb of listeners) cb(action);
    });
    return b;
  };
  const btnJournal = btn('Journal', 'J', 'journal');
  const btnMed = btn('Meditation', 'B', 'meditate');
  const btnMute = btn('Ton aus', 'M', 'mute');
  const btnQuality = btn('Qualität', 'Q', 'quality');
  actions.append(btnJournal, btnMed, btnMute, btnQuality);

  // Status, unten mittig
  const status = el(doc, 'div', 'hud-status');
  let lastStatus = '';

  // Kraft-Ring, folgt dem Zeiger
  const power = el(doc, 'div', 'hud-power');
  power.innerHTML =
    `<svg viewBox="0 0 84 84" aria-hidden="true">` +
    `<circle class="ring-track" cx="42" cy="42" r="${RING_R}"></circle>` +
    `<circle class="ring-fill" cx="42" cy="42" r="${RING_R}" ` +
    `stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${RING_C.toFixed(2)}"></circle>` +
    `</svg>`;
  const ringFill = power.querySelector<SVGCircleElement>('.ring-fill');
  let ptrX = window.innerWidth / 2;
  let ptrY = window.innerHeight * 0.7;
  let lastPower: number | null = null;

  // Spannungs-Balken, rechts
  const tension = el(doc, 'div', 'hud-tension');
  const track = el(doc, 'div', 'tension-track');
  const zone = el(doc, 'div', 'tension-zone');
  const fill = el(doc, 'div', 'tension-fill');
  const mark = el(doc, 'div', 'tension-mark');
  track.append(zone, fill, mark);
  tension.append(track, el(doc, 'span', 'tension-label', 'Spannung'));
  let lastTension: number | null = null;
  let lastZone = '';

  // Hinweise, unten
  const hints = el(doc, 'div', 'hud-hints');
  // Steuerungs-Zeile über den Tasten (Umschauen, Haltung, Gehen, Zoom); im Meditationsmodus ausgeblendet
  hints.append(
    el(doc, 'div', 'hud-look', 'Rechte Maustaste / Pfeile: Umschauen · C: Sitzen/Stehen · Shift+A/D: Gehen · Rad: Zoom'),
  );
  const hint = (key: string, text: string): void => {
    const s = el(doc, 'span', 'hud-hint');
    s.append(el(doc, 'kbd', undefined, key), ` ${text}`);
    hints.append(s);
  };
  hint('J', 'Journal');
  hint('B', 'Meditation');
  hint('M', 'Ton');
  hint('Q', 'Qualität');
  hint('Esc', 'Titel');

  // Fangkarte
  const card = el(doc, 'div', 'hud-catch');
  const cardKicker = el(doc, 'div', 'catch-kicker', 'Fang');
  const cardName = el(doc, 'div', 'catch-name');
  const cardLatin = el(doc, 'div', 'catch-latin');
  const cardLen = el(doc, 'div', 'catch-len');
  const cardRecord = el(doc, 'div', 'catch-record', 'Neuer Rekord');
  card.append(cardKicker, cardName, cardLatin, cardLen, cardRecord);
  let catchTimer: number | undefined;

  // Meditation: Atem-Kreis, 4 s ein, 6 s aus (CSS, 10 s Zyklus)
  const med = el(doc, 'div', 'hud-med');
  med.setAttribute('role', 'status');
  const medRing = el(doc, 'div', 'med-ring');
  medRing.append(el(doc, 'div', 'med-circle'));
  const medText = el(doc, 'div', 'med-text');
  medText.append(el(doc, 'div', 'med-title', 'Atme ruhig'));
  const phase = el(doc, 'div', 'med-phase');
  phase.append(el(doc, 'span', 'ph-in', 'Einatmen'), el(doc, 'span', 'ph-out', 'Ausatmen'));
  medText.append(phase);
  med.append(medRing, medText, el(doc, 'div', 'med-hint', 'B beendet'));

  wrap.append(clock, actions, status, power, tension, card, hints, med);
  root.append(wrap);

  // Zeiger verfolgen, damit der Kraft-Ring unter dem Cursor bleibt
  const onPointer = (e: PointerEvent): void => {
    ptrX = e.clientX;
    ptrY = e.clientY;
  };
  window.addEventListener('pointermove', onPointer);
  window.addEventListener('pointerdown', onPointer);

  const hud: HUD = {
    setStatus(text: string): void {
      if (text === lastStatus) return;
      lastStatus = text;
      if (text) {
        status.textContent = text;
        status.classList.add('is-on');
      } else {
        // Text bleibt beim Ausblenden stehen, damit der Fade nicht springt
        status.classList.remove('is-on');
      }
    },

    setPower(v: number | null): void {
      if (v === null) {
        if (lastPower !== null) power.classList.remove('is-on');
        lastPower = null;
        return;
      }
      const p = Math.round(clamp01(v) * 1000) / 1000;
      if (lastPower === null) power.classList.add('is-on');
      if (p !== lastPower && ringFill) {
        ringFill.setAttribute('stroke-dashoffset', (RING_C * (1 - p)).toFixed(2));
      }
      lastPower = p;
      power.style.transform = `translate3d(${ptrX.toFixed(1)}px, ${ptrY.toFixed(1)}px, 0)`;
    },

    setTension(v: number | null): void {
      if (v === null) {
        if (lastTension !== null) tension.classList.remove('is-on');
        lastTension = null;
        return;
      }
      const c = clamp01(v);
      if (lastTension === null) tension.classList.add('is-on');
      if (c !== lastTension) {
        const pct = `${(c * 100).toFixed(1)}%`;
        fill.style.height = pct;
        mark.style.bottom = pct;
        const z = tensionZone(c);
        if (z !== lastZone) {
          tension.dataset.zone = z;
          lastZone = z;
        }
      }
      lastTension = c;
    },

    setClock(text: string): void {
      if (timeEl.textContent !== text) timeEl.textContent = text;
    },

    setWeather(text: string): void {
      if (weatherEl.textContent !== text) weatherEl.textContent = text;
    },

    setMeditation(on: boolean): void {
      wrap.classList.toggle('is-meditating', on);
      med.classList.toggle('is-on', on);
    },

    showCatch(species: FishSpecies, length: number, isNewBest: boolean): void {
      cardName.textContent = species.name;
      cardLatin.textContent = species.latin;
      cardLen.textContent = `${Math.round(length)} cm`;
      cardRecord.classList.toggle('is-visible', isNewBest);
      card.classList.remove('is-on');
      void card.offsetWidth; // Einblend-Animation neu starten
      card.classList.add('is-on');
      if (catchTimer !== undefined) window.clearTimeout(catchTimer);
      catchTimer = window.setTimeout(() => card.classList.remove('is-on'), CATCH_MS);
    },

    onAction(cb: (a: HudAction) => void): void {
      listeners.push(cb);
    },

    setMuted(on: boolean): void {
      setLabel(btnMute, on ? 'Ton an' : 'Ton aus');
      btnMute.classList.toggle('is-active', on);
    },

    setQuality(q: Quality): void {
      setLabel(btnQuality, `Qualität: ${QUALITY_LABEL[q]}`);
    },

    dispose(): void {
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerdown', onPointer);
      if (catchTimer !== undefined) window.clearTimeout(catchTimer);
      wrap.remove();
      listeners.length = 0;
    },
  };

  return hud;
}
