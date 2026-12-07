import { activeZone } from './zones';

export const ZOOM = 16;
const EARTH_CIRCUMFERENCE = 40075016.68557849;
export const ORIGIN = { lat: activeZone.lat, lon: activeZone.lon };
export const TILE_SIZE = EARTH_CIRCUMFERENCE * Math.cos(ORIGIN.lat * Math.PI / 180) / 2 ** ZOOM;

export type Point = { x: number; z: number };
export type Tile = { x: number; y: number };

export function intersectTriangle(polygon: Point[], triangle: [Point, Point, Point]): Point[] {
  let result = polygon;
  for (let edge = 0; edge < 3 && result.length; edge++) {
    const a = triangle[edge], b = triangle[(edge + 1) % 3];
    const side = (p: Point) => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
    const clipped: Point[] = [];
    for (let i = 0; i < result.length; i++) {
      const start = result[i], end = result[(i + 1) % result.length];
      const from = side(start), to = side(end);
      if (from >= 0) clipped.push(start);
      if ((from < 0 && to > 0) || (from > 0 && to < 0)) {
        const t = from / (from - to);
        clipped.push({ x: start.x + (end.x - start.x) * t, z: start.z + (end.z - start.z) * t });
      }
    }
    result = clipped;
  }
  return result;
}

export type TerrainAlignment = { origin: Point; step: number; height: (x: number, z: number) => number };

// Grid edges and triangle diagonals are the only places where terrain slope changes.
export function terrainBreaks(a: Point, b: Point, grid: TerrainAlignment): number[] {
  const breaks = [0, 1];
  for (const [start, end, origin] of [
    [a.x, b.x, grid.origin.x], [a.z, b.z, grid.origin.z],
    [a.x + a.z, b.x + b.z, grid.origin.x + grid.origin.z]
  ]) {
    if (start === end) continue;
    const min = Math.min(start, end), max = Math.max(start, end);
    for (let n = Math.floor((min - origin) / grid.step) + 1; origin + n * grid.step < max; n++) {
      breaks.push((origin + n * grid.step - start) / (end - start));
    }
  }
  return breaks.sort((a, b) => a - b).filter((value, i, all) => i === 0 || value - all[i - 1] > 1e-8);
}

export function terrainProfile(a: Point, b: Point, grid: TerrainAlignment): number[] {
  const points: { t: number; height: number }[] = [];
  for (const t of terrainBreaks(a, b, grid)) {
    const height = grid.height(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
    if (!Number.isFinite(height)) throw new Error('Missing terrain elevation under building');
    points.push({ t, height });
    while (points.length >= 3) {
      const [first, middle, last] = points.slice(-3);
      const expected = first.height + (last.height - first.height) * (middle.t - first.t) / (last.t - first.t);
      if (Math.abs(middle.height - expected) > 1e-8) break;
      points.splice(points.length - 2, 1);
    }
  }
  return points.map(point => point.t);
}

export function geoToTile(lat: number, lon: number): { x: number; y: number } {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const radians = clamped * Math.PI / 180;
  const n = 2 ** ZOOM;
  return { x: (lon + 180) / 360 * n, y: (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * n };
}

export function tileToGeo(x: number, y: number): { lat: number; lon: number } {
  const n = 2 ** ZOOM;
  return { lon: x / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI };
}

const originTile = geoToTile(ORIGIN.lat, ORIGIN.lon);
export function toWorld(lat: number, lon: number): Point {
  const tile = geoToTile(lat, lon);
  return { x: (tile.x - originTile.x) * TILE_SIZE, z: (tile.y - originTile.y) * TILE_SIZE };
}
export function worldToTile(x: number, z: number): Tile {
  return { x: Math.floor(originTile.x + x / TILE_SIZE), y: Math.floor(originTile.y + z / TILE_SIZE) };
}
export function tileOrigin(tile: Tile): Point {
  return { x: (tile.x - originTile.x) * TILE_SIZE, z: (tile.y - originTile.y) * TILE_SIZE };
}
export function tileKey(tile: Tile): string { return `${tile.x},${tile.y}`; }
export function bounds(tile: Tile): [number, number, number, number] {
  const nw = tileToGeo(tile.x, tile.y);
  const se = tileToGeo(tile.x + 1, tile.y + 1);
  return [se.lat, nw.lon, nw.lat, se.lon];
}

export function hash(x: number, y: number, seed = 1937): number {
  let value = Math.imul(x ^ seed, 0x45d9f3b) ^ Math.imul(y, 0x119de1f3);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

export function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const u = smooth(x - ix), v = smooth(z - iz);
  const a = hash(ix, iz, seed), b = hash(ix + 1, iz, seed);
  const c = hash(ix, iz + 1, seed), d = hash(ix + 1, iz + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

export function insideRing(point: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j], b = polygon[i];
    if ((a.z > point.z) !== (b.z > point.z) &&
      point.x < (b.x - a.x) * (point.z - a.z) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

function nearRing(point: Point, polygon: Point[], radius: number): boolean {
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j], b = polygon[i];
    const dx = b.x - a.x, dz = b.z - a.z;
    const length = dx * dx + dz * dz;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / length));
    if (Math.hypot(point.x - a.x - t * dx, point.z - a.z - t * dz) < radius) return true;
  }
  return false;
}

export function collides(point: Point, polygon: Point[], radius: number, holes: Point[][] = []): boolean {
  if (nearRing(point, polygon, radius) || holes.some(hole => nearRing(point, hole, radius))) return true;
  return insideRing(point, polygon) && !holes.some(hole => insideRing(point, hole));
}
