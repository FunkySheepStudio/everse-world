import * as THREE from 'three';
import { hash, tileOrigin, TILE_SIZE, valueNoise, type Point, type Tile } from './geo';
import type { Bounds, LinearFeature } from './linear-features';
import type { Building } from './osm';
import { landforms, mesaness } from './geology';

export type Cave = { tile: Tile; column: number; row: number; x: number; z: number; step: number; northWest: number; northEast: number; floor: number };
type Obstacle = Bounds & { segment?: { a: Point; b: Point; halfWidth: number } };

function overlaps(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ;
}

export class ProtectedLandscape {
  private readonly obstacles: Obstacle[] = [];
  private readonly cells = new Map<string, Obstacle[]>();

  constructor(buildings: Building[], lines: LinearFeature[], bounds?: Bounds) {
    for (const building of buildings) for (const footprint of building.footprints) {
      const points = footprint.outer;
      this.obstacles.push({
        minX: Math.min(...points.map(p => p.x)), maxX: Math.max(...points.map(p => p.x)),
        minZ: Math.min(...points.map(p => p.z)), maxZ: Math.max(...points.map(p => p.z))
      });
    }
    for (const line of lines) for (let i = 1; i < line.points.length; i++) {
      const a = line.points[i - 1], b = line.points[i];
      const width = (line.widths ? Math.max(line.widths[i - 1], line.widths[i]) : line.width) / 2;
      this.obstacles.push({
        minX: Math.min(a.x, b.x) - width, maxX: Math.max(a.x, b.x) + width,
        minZ: Math.min(a.z, b.z) - width, maxZ: Math.max(a.z, b.z) + width,
        segment: { a, b, halfWidth: width }
      });
    }
    for (const original of this.obstacles) {
      if (bounds && !overlaps(original, bounds)) continue;
      const obstacle = bounds ? {
        ...original,
        minX: Math.max(original.minX, bounds.minX), maxX: Math.min(original.maxX, bounds.maxX),
        minZ: Math.max(original.minZ, bounds.minZ), maxZ: Math.min(original.maxZ, bounds.maxZ)
      } : original;
      for (let x = Math.floor(obstacle.minX / 128); x <= Math.floor(obstacle.maxX / 128); x++) {
        for (let z = Math.floor(obstacle.minZ / 128); z <= Math.floor(obstacle.maxZ / 128); z++) {
          const key = `${x},${z}`, cell = this.cells.get(key) ?? [];
          cell.push(obstacle);
          this.cells.set(key, cell);
        }
      }
    }
  }

  intersects(bounds: Bounds): boolean {
    for (let x = Math.floor(bounds.minX / 128); x <= Math.floor(bounds.maxX / 128); x++) {
      for (let z = Math.floor(bounds.minZ / 128); z <= Math.floor(bounds.maxZ / 128); z++) {
        if (this.cells.get(`${x},${z}`)?.some(obstacle => overlaps(obstacle, bounds))) return true;
      }
    }
    return false;
  }

  clearance(x: number, z: number, limit: number): number {
    let nearest = limit;
    const search = limit * Math.SQRT2;
    for (let cx = Math.floor((x - search) / 128); cx <= Math.floor((x + search) / 128); cx++) {
      for (let cz = Math.floor((z - search) / 128); cz <= Math.floor((z + search) / 128); cz++) {
        const cell = this.cells.get(`${cx},${cz}`);
        if (!cell) continue;
        for (const obstacle of cell) {
          if (obstacle.segment) {
            const { a, b, halfWidth } = obstacle.segment;
            const dx = b.x - a.x, dz = b.z - a.z, length = dx * dx + dz * dz;
            const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / length));
            // A terrain cell corner can be sqrt(2) grid steps from an intersecting road.
            const distance = Math.max(0, Math.hypot(x - a.x - t * dx, z - a.z - t * dz) - halfWidth) / Math.SQRT2;
            nearest = Math.min(nearest, distance);
          } else {
            const dx = Math.max(obstacle.minX - x, 0, x - obstacle.maxX);
            const dz = Math.max(obstacle.minZ - z, 0, z - obstacle.maxZ);
            nearest = Math.min(nearest, Math.max(dx, dz));
          }
          if (nearest === 0) return 0;
        }
      }
    }
    return nearest;
  }
}

const MAX_RELIEF = 160;
const MAX_RELIEF_SLOPE = 1.5;
export const RELIEF_PROTECTION_REACH = MAX_RELIEF / MAX_RELIEF_SLOPE;

export function shapeTerrain(tile: Tile, resolution: number, original: Float32Array, protectedArea: ProtectedLandscape): Float32Array {
  const result = original.slice(), origin = tileOrigin(tile), step = TILE_SIZE / resolution;
  const smooth = (value: number) => value * value * (3 - 2 * value);
  for (let row = 0; row <= resolution; row++) for (let column = 0; column <= resolution; column++) {
    const x = origin.x + column * step, z = origin.z + row * step;
    const broad = (2 * valueNoise(x / 480, z / 480, 2241) - 1) * 150;
    const ridge = 1 - Math.abs(2 * valueNoise(x / 230, z / 230, 2243) - 1);
    const detail = (2 * valueNoise(x / 90, z / 90, 2242) - 1);
    const raw = broad + ridge ** 2 * 130 + detail * 9;
    // Terrace height and riser sharpness vary by region: rolling hills in some places, sheer stratified mesas in others.
    const mesa = mesaness(x, z), stepHeight = 14 + valueNoise(x / 700, z / 700, 2261) * 18;
    const terrace = raw / stepHeight, base = Math.floor(terrace);
    const width = 1 - 0.9 * mesa;
    const riser = smooth(Math.max(0, Math.min(1, (terrace - base - 0.5) / width + 0.5)));
    const warpX = (valueNoise(x / 180, z / 180, 2244) - 0.5) * 90;
    const warpZ = (valueNoise(x / 180, z / 180, 2245) - 0.5) * 90;
    const rockRidge = 1 - Math.abs(2 * valueNoise((x + warpX) / 250, (z + warpZ) / 125, 2246) - 1);
    const plateau = smooth(Math.max(0, Math.min(1, (rockRidge - 0.60) / 0.18)));
    const fissure = smooth(Math.max(0, Math.min(1, (valueNoise(x / 55, z / 55, 2247) - 0.65) / 0.14)));
    const forms = landforms(x, z);
    const relief = Math.max(-MAX_RELIEF, Math.min(MAX_RELIEF,
      (base + riser) * stepHeight + detail * 3 + plateau * (1 - fissure) * 42 + forms.mountain * 65 - forms.canyon * 85));
    const safeRadius = step * 1.01;
    const limit = safeRadius + Math.abs(relief) / MAX_RELIEF_SLOPE;
    const nearby = Math.min(limit, safeRadius + 25);
    let distance = protectedArea.clearance(x, z, nearby);
    if (distance === nearby && limit > nearby) distance = protectedArea.clearance(x, z, limit);
    const maximum = Math.max(0, distance - safeRadius) * MAX_RELIEF_SLOPE;
    result[row * (resolution + 1) + column] += Math.max(-maximum, Math.min(maximum, relief));
  }
  return result;
}

export function generateLandscape(
  tile: Tile, resolution: number, heights: Float32Array, protectedArea: ProtectedLandscape
): { cave?: Cave } {
  const origin = tileOrigin(tile), step = TILE_SIZE / resolution;
  const at = (x: number, z: number) => heights[z * (resolution + 1) + x];
  let cave: Cave | undefined;
  for (let i = 0; i < 80 && !cave; i++) {
    const column = 2 + Math.floor(hash(tile.x * 91 + i, tile.y, 2101) * (resolution - 4));
    const row = 2 + Math.floor(hash(tile.y * 97 + i, tile.x, 2102) * (resolution - 6));
    const x = origin.x + column * step, z = origin.z + row * step;
    if (protectedArea.intersects({ minX: x - 8, maxX: x + step + 8, minZ: z - 8, maxZ: z + 3 * step + 8 })) continue;
    const area: number[] = [];
    for (let dz = 0; dz <= 3; dz++) for (let dx = 0; dx <= 1; dx++) area.push(at(column + dx, row + dz));
    if (!area.every(Number.isFinite)) throw new Error('Missing terrain elevation for cave');
    const low = Math.min(...area), high = Math.max(...area);
    if (high - low > 10) continue;
    cave = { tile, column, row, x, z, step, northWest: at(column, row), northEast: at(column + 1, row), floor: low - 8 };
  }
  return { cave };
}

export function caveBounds(cave: Cave, padding = 0): Bounds {
  return { minX: cave.x - padding, maxX: cave.x + cave.step + padding, minZ: cave.z - padding, maxZ: cave.z + 3 * cave.step + padding };
}

export function caveGround(cave: Cave, x: number, z: number): number {
  const u = Math.max(0, Math.min(1, (x - cave.x) / cave.step));
  const v = Math.max(0, Math.min(1, (z - cave.z) / cave.step));
  if (u + v <= 1) return cave.northWest + (cave.northEast - cave.northWest) * u + (cave.floor - cave.northWest) * v;
  return cave.floor + (cave.floor - cave.floor) * (1 - u) + (cave.northEast - cave.floor) * (1 - v);
}

export function createCaveGeometry(cave: Cave, surface: (x: number, z: number) => number): THREE.BufferGeometry {
  const x = cave.x, z = cave.z, s = cave.step, floor = cave.floor, ceiling = floor + 4.5;
  const positions: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => positions.push(...a, ...b, ...c, ...b, ...d, ...c);
  const y00 = cave.northWest, y10 = cave.northEast;
  const southWest = surface(x, z + s), southEast = surface(x + s, z + s);
  if (![y00, y10, southWest, southEast, floor].every(Number.isFinite)) throw new Error('Missing terrain elevation for cave geometry');
  quad([x, y00, z], [x + s, y10, z], [x, floor, z + s], [x + s, floor, z + s]);
  quad([x, y00, z], [x, floor, z + s], [x, y00, z], [x, southWest, z + s]);
  quad([x + s, y10, z], [x + s, floor, z + s], [x + s, y10, z], [x + s, southEast, z + s]);
  quad([x, ceiling, z + s], [x + s, ceiling, z + s], [x, southWest, z + s], [x + s, southEast, z + s]);
  quad([x, floor, z + s], [x + s, floor, z + s], [x, floor, z + 3 * s], [x + s, floor, z + 3 * s]);
  quad([x, ceiling, z + s], [x + s, ceiling, z + s], [x, ceiling, z + 3 * s], [x + s, ceiling, z + 3 * s]);
  quad([x, floor, z + s], [x, ceiling, z + s], [x, floor, z + 3 * s], [x, ceiling, z + 3 * s]);
  quad([x + s, floor, z + s], [x + s, ceiling, z + s], [x + s, floor, z + 3 * s], [x + s, ceiling, z + 3 * s]);
  quad([x, floor, z + 3 * s], [x + s, floor, z + 3 * s], [x, ceiling, z + 3 * s], [x + s, ceiling, z + 3 * s]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}
