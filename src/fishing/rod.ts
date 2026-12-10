// Angel im Kamerabild (rechts unten): Rute als Segmentkette, Schnur als Verlet-Kette,
// Pose (Bobber) auf dem Wasser, Wasser-Ringe bei Auftreffen und Biss.
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import type { Env } from '../core/types';
import { DOCK_POS, MAX_CAST, WATER_Y } from '../core/constants';
import { heightAt } from '../world/terrain';

export interface Rod {
  update(env: Env, dt: number, sessionTension: number): void;
  cast(target: THREE.Vector3): void;
  reel(strength: number): void;
  retract(): void;
  bobber: THREE.Object3D;
  bobberPos: THREE.Vector3;
  tip: THREE.Vector3;
  dispose(): void;
  /** Erweiterung: Eintauchen der Pose, 0 = oben, 1 = tief. */
  setDip(v: number): void;
  /** Erweiterung: Wasser-Ring an der Pose (0..1 Stärke). */
  ring(strength?: number): void;
  /** Zusatz: Ruheposition der Pose (Wasser vor dem Steg). */
  readonly restPos: THREE.Vector3;
  /** Erweiterung: 'idle' (ohne Pose), 'flying', 'floating', 'retracting'. */
  readonly mode: 'idle' | 'flying' | 'floating' | 'retracting';
}

const ROD_SEGS = 10;
const LINE_PTS = 24;
const RING_POOL = 8;
const TAU = Math.PI * 2;

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
// Kürzere, flachere Rute: Griff unten rechts im Bild (sichtbar), Spitze weit unter der Baumlinie
const HAND = new THREE.Vector3(0.3, -0.22, -0.5);
const TIP_REST = new THREE.Vector3(0.24, -0.15, -0.82);
const _tipP = new THREE.Vector3();
const _sway = new THREE.Vector3();
const _rodDir = new THREE.Vector3();
const _guideDir = new THREE.Vector3();
const BEND_DIR = new THREE.Vector3(-0.35, -1, 0.15).normalize();

/** Ruheposition des Schwimmers: Wasser in ca. 4..14 m vor dem Steg (sonst fester Rückfallpunkt). */
function findRestPos(): THREE.Vector3 {
  // Tiefes Wasser (mind. ca. 1 m) bevorzugt: dort liegt auch der Fischschwarm
  for (let d = 14; d >= 6; d -= 0.5) {
    const x = 0.9;
    const z = DOCK_POS.z - d;
    if (heightAt(x, z) < -1.0) return new THREE.Vector3(x, WATER_Y, z);
  }
  return new THREE.Vector3(0.9, WATER_Y, DOCK_POS.z - 12);
}

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

function waveY(x: number, z: number, t: number, amp: number): number {
  return (
    amp *
    (Math.sin(x * 0.9 + t * 2.1) * 0.5 +
      Math.sin(z * 1.3 - t * 1.7) * 0.35 +
      Math.sin((x + z) * 0.6 + t * 1.1) * 0.25)
  );
}

/** Angel-Rig, Verlet-Schnur, Pose und Ringe. */
export function createRod(scene: THREE.Scene, camera: THREE.PerspectiveCamera): Rod {
  if (!camera.parent) scene.add(camera);
  const root = new THREE.Group();
  root.name = 'rod-root';
  root.position.copy(HAND);
  camera.add(root);

  // --- Rute ---
  // Helles Kohlefaser-Grau mit feinem Köper-Muster (prozedurale Textur, kein Asset)
  const weave = document.createElement('canvas');
  weave.width = weave.height = 32;
  const wctx = weave.getContext('2d');
  if (wctx) {
    // Helles Grau mit feinem Köper-Gewebe (Kohlefaser), matt
    wctx.fillStyle = '#c4cad0';
    wctx.fillRect(0, 0, 32, 32);
    wctx.strokeStyle = 'rgba(70,76,84,0.35)';
    wctx.lineWidth = 3;
    for (let i = -32; i < 64; i += 8) {
      wctx.beginPath();
      wctx.moveTo(i, 0);
      wctx.lineTo(i + 32, 32);
      wctx.stroke();
    }
  }
  const weaveTex = new THREE.CanvasTexture(weave);
  weaveTex.colorSpace = THREE.SRGBColorSpace;
  weaveTex.wrapS = weaveTex.wrapT = THREE.RepeatWrapping;
  weaveTex.repeat.set(2, 3);
  // Kohlefaser-Blank: helles, mattes Grau mit Köper-Struktur, nur leichter Lack-Glanz
  const carbon = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: weaveTex,
    roughness: 0.6,
    metalness: 0,
    clearcoat: 0.25,
    clearcoatRoughness: 0.45,
    emissive: 0x101214,
    emissiveIntensity: 0.4,
  });
  // Griffbereich (unteres Drittel): dunkler Kork
  const corkRodMat = new THREE.MeshStandardMaterial({ color: 0x5e4129, roughness: 0.85 });
  const segGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, false);
  const segs: THREE.Mesh[] = [];
  const GRIP_SEGS = Math.round(ROD_SEGS / 3);
  for (let k = 0; k < ROD_SEGS; k++) {
    const m = new THREE.Mesh(segGeo, k < GRIP_SEGS ? corkRodMat : carbon);
    m.castShadow = false;
    root.add(m);
    segs.push(m);
  }
  const corkMat = new THREE.MeshStandardMaterial({ color: 0x5e4129, roughness: 0.85 });
  const cork = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.016, 0.2, 12), corkMat);
  // Rollensitz: kleine Metallrolle mit Glanz unter dem Griff
  const reel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.02, 0.02, 0.04, 16),
    new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.2, metalness: 0.95 }),
  );
  // Wicklung (dunkler Faden) und Ringe am Griff
  const wrapMat = new THREE.MeshStandardMaterial({ color: 0x2a2320, roughness: 0.6 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0xdfe3e8, roughness: 0.2, metalness: 0.95 });
  root.add(cork, reel);

  const dir0 = TIP_REST.clone().sub(HAND).normalize();
  // Griff und Rolle liegen am Stiel, unabhängig von der Biegung
  // root liegt im Griffpunkt HAND: alle Positionen hier sind root-relativ (ohne HAND)
  cork.position.copy(dir0).multiplyScalar(-0.1);
  cork.quaternion.setFromUnitVectors(Y_AXIS, dir0);
  reel.position.copy(dir0).multiplyScalar(-0.04).add(new THREE.Vector3(0, -0.05, 0));
  reel.rotation.z = Math.PI / 2;
  // Wicklung: 9 enge Windungen über dem vorderen Korkteil
  const wrapGeo = new THREE.TorusGeometry(0.0205, 0.0022, 5, 14);
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const w = new THREE.Mesh(wrapGeo, wrapMat);
    w.position.copy(dir0).multiplyScalar(-0.035 + t * 0.07);
    w.quaternion.setFromUnitVectors(Z_AXIS, dir0);
    root.add(w);
  }
  // Ringe am Griff: Fußring und Endring (Metall)
  const gripRingGeo = new THREE.TorusGeometry(0.0225, 0.0018, 5, 14);
  for (const along of [-0.2, 0.0]) {
    const r = new THREE.Mesh(gripRingGeo, metalMat);
    r.position.copy(dir0).multiplyScalar(along);
    r.quaternion.setFromUnitVectors(Z_AXIS, dir0);
    root.add(r);
  }
  // Rutenringe (Leitringe) entlang der Rute: werden in updateRod() positioniert
  const guideGeo = new THREE.TorusGeometry(0.0075, 0.0011, 4, 10);
  const guides: THREE.Mesh[] = [];
  for (const s of [0.22, 0.4, 0.58, 0.74, 0.88, 1.0]) {
    const g = new THREE.Mesh(guideGeo, metalMat);
    g.userData.s = s;
    root.add(g);
    guides.push(g);
  }

  // --- Hand und Unterarm: umschließen den Griff, der Arm führt aus dem Bild unten rechts ---
  const arm = new THREE.Group();
  arm.name = 'rod-arm';
  camera.add(arm);
  // Hand: schmal, dunkler Hautton. Ärmelansatz nur angedeutet (kurze Manschette am Handgelenk, läuft aus dem Bild)
  const skinMat = new THREE.MeshStandardMaterial({ color: 0x5c3e2e, roughness: 0.75 });
  const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x2b3a33, roughness: 0.9 });
  const handC = HAND.clone().addScaledVector(dir0, -0.06);
  const handGeo = new THREE.SphereGeometry(1, 16, 12);
  const hand = new THREE.Mesh(handGeo, skinMat);
  hand.position.copy(handC);
  hand.quaternion.setFromUnitVectors(Y_AXIS, dir0);
  hand.scale.set(0.016, 0.03, 0.018);
  const armDir = new THREE.Vector3(0.45, -0.85, 0.2).normalize();
  const armLen = 0.12;
  const forearmGeo = new THREE.CylinderGeometry(0.02, 0.018, armLen, 14);
  const forearm = new THREE.Mesh(forearmGeo, sleeveMat);
  forearm.position.copy(handC).addScaledVector(armDir, 0.05 + armLen * 0.5);
  forearm.quaternion.setFromUnitVectors(Y_AXIS, armDir);
  arm.add(hand, forearm);

  const rodPts: THREE.Vector3[] = [];
  for (let k = 0; k <= ROD_SEGS; k++) rodPts.push(new THREE.Vector3());

  // --- Pose ---
  const bobber = new THREE.Group();
  bobber.name = 'bobber';
  // Schwimmer: roter Kopf (leicht gestreckte Kugel, halb im Wasser) und weißer, spitz zulaufender Schaft
  // Kopf sitzt mit seinem unteren Drittel im Wasser, der Schaft ragt daraus hervor
  const headR = 0.095;
  const redMat = new THREE.MeshStandardMaterial({ color: 0xe02a16, roughness: 0.35, emissive: 0x4a0e05 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xfbfaf6, roughness: 0.4, emissive: 0x33332f });
  const head = new THREE.Mesh(new THREE.SphereGeometry(headR, 16, 10), redMat);
  head.scale.set(1, 1.1, 1);
  head.position.y = 0.04;
  const shaftProfile = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.014, 0.0),
    new THREE.Vector2(0.012, 0.1),
    new THREE.Vector2(0.006, 0.2),
    new THREE.Vector2(0.0, 0.22),
  ];
  const shaft = new THREE.Mesh(new THREE.LatheGeometry(shaftProfile, 8), whiteMat);
  shaft.position.y = 0.04 + headR * 1.1;
  bobber.add(head, shaft);
  bobber.visible = false;
  scene.add(bobber);

  // Ruheposition: flaches Wasser vor dem Steg, Pose schwimmt dort (Schnur von der Rutenspitze sichtbar)
  const restPos = findRestPos();
  const bobberPos = new THREE.Vector3(0, WATER_Y, 0);
  const tip = new THREE.Vector3();
  const tipLocal = new THREE.Vector3();

  // --- Schnur (Verlet, Fat-Line) ---
  const linePts: THREE.Vector3[] = [];
  for (let i = 0; i < LINE_PTS; i++) {
    linePts.push(new THREE.Vector3());
  }
  const lineFlat = new Float32Array(LINE_PTS * 3);
  const lineGeo = new LineGeometry();
  const lineMat = new LineMaterial({
    color: 0xeef2ee,
    linewidth: 2.2,
    transparent: true,
    opacity: 0.85,
    worldUnits: false,
  });
  const line = new Line2(lineGeo, lineMat);
  line.frustumCulled = false;
  line.visible = false;
  scene.add(line);
  let lineReady = false;

  // --- Ringe ---
  const ringGeo = new THREE.RingGeometry(0.92, 1, 56);
  ringGeo.rotateX(-Math.PI / 2);
  const rings: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; age: number; life: number; strength: number; active: boolean; scale: number; alpha: number }[] = [];
  for (let i = 0; i < RING_POOL; i++) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xeaf7ff, transparent: true, opacity: 0, depthWrite: false });
    const mesh = new THREE.Mesh(ringGeo, mat);
    mesh.visible = false;
    mesh.renderOrder = 2;
    scene.add(mesh);
    rings.push({ mesh, mat, age: 0, life: 1.6, strength: 0, active: false, scale: 1, alpha: 1 });
  }

  // --- Zustand ---
  let mode: Rod['mode'] = 'idle';
  bobber.position.copy(restPos);
  bobber.visible = true;
  let flyT = 0;
  let flyDur = 1;
  const flyFrom = new THREE.Vector3();
  const flyTo = new THREE.Vector3();
  let retractT = 0;
  let dip = 0;
  let dipTarget = 0;
  let lastDt = 1 / 60;
  const restW = new THREE.Vector3();
  const _anchor = new THREE.Vector3();
  let time = 0;
  let wind = 0.2;
  let storm = 0;

  function spawnRing(x: number, z: number, strength: number, life: number) {
    let r = rings.find((q) => !q.active);
    if (!r) r = rings.reduce((a, b) => (a.age > b.age ? a : b));
    r.active = true;
    // Phase: kleiner zufälliger Startversatz; Radius und Alpha je Ring verschieden
    r.age = -Math.random() * 0.14;
    r.life = life * (0.85 + 0.3 * Math.random());
    r.strength = strength;
    r.scale = 0.7 + 0.6 * Math.random();
    r.alpha = 0.55 + 0.45 * Math.random();
    r.mesh.position.set(x, WATER_Y + 0.012, z);
    r.mesh.visible = false;
  }

  function updateRod(dtR: number, t: number, tension: number) {
    const v = clamp(tension, 0, 1);
    const bend = 0.015 + 0.09 * v;
    const swayX = Math.sin(t * 0.55) * 0.01 + Math.sin(t * 0.23) * 0.006;
    const swayY = Math.sin(t * 0.8) * 0.008;
    const tipP = _tipP.copy(TIP_REST).add(_sway.set(swayX, swayY, 0));
    const d = _rodDir.copy(tipP).sub(HAND);
    for (let k = 0; k <= ROD_SEGS; k++) {
      const s = k / ROD_SEGS;
      const p = rodPts[k];
      p.copy(d).multiplyScalar(s);
      p.addScaledVector(BEND_DIR, bend * Math.pow(Math.sin(Math.PI * s), 1.2) * (0.4 + s * 0.6));
    }
    for (let k = 0; k < ROD_SEGS; k++) {
      const a = rodPts[k];
      const b = rodPts[k + 1];
      const sd = b.clone().sub(a);
      const len = sd.length();
      const m = segs[k];
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(Y_AXIS, sd.divideScalar(len || 1));
      const s = (k + 0.5) / ROD_SEGS;
      const r = 0.013 * (1 - s) + 0.0045 * s;
      m.scale.set(r, len, r);
    }
    // rodPts sind root-relativ (root = HAND, Kamera-Raum): die sichtbare Spitze ist HAND + rodPts[ROD_SEGS].
    // Schnur und Wurf nutzen genau diesen Punkt (identisch zum gerenderten Rutenende).
    tipLocal.copy(rodPts[ROD_SEGS]).add(HAND);
    // Leitringe auf der Rutenkurve, Ringebene senkrecht zur lokalen Rutenrichtung
    for (const g of guides) {
      const f = (g.userData.s as number) * ROD_SEGS;
      const i = Math.min(ROD_SEGS - 1, Math.floor(f));
      const u = f - i;
      g.position.lerpVectors(rodPts[i], rodPts[i + 1], u);
      _guideDir.copy(rodPts[i + 1]).sub(rodPts[i]).normalize();
      g.quaternion.setFromUnitVectors(Z_AXIS, _guideDir);
    }
  }

  function updateRings(dtR: number) {
    for (const r of rings) {
      if (!r.active) continue;
      r.age += dtR;
      if (r.age < 0) {
        r.mesh.visible = false;
        continue;
      }
      const q = r.age / r.life;
      if (q >= 1) {
        r.active = false;
        r.mesh.visible = false;
        r.mat.opacity = 0;
        continue;
      }
      r.mesh.visible = true;
      const s = (0.3 + 2.6 * r.strength * Math.pow(q, 0.6) + 0.5 * q) * r.scale;
      r.mesh.scale.set(s, 1, s);
      r.mat.opacity = Math.pow(1 - q, 1.5) * 0.55 * (0.4 + 0.6 * r.strength) * r.alpha;
    }
  }

  function updateLine(dtR: number, anchorW: THREE.Vector3, tipW: THREE.Vector3) {
    // Schnur als weicher Durchhang: Parabel zwischen Rutenspitze und Pose (Schnurlänge ca. 0.5 % über dem
    // Abstand). Die Punkte gleiten sanft zum Ziel (kein Zickzack, keine Längenfehler), und die Schnur
    // liegt auf dem Wasser auf, statt darunter zu verschwinden.
    const D = Math.max(0.01, tipW.distanceTo(anchorW));
    const slack = D * 0.005;
    const sag = Math.min(Math.sqrt((3 * D * slack) / 8), D * 0.3);
    const k = lineReady ? 1 - Math.exp(-dtR * 22) : 1;
    const floor = WATER_Y - 0.02;
    for (let i = 0; i < LINE_PTS; i++) {
      const f = i / (LINE_PTS - 1);
      let ty = tipW.y + (anchorW.y - tipW.y) * f - 4 * sag * f * (1 - f);
      // Weiche Untergrenze (Softplus statt harter Knick)
      const x = (ty - floor) / 0.08;
      if (x < 30) ty = floor + 0.08 * Math.log1p(Math.exp(x));
      const p = linePts[i];
      const tx = tipW.x + (anchorW.x - tipW.x) * f;
      const tz = tipW.z + (anchorW.z - tipW.z) * f;
      p.x += (tx - p.x) * k;
      p.y += (ty - p.y) * k;
      p.z += (tz - p.z) * k;
    }
    lineReady = true;
    for (let i = 0; i < LINE_PTS; i++) {
      lineFlat[i * 3] = linePts[i].x;
      lineFlat[i * 3 + 1] = linePts[i].y;
      lineFlat[i * 3 + 2] = linePts[i].z;
    }
    lineGeo.setPositions(lineFlat);
    if (typeof window !== 'undefined') {
      const dpr = window.devicePixelRatio || 1;
      lineMat.resolution.set(window.innerWidth * dpr, window.innerHeight * dpr);
    }
  }

  function resetLine() {
    lineReady = false;
  }

  return {
    update(env: Env, dt: number, sessionTension: number) {
      const dtR = clamp(dt, 0, 0.1);
      lastDt = dtR > 0 ? dtR : lastDt;
      time = env.time;
      wind = env.wind;
      storm = env.storm;

      camera.updateMatrixWorld(true);
      updateRod(dtR, env.time, sessionTension);
      tip.copy(tipLocal).applyMatrix4(camera.matrixWorld);

      dip += (dipTarget - dip) * Math.min(1, dtR * 9);
      const amp = 0.008 + 0.02 * wind + 0.05 * storm;

      if (mode === 'flying') {
        flyT += dtR;
        const u = clamp(flyT / flyDur, 0, 1);
        const e = u * u * (3 - 2 * u);
        bobber.position.lerpVectors(flyFrom, flyTo, e);
        bobber.position.y += Math.sin(Math.PI * u) * 2.2 * clamp(flyFrom.distanceTo(flyTo) / 25, 0.3, 1);
        if (u >= 1) {
          mode = 'floating';
          spawnRing(bobberPos.x, bobberPos.z, 0.85, 1.8);
        }
      } else if (mode === 'retracting') {
        retractT += dtR;
        const u = clamp(retractT / 0.6, 0, 1);
        bobber.position.lerp(tip, Math.min(1, dtR * 6));
        if (u >= 1) {
          mode = 'idle';
          resetLine();
        }
      }

      if (mode === 'floating') {
        const wy = waveY(bobberPos.x, bobberPos.z, env.time, amp);
        bobber.position.set(bobberPos.x, WATER_Y + wy - dip * 0.14, bobberPos.z);
        bobber.rotation.z = Math.sin(env.time * 1.7 + bobberPos.x) * 0.06;
        bobber.rotation.x = Math.cos(env.time * 1.3 + bobberPos.z) * 0.05;
      }

      if (mode === 'idle') {
        // Ruhezustand: Schwimmer liegt auf dem Wasser an der Ruheposition, Schnur führt zur Rutenspitze
        restW.set(restPos.x, WATER_Y + waveY(restPos.x, restPos.z, env.time, amp * 0.6) - dip * 0.1, restPos.z);
        bobber.position.lerp(restW, Math.min(1, dtR * 4));
        bobber.rotation.z = Math.sin(env.time * 1.4) * 0.04;
        bobber.visible = true;
        line.visible = true;
        const anchor = _anchor.copy(bobber.position);
        anchor.y += 0.2;
        updateLine(dtR, anchor, tip);
      } else {
        bobber.visible = true;
        line.visible = true;
        const anchor = _anchor.copy(bobber.position);
        anchor.y += 0.2;
        updateLine(dtR, anchor, tip);
      }
      updateRings(dtR);
    },

    cast(target: THREE.Vector3) {
      const from = tip.clone();
      flyFrom.copy(from);
      flyTo.set(target.x, WATER_Y, target.z);
      const horiz = Math.hypot(flyTo.x - flyFrom.x, flyTo.z - flyFrom.z);
      flyDur = 0.55 + 0.9 * clamp(horiz / MAX_CAST, 0, 1);
      flyT = 0;
      bobberPos.copy(flyTo);
      mode = 'flying';
      bobber.visible = true;
      line.visible = true;
      resetLine();
      dipTarget = 0;
    },

    reel(strength: number) {
      if (mode !== 'floating') return;
      const s = clamp(strength, 0, 1);
      const dx = DOCK_POS.x - bobberPos.x;
      const dz = DOCK_POS.z - bobberPos.z;
      const d = Math.hypot(dx, dz);
      if (d < 3 || s <= 0) return;
      const step = Math.min(d - 3, 2.2 * s * lastDt);
      bobberPos.x += (dx / d) * step;
      bobberPos.z += (dz / d) * step;
    },

    retract() {
      if (mode === 'idle') return;
      mode = 'retracting';
      retractT = 0;
      dipTarget = 0;
      spawnRing(bobberPos.x, bobberPos.z, 0.35, 1.2);
    },

    get bobber() {
      return bobber;
    },
    bobberPos,
    tip,

    get mode() {
      return mode;
    },

    restPos,

    setDip(v: number) {
      dipTarget = clamp(v, 0, 1);
    },

    ring(strength = 0.7) {
      if (mode === 'idle') return;
      spawnRing(bobberPos.x, bobberPos.z, clamp(strength, 0, 1), 1.6);
    },

    dispose() {
      scene.remove(bobber, line);
      camera.remove(root);
      camera.remove(arm);
      handGeo.dispose();
      forearmGeo.dispose();
      skinMat.dispose();
      sleeveMat.dispose();
      for (const r of rings) {
        scene.remove(r.mesh);
        r.mat.dispose();
      }
      ringGeo.dispose();
      segGeo.dispose();
      carbon.dispose();
      weaveTex.dispose();
      wrapGeo.dispose();
      gripRingGeo.dispose();
      guideGeo.dispose();
      corkMat.dispose();
      corkRodMat.dispose();
      wrapMat.dispose();
      metalMat.dispose();
      lineGeo.dispose();
      lineMat.dispose();
      bobber.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
      });
    },
  };
}
