// Eingabe: Maus, Touch, Stift (Pointer-Events auf dem Canvas), Mausrad und Tasten (e.code).
// Frame-basierte Flags: pressedThisFrame / releasedThisFrame / keyPressed / pointerDelta / wheelDelta
// gelten bis endFrame(). Hauptaktion (held, pressed/released) = linke Maustaste ODER Leertaste (Wurf).
// Rechte Maustaste (rightHeld, pointerDelta) dient nur dem Umschauen. Blur/Tab-Wechsel setzt alles zurück.
import * as THREE from 'three';

export interface Input {
  held: boolean;
  pressedThisFrame: boolean;
  releasedThisFrame: boolean;
  /** Rechte Maustaste gehalten (Umschauen per Ziehen). */
  rightHeld: boolean;
  /** Mausbewegung seit letztem Frame, nur während rechter Taste (x: nach rechts, y: nach unten, Pixel). */
  pointerDelta: THREE.Vector2;
  /** Mausrad seit letztem Frame (Pixel, positiv = nach unten gescrollt). */
  wheelDelta: number;
  pointerNdc: THREE.Vector2;
  key(code: string): boolean;
  keyPressed(code: string): boolean;
  endFrame(): void;
  onAny(cb: () => void): void;
  /** Entfernt alle Listener (optional, zusätzlich zur Signatur). */
  dispose?(): void;
}

/** Tasten, die die Hauptaktion auslösen (zusätzlich zur Maus). */
const ACTION_KEYS = new Set<string>(['Space']);

/** Tasten, die der Browser sonst scrollt; nur wenn kein Bedienelement fokussiert ist. */
const SWALLOW_KEYS = new Set<string>(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export function createInput(canvas: HTMLElement): Input {
  const keysDown = new Set<string>();
  const keysPressed = new Set<string>();
  const listeners: Array<() => void> = [];

  let pointerId: number | null = null; // aktiver Zeiger (erster Finger / linke Maustaste)
  let pointerHeld = false;
  let spaceHeld = false;

  const input: Input = {
    held: false,
    pressedThisFrame: false,
    releasedThisFrame: false,
    rightHeld: false,
    pointerDelta: new THREE.Vector2(0, 0),
    wheelDelta: 0,
    pointerNdc: new THREE.Vector2(0, -0.2),
    key: (code: string) => keysDown.has(code),
    keyPressed: (code: string) => keysPressed.has(code),
    endFrame() {
      input.pressedThisFrame = false;
      input.releasedThisFrame = false;
      input.pointerDelta.set(0, 0);
      input.wheelDelta = 0;
      keysPressed.clear();
    },
    onAny(cb: () => void) {
      listeners.push(cb);
    },
    dispose() {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('touchmove', preventDefault);
      canvas.removeEventListener('contextmenu', preventDefault);
      window.removeEventListener('pointermove', onWindowMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };

  function fire() {
    for (const cb of listeners) cb();
  }

  function setHeld(next: boolean) {
    if (next === input.held) return;
    input.held = next;
    if (next) input.pressedThisFrame = true;
    else input.releasedThisFrame = true;
  }

  function recompute() {
    setHeld(pointerHeld || spaceHeld);
  }

  function updateNdc(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const x = ((e.clientX - r.left) / r.width) * 2 - 1;
    const y = -(((e.clientY - r.top) / r.height) * 2 - 1);
    input.pointerNdc.set(x, y);
  }

  function preventDefault(e: Event) {
    e.preventDefault();
  }

  function isRightButton(e: PointerEvent): boolean {
    return e.pointerType === 'mouse' && e.button === 2;
  }

  function onPointerDown(e: PointerEvent) {
    if (isRightButton(e)) {
      input.rightHeld = true;
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    updateNdc(e);
    if (pointerId !== null) return; // weiterer Finger: nur Ziel nachführen
    pointerId = e.pointerId;
    pointerHeld = true;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* Capture nicht verfügbar: Up kommt trotzdem über das Fenster */
    }
    recompute();
    fire();
  }

  function onPointerMove(e: PointerEvent) {
    if (pointerId === null || e.pointerId === pointerId) updateNdc(e);
    // Stuck-Schutz: Maus-Taste wurde außerhalb des Fensters losgelassen
    if (pointerHeld && e.pointerId === pointerId && e.pointerType === 'mouse' && e.buttons === 0) {
      releasePointer(e);
    }
  }

  /** Rechte Taste zieht: Fenster-Listener, damit das Ziehen auch über Bedienelemente läuft. */
  function onWindowMove(e: PointerEvent) {
    if (!input.rightHeld) return;
    if (e.pointerType === 'mouse') {
      if ((e.buttons & 2) === 0) {
        input.rightHeld = false; // Taste außerhalb des Fensters losgelassen
        return;
      }
    }
    input.pointerDelta.x += e.movementX;
    input.pointerDelta.y += e.movementY;
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 300 : 1;
    input.wheelDelta += e.deltaY * scale;
  }

  function releasePointer(e: PointerEvent) {
    pointerId = null;
    pointerHeld = false;
    updateNdc(e);
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* bereits freigegeben */
    }
    recompute();
  }

  function onPointerUp(e: PointerEvent) {
    if (isRightButton(e)) {
      input.rightHeld = false;
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerId !== pointerId) return;
    releasePointer(e);
  }

  function onPointerCancel(e: PointerEvent) {
    input.rightHeld = false;
    if (e.pointerId !== pointerId) return;
    releasePointer(e);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (SWALLOW_KEYS.has(e.code) && !isInteractive(e.target)) e.preventDefault();
    if (e.repeat) return;
    keysDown.add(e.code);
    keysPressed.add(e.code);
    if (ACTION_KEYS.has(e.code)) {
      spaceHeld = true;
      recompute();
    }
    fire();
  }

  function onKeyUp(e: KeyboardEvent) {
    keysDown.delete(e.code);
    if (ACTION_KEYS.has(e.code)) {
      spaceHeld = false;
      recompute();
    }
  }

  /** Fenster verliert den Fokus: alle gehaltenen Zustände lösen, damit nichts hängen bleibt. */
  function reset() {
    keysDown.clear();
    spaceHeld = false;
    pointerId = null;
    pointerHeld = false;
    input.rightHeld = false;
    input.pointerDelta.set(0, 0);
    input.wheelDelta = 0;
    recompute();
  }

  function onVisibility() {
    if (document.hidden) reset();
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('touchmove', preventDefault, { passive: false });
  canvas.addEventListener('contextmenu', preventDefault);
  window.addEventListener('pointermove', onWindowMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', onVisibility);

  return input;
}

/** Bedienelemente behalten ihre Leertaste (Button-Aktivierung, Eingabefelder). */
function isInteractive(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.closest('button, input, textarea, select, a, [contenteditable="true"]') !== null;
}
