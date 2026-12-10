// Gezielte Ansichten: node scripts/view.mjs <ausgabeverzeichnis> name:key=val,key=val ...
// Beispiel: node scripts/view.mjs /tmp/out far:hour=12,pitch=-0.02 trees:yaw=150,hour=12,quality=high
// Env: BASE (Standard http://localhost:3000/?debug), W/H (Viewport), SETTLE_MS
import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const OUT = path.resolve(process.argv[2]);
const BASE = process.env.BASE || 'http://localhost:3000/?debug';
const W = Number(process.env.W || 1280);
const H = Number(process.env.H || 720);
const SETTLE = Number(process.env.SETTLE_MS || 5000);

const views = process.argv.slice(3).map((arg) => {
  const [name, rest = ''] = arg.split(':');
  const params = Object.fromEntries(rest.split(',').filter(Boolean).map((kv) => kv.split('=')));
  return { name, params };
});

await mkdir(OUT, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
for (const v of views) {
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const u = new URL(BASE);
  for (const [k, val] of Object.entries(v.params)) u.searchParams.set(k, val);
  try {
    await page.goto(u.toString(), { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.__fishing && window.__fishing.ready === true, { timeout: 120000 });
    await page.evaluate(() => {
      const btn = document.querySelector('.title-btn');
      if (btn instanceof HTMLElement) btn.click();
      document.querySelectorAll('.title').forEach((el) => el.classList.add('is-hidden'));
    });
    await new Promise((r) => setTimeout(r, SETTLE));
    await page.screenshot({ path: path.join(OUT, `${v.name}.png`) });
    const st = await page.evaluate(() => window.__fishing?.getState?.());
    if (st?.render) errors.push(`(stats calls=${st.render.calls} tris=${st.render.triangles} refl=${st.render.refl} shadow=${st.render.shadow} pr=${st.pixelRatio})`);
  } catch (e) {
    errors.push(String(e));
  }
  console.log(`${v.name}: ${errors.length ? errors.join(' | ') : 'ok'}`);
  await page.close();
}
await browser.close();
