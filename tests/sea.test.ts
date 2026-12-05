import { describe, expect, it } from 'vitest';
import { tileOrigin, TILE_SIZE, worldToTile } from '../src/geo';
import { carveSea, seaSurface, SEA_LEVEL } from '../src/sea';

const RESOLUTION = 8;
const tile = worldToTile(0, 0);
const origin = tileOrigin(tile);
const at = (heights: Float32Array, row: number, column: number) => heights[row * (RESOLUTION + 1) + column];

describe('sea', () => {
  // An eastward coastline keeps the land on its left, which is the north (smaller z).
  const coast = [[{ x: origin.x - 2000, z: origin.z + TILE_SIZE / 2 }, { x: origin.x + 2000, z: origin.z + TILE_SIZE / 2 }]];
  const flat = new Float32Array((RESOLUTION + 1) ** 2).fill(5);

  it('lowers the seaward side of a coastline and the quay beside it, and keeps distant land', () => {
    const heights = carveSea(flat, tile, RESOLUTION, coast);
    expect(at(heights, 0, 3)).toBe(5);
    expect(at(heights, 4, 3)).toBeCloseTo(1);
    expect(at(heights, 6, 3)).toBeLessThan(SEA_LEVEL - 0.3);
    expect(at(heights, 8, 3)).toBeLessThan(at(heights, 6, 3));
    expect(flat[0]).toBe(5);
  });

  it('treats flat zero elevation as open water when no coastline is nearby', () => {
    const heights = carveSea(new Float32Array((RESOLUTION + 1) ** 2), tile, RESOLUTION);
    expect(Math.max(...heights)).toBeLessThan(SEA_LEVEL);
    expect(Math.min(...carveSea(flat, tile, RESOLUTION))).toBe(5);
  });

  it('draws water only over cells with a corner below sea level', () => {
    expect(seaSurface(flat, tile, RESOLUTION)).toBeUndefined();
    const surface = seaSurface(carveSea(flat, tile, RESOLUTION, coast), tile, RESOLUTION)!;
    expect(surface.length / 18).toBeGreaterThan(0);
    expect(surface.length / 18).toBeLessThan(RESOLUTION * RESOLUTION);
    for (let i = 1; i < surface.length; i += 3) expect(surface[i]).toBe(SEA_LEVEL);
  });
});
