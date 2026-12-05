import { tileOrigin, TILE_SIZE, type Point, type Tile } from './geo';
import { activeZone } from './zones';

export const SEA_LEVEL = 0;
// Deepest water a player can wade into.
export const WADING_DEPTH = 0.3;
const MAX_DEPTH = 8;
const DEPTH_SLOPE = 0.06;
const QUAY_HEIGHT = 1;
const QUAY_SLOPE = 0.15;
const SHORE = 40;
// Elevation data is flat at zero over open water, so far from any coastline that is what marks the sea.
const OPEN_WATER = 0.05;
const REACH = 600;

type Segment = { ax: number; az: number; bx: number; bz: number };

export const underwater = (height: number): boolean => activeZone.maritime && height < SEA_LEVEL + WADING_DEPTH;

function nearbySegments(coastlines: Point[][], minX: number, minZ: number, maxX: number, maxZ: number): Segment[] {
  const segments: Segment[] = [];
  for (const line of coastlines) for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1];
    if (Math.max(a.x, b.x) < minX || Math.min(a.x, b.x) > maxX || Math.max(a.z, b.z) < minZ || Math.min(a.z, b.z) > maxZ) continue;
    segments.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z });
  }
  return segments;
}

// OSM coastlines keep land on their left and the sea on their right. Coordinates here are x east and z south, so the
// land side of a segment is the one where the expression below is positive.
function coastSide(segments: Segment[], x: number, z: number): { distance: number; sea: boolean } | undefined {
  let best = Infinity, sea = false;
  for (const { ax, az, bx, bz } of segments) {
    const dx = bx - ax, dz = bz - az, length = dx * dx + dz * dz;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length));
    const distance = Math.hypot(x - ax - t * dx, z - az - t * dz);
    if (distance >= best) continue;
    best = distance;
    sea = dz * (x - ax) - dx * (z - az) < 0;
  }
  return Number.isFinite(best) ? { distance: best, sea } : undefined;
}

// Lowers the sea floor below the water surface and brings the land next to a coastline down to a quay height, so the
// shoreline follows the mapped coast rather than the coarse elevation data. Returns a modified copy.
export function carveSea(heights: Float32Array, tile: Tile, resolution: number, coastlines: Point[][] = []): Float32Array {
  const result = heights.slice(), origin = tileOrigin(tile), step = TILE_SIZE / resolution;
  const segments = nearbySegments(coastlines, origin.x - REACH, origin.z - REACH, origin.x + TILE_SIZE + REACH, origin.z + TILE_SIZE + REACH);
  for (let row = 0; row <= resolution; row++) for (let column = 0; column <= resolution; column++) {
    const index = row * (resolution + 1) + column, raw = heights[index];
    const coast = coastSide(segments, origin.x + column * step, origin.z + row * step);
    if (!coast) {
      if (raw <= OPEN_WATER) result[index] = Math.min(raw, SEA_LEVEL - MAX_DEPTH);
    } else if (coast.sea) {
      result[index] = Math.min(raw, SEA_LEVEL - Math.min(MAX_DEPTH, WADING_DEPTH + coast.distance * DEPTH_SLOPE));
    } else if (coast.distance < SHORE) {
      result[index] = Math.min(raw, SEA_LEVEL + QUAY_HEIGHT + coast.distance * QUAY_SLOPE);
    }
  }
  return result;
}

// Triangles of the water surface over every terrain cell that has a corner below sea level.
export function seaSurface(heights: Float32Array, tile: Tile, resolution: number): Float32Array | undefined {
  const origin = tileOrigin(tile), step = TILE_SIZE / resolution, positions: number[] = [];
  for (let row = 0; row < resolution; row++) for (let column = 0; column < resolution; column++) {
    const a = row * (resolution + 1) + column;
    if (Math.min(heights[a], heights[a + 1], heights[a + resolution + 1], heights[a + resolution + 2]) >= SEA_LEVEL - 0.01) continue;
    const x0 = origin.x + column * step, z0 = origin.z + row * step, x1 = x0 + step, z1 = z0 + step;
    positions.push(x0, SEA_LEVEL, z0, x0, SEA_LEVEL, z1, x1, SEA_LEVEL, z0, x1, SEA_LEVEL, z0, x0, SEA_LEVEL, z1, x1, SEA_LEVEL, z1);
  }
  return positions.length ? new Float32Array(positions) : undefined;
}
