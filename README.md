# Still Waters

![Still Waters](public/art/title.png)

A meditative 3D fishing game in the browser. Sit on a dock by a lake, cast, wait, strike and reel in, while the time of day and the weather slowly change around you. No timers, no game over.

Built with **three.js**, **TypeScript** and **Vite**, with no other runtime dependencies: terrain, water, sky, weather, fish and the whole soundscape (WebAudio) are procedural. The in-game text is in German (the game's original title is *Stille Gewässer*).

## Play locally

```sh
pnpm install
pnpm dev          # http://localhost:3000
pnpm build        # static site in dist/
```

Environment variables for the dev server: `PORT` (default 3000), `ALLOWED_HOSTS` (extra hostnames, comma-separated, if you open it through a proxy or tunnel).

## Controls

| Input | Action |
|---|---|
| Hold mouse, release | Charge and cast |
| Click / Space | Strike when the bobber dips, then hold to reel in (keep the line tension in the green) |
| Right mouse drag / arrow keys | Look around |
| Mouse wheel | Zoom |
| Shift + A/D | Walk along the dock |
| C | Sit / stand |
| J | Catch journal (8 species, some rare) |
| B | Meditation mode |
| M | Sound on/off |
| Q | Graphics quality |
| Esc | Back to the title screen |

## URL parameters

`?quality=low|medium|high`, `?hour=0..24` (start time), `?weather=clear|cloudy|rain|storm|clearing`, `?debug` (test hooks on `window.__fishing`).

## Dev scripts

Headless Chromium via `puppeteer-core` (set `CHROME_PATH` if Chromium is not at `/usr/bin/chromium`), against a running dev server (`BASE`, default `http://localhost:3000/?debug`):

- `pnpm playtest`: cast, bite, strike and reel automatically
- `pnpm shots`: screenshots at dawn, noon, sunset and night (into `./shots`)

The architecture and module contracts are described in [`DESIGN.md`](DESIGN.md) (German).

## License

- Code: [MIT](LICENSE)
- Art and assets: CC0 1.0. Textures, HDRI and plant models from [Poly Haven](https://polyhaven.com); title, fish and foliage images AI-generated for this project. Details in [`CREDITS.md`](CREDITS.md).
