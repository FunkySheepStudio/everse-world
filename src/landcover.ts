import { collides, insideRing, type Point } from './geo';
import { parseBuildings, type Footprint } from './osm';

export type LandcoverKind = 'forest' | 'grass' | 'farmland' | 'sand' | 'rock';
export type Landcover = { id: string; kind: LandcoverKind; footprints: Footprint[] };
type Bounds = { minX: number; minZ: number; maxX: number; maxZ: number };

const priority: Record<LandcoverKind, number> = { forest: 1, farmland: 2, grass: 3, rock: 4, sand: 5 };

function kind(tags: Record<string, string>): LandcoverKind | undefined {
  if (tags.natural === 'beach' || tags.natural === 'sand') return 'sand';
  if (tags.natural === 'bare_rock' || tags.natural === 'scree' || tags.natural === 'shingle') return 'rock';
  if (tags.leisure === 'park' || tags.landuse === 'grass' || tags.landuse === 'meadow' || tags.natural === 'grassland') return 'grass';
  if (tags.landuse === 'farmland' || tags.landuse === 'orchard' || tags.landuse === 'vineyard') return 'farmland';
  if (tags.landuse === 'forest' || tags.natural === 'wood') return 'forest';
}

export function parseLandcover(data: unknown): Landcover[] {
  if (typeof data !== 'object' || data === null || !('elements' in data) || !Array.isArray(data.elements)) {
    throw new Error('Invalid Overpass response');
  }
  const grouped = new Map<LandcoverKind, unknown[]>();
  for (const element of data.elements) {
    if (typeof element !== 'object' || element === null || !element.tags) continue;
    const cover = kind(element.tags);
    if (!cover) continue;
    if (element.type === 'relation') {
      if (element.tags.type !== 'multipolygon') continue;
    } else if (element.type === 'way') {
      if (!Array.isArray(element.geometry) || element.geometry.length < 4) continue;
      const first = element.geometry[0], last = element.geometry[element.geometry.length - 1];
      if (first?.lat !== last?.lat || first?.lon !== last?.lon) continue;
    } else continue;
    const list = grouped.get(cover) ?? [];
    list.push(element);
    grouped.set(cover, list);
  }
  const result: Landcover[] = [];
  for (const [cover, elements] of grouped) {
    for (const area of parseBuildings({ elements })) result.push({ id: area.id, kind: cover, footprints: area.footprints });
  }
  return result;
}

export class LandcoverIndex {
  private readonly cells = new Map<string, { kind: LandcoverKind; footprint: Footprint; bounds: Bounds }[]>();

  constructor(areas: Landcover[], bounds: Bounds) {
    for (const area of areas) for (const footprint of area.footprints) {
      const xs = footprint.outer.map(point => point.x), zs = footprint.outer.map(point => point.z);
      const box = { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
      const minX = Math.max(box.minX, bounds.minX), maxX = Math.min(box.maxX, bounds.maxX);
      const minZ = Math.max(box.minZ, bounds.minZ), maxZ = Math.min(box.maxZ, bounds.maxZ);
      if (minX > maxX || minZ > maxZ) continue;
      const item = { kind: area.kind, footprint, bounds: box };
      for (let x = Math.floor(minX / 128); x <= Math.floor(maxX / 128); x++) {
        for (let z = Math.floor(minZ / 128); z <= Math.floor(maxZ / 128); z++) {
          const key = `${x},${z}`, cell = this.cells.get(key) ?? [];
          cell.push(item);
          this.cells.set(key, cell);
        }
      }
    }
  }

  at(x: number, z: number): LandcoverKind | undefined {
    const point: Point = { x, z };
    let result: LandcoverKind | undefined;
    for (const item of this.cells.get(`${Math.floor(x / 128)},${Math.floor(z / 128)}`) ?? []) {
      const { bounds, footprint } = item;
      if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) continue;
      if (insideRing(point, footprint.outer) && !footprint.holes.some(hole => insideRing(point, hole)) &&
          (!result || priority[item.kind] > priority[result])) result = item.kind;
    }
    return result;
  }

  blocksTrees(x: number, z: number, radius: number): boolean {
    return this.intersects(x, z, radius, false);
  }

  blocksRocks(x: number, z: number, radius: number): boolean {
    return this.intersects(x, z, radius, true);
  }

  private intersects(x: number, z: number, radius: number, allowRock: boolean): boolean {
    for (let cx = Math.floor((x - radius) / 128); cx <= Math.floor((x + radius) / 128); cx++) {
      for (let cz = Math.floor((z - radius) / 128); cz <= Math.floor((z + radius) / 128); cz++) {
        for (const item of this.cells.get(`${cx},${cz}`) ?? []) {
          if (item.kind === 'forest' || allowRock && item.kind === 'rock') continue;
          if (collides({ x, z }, item.footprint.outer, radius, item.footprint.holes)) return true;
        }
      }
    }
    return false;
  }
}
