import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { tileOrigin, TILE_SIZE } from '../src/geo';
import { MirrorWorld, type MirrorBuilding } from '../src/mirror-world';

function building(id: string, x: number, z = 0, base = 100): MirrorBuilding {
  return { id, base, footprint: { outer: [
    { x: x - 4, z: z - 4 }, { x: x + 4, z: z - 4 },
    { x: x + 4, z: z + 4 }, { x: x - 4, z: z + 4 }
  ], holes: [] } };
}

describe('mirror world', () => {
  it('creates tall inverted shells from footprints without intermediate floors', () => {
    const mirror = new MirrorWorld(new THREE.Scene());
    mirror.setMappedBuildings([building('a', 0)]);
    const mesh = mirror.group.getObjectByName('mirror-towers') as THREE.Mesh;
    expect(mesh).toBeDefined();
    const position = mesh.geometry.getAttribute('position');
    const heights = new Set(Array.from({ length: position.count }, (_, i) => position.getY(i)));
    expect(heights.size).toBe(2);
    const [bottom, top] = [...heights].sort((a, b) => a - b);
    expect(top).toBe(620);
    expect(top - bottom).toBeGreaterThanOrEqual(180);
    expect(top - bottom).toBeLessThanOrEqual(280);
    mesh.geometry.computeBoundingBox();
    expect(mesh.geometry.boundingBox!.min.x).toBe(-4);
    expect(mesh.geometry.boundingBox!.max.x).toBe(4);
    expect(mirror.group.getObjectByName('mirror-tower-lights')).toBeDefined();
    expect(mirror.group.getObjectByName('mirror-bridges')).toBeUndefined();
  });

  it('connects neighboring towers at three heights, even across a tile boundary', () => {
    const mirror = new MirrorWorld(new THREE.Scene());
    const boundary = tileOrigin({ x: 33567, y: 23672 }).x + TILE_SIZE;
    const left = building('left', boundary - 20), right = building('right', boundary + 20);
    mirror.setMappedBuildings([left, right]);
    const mesh = mirror.group.getObjectByName('mirror-bridges') as THREE.Mesh;
    const position = mesh.geometry.getAttribute('position');
    expect(position.count).toBe(3 * 36);
    const centers: number[] = [];
    for (let i = 0; i < position.count; i += 36) {
      const vertices = Array.from({ length: 36 }, (_, j) => position.getY(i + j));
      centers.push((Math.min(...vertices) + Math.max(...vertices)) / 2);
      const xs = Array.from({ length: 36 }, (_, j) => position.getX(i + j));
      expect(Math.min(...xs)).toBeCloseTo(boundary - 16, 2);
      expect(Math.max(...xs)).toBeCloseTo(boundary + 16, 2);
    }
    expect(new Set(centers).size).toBe(3);
    const lights = mirror.group.getObjectByName('mirror-bridge-lights') as THREE.Mesh;
    expect(lights.geometry.getAttribute('position').count).toBe(6 * 36);
    const prior = Array.from(position.array);
    mirror.setMappedBuildings([right, left]);
    const reordered = mirror.group.getObjectByName('mirror-bridges') as THREE.Mesh;
    expect(Array.from(reordered.geometry.getAttribute('position').array)).toEqual(prior);
    mirror.setMappedBuildings([right]);
    expect(mirror.group.getObjectByName('mirror-bridges')).toBeUndefined();
  });

  it('varies bridge widths and neon colours consistently across rebuilds', () => {
    const mirror = new MirrorWorld(new THREE.Scene());
    const a = building('a', 0), b = building('b', 40);
    mirror.setMappedBuildings([a, b]);
    const deck = mirror.group.getObjectByName('mirror-bridges') as THREE.Mesh;
    const lights = mirror.group.getObjectByName('mirror-bridge-lights') as THREE.Mesh;
    const positions = deck.geometry.getAttribute('position');
    const lightPositions = lights.geometry.getAttribute('position'), colors = lights.geometry.getAttribute('color');
    expect((lights.material as THREE.MeshBasicMaterial).vertexColors).toBe(true);
    const widths: number[] = [], shades: string[] = [], railLengths: number[] = [], railWidths: number[] = [];
    for (let level = 0; level < 3; level++) {
      const z = Array.from({ length: 36 }, (_, i) => positions.getZ(level * 36 + i));
      const y = Array.from({ length: 36 }, (_, i) => positions.getY(level * 36 + i));
      widths.push(Math.max(...z) - Math.min(...z));
      const color = (index: number) => [colors.getX(index), colors.getY(index), colors.getZ(index)];
      const first = level * 72, second = first + 36;
      shades.push(color(first).join(','));
      expect(color(second)).toEqual(color(first));
      for (const index of [first, second]) {
        const railY = Array.from({ length: 36 }, (_, i) => lightPositions.getY(index + i));
        const railZ = Array.from({ length: 36 }, (_, i) => lightPositions.getZ(index + i));
        const railX = Array.from({ length: 36 }, (_, i) => lightPositions.getX(index + i));
        expect(Math.min(...railY)).toBeGreaterThan(Math.max(...y));
        expect(Math.min(...railZ)).toBeGreaterThanOrEqual(Math.min(...z));
        expect(Math.max(...railZ)).toBeLessThanOrEqual(Math.max(...z));
        expect(Math.min(...railX)).toBeGreaterThan(4);
        expect(Math.max(...railX)).toBeLessThan(36);
        railLengths.push(Math.max(...railX) - Math.min(...railX));
        railWidths.push(Math.max(...railZ) - Math.min(...railZ));
      }
    }
    expect(new Set(widths.map(width => width.toFixed(2))).size).toBe(3);
    expect(new Set(shades).size).toBe(3);
    expect(new Set(railLengths.map(length => length.toFixed(2))).size).toBeGreaterThan(1);
    expect(new Set(railWidths.map(width => width.toFixed(2))).size).toBeGreaterThan(1);
    const originalDeck = Array.from(positions.array), originalColors = Array.from(colors.array);
    const originalLights = Array.from(lightPositions.array);
    mirror.setMappedBuildings([building('distant', 500), b, a]);
    const rebuilt = mirror.group.getObjectByName('mirror-bridges') as THREE.Mesh;
    const rebuiltLights = mirror.group.getObjectByName('mirror-bridge-lights') as THREE.Mesh;
    expect(Array.from(rebuilt.geometry.getAttribute('position').array)).toEqual(originalDeck);
    expect(Array.from(rebuiltLights.geometry.getAttribute('color').array)).toEqual(originalColors);
    expect(Array.from(rebuiltLights.geometry.getAttribute('position').array)).toEqual(originalLights);
  });

  it('varies tower light lengths, widths and colours within the shell, reproducibly', () => {
    const mirror = new MirrorWorld(new THREE.Scene()), a = building('a', 0), b = building('b', 40);
    mirror.setMappedBuildings([a, b]);
    const lights = mirror.group.getObjectByName('mirror-tower-lights') as THREE.Mesh;
    const positions = lights.geometry.getAttribute('position'), colors = lights.geometry.getAttribute('color');
    expect((lights.material as THREE.MeshBasicMaterial).vertexColors).toBe(true);
    const heights: number[] = [], widths: number[] = [], shades: string[] = [];
    for (let index = 0; index < positions.count; index += 36) {
      const xs = Array.from({ length: 36 }, (_, i) => positions.getX(index + i));
      const ys = Array.from({ length: 36 }, (_, i) => positions.getY(index + i));
      heights.push(Math.max(...ys) - Math.min(...ys));
      widths.push(Math.max(...xs) - Math.min(...xs));
      shades.push([colors.getX(index), colors.getY(index), colors.getZ(index)].join(','));
      expect(Math.min(...ys)).toBeGreaterThan(340);
      expect(Math.max(...ys)).toBeLessThan(620);
    }
    expect(new Set(heights.map(height => height.toFixed(2))).size).toBeGreaterThan(1);
    expect(new Set(widths.map(width => width.toFixed(2))).size).toBeGreaterThan(1);
    expect(new Set(shades).size).toBeGreaterThan(1);
    const originalPositions = Array.from(positions.array), originalColors = Array.from(colors.array);
    mirror.setMappedBuildings([b, a]);
    const rebuilt = mirror.group.getObjectByName('mirror-tower-lights') as THREE.Mesh;
    expect(Array.from(rebuilt.geometry.getAttribute('position').array)).toEqual(originalPositions);
    expect(Array.from(rebuilt.geometry.getAttribute('color').array)).toEqual(originalColors);
  });

  it('keeps bridge styles stable when a different endpoint selects the connection', () => {
    const mirror = new MirrorWorld(new THREE.Scene()), a = building('a', 0), b = building('b', 100);
    const pair = () => {
      const decks = (mirror.group.getObjectByName('mirror-bridges') as THREE.Mesh).geometry.getAttribute('position');
      const lights = (mirror.group.getObjectByName('mirror-bridge-lights') as THREE.Mesh).geometry;
      const result: number[][] = [];
      for (let i = 0; i < decks.count; i += 36) {
        const xs = Array.from({ length: 36 }, (_, j) => decks.getX(i + j));
        if (Math.abs(Math.min(...xs) - 4) > 0.01 || Math.abs(Math.max(...xs) - 96) > 0.01) continue;
        const level = i / 36, lightStart = level * 72 * 3;
        result.push([
          ...Array.from(decks.array.slice(i * 3, (i + 36) * 3)),
          ...Array.from(lights.getAttribute('position').array.slice(lightStart, lightStart + 72 * 3)),
          ...Array.from(lights.getAttribute('color').array.slice(lightStart, lightStart + 72 * 3))
        ]);
      }
      return result;
    };
    mirror.setMappedBuildings([a, b]);
    const original = pair();
    expect(original).toHaveLength(3);
    mirror.setMappedBuildings([a, b, building('c', -15), building('d', -30), building('e', -45)]);
    expect(pair()).toEqual(original);
  });

  it('avoids bridges between distant or vertically disjoint towers and disposes replaced geometry', () => {
    const mirror = new MirrorWorld(new THREE.Scene());
    mirror.setMappedBuildings([building('a', 0), building('far', 300), building('high', 40, 0, 1000)]);
    expect(mirror.group.getObjectByName('mirror-bridges')).toBeUndefined();
    const old = mirror.group.getObjectByName('mirror-towers') as THREE.Mesh;
    const geometryDispose = vi.spyOn(old.geometry, 'dispose');
    const materialDispose = vi.spyOn(old.material as THREE.Material, 'dispose');
    mirror.setMappedBuildings([]);
    expect(mirror.group.getObjectByName('mirror-towers')).toBeUndefined();
    expect(geometryDispose).toHaveBeenCalledOnce();
    expect(materialDispose).not.toHaveBeenCalled();
    materialDispose.mockRestore();
  });

  it('creates each connection once at shared heights on uneven terrain', () => {
    const mirror = new MirrorWorld(new THREE.Scene());
    mirror.setMappedBuildings([building('a', 0), building('b', 50, 0, 130), building('c', 100)]);
    const bridges = mirror.group.getObjectByName('mirror-bridges') as THREE.Mesh;
    const positions = bridges.geometry.getAttribute('position');
    expect(positions.count).toBe(3 * 3 * 36);
    for (let i = 0; i < positions.count; i += 36) {
      const ys = Array.from({ length: 36 }, (_, j) => positions.getY(i + j));
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.8);
      expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(1.4);
      expect(Math.min(...ys)).toBeGreaterThan(350);
      expect(Math.max(...ys)).toBeLessThan(620);
    }
  });

  it('rebuilds only when player foundations change', () => {
    const mirror = new MirrorWorld(new THREE.Scene());
    const player = building('player:a', 0);
    mirror.setPlayerBuildings([player]);
    const first = mirror.group.getObjectByName('mirror-towers');
    mirror.setPlayerBuildings([{ ...player }]);
    expect(mirror.group.getObjectByName('mirror-towers')).toBe(first);
    mirror.setPlayerBuildings([]);
    expect(mirror.group.getObjectByName('mirror-towers')).toBeUndefined();
  });
});
