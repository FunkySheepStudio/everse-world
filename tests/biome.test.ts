import { describe, expect, it } from 'vitest';
import { biomeAt, biomeProfileAt, BiomeSimulation, type Imagery } from '../src/biome';

function imagery(red: number, green: number, blue: number): Imagery {
  return { width: 1, height: 1, pixels: new Uint8ClampedArray([red, green, blue, 255]) };
}

describe('streamed biome simulation', () => {
  it('uses imagery colors and deterministic geographic zones', () => {
    const tile = { x: 33567, y: 23672 };
    expect(biomeAt(imagery(200, 100, 90), 0.5, 0.5, tile, 1937)).toBe(1);
    const green = biomeAt(imagery(40, 100, 40), 0.5, 0.5, tile, 1937);
    expect([0, 2, 3, 4]).toContain(green);
    expect(biomeAt(imagery(40, 100, 40), 0.5, 0.5, tile, 1937)).toBe(green);
  });

  it('regenerates deterministically, respects exclusions, and removes plants on unload', () => {
    const simulation = new BiomeSimulation(42);
    const tile = { x: 33567, y: 23672 };
    const id = simulation.addTile(tile);
    const first = simulation.generate(id, imagery(40, 100, 40), () => 300, () => false);
    expect(first.length).toBeGreaterThan(32);
    expect(simulation.generate(id, imagery(40, 100, 40), () => 300, () => false)).toEqual(first);
    expect(simulation.generate(id, imagery(40, 100, 40), () => 300, () => true)).toEqual([]);
    simulation.removeTile(id);
    expect(() => simulation.plants(id)).toThrow('unloaded');
    const newId = simulation.addTile(tile);
    expect(simulation.plants(newId)).toEqual([]);
    expect(simulation.generate(newId, imagery(40, 100, 40), () => 300, () => false)).toEqual(first);
  });

  it('creates a sparser desert than a vegetated biome for the same tile and seed', () => {
    const simulation = new BiomeSimulation(42);
    const id = simulation.addTile({ x: 33567, y: 23672 });
    const desert = simulation.generate(id, imagery(200, 100, 90), () => 300, () => false);
    const forest = simulation.generate(id, imagery(40, 100, 40), () => 300, () => false);
    expect(desert.length).toBeGreaterThan(0);
    expect(desert.length).toBeLessThan(forest.length);
  });

  it('creates dense, varied forests including giants and passes canopy clearance to exclusions', () => {
    const simulation = new BiomeSimulation(42);
    const id = simulation.addTile({ x: 33567, y: 23672 });
    const clearances: number[] = [];
    const plants = simulation.generate(id, imagery(40, 100, 40), () => 300, (_x, _z, radius) => {
      clearances.push(radius);
      return false;
    });
    expect(plants.length).toBeGreaterThan(900);
    expect(Math.max(...plants.map(plant => plant.height))).toBeGreaterThan(50);
    expect(new Set(plants.map(plant => plant.variant))).toEqual(new Set([0, 1, 2, 3]));
    expect(Math.max(...plants.map(plant => plant.aspect)) - Math.min(...plants.map(plant => plant.aspect))).toBeGreaterThan(0.45);
    expect(Math.max(...plants.map(plant => plant.tint)) - Math.min(...plants.map(plant => plant.tint))).toBeGreaterThan(0.25);
    expect(clearances).toEqual(plants.map(plant => plant.radius * Math.max(1, plant.aspect)));
    const otherSeed = new BiomeSimulation(43);
    const otherId = otherSeed.addTile({ x: 33567, y: 23672 });
    expect(otherSeed.generate(otherId, imagery(40, 100, 40), () => 300, () => false)).not.toEqual(plants);
  });

  it('keeps climate continuous at tile borders and responds to imagery', () => {
    const green = imagery(40, 100, 40), red = imagery(200, 100, 90);
    const left = biomeProfileAt(green, 1, 0.4, { x: 33567, y: 23672 }, 42);
    const right = biomeProfileAt(green, 0, 0.4, { x: 33568, y: 23672 }, 42);
    expect(left).toEqual(right);
    const desert = biomeProfileAt(red, 0, 0.4, { x: 33568, y: 23672 }, 42);
    expect(desert.biome).toBe(1);
    expect(desert.treeDensity).not.toBe(right.treeDensity);
  });

  it('creates both new forest regions deterministically across tile borders', () => {
    const green = imagery(40, 100, 40);
    const found = new Set<number>();
    for (let z = 23640; z < 23700; z += 2) for (let x = 33540; x < 33600; x += 2) {
      const tile = { x, y: z }, neighbor = { x: x + 1, y: z };
      const profile = biomeProfileAt(green, 1, 0.4, tile, 1937);
      expect(profile).toEqual(biomeProfileAt(green, 0, 0.4, neighbor, 1937));
      found.add(profile.biome);
    }
    expect(found).toEqual(new Set([0, 2, 3, 4]));
  });

  it('creates sparse clearings among denser forest areas', () => {
    const green = imagery(40, 100, 40);
    const tile = { x: 33567, y: 23672 };
    const densities: number[] = [];
    for (let z = 0; z < 40; z++) for (let x = 0; x < 40; x++) {
      densities.push(biomeProfileAt(green, x / 40, z / 40, tile, 42).treeDensity);
    }
    expect(Math.min(...densities)).toBeLessThan(0.2);
    expect(Math.max(...densities)).toBeGreaterThan(0.6);
  });
});
