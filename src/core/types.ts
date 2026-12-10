import type * as THREE from 'three';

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
