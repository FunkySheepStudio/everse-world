import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { generateRocks, renderRocks, ROCK_VARIANTS, rockGeometry, type RockKind } from '../src/rocks';
import { rockiness, rockPalette, treeSuitability } from '../src/geology';
import { tileOrigin } from '../src/geo';
import type { Imagery } from '../src/biome';

const imagery: Imagery = { width: 1, height: 1, pixels: new Uint8ClampedArray([40, 100, 40, 255]) };
const tile = { x: 33567, y: 23672 };
const flat = () => 300;

describe('procedural rock formations', () => {
  it('generates repeatable, dense, terrain-anchored formations of every kind', () => {
    const rocks = generateRocks(tile, imagery, flat, () => false);
    expect(rocks.length).toBeGreaterThan(150);
    expect(generateRocks(tile, imagery, flat, () => false)).toEqual(rocks);
    expect(new Set(rocks.map(rock => rock.kind))).toEqual(new Set(['boulder', 'slab', 'stack', 'cliff', 'mass']));
    for (const rock of rocks) {
      expect(rock.y).toBeLessThanOrEqual(300);
      expect(rock.y).toBeGreaterThan(300 - rock.height);
    }
    expect(generateRocks(tile, imagery, flat, () => true)).toEqual([]);
    expect(() => generateRocks(tile, imagery, () => NaN, () => false)).toThrow('Missing elevation');
  });

  it('concentrates cliffs on slopes and aligns them with the contour lines', () => {
    const slope = (x: number) => 300 + x * 0.9;
    const steep = generateRocks(tile, imagery, slope, () => false);
    const cliffs = (list: ReturnType<typeof generateRocks>) => list.filter(rock => rock.kind === 'cliff').length;
    expect(cliffs(steep)).toBeGreaterThan(cliffs(generateRocks(tile, imagery, flat, () => false)));
    // The ground rises along +x, so the contour (long axis) runs along z: local x maps to (cos r, -sin r).
    for (const rock of steep.filter(piece => piece.kind === 'cliff')) expect(Math.abs(Math.cos(rock.rotation))).toBeLessThan(0.1);
  });

  it('assembles world-aligned overhanging escarpments on slopes across tiles and protects their full footprint', () => {
    const slope = (x: number) => 300 + x * 0.9;
    const adjacent = { x: tile.x + 1, y: tile.y };
    const modules = (t: typeof tile, blocked: (x: number, z: number, radius: number) => boolean) =>
      generateRocks(t, imagery, slope, blocked).filter(rock =>
        rock.kind === 'cliff' && rock.variant === 3 && rock.width === 32);
    const left = modules(tile, () => false), right = modules(adjacent, () => false);
    expect(left.length).toBeGreaterThan(5);
    expect(right.length).toBeGreaterThan(5);
    for (const rock of [...left, ...right]) {
      expect(rock.x / 50).toBeCloseTo(Math.round(rock.x / 50), 8);
      expect(rock.z / 50).toBeCloseTo(Math.round(rock.z / 50), 8);
      expect(Math.abs(Math.cos(rock.rotation))).toBeLessThan(0.01);
    }
    const rejected: number[] = [];
    expect(modules(tile, (_x, _z, radius) => { rejected.push(radius); return true; })).toEqual([]);
    expect(rejected.some(radius => radius > 32 * 1.7)).toBe(true);
    const position = rockGeometry('cliff', 3).getAttribute('position');
    let top = 0, bottom = 0;
    for (let i = 0; i < position.count; i++) {
      if (position.getY(i) > 0.7) top = Math.max(top, Math.abs(position.getZ(i)));
      if (position.getY(i) < 0.2) bottom = Math.max(bottom, Math.abs(position.getZ(i)));
    }
    expect(top).toBeGreaterThan(bottom);
  });

  it('reserves enough space for every transformed rock vertex near infrastructure', () => {
    const clearances = new Map<string, number>();
    const pieces = generateRocks(tile, imagery, (x, z) => 300 + x * 0.9 + z * 0.2, (x, z, radius) => {
      clearances.set(`${x},${z}`, radius);
      return false;
    });
    const transform = new THREE.Object3D(), yaw = new THREE.Quaternion(), lean = new THREE.Quaternion();
    const point = new THREE.Vector3();
    for (const rock of pieces) {
      const clearance = clearances.get(`${rock.x},${rock.z}`);
      expect(clearance).toBeDefined();
      yaw.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rock.rotation);
      lean.setFromEuler(new THREE.Euler(rock.tiltX, 0, rock.tiltZ));
      transform.quaternion.copy(lean).multiply(yaw);
      transform.scale.set(rock.width, rock.height, rock.depth);
      transform.updateMatrix();
      const position = rockGeometry(rock.kind, rock.variant).getAttribute('position');
      let radius = 0;
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(transform.matrix);
        radius = Math.max(radius, Math.hypot(point.x, point.z));
      }
      expect(radius).toBeLessThanOrEqual(clearance! + 1e-5);
    }
  });

  it('builds closed, outward-wound faceted layers including undersides', () => {
    for (const kind of Object.keys(ROCK_VARIANTS) as RockKind[]) {
      for (let variant = 0; variant < ROCK_VARIANTS[kind]; variant++) {
        const geometry = rockGeometry(kind, variant), position = geometry.getAttribute('position');
        expect(geometry.getAttribute('color').count).toBe(position.count);
        // A mesh wound outward has a positive signed volume.
        let volume = 0, downward = 0;
        const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
        for (let i = 0; i < position.count; i += 3) {
          a.fromBufferAttribute(position, i); b.fromBufferAttribute(position, i + 1); c.fromBufferAttribute(position, i + 2);
          volume += a.dot(b.clone().cross(c)) / 6;
          if (b.clone().sub(a).cross(c.clone().sub(a)).normalize().y < -0.9) downward++;
        }
        expect(volume).toBeGreaterThan(0.2);
        // Every edge must belong to exactly two triangles: no layer is left open underneath, so nothing is see-through.
        const key = (i: number) => [position.getX(i), position.getY(i), position.getZ(i)].map(value => Math.round(value * 1e4)).join(',');
        const edges = new Map<string, number>();
        for (let i = 0; i < position.count; i += 3) for (let k = 0; k < 3; k++) {
          const from = key(i + k), to = key(i + (k + 1) % 3);
          if (from === to) continue;
          const edge = from < to ? `${from}|${to}` : `${to}|${from}`;
          edges.set(edge, (edges.get(edge) ?? 0) + 1);
        }
        expect([...edges.values()].filter(count => count !== 2).length, `${kind} ${variant}`).toBe(0);
        if (kind === 'stack' || kind === 'cliff' || kind === 'slab') expect(downward).toBeGreaterThan(3);
      }
    }
  });

  it('varies style between regions and leans pieces with the ground', () => {
    const styles = (t: { x: number; y: number }) => new Set(generateRocks(t, imagery, flat, () => false).filter(rock => rock.kind === 'stack').map(rock => rock.variant));
    const far = Array.from({ length: 6 }, (_, i) => styles({ x: tile.x + i * 9, y: tile.y + i * 7 }));
    expect(new Set(far.map(set => [...set].sort().join())).size).toBeGreaterThan(1);
    const slope = generateRocks(tile, imagery, (x, z) => 300 + x * 0.5 + z * 0.2, () => false);
    expect(slope.some(rock => Math.abs(rock.tiltZ) > 0.1)).toBe(true);
    expect(slope.every(rock => Number.isFinite(rock.tiltX) && Number.isFinite(rock.tiltZ))).toBe(true);
  });

  it('shares geology between terrain, rocks and trees', () => {
    expect(treeSuitability(0, 0, 1.2)).toBe(0);
    const open = Array.from({ length: 200 }, (_, i) => treeSuitability(i * 37, i * 53, 0));
    expect(Math.max(...open)).toBeGreaterThan(0.9);
    expect(Math.min(...open)).toBeLessThan(0.5);
    const palettes = Array.from({ length: 12 }, (_, i) => rockPalette(i * 700, i * 450, 0).light.getHex());
    expect(new Set(palettes).size).toBeGreaterThan(6);
    expect(rockiness(120, 80)).toBe(rockiness(120, 80));
  });

  it('keeps only simplified large formations at mid and far range and nothing beyond', () => {
    const rocks = generateRocks(tile, imagery, flat, () => false);
    const group = renderRocks(rocks, tile), origin = tileOrigin(tile);
    const lods = group.children as THREE.LOD[];
    expect(lods.length).toBeGreaterThan(0);
    expect(lods[0].levels).toHaveLength(4);
    const nearRock = lods[0].levels[0].object.children[0] as THREE.InstancedMesh;
    expect(nearRock.castShadow).toBe(true);
    expect((nearRock.material as THREE.Material).shadowSide).toBe(THREE.BackSide);
    const counts = (lod: THREE.LOD, level: number) => lod.levels[level].object.children.reduce((sum, mesh) => sum + (mesh as THREE.InstancedMesh).count, 0);
    const total = (level: number) => lods.reduce((sum, lod) => sum + counts(lod, level), 0);
    const large = rocks.filter(rock => rock.kind === 'stack' || rock.kind === 'cliff' || rock.kind === 'mass').length;
    expect(total(0)).toBe(rocks.length);
    expect(total(1)).toBe(large);
    expect(total(2)).toBe(large);
    expect(large).toBeLessThan(rocks.length);
    expect(total(3)).toBe(0);
    const triangles = (level: number) => lods.reduce((sum, lod) => sum + lod.levels[level].object.children.reduce((inner, mesh) => {
      const instanced = mesh as THREE.InstancedMesh;
      return inner + instanced.count * instanced.geometry.getAttribute('position').count / 3;
    }, 0), 0);
    expect(triangles(1)).toBeLessThan(triangles(0) * 0.5);
    expect(triangles(2)).toBeLessThan(triangles(1) * 0.6);
    for (const lod of lods) {
      expect(Math.abs(lod.position.x - origin.x)).toBeLessThan(500);
      const camera = new THREE.PerspectiveCamera();
      group.updateMatrixWorld(true);
      for (const [distance, expected] of [[10, 0], [300, 1], [800, 2], [1200, 3]] as const) {
        camera.position.set(lod.position.x, lod.position.y, lod.position.z + distance);
        camera.updateMatrixWorld(true);
        lod.update(camera);
        expect(lod.getCurrentLevel()).toBe(expected);
      }
    }
    group.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
  });
});
