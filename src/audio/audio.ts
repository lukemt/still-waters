// Prozedurale WebAudio-Atmosphäre: kein Audiofile. Wind, Plätschern, Vögel (FM), Grillen,
// Regen, Donner mit Faltungshall, Windspiele. Start nur nach Nutzergeste (start() im Klick-Handler).
// Alle Pegel-Änderungen laufen über setTargetAtTime, Ereignis-Hüllkurven ebenfalls (keine Klicks).
import type { Env } from '../core/types';

export interface Ambience {
  start(): Promise<void>; // nach Nutzergeste
  setMuted(m: boolean): void;
  update(env: Env): void;
  playSplash(strength: number): void;
  playCatch(): void;
  playChime(): void;
  playThunder(delaySec: number, intensity: number): void;
  dispose(): void;
}

const MASTER_LEVEL = 0.5;
const SMOOTH = 0.6; // Zeitkonstante Pegel (s)
const LOOP_SECONDS = 6;
/** Windspiel-Tonleiter (pentatonisch, hell). */
const CHIME_NOTES = [1046.5, 1174.7, 1318.5, 1568, 1760, 2093, 2349.3];
/** Teiltöne einer Glocke: Frequenzverhältnis, Pegel, relative Abklingzeit. */
const BELL_PARTIALS = [
  { r: 1, a: 1, d: 1 },
  { r: 2.76, a: 0.3, d: 0.45 },
  { r: 5.4, a: 0.09, d: 0.22 },
];

interface Scheduler {
  bird: number;
  cricket: number;
  lap: number;
  drop: number;
  chime: number;
}

interface Graph {
  ctx: AudioContext;
  master: GainNode;
  noise: AudioBuffer; // nahtlos schleifbares rosa Rauschen
  busWind: GainNode;
  busWater: GainNode;
  busBird: GainNode;
  busCricket: GainNode;
  busRain: GainNode;
  busThunder: GainNode;
  busChime: GainNode;
  verbIn: GainNode;
  windLevel: GainNode;
  windLP: BiquadFilterNode;
  rainLevel: GainNode;
  rainLP: BiquadFilterNode;
  sched: Scheduler;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const rand = (a: number, b: number): number => a + Math.random() * (b - a);
/** Poisson-Intervall mit gegebener Rate (1/s). */
const expRand = (rate: number): number => -Math.log(1 - Math.random()) / Math.max(0.01, rate);
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)] as T;

/** Pegel weich anfahren. */
function ramp(p: AudioParam, value: number, ctx: BaseAudioContext, tc = SMOOTH): void {
  p.setTargetAtTime(value, ctx.currentTime, tc);
}

/** Ereignis-Hüllkurve: schneller Anstieg, exponentieller Abklang. */
function envelope(p: AudioParam, t: number, peak: number, attack: number, decay: number): void {
  p.setValueAtTime(0, t);
  p.setTargetAtTime(peak, t, Math.max(0.001, attack / 3));
  p.setTargetAtTime(0, t + attack, Math.max(0.001, decay / 4));
}

/** Zeitpunkt, ab dem eine Hüllkurve praktisch verklungen ist (≈ -70 dB). */
function envelopeEnd(t: number, attack: number, decay: number): number {
  return t + attack + 2 * decay + 0.03;
}

/** Rosa Rauschen (Kellet), 6 s, an den Rändern überblendet für eine nahtlose Schleife. */
function makePinkBuffer(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const f = Math.floor(ctx.sampleRate * 0.3);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const tmp = new Float32Array(n + f);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n + f; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      tmp[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    for (let i = 0; i < f; i++) {
      const a = i / f;
      tmp[i] = (tmp[i] as number) * a + (tmp[n + i] as number) * (1 - a);
    }
    buf.copyToChannel(tmp.subarray(0, n), c);
  }
  return buf;
}

/** Hall-Impulsantwort: abklingendes, dunkles Rauschen mit kurzer Vorverzögerung. */
function makeReverbIR(ctx: BaseAudioContext, seconds = 3.4): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const pre = Math.floor(ctx.sampleRate * 0.018);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / (n - pre);
      lp = lp * 0.74 + (Math.random() * 2 - 1) * 0.26;
      d[i] = lp * Math.pow(1 - t, 2.6) * 1.6;
    }
  }
  return buf;
}

function build(muted: boolean): Graph {
  const AC =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) throw new Error('WebAudio nicht verfügbar');
  const ctx = new AC();

  // Ausgang: Master (leise) -> sanfter Limiter -> Ziel
  const master = ctx.createGain();
  master.gain.value = muted ? 0 : MASTER_LEVEL;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -10;
  limiter.knee.value = 12;
  limiter.ratio.value = 4;
  limiter.attack.value = 0.005;
  limiter.release.value = 0.25;
  master.connect(limiter);
  limiter.connect(ctx.destination);

  // Hall-Rücklauf
  const verbIn = ctx.createGain();
  const convolver = ctx.createConvolver();
  convolver.buffer = makeReverbIR(ctx);
  const verbOut = ctx.createGain();
  verbOut.gain.value = 0.6;
  verbIn.connect(convolver);
  convolver.connect(verbOut);
  verbOut.connect(master);

  const bus = (level: number): GainNode => {
    const b = ctx.createGain();
    b.gain.value = level;
    b.connect(master);
    return b;
  };
  const send = (from: AudioNode, level: number): void => {
    const s = ctx.createGain();
    s.gain.value = level;
    from.connect(s);
    s.connect(verbIn);
  };

  const busWind = bus(1);
  const busWater = bus(0.7);
  send(busWater, 0.12);
  const busBird = bus(0);
  send(busBird, 0.35);
  const busCricket = bus(0);
  const busRain = bus(1);
  const busThunder = bus(1);
  send(busThunder, 0.8);
  const busChime = bus(1);
  send(busChime, 0.9);

  const noise = makePinkBuffer(ctx, LOOP_SECONDS);

  // Wind: Rauschen -> Hochpass -> Tiefpass (mit LFO) -> Böen-LFO -> Pegel
  const windSrc = ctx.createBufferSource();
  windSrc.buffer = noise;
  windSrc.loop = true;
  const windHP = ctx.createBiquadFilter();
  windHP.type = 'highpass';
  windHP.frequency.value = 70;
  const windLP = ctx.createBiquadFilter();
  windLP.type = 'lowpass';
  windLP.frequency.value = 300;
  windLP.Q.value = 0.7;
  const gust = ctx.createGain();
  gust.gain.value = 0.7; // Basis; LFOs addieren ±0.25, bleibt positiv
  const windLevel = ctx.createGain();
  windLevel.gain.value = 0.01;
  windSrc.connect(windHP);
  windHP.connect(windLP);
  windLP.connect(gust);
  gust.connect(windLevel);
  windLevel.connect(busWind);
  windSrc.start(0, rand(0, 3));

  startLfo(ctx, 0.071, 0.15, gust.gain);
  startLfo(ctx, 0.037, 0.1, gust.gain);
  startLfo(ctx, 0.053, 160, windLP.frequency);

  // Regen: Rauschen -> Band -> Pegel
  const rainSrc = ctx.createBufferSource();
  rainSrc.buffer = noise;
  rainSrc.loop = true;
  const rainHP = ctx.createBiquadFilter();
  rainHP.type = 'highpass';
  rainHP.frequency.value = 650;
  const rainLP = ctx.createBiquadFilter();
  rainLP.type = 'lowpass';
  rainLP.frequency.value = 5000;
  const rainLevel = ctx.createGain();
  rainLevel.gain.value = 0;
  rainSrc.connect(rainHP);
  rainHP.connect(rainLP);
  rainLP.connect(rainLevel);
  rainLevel.connect(busRain);
  rainSrc.start(0, rand(0, 3));

  const t0 = ctx.currentTime;
  return {
    ctx,
    master,
    noise,
    busWind,
    busWater,
    busBird,
    busCricket,
    busRain,
    busThunder,
    busChime,
    verbIn,
    windLevel,
    windLP,
    rainLevel,
    rainLP,
    sched: {
      bird: t0 + rand(1, 4),
      cricket: t0 + rand(1, 4),
      lap: t0 + rand(0.2, 1),
      drop: t0 + rand(0.5, 2),
      chime: t0 + rand(2, 5),
    },
  };
}

function startLfo(ctx: BaseAudioContext, freq: number, depth: number, target: AudioParam): void {
  const o = ctx.createOscillator();
  o.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.value = depth;
  o.connect(g);
  g.connect(target);
  o.start();
}

/** Rauschsignal (kurz) mit Zufallsoffset aus dem Schleifenpuffer. */
function noiseSource(g: Graph, t: number, stopAt: number): AudioBufferSourceNode {
  const src = g.ctx.createBufferSource();
  src.buffer = g.noise;
  src.start(t, rand(0, LOOP_SECONDS - 2), Math.max(0.05, stopAt - t));
  src.stop(stopAt);
  return src;
}

/** Plätscher am Ufer bzw. beim Eintauchen: Rauschen-Burst plus kleiner Tropfen-Plop. */
function splash(g: Graph, t: number, s: number): void {
  const ctx = g.ctx;
  const dec = 0.1 + 0.12 * s;
  const stopAt = envelopeEnd(t, 0.004, dec);
  const src = noiseSource(g, t, stopAt);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = rand(900, 1800) * (0.8 + 0.4 * s);
  bp.Q.value = 0.8;
  const gn = ctx.createGain();
  src.connect(bp);
  bp.connect(gn);
  gn.connect(g.busWater);
  envelope(gn.gain, t, 0.12 + 0.5 * s, 0.004, dec);
  src.onended = () => {
    src.disconnect();
    bp.disconnect();
    gn.disconnect();
  };

  const o = ctx.createOscillator();
  o.type = 'sine';
  const f0 = 380 - 120 * s;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f0 * 0.4, t + 0.12);
  const og = ctx.createGain();
  o.connect(og);
  og.connect(g.busWater);
  envelope(og.gain, t, 0.05 + 0.2 * s, 0.003, 0.05 + 0.03 * s);
  o.start(t);
  o.stop(t + 0.3);
  o.onended = () => {
    o.disconnect();
    og.disconnect();
  };
}

/** Leises Ufer-Plätschern (Rauschen mit Bandpass). */
function lap(g: Graph, t: number, amp: number): void {
  const ctx = g.ctx;
  const dec = rand(0.12, 0.3);
  const stopAt = envelopeEnd(t, 0.12, dec);
  const src = noiseSource(g, t, stopAt);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = rand(500, 1400);
  bp.Q.value = 0.7;
  const gn = ctx.createGain();
  src.connect(bp);
  bp.connect(gn);
  gn.connect(g.busWater);
  envelope(gn.gain, t, amp * 0.22, 0.12, dec);
  src.onended = () => {
    src.disconnect();
    bp.disconnect();
    gn.disconnect();
  };
}

/** Ein FM-Vogelton: Sinus-Träger, moduliert vom zweiten Sinus, mit Glissando. */
function birdNote(g: Graph, t: number, f: number, dur: number, pan: number, amp: number): void {
  const ctx = g.ctx;
  const ratio = rand(1.4, 2.9);
  const index = rand(0.6, 1.4);

  const car = ctx.createOscillator();
  car.type = 'sine';
  car.frequency.setValueAtTime(f * 0.86, t);
  car.frequency.exponentialRampToValueAtTime(f * rand(1.05, 1.18), t + dur * 0.4);
  car.frequency.exponentialRampToValueAtTime(f * 0.93, t + dur);

  const mod = ctx.createOscillator();
  mod.type = 'sine';
  mod.frequency.value = f * ratio;
  const modDepth = ctx.createGain();
  modDepth.gain.setValueAtTime(f * index, t);
  modDepth.gain.exponentialRampToValueAtTime(Math.max(1, f * 0.05), t + dur);
  mod.connect(modDepth);
  modDepth.connect(car.frequency);

  const out = ctx.createGain();
  const pn = ctx.createStereoPanner();
  pn.pan.value = pan;
  car.connect(out);
  out.connect(pn);
  pn.connect(g.busBird);

  const attack = 0.012;
  const decay = dur * 0.5;
  envelope(out.gain, t, amp * 0.3, attack, decay);
  const stopAt = envelopeEnd(t, attack, decay);
  car.start(t);
  mod.start(t);
  car.stop(stopAt);
  mod.stop(stopAt);
  car.onended = () => {
    car.disconnect();
    mod.disconnect();
    modDepth.disconnect();
    out.disconnect();
    pn.disconnect();
  };
}

/** Eine Vogelstrophe: wenige Töne in kurzer Folge, eine Richtung. */
function birdPhrase(g: Graph, t: number, level: number): void {
  const pan = rand(-0.8, 0.8);
  const count = 1 + Math.floor(Math.random() * 4);
  const base = rand(1700, 4000);
  let tt = t + 0.02;
  for (let i = 0; i < count; i++) {
    const f = base * rand(0.92, 1.1);
    const dur = rand(0.08, 0.24);
    birdNote(g, tt, f, dur, pan + rand(-0.1, 0.1), (0.4 + 0.6 * Math.random()) * level);
    tt += dur + rand(0.05, 0.2);
  }
}

/** Grillen-Strophe: kurze, schnelle Pulse bei hoher Tonhöhe. */
function cricketGroup(g: Graph, t: number): void {
  const ctx = g.ctx;
  const f = rand(4300, 5200);
  const pulses = 6 + Math.floor(Math.random() * 7);
  const spacing = 0.058;
  const pn = ctx.createStereoPanner();
  pn.pan.value = rand(-0.7, 0.7);
  pn.connect(g.busCricket);
  let last = t;
  for (let p = 0; p < pulses; p++) {
    const tp = t + p * spacing;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = f;
    const gn = ctx.createGain();
    o.connect(gn);
    gn.connect(pn);
    envelope(gn.gain, tp, 0.25, 0.002, 0.014);
    const stopAt = envelopeEnd(tp, 0.002, 0.014);
    o.start(tp);
    o.stop(stopAt);
    o.onended = () => {
      o.disconnect();
      gn.disconnect();
    };
    last = stopAt;
  }
  setTimeout(() => pn.disconnect(), Math.max(0, (last - ctx.currentTime) * 1000 + 200));
}

/** Regentropfen auf Wasser: kurzer, fallender Ton. */
function drop(g: Graph, t: number, amp: number): void {
  const ctx = g.ctx;
  const f = rand(1600, 3800);
  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(f, t);
  o.frequency.exponentialRampToValueAtTime(f * 0.6, t + 0.06);
  const gn = ctx.createGain();
  const pn = ctx.createStereoPanner();
  pn.pan.value = rand(-0.9, 0.9);
  o.connect(gn);
  gn.connect(pn);
  pn.connect(g.busRain);
  envelope(gn.gain, t, amp, 0.002, 0.025);
  const stopAt = envelopeEnd(t, 0.002, 0.025);
  o.start(t);
  o.stop(stopAt);
  o.onended = () => {
    o.disconnect();
    gn.disconnect();
    pn.disconnect();
  };
}

/** Glocke aus Teiltönen, ruhig ausklingend. */
function bell(g: Graph, t: number, f: number, amp: number, decay: number, pan: number): void {
  const ctx = g.ctx;
  const pn = ctx.createStereoPanner();
  pn.pan.value = pan;
  pn.connect(g.busChime);
  BELL_PARTIALS.forEach((p, i) => {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = f * p.r;
    const gn = ctx.createGain();
    o.connect(gn);
    gn.connect(pn);
    const dec = decay * p.d;
    envelope(gn.gain, t, amp * p.a, 0.004, dec);
    const stopAt = envelopeEnd(t, 0.004, dec);
    o.start(t);
    o.stop(stopAt);
    o.onended = () => {
      o.disconnect();
      gn.disconnect();
      // Der erste Teilton klingt am längsten; danach Panner lösen
      if (i === 0) pn.disconnect();
    };
  });
}

/** Donner: tiefer, gefilterter Rauschkörper mit Abklang, bei großer Nähe ein Knall. */
function thunder(g: Graph, t: number, k: number): void {
  const ctx = g.ctx;
  const dur = rand(3.5, 6);
  const stopAt = t + dur + 0.3;
  const src = noiseSource(g, t, stopAt);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.Q.value = 0.9;
  lp.frequency.setValueAtTime(rand(180, 300), t);
  lp.frequency.exponentialRampToValueAtTime(40, t + dur);
  const gn = ctx.createGain();
  src.connect(lp);
  lp.connect(gn);
  gn.connect(g.busThunder);
  envelope(gn.gain, t, 0.35 + 0.5 * k, 0.07, dur * 0.3);
  src.onended = () => {
    src.disconnect();
    lp.disconnect();
    gn.disconnect();
  };

  if (k > 0.55) {
    const cs = noiseSource(g, t, t + 0.5);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1400;
    const cg = ctx.createGain();
    cs.connect(hp);
    hp.connect(cg);
    cg.connect(g.busThunder);
    envelope(cg.gain, t, 0.22 * k, 0.002, 0.12);
    cs.onended = () => {
      cs.disconnect();
      hp.disconnect();
      cg.disconnect();
    };
  }
}

export function createAmbience(): Ambience {
  let g: Graph | null = null;
  let muted = false;
  let disposed = false;

  function ensure(): Graph | null {
    if (disposed) return null;
    if (!g) {
      try {
        g = build(muted);
      } catch {
        return null; // kein WebAudio: die Atmosphäre bleibt stumm
      }
    }
    return g;
  }

  return {
    start(): Promise<void> {
      const graph = ensure();
      if (!graph) return Promise.resolve();
      if (graph.ctx.state === 'running') return Promise.resolve();
      return graph.ctx.resume().catch(() => {
        /* Autoplay-Sperre: beim nächsten Klick erneut versuchen */
      });
    },

    setMuted(m: boolean): void {
      muted = m;
      if (g) ramp(g.master.gain, m ? 0 : MASTER_LEVEL, g.ctx, 0.15);
    },

    update(env: Env): void {
      if (!g || disposed) return;
      const gr = g;
      const ctx = gr.ctx;
      const t = ctx.currentTime;
      const w = clamp01(env.wind);
      const r = clamp01(env.rain);
      const s = clamp01(env.storm);
      const d = clamp01(env.daylight);
      const k = clamp01(env.dawnDusk);

      // Pegel
      ramp(gr.windLevel.gain, 0.01 + 0.13 * w * w + 0.05 * s, ctx);
      ramp(gr.windLP.frequency, 260 + 1100 * w + 500 * s, ctx);
      ramp(gr.rainLevel.gain, 0.42 * Math.pow(r, 1.3), ctx);
      ramp(gr.rainLP.frequency, 5000 + 3000 * r, ctx);
      ramp(gr.busWater.gain, 0.4 + 0.6 * w, ctx);
      const birdOn = clamp01((d - 0.3) / 0.25); // Vögel nur bei Tageslicht > 0.3
      const nightOn = clamp01((0.45 - d) / 0.25);
      ramp(gr.busBird.gain, 0.55 * birdOn * (1 - 0.85 * r) * (1 - 0.5 * s), ctx);
      ramp(gr.busCricket.gain, 0.45 * nightOn * (1 - 0.6 * r), ctx);

      const sc = gr.sched;
      if (birdOn > 0.05 && t >= sc.bird) {
        birdPhrase(gr, t, 0.35 + 0.4 * birdOn);
        sc.bird = t + rand(2.5, 9) / (0.35 + 0.65 * birdOn);
      }
      if (nightOn > 0.05 && t >= sc.cricket) {
        cricketGroup(gr, t);
        sc.cricket = t + rand(1.8, 4) / (0.4 + 0.6 * nightOn);
      }
      if (t >= sc.lap) {
        lap(gr, t + 0.01, 0.12 + 0.35 * w + rand(0, 0.15));
        sc.lap = t + expRand(0.1 + 0.9 * w);
      }
      if (r > 0.12 && t >= sc.drop) {
        drop(gr, t + 0.01, 0.04 + 0.1 * r);
        sc.drop = t + expRand(3 + 14 * r);
      }
      if (k > 0.2 && w > 0.06 && t >= sc.chime) {
        bell(gr, t + 0.01, pick(CHIME_NOTES), 0.04 + 0.09 * w * k, rand(2.5, 4.5), rand(-0.8, 0.8));
        sc.chime = t + rand(1.5, 4.5) / (0.25 + w);
      }
    },

    playSplash(strength: number): void {
      const gr = ensure();
      if (!gr) return;
      splash(gr, gr.ctx.currentTime + 0.01, clamp01(strength));
    },

    playCatch(): void {
      const gr = ensure();
      if (!gr) return;
      const t = gr.ctx.currentTime + 0.01;
      splash(gr, t, 0.35);
      const notes = [1046.5, 1318.5, 1568, 2093];
      notes.forEach((f, i) => bell(gr, t + 0.12 + i * 0.14, f, 0.13 + 0.03 * i, 3.6, 0));
    },

    playChime(): void {
      const gr = ensure();
      if (!gr) return;
      bell(gr, gr.ctx.currentTime + 0.01, pick(CHIME_NOTES), 0.16, 3.2, rand(-0.3, 0.3));
    },

    playThunder(delaySec: number, intensity: number): void {
      const gr = ensure();
      if (!gr) return;
      const t = gr.ctx.currentTime + Math.min(Math.max(0, delaySec), 30);
      thunder(gr, t, clamp01(intensity));
    },

    dispose(): void {
      disposed = true;
      if (g) {
        void g.ctx.close().catch(() => {});
        g = null;
      }
    },
  };
}
