import { describe, expect, it } from 'vitest';
import { generateUrbanTrees, type UrbanEnvironment } from '../src/urban';
import { tileOrigin, TILE_SIZE } from '../src/geo';
import { BuildingIndex } from '../src/osm';
import { LinearNetwork } from '../src/linear-features';
import type { Imagery } from '../src/biome';

const imagery: Imagery = { width: 1, height: 1, pixels: new Uint8ClampedArray([40, 100, 40, 255]) };
const tile = { x: 33567, y: 23672 }, origin = tileOrigin(tile);
const width = 6;

// An east-west street through the tile with a row of houses on each side, 12 m from its axis.
function street(withBuildings: boolean): UrbanEnvironment {
  const z = origin.z + 200;
  const buildings = withBuildings
    ? Array.from({ length: 24 }, (_, i) => [-1, 1].map(side => {
      const minX = origin.x + 40 + i * 14, minZ = side < 0 ? z - 12 - 10 : z + 12;
      return { minX, maxX: minX + 10, minZ, maxZ: minZ + 10 };
    })).flat()
    : [];
  return {
    roads: [{ a: { x: origin.x + 20, z }, b: { x: origin.x + 400, z }, width }],
    buildings,
    clearance: (px, pz) => Math.max(0, Math.min(3, Math.abs(pz - z) - width / 2)),
    insideBuilding: (px, pz, radius) => buildings.some(box => px > box.minX - radius && px < box.maxX + radius && pz > box.minZ - radius && pz < box.maxZ + radius)
  };
}

describe('urban trees', () => {
  it('lines built-up streets with trees on both sides, clear of the road and houses', () => {
    const env = street(true), z = origin.z + 200;
    const trees = generateUrbanTrees(tile, imagery, env, () => 300, () => false);
    expect(trees.length).toBeGreaterThan(15);
    expect(generateUrbanTrees(tile, imagery, env, () => 300, () => false)).toEqual(trees);
    const lining = trees.filter(tree => Math.abs(tree.z - z) < 8);
    expect(lining.some(tree => tree.z < z)).toBe(true);
    expect(lining.some(tree => tree.z > z)).toBe(true);
    for (const tree of trees) {
      expect(env.clearance(tree.x, tree.z)).toBeGreaterThanOrEqual(1.6);
      expect(env.insideBuilding(tree.x, tree.z, 1)).toBe(false);
      expect(tree.y).toBe(300);
      expect(tree.height).toBeGreaterThan(5);
      expect(tree.height).toBeLessThan(15);
      expect(tree.x).toBeGreaterThanOrEqual(origin.x);
      expect(tree.x).toBeLessThan(origin.x + TILE_SIZE);
    }
    const minimum = Math.min(...trees.flatMap((tree, i) => trees.slice(i + 1).map(other => Math.hypot(tree.x - other.x, tree.z - other.z))));
    expect(minimum).toBeGreaterThan(4.9);
  });

  it('plants gardens around houses and leaves empty roads to the forest', () => {
    const bare = street(false);
    expect(generateUrbanTrees(tile, imagery, bare, () => 300, () => false)).toEqual([]);
    const houses: UrbanEnvironment = { ...bare, buildings: Array.from({ length: 30 }, (_, i) => ({ minX: origin.x + 60 + (i % 6) * 40, maxX: origin.x + 70 + (i % 6) * 40, minZ: origin.z + 20 + Math.floor(i / 6) * 40, maxZ: origin.z + 30 + Math.floor(i / 6) * 40 })), roads: [] };
    const yards = generateUrbanTrees(tile, imagery, houses, () => 300, () => false);
    expect(yards.length).toBeGreaterThan(10);
    for (const tree of yards) expect(houses.buildings.some(box => tree.x > box.minX - 15 && tree.x < box.maxX + 15 && tree.z > box.minZ - 15 && tree.z < box.maxZ + 15)).toBe(true);
  });

  it('exposes the spatial queries it relies on', () => {
    const square = (x: number, z: number) => ({ outer: [{ x, z }, { x: x + 10, z }, { x: x + 10, z: z + 10 }, { x, z: z + 10 }], holes: [] });
    const index = new BuildingIndex([{ id: 'a', footprints: [square(0, 0)], height: 6 }, { id: 'b', footprints: [square(300, 300)], height: 6 }], { minX: -50, maxX: 500, minZ: -50, maxZ: 500 });
    expect(index.within({ minX: -20, maxX: 40, minZ: -20, maxZ: 40 })).toEqual([{ minX: 0, maxX: 10, minZ: 0, maxZ: 10 }]);
    expect(index.within({ minX: 100, maxX: 200, minZ: 100, maxZ: 200 })).toEqual([]);
    const network = new LinearNetwork([
      { kind: 'road', width: 6, points: [{ x: 0, z: 0 }, { x: 100, z: 0 }] },
      { kind: 'road', width: 14, points: [{ x: 0, z: 50 }, { x: 100, z: 50 }] },
      { kind: 'path', width: 2, points: [{ x: 0, z: 90 }, { x: 100, z: 90 }] }
    ], { minX: -10, maxX: 110, minZ: -10, maxZ: 110 });
    expect(network.roadsIn({ minX: 0, maxX: 100, minZ: -5, maxZ: 100 }).map(road => road.width)).toEqual([6]);
    expect(network.clearance(50, 3)).toBe(0);
    expect(network.clearance(50, 5)).toBeCloseTo(2);
    expect(network.clearance(50, 30)).toBe(3);
  });

  it('respects exclusions and rejects missing elevation', () => {
    const env = street(true);
    expect(generateUrbanTrees(tile, imagery, env, () => 300, () => true)).toEqual([]);
    expect(() => generateUrbanTrees(tile, imagery, env, () => NaN, () => false)).toThrow('Missing elevation');
    const elsewhere = generateUrbanTrees({ x: tile.x + 5, y: tile.y }, imagery, env, () => 300, () => false);
    expect(elsewhere).toEqual([]);
  });
});
