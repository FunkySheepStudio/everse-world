import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { generateNature, NATURE_KINDS, renderNature, type NatureKind } from '../src/nature';
import type { Imagery } from '../src/biome';

const imagery = (r: number, g: number, b: number): Imagery => ({ width: 1, height: 1, pixels: new Uint8ClampedArray([r, g, b, 255]) });
const green = imagery(40, 100, 40), desert = imagery(200, 120, 60);
const tile = { x: 33567, y: 23672 };

describe('nearby nature details', () => {
  it('generates repeatable, terrain-anchored and excluded details', () => {
    const generate = () => generateNature(tile, 3, 4, green, (x, z) => 300 + x * 0.01 + z * 0.01, () => false);
    const details = generate();
    expect(details.length).toBeGreaterThan(80);
    expect(generate()).toEqual(details);
    for (const detail of details) expect(detail.y).toBeCloseTo(300 + detail.x * 0.01 + detail.z * 0.01);
    expect(generateNature(tile, 3, 4, green, () => 300, () => true)).toEqual([]);
    expect(() => generateNature(tile, 3, 4, green, () => NaN, () => false)).toThrow('Missing elevation');
    expect(generateNature(tile, 4, 4, green, () => 300, () => false)).not.toEqual(details);
  });

  it('adapts what grows to the biome and covers the whole catalogue', () => {
    const kinds = (source: Imagery) => {
      const found = new Map<NatureKind, number>();
      for (let cx = 0; cx < 8; cx++) for (let cz = 0; cz < 8; cz++) {
        for (const detail of generateNature(tile, cx, cz, source, () => 300, () => false)) found.set(detail.kind, (found.get(detail.kind) ?? 0) + 1);
      }
      return found;
    };
    const forest = kinds(green), dry = kinds(desert);
    expect(new Set([...forest.keys(), ...dry.keys()])).toEqual(new Set(NATURE_KINDS));
    expect(dry.get('cactus') ?? 0).toBeGreaterThan(forest.get('cactus') ?? 0);
    expect(forest.get('log') ?? 0).toBeGreaterThan(dry.get('log') ?? 0);
    expect(forest.get('fern') ?? 0).toBeGreaterThan(dry.get('fern') ?? 0);
  });

  it('groups flowers into clumps that share a variant', () => {
    const flowers = generateNature(tile, 3, 4, green, () => 300, () => false).filter(detail => detail.kind === 'flower');
    const clumped = flowers.filter(detail => flowers.some(other => other !== detail && Math.hypot(other.x - detail.x, other.z - detail.z) < 3 && other.variant === detail.variant));
    expect(flowers.length).toBeGreaterThan(5);
    expect(clumped.length / flowers.length).toBeGreaterThan(0.6);
  });

  it('builds fallen logs, stumps and mushrooms as watertight meshes, with lighter cut ends', () => {
    const details = (['log', 'stump', 'mushroom'] as const).flatMap(kind => [0, 1].map(variant => ({ x: 0, y: 0, z: 0, biome: 0 as const, kind, variant, size: 1, rotation: 0 })));
    const group = renderNature(details);
    expect(group.children).toHaveLength(6);
    for (const mesh of group.children as THREE.InstancedMesh[]) {
      const position = mesh.geometry.getAttribute('position');
      const key = (i: number) => [position.getX(i), position.getY(i), position.getZ(i)].map(value => Math.round(value * 1e4)).join(',');
      const edges = new Map<string, number>();
      for (let i = 0; i < position.count; i += 3) for (let k = 0; k < 3; k++) {
        const a = key(i + k), b = key(i + (k + 1) % 3);
        if (a === b) continue;
        const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
      const open = [...edges.values()].filter(count => count !== 2).length;
      expect(open, `${mesh.name} has ${open} open edges`).toBe(0);
    }
    for (const name of ['log']) {
      const mesh = group.children.find(child => child.name === name) as THREE.InstancedMesh;
      const colors = mesh.geometry.getAttribute('color');
      const values = new Set(Array.from({ length: colors.count }, (_, i) => colors.getX(i).toFixed(2)));
      expect(values.size, name).toBe(2);
    }
    group.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
  });

  it('batches details as instanced meshes per kind and variant with vertex colors', () => {
    const details = [...generateNature(tile, 3, 4, green, () => 300, () => false), ...generateNature(tile, 3, 4, desert, () => 300, () => false)];
    const group = renderNature(details);
    expect(group.children.length).toBeGreaterThan(5);
    expect(group.children.every(child => child instanceof THREE.InstancedMesh)).toBe(true);
    expect(group.children.reduce((sum, child) => sum + (child as THREE.InstancedMesh).count, 0)).toBe(details.length);
    for (const child of group.children as THREE.InstancedMesh[]) {
      const position = child.geometry.getAttribute('position');
      expect(child.geometry.getAttribute('color').count).toBe(position.count);
      expect(position.count % 3).toBe(0);
    }
    group.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
  });
});
