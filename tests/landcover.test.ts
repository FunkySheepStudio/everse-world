import { describe, expect, it } from 'vitest';
import { tileOrigin, TILE_SIZE, toWorld, worldToTile } from '../src/geo';
import { LandcoverIndex, parseLandcover } from '../src/landcover';
import { parseNeighborhood } from '../src/world-generation';
import { generateTileVegetation } from '../src/vegetation-generation';

const a = { lat: 44.6190, lon: 4.3900 }, b = { lat: 44.6190, lon: 4.3910 };
const c = { lat: 44.6200, lon: 4.3910 }, d = { lat: 44.6200, lon: 4.3900 };
const e = { lat: 44.6193, lon: 4.3903 }, f = { lat: 44.6193, lon: 4.3907 };
const g = { lat: 44.6197, lon: 4.3907 }, h = { lat: 44.6197, lon: 4.3903 };
const bounds = { minX: -1000, minZ: -1000, maxX: 1000, maxZ: 1000 };

describe('mapped landcover', () => {
  it('uses multipolygon holes and gives specific cover precedence independently of input order', () => {
    const data = { elements: [
      { type: 'way', id: 1, tags: { landuse: 'forest' }, geometry: [a, b, c, d, a] },
      { type: 'relation', id: 2, tags: { type: 'multipolygon', natural: 'beach' }, members: [
        { type: 'way', ref: 3, role: 'outer', geometry: [a, b, c, d, a] },
        { type: 'way', ref: 4, role: 'inner', geometry: [e, f, g, h, e] }
      ] }
    ] };
    const cover = parseLandcover(data);
    const first = new LandcoverIndex(cover, bounds), second = new LandcoverIndex([...cover].reverse(), bounds);
    const beach = toWorld(44.6191, 4.3905), hole = toWorld(44.6195, 4.3905);
    expect(first.at(beach.x, beach.z)).toBe('sand');
    expect(second.at(beach.x, beach.z)).toBe('sand');
    expect(first.at(hole.x, hole.z)).toBe('forest');
    expect(first.blocksTrees(beach.x, beach.z, 1)).toBe(true);
    expect(first.blocksTrees(hole.x, hole.z, 1)).toBe(false);
    expect(first.at(999, 999)).toBeUndefined();
  });

  it('ignores open ways and unsupported categories, while reporting broken multipolygons', () => {
    expect(parseLandcover({ elements: [
      { type: 'way', id: 1, tags: { natural: 'beach' }, geometry: [a, b, c] },
      { type: 'way', id: 2, tags: { natural: 'water' }, geometry: [a, b, c, d, a] }
    ] })).toEqual([]);
    expect(() => parseLandcover({ elements: [
      { type: 'relation', id: 3, tags: { type: 'multipolygon', landuse: 'forest' }, members: [
        { type: 'way', ref: 4, role: 'outer', geometry: [a, b] }
      ] }
    ] })).toThrow('Incomplete multipolygon');
  });

  it('passes classified areas and mapped landmarks through neighborhood parsing', () => {
    const result = parseNeighborhood(JSON.stringify({ elements: [
      { type: 'way', id: 1, tags: { leisure: 'park' }, geometry: [a, b, c, d, a] },
      { type: 'node', id: 2, tags: { natural: 'tree', height: '12 m' }, ...a },
      { type: 'node', id: 3, tags: { tourism: 'viewpoint' }, ...b }
    ] }));
    expect(result.landcover?.[0].kind).toBe('grass');
    expect(result.landmarks?.map(point => point.kind)).toEqual(['tree', 'viewpoint']);
    expect(result.landmarks?.[0].height).toBe(12);
  });

  it('keeps procedural forest and rocks off mapped beaches while retaining an explicit tree', () => {
    const tile = worldToTile(0, 0), origin = tileOrigin(tile);
    const footprint = { outer: [
      { x: origin.x - 200, z: origin.z - 200 }, { x: origin.x + TILE_SIZE + 200, z: origin.z - 200 },
      { x: origin.x + TILE_SIZE + 200, z: origin.z + TILE_SIZE + 200 }, { x: origin.x - 200, z: origin.z + TILE_SIZE + 200 }
    ], holes: [] };
    const neighborhood = { buildings: [], lines: [], protectedLines: [],
      landcover: [{ id: 'way/1', kind: 'sand' as const, footprints: [footprint] }] };
    const tiles = Array.from({ length: 9 }, (_, i) => ({
      tile: { x: tile.x + i % 3 - 1, y: tile.y + Math.floor(i / 3) - 1 }, heights: new Float32Array(33 * 33).fill(20)
    }));
    const imagery = { width: 1, height: 1, pixels: new Uint8ClampedArray([80, 150, 70, 255]) };
    const input = { tile, center: tile, resolution: 32, imagery, neighborhood, tiles };
    const bare = generateTileVegetation(input);
    expect(bare.trees).toHaveLength(0);
    expect(bare.rocks).toHaveLength(0);
    const mapped = generateTileVegetation({ ...input, neighborhood: { ...neighborhood, landmarks: [
      { id: 8, kind: 'tree', x: origin.x + TILE_SIZE / 2, z: origin.z + TILE_SIZE / 2, height: 12 }
    ] } });
    expect(mapped.trees).toHaveLength(1);
    expect(mapped.trees[0].height).toBe(12);
  });
});
