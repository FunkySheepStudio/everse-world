import * as THREE from 'three';
import { valueNoise } from './geo';
import type { BiomeKind, BiomeValues } from './biome';

// Shared world-space geology: terrain colors, rock formations and vegetation all read the same fields,
// so a rocky region looks rocky everywhere (ground, outcrops and sparse trees) and regions differ from each other.

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// 0 in soft pastoral country, 1 in barren rocky country.
export function rockiness(x: number, z: number): number {
  const n = valueNoise(x / 280, z / 280, 4401) * 0.7 + valueNoise(x / 95, z / 95, 4402) * 0.3;
  return smoothstep(0.36, 0.6, n);
}

// 0 = rolling hills, 1 = mesa and canyon country with sharp stratified cliffs.
export function mesaness(x: number, z: number): number {
  return smoothstep(0.4, 0.65, valueNoise(x / 900, z / 900, 2260));
}

// Warped world-space fields describe the same mountain and drainage system in every tile.
export function landforms(x: number, z: number): { mountain: number; canyon: number } {
  const wx = x + (valueNoise(x / 1100, z / 1100, 2270) - 0.5) * 420;
  const wz = z + (valueNoise(x / 1100, z / 1100, 2271) - 0.5) * 420;
  const ridge = 1 - Math.abs(2 * valueNoise(wx / 950, wz / 480, 2272) - 1);
  const drainage = Math.abs(2 * valueNoise(wx / 750, wz / 340, 2273) - 1);
  return {
    mountain: smoothstep(0.55, 0.94, ridge),
    canyon: (1 - smoothstep(0.06, 0.32, drainage)) * smoothstep(0.38, 0.65, valueNoise(x / 1600, z / 1600, 2274))
  };
}

// Rock provinces blend continuously between four geological palettes (dark/light strata colors, linear space).
const PROVINCES = [
  { dark: 0x8f3f2c, light: 0xea9468 },
  { dark: 0xa86a30, light: 0xf2c070 },
  { dark: 0x6b5560, light: 0xc9a6b4 },
  { dark: 0x9a8264, light: 0xeedcb4 }
].map(({ dark, light }) => ({ dark: new THREE.Color(dark), light: new THREE.Color(light) }));
// How strongly each biome pulls rock toward its own hue.
const BIOME_ROCK: BiomeValues<{ dark: THREE.Color; light: THREE.Color; weight: number }> = [
  { dark: new THREE.Color(0x7d6a5e), light: new THREE.Color(0xd2b79b), weight: 0.3 },
  { dark: new THREE.Color(0xa94f3b), light: new THREE.Color(0xdc8c64), weight: 0.45 },
  { dark: new THREE.Color(0x805a6d), light: new THREE.Color(0xb78d9c), weight: 0.45 },
  { dark: new THREE.Color(0x856353), light: new THREE.Color(0xc9a180), weight: 0.3 },
  { dark: new THREE.Color(0x667b7b), light: new THREE.Color(0xb0c3b9), weight: 0.45 }
];

export type RockPalette = { dark: THREE.Color; light: THREE.Color };

export function rockPalette(x: number, z: number, biome: BiomeKind, out: RockPalette = { dark: new THREE.Color(), light: new THREE.Color() }): RockPalette {
  const field = valueNoise(x / 650, z / 650, 4410) * (PROVINCES.length - 1);
  const index = Math.min(PROVINCES.length - 2, Math.floor(field)), u = field - index;
  const a = PROVINCES[index], b = PROVINCES[index + 1], biomeRock = BIOME_ROCK[biome];
  out.dark.copy(a.dark).lerp(b.dark, u).lerp(biomeRock.dark, biomeRock.weight);
  out.light.copy(a.light).lerp(b.light, u).lerp(biomeRock.light, biomeRock.weight);
  return out;
}

// Probability that grass grows at this spot: lawns and bare patches alternate, rocky and steep ground stays bare,
// deserts are sparse and alien meadows slightly thinner than temperate ones.
export function grassSuitability(x: number, z: number, slope: number, biome: BiomeKind): number {
  const lawn = smoothstep(0.25, 0.55, valueNoise(x / 55, z / 55, 4801));
  const base = biome === 1 ? 0.6 : biome === 2 ? 0.85 : 1;
  return base * (0.35 + 0.65 * lawn) * (1 - 0.85 * rockiness(x, z)) * (1 - smoothstep(0.8, 1.4, slope));
}

// Probability that a tree can grow at this spot: none on cliffs, thinning on steep and rocky ground.
export function treeSuitability(x: number, z: number, slope: number): number {
  return (1 - smoothstep(0.45, 0.85, slope)) * (1 - 0.85 * rockiness(x, z));
}
