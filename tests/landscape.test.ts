import { describe, expect, it } from 'vitest';
import { caveBounds, caveGround, generateLandscape, ProtectedLandscape, RELIEF_PROTECTION_REACH, shapeTerrain } from '../src/landscape';
import { parseLinearFeatures } from '../src/linear-features';
import { tileOrigin, TILE_SIZE, type Tile } from '../src/geo';
import { landforms } from '../src/geology';

const tile: Tile = { x: 33567, y: 23672 };
const heights = new Float32Array(33 * 33).fill(300);

describe('protected procedural landscape', () => {
  it('creates continuous regional mountain and canyon fields rather than tile-local noise', () => {
    let mountains = 0, canyons = 0;
    for (let z = -5000; z <= 5000; z += 100) for (let x = -5000; x <= 5000; x += 100) {
      const current = landforms(x, z), next = landforms(x + 1, z);
      if (current.mountain > 0.8) mountains++;
      if (current.canyon > 0.8) canyons++;
      expect(Math.abs(current.mountain - next.mountain)).toBeLessThan(0.03);
      expect(Math.abs(current.canyon - next.canyon)).toBeLessThan(0.04);
    }
    expect(mountains).toBeGreaterThan(100);
    expect(canyons).toBeGreaterThan(30);
  });

  it('adds relief while leaving protected building triangles unchanged', () => {
    const origin = tileOrigin(tile), step = TILE_SIZE / 32;
    const building = { id: 'way/1', height: 9, footprints: [{
      outer: [
        { x: origin.x + 14 * step, z: origin.z + 14 * step },
        { x: origin.x + 18 * step, z: origin.z + 14 * step },
        { x: origin.x + 18 * step, z: origin.z + 18 * step },
        { x: origin.x + 14 * step, z: origin.z + 18 * step }
      ], holes: []
    }] };
    const protectedArea = new ProtectedLandscape([building], []);
    const shaped = shapeTerrain(tile, 32, heights, protectedArea);
    expect(shaped).toEqual(shapeTerrain(tile, 32, heights, protectedArea));
    expect(shaped.some(height => height > 300.1)).toBe(true);
    for (let z = 13; z <= 19; z++) for (let x = 13; x <= 19; x++) expect(shaped[z * 33 + x]).toBe(300);
    expect(heights.every(height => height === 300)).toBe(true);
  });

  it('creates large hills and valleys continuously across neighboring tile borders', () => {
    const area = new ProtectedLandscape([], []);
    const tiles = [tile, { x: tile.x + 1, y: tile.y }, { x: tile.x, y: tile.y + 1 }];
    const shaped = tiles.map(current => shapeTerrain(current, 32, heights, area));
    const offsets = shaped.flatMap(values => Array.from(values, height => height - 300));
    expect(Math.max(...offsets) - Math.min(...offsets)).toBeGreaterThan(120);
    expect(Math.max(...offsets.map(Math.abs))).toBeGreaterThan(60);
    expect(Array.from({ length: 33 }, (_, i) => Math.abs(shaped[0][i * 33 + 32] - 300)).some(offset => offset > 20)).toBe(true);
    for (let i = 0; i <= 32; i++) {
      expect(shaped[0][i * 33 + 32]).toBeCloseTo(shaped[1][i * 33], 3);
      expect(shaped[0][32 * 33 + i]).toBeCloseTo(shaped[2][i], 3);
    }
  });

  it('combines broad level areas with steep cliff edges in open terrain', () => {
    const area = new ProtectedLandscape([], []), step = TILE_SIZE / 32;
    let flat = 0, steep = 0, total = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const shaped = shapeTerrain({ x: tile.x + dx, y: tile.y + dz }, 32, heights, area);
      expect(shaped.every(height => Math.abs(height - 300) <= 160)).toBe(true);
      for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) {
        const i = z * 33 + x;
        for (const neighbor of [i + 1, i + 33]) {
          const slope = Math.abs(shaped[i] - shaped[neighbor]) / step;
          if (slope < 0.08) flat++;
          if (slope > 1.2) steep++;
          total++;
        }
      }
    }
    expect(flat / total).toBeGreaterThan(0.24);
    expect(steep / total).toBeGreaterThan(0.14);
  });

  it('blends smoothly around protected features across tile borders', () => {
    const origin = tileOrigin(tile), step = TILE_SIZE / 32;
    const x = origin.x + TILE_SIZE, z = origin.z + 16 * step;
    const area = new ProtectedLandscape([], [{ kind: 'road', width: 4, points: [{ x: x - 60, z }, { x: x + 60, z }] }]);
    expect(area.clearance(x, z, 200)).toBe(0);
    expect(area.clearance(x, z + 42, 200)).toBeCloseTo(40 / Math.SQRT2);
    const left = shapeTerrain(tile, 32, heights, area);
    const right = shapeTerrain({ x: tile.x + 1, y: tile.y }, 32, heights, area);
    const unprotected = shapeTerrain(tile, 32, heights, new ProtectedLandscape([], []));
    for (let row = 0; row <= 32; row++) expect(left[row * 33 + 32]).toBeCloseTo(right[row * 33], 3);
    expect(left[16 * 33 + 32]).toBe(300);
    const near = 19 * 33 + 32, far = 32 * 33 + 32;
    expect(Math.abs(left[near] - 300)).toBeLessThan(Math.abs(unprotected[near] - 300));
    expect(left[far]).toBeCloseTo(unprotected[far], 3);
  });

  it('limits relief height to the space available around protected infrastructure', () => {
    const origin = tileOrigin(tile), step = TILE_SIZE / 32;
    const center = { x: origin.x + 16 * step, z: origin.z + 16 * step };
    const area = new ProtectedLandscape([], [{ kind: 'road', width: 4, points: [
      { x: center.x, z: origin.z }, { x: center.x, z: origin.z + TILE_SIZE }
    ] }]);
    const shaped = shapeTerrain(tile, 32, heights, area);
    for (let z = 0; z <= 32; z++) for (let x = 0; x <= 32; x++) {
      const distance = area.clearance(origin.x + x * step, origin.z + z * step, step * 1.01 + RELIEF_PROTECTION_REACH);
      const limit = Math.max(0, distance - step * 1.01) * 1.5;
      expect(Math.abs(shaped[z * 33 + x] - 300)).toBeLessThanOrEqual(limit + 0.001);
    }
    expect(shaped.some(height => Math.abs(height - 300) > 40)).toBe(true);
  });

  it('preserves terrain vertices around roads and waterways despite stronger relief', () => {
    const origin = tileOrigin(tile), step = TILE_SIZE / 32;
    const area = new ProtectedLandscape([], [
      { kind: 'road', width: 8, points: [{ x: origin.x + 5 * step, z: origin.z + 12 * step }, { x: origin.x + 27 * step, z: origin.z + 12 * step }] },
      { kind: 'water', width: 6, points: [{ x: origin.x + 20 * step, z: origin.z + 5 * step }, { x: origin.x + 20 * step, z: origin.z + 27 * step }] }
    ]);
    const shaped = shapeTerrain(tile, 32, heights, area);
    for (let x = 5; x <= 27; x++) for (let z = 11; z <= 13; z++) expect(shaped[z * 33 + x]).toBe(300);
    for (let z = 5; z <= 27; z++) for (let x = 19; x <= 21; x++) expect(shaped[z * 33 + x]).toBe(300);
    expect(shaped.some(height => Math.abs(height - 300) > 2)).toBe(true);
  });

  it('protects triangles beside diagonal roads without flattening their entire bounding box', () => {
    const origin = tileOrigin(tile), step = TILE_SIZE / 32;
    const a = { x: origin.x + 5 * step, z: origin.z + 5 * step };
    const b = { x: origin.x + 27 * step, z: origin.z + 27 * step };
    const area = new ProtectedLandscape([], [{ kind: 'road', width: 4, points: [a, b] }]);
    const shaped = shapeTerrain(tile, 32, heights, area);
    for (let z = 0; z <= 32; z++) for (let x = 0; x <= 32; x++) {
      const px = origin.x + x * step, pz = origin.z + z * step;
      const t = Math.max(0, Math.min(1, ((px - a.x) * (b.x - a.x) + (pz - a.z) * (b.z - a.z)) /
        ((b.x - a.x) ** 2 + (b.z - a.z) ** 2)));
      const distance = Math.hypot(px - a.x - t * (b.x - a.x), pz - a.z - t * (b.z - a.z));
      if (distance <= step * Math.SQRT2 * 1.01 + 2) expect(shaped[z * 33 + x]).toBe(300);
    }
    expect(area.intersects({ minX: origin.x + 6 * step, maxX: origin.x + 6 * step, minZ: origin.z + 25 * step, maxZ: origin.z + 25 * step })).toBe(true);
    expect(Math.abs(shaped[25 * 33 + 6] - 300)).toBeGreaterThan(20);
    const crossingCell = new ProtectedLandscape([], [{ kind: 'road', width: 1, points: [{ x: 144, z: 0 }, { x: 144, z: 40 }] }]);
    expect(crossingCell.clearance(120, 10, 20)).toBeCloseTo(23.5 / Math.SQRT2);
  });

  it('is deterministic and excludes buildings, roads, bridges and waterways', () => {
    const origin = tileOrigin(tile);
    const building = { id: 'way/1', height: 9, footprints: [{
      outer: [{ x: origin.x, z: origin.z }, { x: origin.x + 80, z: origin.z }, { x: origin.x + 80, z: origin.z + 80 }, { x: origin.x, z: origin.z + 80 }],
      holes: []
    }] };
    const roads = parseLinearFeatures({ elements: [{
      type: 'way', id: 1, tags: { highway: 'primary', bridge: 'yes', width: '12' },
      geometry: [{ lat: 44.6191, lon: 4.3900 }, { lat: 44.6191, lon: 4.3910 }]
    }] }, true);
    const area = new ProtectedLandscape([building], roads);
    const result = generateLandscape(tile, 32, heights, area);
    expect(result).toEqual(generateLandscape(tile, 32, heights, area));
    expect(result.cave).toBeDefined();
    expect(area.intersects(caveBounds(result.cave!, 8))).toBe(false);
    const blocked = new ProtectedLandscape([{ ...building, footprints: [{ outer: [
      { x: origin.x - 100, z: origin.z - 100 }, { x: origin.x + TILE_SIZE + 100, z: origin.z - 100 },
      { x: origin.x + TILE_SIZE + 100, z: origin.z + TILE_SIZE + 100 }, { x: origin.x - 100, z: origin.z + TILE_SIZE + 100 }
    ], holes: [] }] }], []);
    expect(generateLandscape(tile, 32, heights, blocked)).toEqual({ cave: undefined });
  });

  it('connects the entrance ramp to the underground floor', () => {
    const cave = generateLandscape(tile, 32, heights, new ProtectedLandscape([], [])).cave!;
    const middle = cave.x + cave.step / 2;
    expect(caveGround(cave, middle, cave.z)).toBeCloseTo(300);
    expect(caveGround(cave, middle, cave.z + cave.step)).toBeCloseTo(292);
    expect(caveGround(cave, middle, cave.z + 2 * cave.step)).toBeCloseTo(292);
  });
});
