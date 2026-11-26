import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { generateGrass, GRASS_CELL, renderGrass, type GrassSample } from '../src/grass';
import { grassSuitability, rockiness } from '../src/geology';

const lawn = (slope = 0, biome: 0 | 1 | 2 = 0) => (): GrassSample => ({ y: 300, slope, biome });

describe('grass', () => {
  it('is repeatable, inside its cell, anchored to the ground and varied', () => {
    const generate = () => generateGrass(40, -12, (x, z) => ({ y: 300 + x * 0.01, slope: 0, biome: 0 }), () => false);
    // Find a lush cell: suitability varies with region, so pick the densest of a few.
    const cells = [[0, 0], [5, 3], [40, -12], [-9, 20], [13, 13], [60, 7]].map(([x, z]) => generateGrass(x, z, lawn(), () => false));
    const lush = cells.reduce((a, b) => (b.length > a.length ? b : a));
    expect(lush.length).toBeGreaterThan(80);
    expect(generate()).toEqual(generate());
    for (const tuft of generate()) {
      expect(tuft.x).toBeGreaterThanOrEqual(40 * GRASS_CELL);
      expect(tuft.x).toBeLessThan(41 * GRASS_CELL);
      expect(tuft.z).toBeGreaterThanOrEqual(-12 * GRASS_CELL);
      expect(tuft.z).toBeLessThan(-11 * GRASS_CELL);
      expect(tuft.y).toBeCloseTo(300 + tuft.x * 0.01 - 0.03);
    }
    expect(new Set(lush.map(tuft => tuft.scale.toFixed(2))).size).toBeGreaterThan(20);
  });

  it('skips blocked, steep and unloaded ground and rejects missing elevation', () => {
    const open = generateGrass(0, 0, lawn(), () => false);
    expect(open.length).toBeGreaterThan(0);
    expect(generateGrass(0, 0, lawn(), () => true)).toEqual([]);
    expect(generateGrass(0, 0, lawn(1.6), () => false)).toEqual([]);
    expect(generateGrass(0, 0, () => undefined, () => false)).toEqual([]);
    expect(() => generateGrass(0, 0, () => ({ y: NaN, slope: 0, biome: 0 }), () => false)).toThrow('Missing elevation');
  });

  it('thins out in rocky regions and deserts', () => {
    let soft = 0, rocky = 0;
    for (let i = 0; i < 400; i++) {
      const x = i * 97, z = i * 61, rocks = rockiness(x, z);
      if (rocks < 0.1) soft += grassSuitability(x, z, 0, 0);
      else if (rocks > 0.9) rocky += grassSuitability(x, z, 0, 0);
    }
    expect(soft).toBeGreaterThan(rocky * 3);
    expect(grassSuitability(10, 10, 0, 1)).toBeLessThan(grassSuitability(10, 10, 0, 0) + 1e-9);
  });

  it('renders one cheap instanced mesh per cell with vertex-colored blades', () => {
    const tufts = generateGrass(0, 0, lawn(), () => false);
    const mesh = renderGrass(tufts);
    expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(mesh.count).toBe(tufts.length);
    expect(mesh.geometry.getAttribute('position').count / 3).toBeLessThanOrEqual(12);
    expect(mesh.geometry.getAttribute('color').count).toBe(mesh.geometry.getAttribute('position').count);
    expect((mesh.material as THREE.Material).side).toBe(THREE.DoubleSide);
    mesh.dispose();
  });
});
