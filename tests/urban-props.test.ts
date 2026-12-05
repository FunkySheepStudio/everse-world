import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { natureCellBounds } from '../src/nature';
import { generateUrbanProps, renderUrbanProps, URBAN_PROP_KINDS } from '../src/urban-props';
import type { UrbanEnvironment } from '../src/urban';

const tile = { x: 33567, y: 23672 };

// A street through the middle of cell (3, 4), lined with houses.
function town(): { env: UrbanEnvironment; cell: ReturnType<typeof natureCellBounds> } {
  const cell = natureCellBounds(tile, 3, 4), cx = (cell.minX + cell.maxX) / 2, cz = (cell.minZ + cell.maxZ) / 2;
  const houses = Array.from({ length: 12 }, (_, i) => {
    const x = cell.minX + 4 + (i % 6) * 8, z = cz + (i < 6 ? -14 : 14);
    return { minX: x, maxX: x + 7, minZ: z - 4, maxZ: z + 4 };
  });
  const env: UrbanEnvironment = {
    roads: [{ a: { x: cell.minX - 20, z: cz }, b: { x: cell.maxX + 20, z: cz }, width: 6 }],
    buildings: houses,
    clearance: (x, z) => Math.max(0, Math.min(3, Math.abs(z - cz) - 3)),
    insideBuilding: (x, z, radius) => houses.some(h => x > h.minX - radius && x < h.maxX + radius && z > h.minZ - radius && z < h.maxZ + radius)
  };
  void cx;
  return { env, cell };
}

describe('urban props', () => {
  it('lines built-up streets with furniture, repeatably and anchored to the terrain', () => {
    const { env, cell } = town();
    const generate = () => generateUrbanProps(tile, 3, 4, env, (x, z) => 300 + x * 0.01 + z * 0.01, () => false);
    const props = generate();
    expect(props.length).toBeGreaterThan(10);
    expect(generate()).toEqual(props);
    expect(props.some(prop => prop.kind === 'lamp')).toBe(true);
    expect(new Set(props.map(prop => prop.kind)).size).toBeGreaterThan(3);
    for (const prop of props) {
      expect(prop.x >= cell.minX && prop.x < cell.maxX && prop.z >= cell.minZ && prop.z < cell.maxZ).toBe(true);
      expect(prop.y).toBeCloseTo(300 + prop.x * 0.01 + prop.z * 0.01);
      expect(env.insideBuilding(prop.x, prop.z, 0.9)).toBe(false);
      expect(env.clearance(prop.x, prop.z)).toBeGreaterThanOrEqual(0.7);
    }
  });

  it('leaves open country, blocked ground and bad elevation alone', () => {
    const { env } = town();
    expect(generateUrbanProps(tile, 3, 4, { ...env, buildings: [] }, () => 300, () => false)).toEqual([]);
    expect(generateUrbanProps(tile, 3, 4, env, () => 300, () => true)).toEqual([]);
    expect(() => generateUrbanProps(tile, 3, 4, env, () => NaN, () => false)).toThrow('Missing elevation');
  });

  it('batches props as instanced meshes with vertex colors', () => {
    const props = URBAN_PROP_KINDS.flatMap(kind => [0, 1].map(variant => ({ x: 0, y: 0, z: 0, kind, variant: kind === 'crate' ? variant : 0, size: 1, rotation: 0 })));
    const meshes = renderUrbanProps(props);
    expect(new Set(meshes.map(mesh => mesh.name))).toEqual(new Set(URBAN_PROP_KINDS));
    expect(meshes.reduce((sum, mesh) => sum + mesh.count, 0)).toBe(props.length);
    for (const mesh of meshes) {
      const position = mesh.geometry.getAttribute('position');
      expect(mesh.geometry.getAttribute('color').count).toBe(position.count);
      expect(position.count % 3).toBe(0);
      expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
      mesh.dispose();
    }
  });

  it('renders distinct seeded silhouettes for common street furniture', () => {
    for (const kind of ['lamp', 'bench', 'bin'] as const) {
      const meshes = renderUrbanProps([0, 1].map(variant => ({ x: 0, y: 0, z: 0, kind, variant, size: 1, rotation: 0 })));
      expect(meshes).toHaveLength(2);
      expect(meshes[0].geometry).not.toBe(meshes[1].geometry);
      meshes.forEach(mesh => mesh.dispose());
    }
    const { env } = town();
    const variants = new Set(Array.from({ length: 10 }, (_, seed) =>
      generateUrbanProps(tile, 3, 4, env, () => 0, () => false, seed)
        .filter(prop => prop.kind === 'lamp').map(prop => prop.variant)).flat());
    expect(variants).toEqual(new Set([0, 1]));
  });
});
