# Credits

**English summary.** Every asset in this repository is CC0 1.0 (public domain dedication,
https://creativecommons.org/publicdomain/zero/1.0/). The code is MIT (see `LICENSE`).

- `public/assets/env`, `public/assets/tex/*.jpg`, `public/assets/models`: from [Poly Haven](https://polyhaven.com), CC0; files and authors are listed below.
- `public/art/title.png`, `public/art/fish/*.png`, `public/assets/tex/leaf_birch.png`, `public/assets/tex/branch_fir.png`: generated for this project with OpenAI's image model (gpt-image via ChatGPT), the foliage cards then cleaned up (edge colour bleed, resized). Released under CC0 1.0. The title and fish PNGs keep their C2PA provenance data, which marks them as AI-generated.

## Poly Haven (Deutsch)
Alle Assets in `public/assets/` außer den zwei Laubkarten (`leaf_birch.png`, `branch_fir.png`, siehe unten) stammen von [Poly Haven](https://polyhaven.com) (API: https://api.polyhaven.com) und stehen unter **CC0 1.0 Universal** (Public Domain Dedication, https://creativecommons.org/publicdomain/zero/1.0/). Die API liefert für diese Assets kein eigenes Lizenzfeld; Poly Haven vergibt alle Assets unter CC0.

## Dateien

| Datei | Poly-Haven-ID | Typ | Auflösung | Größe | Autor(en) | Lizenz | Quelle |
|---|---|---|---|---|---|---|---|
| `public/assets/env/lake_dawn.hdr` | `lakeside_dawn` | HDRI (Radiance .hdr), Morgenlicht am See | 1k (1024×512) | 1.528.281 B | Greg Zaal (Photography), Jarod Guest (Processing) | CC0 1.0 | https://polyhaven.com/a/lakeside_dawn |
| `public/assets/tex/ground_diff.jpg` | `brown_mud_leaves_01` | Diffuse (Waldboden, Erde, Laub, Moos) | 1k | 1.206.953 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/brown_mud_leaves_01 |
| `public/assets/tex/ground_nor.jpg` | `brown_mud_leaves_01` | Normal (OpenGL) | 1k | 1.486.072 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/brown_mud_leaves_01 |
| `public/assets/tex/ground_rough.jpg` | `brown_mud_leaves_01` | Roughness | 2k | 2.421.908 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/brown_mud_leaves_01 |
| `public/assets/tex/bark_diff.jpg` | `bark_brown_02` | Diffuse (Baumrinde) | 2k | 2.356.592 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/bark_brown_02 |
| `public/assets/tex/bark_nor.jpg` | `bark_brown_02` | Normal (OpenGL) | 1k | 1.015.623 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/bark_brown_02 |
| `public/assets/tex/bark_rough.jpg` | `bark_brown_02` | Roughness | 2k | 1.236.654 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/bark_brown_02 |
| `public/assets/tex/rock_diff.jpg` | `mossy_rock` | Diffuse (Fels, bemoost) | 1k | 1.124.438 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/mossy_rock |
| `public/assets/tex/rock_nor.jpg` | `mossy_rock` | Normal (OpenGL) | 1k | 995.727 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/mossy_rock |
| `public/assets/tex/rock_rough.jpg` | `mossy_rock` | Roughness | 1k | 780.918 B | Rob Tuytel | CC0 1.0 | https://polyhaven.com/a/mossy_rock |

## 3D-Vegetationsmodelle (glTF Binary, `.glb`)

Alle Modelle stammen von Poly Haven, Lizenz **CC0 1.0 Universal** (https://creativecommons.org/publicdomain/zero/1.0/). Die Texturen (Diffuse, Normal OpenGL, ARM) sind in die GLB-Datei eingebettet, 1k-Auflösung.

| Datei | Poly-Haven-ID | Typ | Auflösung | Größe | Autor(en) | Lizenz | Quelle |
|---|---|---|---|---|---|---|---|
| `public/assets/models/dead_tree_trunk_02.glb` | `dead_tree_trunk_02` | Totholz, verwitterter Baumstamm am Boden (Ufer, Waldboden) | 1k | 4.905.900 B | Jenelle van Heerden (Photography), Rico Cilliers (Processing) | CC0 1.0 | https://polyhaven.com/a/dead_tree_trunk_02 |
| `public/assets/models/shrub_04.glb` | `shrub_04` | Busch, vier Zweige mit glänzenden grünen Blättern | 1k | 1.906.472 B | Rico Cilliers (All) | CC0 1.0 | https://polyhaven.com/a/shrub_04 |
| `public/assets/models/shrub_02.glb` | `shrub_02` | Strauch, schmale Blätter, filigrane Triebe | 1k | 1.963.264 B | Rico Cilliers (All) | CC0 1.0 | https://polyhaven.com/a/shrub_02 |
| `public/assets/models/grass_medium_01.glb` | `grass_medium_01` | Gras, dichte mittlere Büschel (Wiese, Ufersaum) | 1k | 3.053.888 B | Rob Tuytel (Photography), Rico Cilliers (Modeling) | CC0 1.0 | https://polyhaven.com/a/grass_medium_01 |
| `public/assets/models/nettle_plant.glb` | `nettle_plant` | Brennnessel, schlanke Stängel mit gezähnten Blättern (Ufersaum) | 1k | 2.473.364 B | Rob Tuytel (Photography), Rico Cilliers (Modeling) | CC0 1.0 | https://polyhaven.com/a/nettle_plant |

Gesamtgröße der Modelle: ca. 14,3 MB (5 Dateien, jede unter 6 MB).

Nicht übernommen, weil das Geometrie-Binary das Limit von 6 MB pro Datei sprengt: Nadelbäume (`pine_tree_01` ca. 948 MB, `fir_sapling` ca. 21,7 MB, `pine_sapling_small` ca. 17,8 MB) und Laubbäume (`island_tree_02` ca. 40,7 MB, `tree_small_02` ca. 95 MB). Für Nadel- und Laubbäume bräuchte es vereinfachte Varianten oder eigene Modelle.

## Hinweise zur Auswahl

- **HDRI:** `lakeside_dawn` (Tags: lake, shore, water, rock, tree; Kategorie: sunrise-sunset) passt zu Morgen-/Abendlicht mit Wasser und Landschaft. Die 2k-Version (6,26 MB) überschreitet das Limit von 3 MB pro Datei, daher wurde die 1k-Version übernommen.
- **Texturen:** Die 2k-JPEGs der Diffuse- und Normal-Maps waren über 3 MB; dort wurde jeweils die 1k-Version geladen. Roughness-Maps und die Bark-Diffuse blieben in 2k, weil sie unter 3 MB liegen.
- **Normal Maps:** OpenGL-Konvention (`nor_gl`), passend für three.js.
- **Gesamtgröße:** ca. 13,5 MiB (14,15 MB) über 10 Dateien.

## KI-generierte Bilder

| Datei | Inhalt | Herkunft | Lizenz |
|---|---|---|---|
| `public/art/title.png` | Titelbild | OpenAI gpt-image (ChatGPT), für dieses Projekt erzeugt | CC0 1.0 |
| `public/art/fish/{perch,roach,trout,carp,koi,pike,moonfin,eel}.png` | Fischkarten im Journal | OpenAI gpt-image (ChatGPT), für dieses Projekt erzeugt | CC0 1.0 |
| `public/assets/tex/leaf_birch.png` | Birken-Laubkarte (512×512, transparent) | OpenAI gpt-image (ChatGPT), danach Kantenfarbe ausgeblutet und verkleinert | CC0 1.0 |
| `public/assets/tex/branch_fir.png` | Fichtenzweig-Karte (768×512, transparent) | OpenAI gpt-image (ChatGPT), danach Kantenfarbe ausgeblutet und verkleinert | CC0 1.0 |

Die Musik und alle Geräusche sind prozedural (WebAudio, `src/audio/audio.ts`), es gibt keine Audiodateien.
