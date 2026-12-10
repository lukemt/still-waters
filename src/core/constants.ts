import * as THREE from 'three';

/** Wasserspiegel (Meter, y-Achse). */
export const WATER_Y = 0;

/** Radius des Sees um den Ursprung (Meter). */
export const LAKE_RADIUS = 80;

/** Steg/Anlegepunkt am Südufer (Spielerposition). */
export const DOCK_POS = new THREE.Vector3(0, 1.0, 88);

/** Maximale Wurfweite bei voller Kraft (Meter). */
export const MAX_CAST = 60;

/** Render-Layer für Kleinpflanzen (Gras, Nesseln): im Hauptbild sichtbar, im Spiegel-Pass ausgelassen (Performance). */
export const NO_REFLECT_LAYER = 2;
/** Nur in der Wasserspiegelung sichtbar (grobe Ersatzgeometrie). */
export const REFLECT_ONLY_LAYER = 3;
