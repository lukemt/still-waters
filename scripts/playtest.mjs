// Playtest: Wurf, Warten, erzwungener Biss, Anhieb, Einholen. Aufruf: node scripts/playtest.mjs
// Env: OUT (Ausgabeverzeichnis, Standard ./shots), CHROME_PATH (Standard /usr/bin/chromium), BASE (Standard http://localhost:3000/?debug),
//      WAIT_MS (Timeout bis "waiting", Standard 30000), REEL_MS (Timeout bis Fang/Entkommen, Standard 60000).
// Hinweis: Die Spielzeit läuft mit dt-Kappung 0.1 s pro Frame. Bei niedriger Bildrate (Headless) braucht
// jede Phase viele Frames. Deshalb hält das Skript die Maus erst, bis der Zustand den Halt bestätigt.
import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_OUT = 'shots';
const OUT = process.env.OUT || DEFAULT_OUT;
const BASE = process.env.BASE || 'http://localhost:3000/?debug';
const WAIT_MS = Number(process.env.WAIT_MS || 30000);
const REEL_MS = Number(process.env.REEL_MS || 60000);
const SHOT = path.join(OUT, 'playtest.png');
const CX = 640;
const CY = 420; // Zielpunkt im Wasser (Blick sitzt tiefer und schaut etwas nach unten)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitState(page, pred, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(() => (window.__fishing ? window.__fishing.getState() : null));
    if (last && pred(last.session)) return last;
    await sleep(150);
  }
  throw new Error(`Timeout (${timeoutMs} ms) bei ${label}; letzter Zustand: ${last ? last.session : 'kein __fishing'}`);
}

/** Wartet auf den gesamten Zustand (getState), nicht nur auf die Session. */
async function waitFull(page, pred, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(() => (window.__fishing ? window.__fishing.getState() : null));
    if (last && pred(last)) return last;
    await sleep(150);
  }
  throw new Error(`Timeout (${timeoutMs} ms) bei ${label}; letzter Zustand: ${last ? last.posture : 'kein __fishing'}`);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const errors = [];
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  const result = { ok: false, steps: [], states: [] };
  const step = (s) => result.steps.push(s);
  let finalState = null;
  try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.__fishing && window.__fishing.ready === true, { timeout: 120000 });
    step('ready');

    // Titel schließen über den Start-Button (Nutzergeste für Audio)
    await page.waitForSelector('.title-btn', { timeout: 10000 });
    await page.click('.title-btn');
    step('start');

    // Sitzen: C drücken, die Haltung muss in getState() erscheinen
    await page.keyboard.press('KeyC');
    const seated = await waitFull(page, (st) => st.posture === 'sit', WAIT_MS, 'posture sit');
    if (seated.posture !== 'sit') throw new Error('Haltung nach C nicht sitzend');
    step('sit');

    // Wurf: Maus halten, bis die Session das Aufladen bestätigt; dann loslassen
    await page.mouse.move(CX, CY);
    await page.mouse.down();
    const charging = await waitState(page, (s) => s === 'charging', WAIT_MS, 'charging');
    step('charging');
    // Volle Kraft braucht 1.5 s Spielzeit (dt-Kappung 0.1 s pro Frame): nach Spielzeit messen, nicht nach Wanduhr.
    const t0 = charging.time;
    for (let i = 0; i < 2000; i++) {
      const now = await page.evaluate(() => window.__fishing.getState());
      if (now.time - t0 >= 2.0) break;
      await sleep(150);
    }
    await page.mouse.up();
    step('cast');

    await waitState(page, (s) => s === 'waiting', WAIT_MS, 'waiting');
    step('waiting');

    await page.evaluate(() => window.__fishing.forceBite());
    await waitState(page, (s) => s === 'bite', WAIT_MS, 'bite');
    step('bite');

    // Anhieb: Klick im Biss-Fenster (Flags bleiben bis zum Frame-Ende erhalten)
    await page.mouse.down();
    await sleep(80);
    await page.mouse.up();
    step('hook');

    // Einholen: Maus halten, bis Fang oder Entkommen
    await page.mouse.down();
    step('reel');
    try {
      finalState = await waitState(page, (s) => s === 'caught' || s === 'escaped', REEL_MS, 'caught/escaped');
    } finally {
      await page.mouse.up();
    }
    result.ok = true;
    result.outcome = finalState.session;
    const endState = await page.evaluate(() => window.__fishing.getState());
    result.states.push(endState);
    result.posture = endState.posture;
    if (endState.posture !== 'sit') {
      result.ok = false;
      result.error = `Haltung am Ende: ${endState.posture}`;
    }
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  } finally {
    try {
      await page.screenshot({ path: SHOT });
    } catch {
      /* ignorieren */
    }
    await browser.close();
  }
  result.screenshot = SHOT;
  result.errors = errors;
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok && errors.length === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
