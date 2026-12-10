// Screenshots der Stimmungen. Aufruf: node scripts/shots.mjs [ausgabeverzeichnis]
// Env: OUT (Ausgabeverzeichnis, Standard ./shots), CHROME_PATH (Standard /usr/bin/chromium), BASE (Basis-URL, Standard http://localhost:3000/?debug)
import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_OUT = 'shots';
const OUT = path.resolve(process.argv[2] || process.env.OUT || DEFAULT_OUT);
const BASE = process.env.BASE || 'http://localhost:3000/?debug';

const PRESETS = [
  { name: 'dawn', params: { hour: '5.9' } },
  { name: 'noon', params: { hour: '12' } },
  { name: 'sunset', params: { hour: '19.6' } },
  { name: 'night', params: { hour: '23.2' } },
  { name: 'rain', params: { hour: '14', weather: 'rain' } },
  // Sturm: Blitz wird unmittelbar vor dem Bild ausgelöst (setWeather startet den Blitz-Zyklus neu)
  { name: 'storm', params: { hour: '17', weather: 'storm' }, strike: true },
  // Angel: Wurf per Maus (halten, loslassen) auf die Wasserfläche, danach Frame mit Pose und Schwarm
  { name: 'cast', params: { hour: '12' }, cast: true },
  // Kamera-Steuerung: yaw in Grad, pitch in Radiant, walk in Metern entlang des Stegs
  { name: 'look-left', params: { yaw: '-70', pitch: '-0.05', hour: '12' } },
  { name: 'sit-sunset', params: { posture: 'sit', hour: '19.6' } },
  { name: 'walk-night', params: { walk: '6', hour: '23.2' } },
];

function urlFor(preset) {
  const u = new URL(BASE);
  if (!u.searchParams.has('debug')) u.searchParams.set('debug', '');
  for (const [k, v] of Object.entries(preset.params)) u.searchParams.set(k, v);
  return u.toString();
}

async function shoot(browser, preset) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  try {
    await page.goto(urlFor(preset), { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.__fishing && window.__fishing.ready === true, { timeout: 120000 });
    await new Promise((r) => setTimeout(r, 6000));
    // Titel überspringen: Start-Button klicken (falls vorhanden), Titel ausblenden.
    await page.evaluate(() => {
      const btn = document.querySelector('.title-btn');
      if (btn instanceof HTMLElement) btn.click();
      document.querySelectorAll('.title').forEach((el) => el.classList.add('is-hidden'));
    });
    await new Promise((r) => setTimeout(r, 1500));
    if (preset.strike) {
      // Blitz-Zyklus neu starten: erster Einschlag nach ca. 0.4 s, Bild danach
      await page.evaluate(() => window.__fishing?.setWeather?.('storm'));
      await new Promise((r) => setTimeout(r, 700));
    }
    if (preset.cast) {
      // Wurf: Maus halten (Kraft laden), loslassen auf Wasser unterhalb der Bildmitte
      const { width, height } = page.viewport();
      const tx = Math.round(width * 0.42);
      const ty = Math.round(height * 0.55);
      await page.mouse.move(tx, ty);
      await page.mouse.down();
      await new Promise((r) => setTimeout(r, 900));
      await page.mouse.up();
      // Flug (bis ca. 1.5 s) und Einschwingen der Pose abwarten
      await new Promise((r) => setTimeout(r, 3000));
    }
    await page.screenshot({ path: path.join(OUT, `${preset.name}.png`) });
  } catch (err) {
    errors.push(`shot: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await page.close();
  }
  return errors;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const report = { out: OUT, shots: {}, errors: {} };
  try {
    for (const preset of PRESETS) {
      const errs = await shoot(browser, preset);
      report.shots[preset.name] = path.join(OUT, `${preset.name}.png`);
      if (errs.length) report.errors[preset.name] = errs;
      console.error(`[shots] ${preset.name}: ${errs.length ? `${errs.length} Fehler` : 'ok'}`);
    }
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify(report, null, 2));
  const failed = Object.keys(report.errors).length > 0;
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
