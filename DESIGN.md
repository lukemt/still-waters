# Stille Gewässer — Design-Vertrag

Browser-3D-Angelspiel, meditativ, ruhige Natur. Vite + TypeScript + three.js. Alle UI-Texte auf **Deutsch**.
Einheiten: Meter. Wasserspiegel: `y = 0`. Der See liegt um den Ursprung (Radius ~80 m), der Steg/das Boot liegt am Südufer.

## Projekt-Regeln
- Dev-Server: `pnpm dev` (Vite auf `0.0.0.0`, Port `PORT` oder 3000, `strictPort`). Weitere Hostnamen für `server.allowedHosts` über `ALLOWED_HOSTS` (kommagetrennt), siehe `vite.config.ts`.
- Erlaubte Dependencies: `three`, `vite`, `typescript`, `puppeteer-core` (dev, nur für Screenshots/Playtest). Keine weiteren Libs (Rauschen/Noise selbst in `src/core/noise.ts`).
- Jede Datei hat genau einen Besitzer (siehe "Dateiplan"). Fremde Dateien nicht editieren, außer der Integrations-Agent.
- Öffentliche Signaturen sind bindend. Zusätzliche Exports sind erlaubt, Umbenennen nicht.
- `pnpm typecheck` (tsc --noEmit) muss grün sein, bevor man fertig meldet. Keine `any` außer wo unvermeidbar.
- Keine Console-Errors im Normalbetrieb.

## Dateiplan und Ownership
| Datei | Inhalt |
|---|---|
| `src/core/constants.ts` | `WATER_Y=0`, `LAKE_RADIUS=80`, `DOCK_POS`, `MAX_CAST=60` |
| `src/core/noise.ts` | Simplex 2D/3D + fbm (deterministisch, seed) |
| `src/core/types.ts` | `Env` (siehe unten) |
| `src/core/quality.ts` | `createGovernor()` — Qualitätsstufen + adaptive Auflösung |
| `src/core/input.ts` | `createInput(canvas)` — Maus/Tasten/Touch |
| `src/core/debug.ts` | `window.__fishing` Test-Hooks (nur mit `?debug`), siehe `registerDebug` |
| `src/world/terrain.ts` | `heightAt`, `createTerrain` (Mesh + Bathymetrie-Textur) |
| `src/world/vegetation.ts` | Bäume, Schilf, Gras, Seerosen, Felsen (Instancing, Wind) |
| `src/world/sky.ts` | Himmel, Sonne/Mond, Tag-Nacht, Wolken, Licht, PMREM-Umgebung |
| `src/world/water.ts` | Wasseroberfläche (Shader), Ufer-Schaum, Regen-Ringe, Spiegelung |
| `src/world/weather.ts` | Wetter-Zustandsmaschine, Regen, Blitze, Donner-Events |
| `src/world/postfx.ts` | Bloom, Farbkorrektur, Vignette, Korn, Lichtstrahlen |
| `src/fishing/species.ts` | `FISH_SPECIES` Tabelle |
| `src/fishing/fish.ts` | prozedurale Fisch-Modelle + Schwarm-KI |
| `src/fishing/rod.ts` | Angel-Modell in der Hand, Schnur (Verlet), Pose |
| `src/fishing/session.ts` | Angel-Zustandsmaschine |
| `src/fishing/journal.ts` | Fang-Journal (localStorage mit try/catch) |
| `src/audio/audio.ts` | prozedurale WebAudio-Atmo |
| `src/ui/hud.ts`, `src/ui/title.ts`, `src/ui/journal-view.ts`, `src/style.css` | UI |
| `src/main.ts`, `index.html`, `vite.config.ts` | Integration (Integrations-Agent) |
| `public/assets/**`, `public/art/**`, `CREDITS.md` | Assets (Asset-Agent / Art-Agent) |
| `scripts/shots.mjs`, `scripts/playtest.mjs` | Screenshot- und Playtest-Skripte (Integrations-Agent) |

## Kern-Typen (`src/core/types.ts`)
```ts
export type Quality = 'low' | 'medium' | 'high';
export type WeatherState = 'clear' | 'cloudy' | 'rain' | 'storm' | 'clearing';
export interface Env {
  time: number;            // Sekunden seit Start
  dt: number;              // Frame-Delta, Sekunden, gekappt auf 0.1
  hour: number;            // Uhrzeit 0..24 (Spielzeit)
  sunDir: THREE.Vector3;   // normiert, vom Ursprung zur Sonne (Nachts: Mondrichtung, Sonne unter Horizont)
  daylight: number;        // 0 Nacht .. 1 Tag (weich)
  dawnDusk: number;        // 0..1, Maximum bei Sonnenauf-/untergang
  windDir: THREE.Vector2;  // normiert
  wind: number;            // 0..1
  rain: number;            // 0..1
  cloud: number;           // 0..1
  storm: number;           // 0..1
  flash: number;           // 0..1 Blitz-Helligkeit, klingt schnell ab
  weather: WeatherState;
  quality: Quality;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
}
```

## Modul-Signaturen

### core
- `debug.ts`: `isDebug(): boolean` (true bei `?debug` in der URL). `registerDebug(api: { setHour(h: number): void; setWeather(w: WeatherState): void; forceBite(): void; getState(): Record<string, unknown> }): void` setzt `window.__fishing = { ready: true, ...api }`. Ohne `?debug` No-op.
- `createGovernor(initial: Quality): { quality: Quality; pixelRatio: number; tick(dtMs: number): void; setQuality(q: Quality): void }` — passt Auflösung an (0.6..1.5 × devicePixelRatio), misst FPS.
- `createInput(canvas: HTMLElement): { held: boolean; pressedThisFrame: boolean; releasedThisFrame: boolean; pointerNdc: THREE.Vector2; key(code: string): boolean; keyPressed(code: string): boolean; endFrame(): void; onAny(cb: () => void): void }`
- `noise.ts`: `simplex2(x,y): number` (-1..1), `simplex3(x,y,z)`, `fbm2(x,y,oct,seed?)`, `hash2(x,y): number` (0..1).
- `terrain.heightAt(x: number, z: number): number` — Seeboden < 0, Ufer um 0 bis +0.6, Hügel und ferne Berge bis +40. Muss deterministisch sein.

### world
- `createTerrain(scene: THREE.Scene, opts: { quality: Quality; textures?: Partial<Record<'ground'|'bark'|'rock', TextureSet>> }): { mesh: THREE.Mesh; bathymetry: THREE.DataTexture }` — `bathymetry` ist 512×512 über [-200,200]², R-Kanal = Tiefe in m / 8 (0..1, 0 = Land), wird vom Wasser- und Gras-Shader gelesen. Exportiert auch `sampleBathymetry(x,z): number` (Tiefe in m, ≥0 = unter Wasser).
  `TextureSet = { diff?: THREE.Texture; nor?: THREE.Texture; rough?: THREE.Texture }`.
- `createVegetation(scene: THREE.Scene, opts: { quality: Quality }): { update(env: Env): void; dispose(): void }`
- `createSky(scene: THREE.Scene, opts: { quality: Quality; hdri?: THREE.Texture }): { update(env: Env): void; sunLight: THREE.DirectionalLight; hemi: THREE.HemisphereLight; envMap: THREE.Texture; skyColorAt(dir: THREE.Vector3): THREE.Color }` — Sky-Dome-Shader (Gradient, Sonnen-/Mondscheibe und Glow, Sterne, Wolken aus fbm), PMREM aus Sky-Szene, Reflexion auf Wasser nutzt `envMap`. `sunLight` hat Schatten (2048 bei high, 1024 sonst), folgt Spieler-Position.
- `createWater(scene: THREE.Scene, opts: { quality: Quality; bathymetry: THREE.DataTexture; envMap: THREE.Texture }): { mesh: THREE.Mesh; update(env: Env): void; renderReflection(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void; dispose(): void }` — `renderReflection` nur bei quality ≠ 'low' (Half-Res Planar Reflection), sonst No-op.
- `createWeather(scene: THREE.Scene, camera: THREE.PerspectiveCamera, opts: { quality: Quality; onThunder?: (delaySec: number, intensity: number) => void; forced?: WeatherState }): { state: WeatherState; update(env: Env): Partial<Env>; setState(s: WeatherState): void; dispose(): void }` — `update` liefert `rain, cloud, storm, wind, flash, weather` (das Hauptprogramm mischt sie in `Env`). Zufalls-Zyklus: clear 3–6 min, cloudy, rain 1–2 min, storm 30–60 s mit Blitzen alle 4–12 s, clearing. Regen = GPU-Streaks um die Kamera (Instancing, Vertex-Shader). Blitz = prozeduraler Zick-Zack-Mesh (additiv) + `flash`.
- `createPostFX(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, opts: { quality: Quality }): { render(env: Env): void; setSize(w: number, h: number, pixelRatio: number): void; setQuality(q: Quality): void; dispose(): void }` — EffectComposer: RenderPass (MSAA-RenderTarget mit samples 4 bei high), UnrealBloomPass (schwach), Farbkorrektur (warm Lichter, kühle Schatten), Vignette, Film-Korn (sehr leicht), Sonnen-Lichtstrahlen (screen-space). Bei 'low': nur RenderPass + Tonemapping.

### fishing
- `species.ts`: `export interface FishSpecies { id: string; name: string; latin: string; length: [number, number]; rarity: number /*0..1, höher = seltener*/; bodyColor: THREE.ColorRepresentation; finColor: THREE.ColorRepresentation; pattern: 'plain'|'spots'|'stripes'|'koi'|'glow'|'eel'; dayAffinity: 'day'|'dusk'|'night'|'rain'|'any'; depth: [number, number]; }` und `export const FISH_SPECIES: FishSpecies[]` mit mindestens: `perch` (Barsch), `roach` (Rotauge), `trout` (Forelle), `carp` (Karpfen), `koi` (Koi), `pike` (Hecht), `moonfin` (Mondflosser, nur Nacht, leuchtend), `eel` (Aal, Regen).
- `fish.ts`: `createFishPopulation(scene: THREE.Scene, opts: { quality: Quality; sampleDepth: (x:number,z:number)=>number }): { update(env: Env, lure: THREE.Vector3 | null, dt: number): void; nearestTo(p: THREE.Vector3, maxDist: number): FishInstance | null; readonly fish: FishInstance[]; dispose(): void }` — `FishInstance = { species: FishSpecies; group: THREE.Group; pos: THREE.Vector3; state: 'swim'|'curious'|'nibble'|'hooked'|'fleeing'|'caught'; length: number }`. Fische schwimmen unter der Wasseroberfläche (Tiefe 0.3–3 m, nur wo `sampleDepth > 1`), Schwarm-Verhalten, werden vom Köder angezogen (`curious`), knabbern (`nibble`), ziehen beim Anhaken (`hooked`/`fleeing`).
  Prozedurale Modelle: LatheGeometry-Körper, Flossen, Schwanz; `MeshPhysicalMaterial` mit Iridescence für Koi/Forelle/Mondflosser; Mondflosser mit emissivem Glow.
- `rod.ts`: `createRod(scene: THREE.Scene, camera: THREE.PerspectiveCamera): { update(env: Env, dt: number, sessionTension: number): void; cast(target: THREE.Vector3): void; reel(strength: number): void; retract(): void; bobber: THREE.Object3D; bobberPos: THREE.Vector3; tip: THREE.Vector3; dispose(): void }` — Schnur als Verlet-Kette (~24 Segmente), Rute als Tube im Kamera-Raum rechts unten, Pose (Bobber) schwimmt auf Wasser und zittert bei Wellen, Ringe bei Eintauchen (Ring-Effekt via Mesh-Kreis, Alpha-Fade).
- `session.ts`: `createFishingSession(deps: { rod; fish: ReturnType<typeof createFishPopulation>; journal: Journal; hud: HUD; audio: Ambience; raycastWater: (ndc: THREE.Vector2) => THREE.Vector3 | null; }): { state: 'idle'|'charging'|'flying'|'waiting'|'bite'|'hooking'|'reeling'|'caught'|'escaped'; update(env: Env, dt: number, input: Input): void; forceBite(): void /* nur Debug */; }`
  Ablauf: Halten = Kraft aufladen (0..1); Loslassen = Wurf zum Wasser-Treffpunkt (Distanz = Kraft × MAX_CAST); Warten (Zufall 5–25 s, Biss-Chance nach Tageszeit und Wetter); Biss = Bobber taucht ab; Klick im Fenster 0.9 s = Anhieb; danach Halten = einholen, Spannungs-Meter; Fisch flieht (Zufall) — Spannung im grünen Bereich ~3 s kumulativ = Fang; Reißen/Entkommen nach 20 s rot ist möglich, aber ohne Strafe (Neustart). Kein Zeitdruck, keine Game-Over-Fenster.
- `journal.ts`: `export interface Journal { catches: Record<string, { count: number; best: number }>; }` `loadJournal(): Journal`, `recordCatch(j: Journal, species: FishSpecies, length: number): void`, `saveJournal(j: Journal): void` (try/catch, localStorage Key `stille-gewaesser.journal`).

### audio
- `createAmbience(): { start(): Promise<void> /* nach Nutzergeste */; setMuted(m: boolean): void; update(env: Env): void; playSplash(strength: number): void; playCatch(): void; playChime(): void; playThunder(delaySec: number, intensity: number): void; dispose(): void }` — prozedural: Wind (gefiltertes Rauschen, LFO), Wasser-Plätschern, Vögel (FM-Chirps, nur Tag), Grillen (nur Nacht), Regen-Rauschen, Donner (Rausch-Impulse + Faltungshall), Windspiel bei Dämmerung. Ein Master-Gain, Standard: leise.

### ui
- `createHUD(root: HTMLElement): { setStatus(text: string): void; setPower(v: number | null): void; setTension(v: number | null): void; setClock(text: string): void; setWeather(text: string): void; setMeditation(on: boolean): void; showCatch(species: FishSpecies, length: number, isNewBest: boolean): void; onAction(cb: (a: 'journal'|'mute'|'meditate'|'quality') => void): void; dispose(): void }`
- `createTitle(root: HTMLElement, onStart: () => void): { hide(): void }` — Startbildschirm mit `public/art/title.png`, Titel "Stille Gewässer", Button "Angeln beginnen", leiser Hinweis zu Steuerung.
- `createJournalView(root: HTMLElement, getJournal: () => Journal, getSpecies: () => FishSpecies[]): { toggle(): void; isOpen(): boolean }` — Karten mit `public/art/fish/<id>.png` (Fallback: Fischname), entdeckt/unbekannt.

## Steuerung (für UI-Text)
- Maus halten = Wurf aufladen, loslassen = werfen (Zielpunkt = Mausposition auf dem Wasser).
- Klick/Leertaste im Biss-Fenster = anhauen. Halten = einholen.
- J Journal, B Meditation (Atemführung, HUD aus), M Stumm, Q Qualität, Esc Pause/Titel.

## Atmosphäre und Ziel
- Tageszeit läuft langsam (voller Tag ~8 min); Start bei 5.8 Uhr (Morgendämmerung), `?hour=` und `?weather=` überschreiben für Tests.
- Farben: warme Dämmerung, kühle Nacht mit Mond und Sternen, Regen mit grauem Dunst, Gewitter mit weißen Blitzen und Schaumfeldern.
- Performance-Budget: 60 FPS auf einem Laptop mit integrierter GPU in 'medium'. Instanzierung, Culling, Schatten nur im Nahbereich, Spiegelung halbe Auflösung.
- Asset-Pfade (optional, mit Fallback wenn fehlend): `public/assets/env/lake_dawn.hdr`, `public/assets/tex/{ground,bark,rock}_{diff,nor,rough}.jpg`, `public/art/title.png`, `public/art/fish/{perch,roach,trout,carp,koi,pike,moonfin,eel}.png`.
