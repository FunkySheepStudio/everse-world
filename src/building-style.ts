import { hash } from './geo';

export type RoofKind = 'flat' | 'parapet' | 'gable' | 'pyramid';
export type BuildingStyle = { windowRate: number; roof: RoofKind; pitch: number; multipleDoors: number; trim: boolean };

// Everything is derived from the building seed, so nothing extra is saved.
export function buildingStyle(seed: number): BuildingStyle {
  const roll = hash(3, 0, seed);
  return {
    windowRate: 0.2 + hash(4, 0, seed) * 0.55,
    roof: roll < 0.28 ? 'flat' : roll < 0.45 ? 'parapet' : roll < 0.75 ? 'gable' : 'pyramid',
    pitch: 0.35 + hash(5, 0, seed) * 0.35,
    multipleDoors: hash(6, 0, seed),
    trim: hash(7, 0, seed) > 0.4
  };
}
