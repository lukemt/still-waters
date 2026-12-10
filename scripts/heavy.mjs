// Performance-Analyse: schwerste Meshes je Qualitätsstufe. Aufruf: node scripts/heavy.mjs [quality]
import puppeteer from 'puppeteer-core';
const BASE = process.env.BASE || "http://localhost:3000/?debug&kitwait=120000";
const q = process.argv[2] || 'high';
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
await page.goto(`${BASE}&quality=${q}&hour=12`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__fishing?.ready === true, { timeout: 120000 });
await new Promise((r) => setTimeout(r, Number(process.env.WAIT || 15000)));
console.log(JSON.stringify(await page.evaluate(() => window.__fishing.heavy()), null, 0).replace(/\],\[/g, '],\n['));
await browser.close();
