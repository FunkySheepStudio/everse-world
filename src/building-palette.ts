import * as THREE from 'three';
import { hash } from './geo';
import type { BuildingAppearance } from './osm';

export const BUILDING_GLASS_COLOR = 0x6da6b1;

export type BuildingPalette = { wall: THREE.Color; trim: THREE.Color; floor: THREE.Color; roof: THREE.Color };

// Each family is [hue, hue spread, saturation, lightness, lightness spread].
type Family = [number, number, number, number, number];
const WALLS: Family[] = [
  [0.075, 0.04, 0.25, 0.55, 0.15],
  [0.1, 0.03, 0.38, 0.66, 0.08],
  [0.12, 0.03, 0.22, 0.82, 0.08],
  [0.035, 0.03, 0.36, 0.62, 0.07],
  [0.03, 0.02, 0.42, 0.4, 0.07],
  [0.58, 0.04, 0.07, 0.56, 0.1],
  [0.4, 0.08, 0.14, 0.62, 0.08],
  [0.55, 0.05, 0.2, 0.7, 0.08]
];
const ROOFS: Family[] = [
  [0.025, 0.035, 0.46, 0.4, 0.12],
  [0.03, 0.02, 0.5, 0.45, 0.06],
  [0.6, 0.04, 0.08, 0.3, 0.08],
  [0.07, 0.03, 0.3, 0.3, 0.08],
  [0.0, 0.02, 0.5, 0.32, 0.06],
  [0.33, 0.06, 0.2, 0.33, 0.07]
];

function pick(families: Family[], family: number, tone: number, vividness: number): THREE.Color {
  const [hue, spread, saturation, lightness, range] = families[Math.floor(family * families.length)];
  return new THREE.Color().setHSL(hue + tone * spread, saturation * (0.8 + vividness * 0.4), lightness + tone * range);
}

export function buildingPalette(seed: number, level = 0, appearance?: BuildingAppearance): BuildingPalette {
  const tone = hash(0, 0, seed), roofTone = hash(seed, level, 7403);
  const wall = appearance?.wallColor ? new THREE.Color(appearance.wallColor) : pick(WALLS, hash(1, 0, seed), tone, hash(8, 0, seed));
  const hsl = { h: 0, s: 0, l: 0 };
  wall.getHSL(hsl);
  // Trim contrasts with the wall: dark on light facades, light on dark ones.
  const trimLightness = hsl.l > 0.55 ? hsl.l - 0.2 - tone * 0.1 : hsl.l + 0.22 + tone * 0.1;
  return {
    wall,
    trim: new THREE.Color().setHSL(hsl.h, Math.min(0.3, hsl.s), trimLightness),
    floor: new THREE.Color().setHSL(hsl.h, hsl.s * 0.8, Math.min(0.85, hsl.l + 0.04)),
    roof: appearance?.roofColor ? new THREE.Color(appearance.roofColor) : pick(ROOFS, hash(2, 0, seed), roofTone, hash(9, 0, seed))
  };
}
