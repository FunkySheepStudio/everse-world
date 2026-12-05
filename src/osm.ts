import { collides, insideRing, toWorld, type Point } from './geo';
import type { Bounds } from './linear-features';

type Coord = { lat: number; lon: number };
type Member = { type: string; ref: number; role: string; geometry?: Coord[] };
type Element = { type: string; id: number; tags?: Record<string, string>; geometry?: Coord[]; members?: Member[] };
export type Footprint = { outer: Point[]; holes: Point[][] };
export type BuildingAppearance = { wallColor?: string; roofColor?: string; roofShape?: 'flat' | 'gable' | 'pyramid' };
export type Building = { id: string; footprints: Footprint[]; height: number; appearance?: BuildingAppearance };

export class BuildingIndex {
  private readonly cells = new Map<string, Footprint[]>();
  private readonly extents = new Map<Footprint, Bounds>();

  constructor(buildings: Building[], bounds: Bounds) {
    for (const building of buildings) for (const footprint of building.footprints) {
      const points = footprint.outer;
      const minX = Math.max(bounds.minX, Math.min(...points.map(point => point.x)));
      const maxX = Math.min(bounds.maxX, Math.max(...points.map(point => point.x)));
      const minZ = Math.max(bounds.minZ, Math.min(...points.map(point => point.z)));
      const maxZ = Math.min(bounds.maxZ, Math.max(...points.map(point => point.z)));
      if (minX > maxX || minZ > maxZ) continue;
      this.extents.set(footprint, { minX, maxX, minZ, maxZ });
      for (let x = Math.floor(minX / 128); x <= Math.floor(maxX / 128); x++) {
        for (let z = Math.floor(minZ / 128); z <= Math.floor(maxZ / 128); z++) {
          const key = `${x},${z}`, cell = this.cells.get(key) ?? [];
          cell.push(footprint);
          this.cells.set(key, cell);
        }
      }
    }
  }

  // Bounding boxes of the footprints overlapping the given area (clipped to the indexed area).
  within(area: Bounds): Bounds[] {
    const found = new Set<Footprint>();
    for (let x = Math.floor(area.minX / 128); x <= Math.floor(area.maxX / 128); x++) {
      for (let z = Math.floor(area.minZ / 128); z <= Math.floor(area.maxZ / 128); z++) {
        for (const footprint of this.cells.get(`${x},${z}`) ?? []) {
          const box = this.extents.get(footprint)!;
          if (box.minX <= area.maxX && box.maxX >= area.minX && box.minZ <= area.maxZ && box.maxZ >= area.minZ) found.add(footprint);
        }
      }
    }
    return [...found].map(footprint => this.extents.get(footprint)!);
  }

  collides(point: Point, radius: number): boolean {
    for (let x = Math.floor((point.x - radius) / 128); x <= Math.floor((point.x + radius) / 128); x++) {
      for (let z = Math.floor((point.z - radius) / 128); z <= Math.floor((point.z + radius) / 128); z++) {
        if (this.cells.get(`${x},${z}`)?.some(footprint => collides(point, footprint.outer, radius, footprint.holes))) return true;
      }
    }
    return false;
  }
}

function equal(a: Coord, b: Coord): boolean { return a.lat === b.lat && a.lon === b.lon; }
function validGeometry(value: unknown): value is Coord[] {
  return Array.isArray(value) && value.length >= 2 && value.every(p =>
    typeof p === 'object' && p !== null && Number.isFinite(p.lat) && Number.isFinite(p.lon));
}

function rings(parts: Coord[][]): Point[][] {
  const remaining = parts.map(part => [...part]);
  const result: Point[][] = [];
  while (remaining.length) {
    const ring = remaining.pop()!;
    while (!equal(ring[0], ring[ring.length - 1])) {
      const end = ring[ring.length - 1];
      const index = remaining.findIndex(part => equal(part[0], end) || equal(part[part.length - 1], end));
      if (index < 0) throw new Error('Incomplete multipolygon ring in OSM data');
      const part = remaining.splice(index, 1)[0];
      if (!equal(part[0], end)) part.reverse();
      ring.push(...part.slice(1));
    }
    if (ring.length < 4) throw new Error('Invalid multipolygon ring in OSM data');
    result.push(ring.slice(0, -1).map(p => toWorld(p.lat, p.lon)));
  }
  return result;
}

function height(tags: Record<string, string> | undefined): number {
  const explicit = Number.parseFloat(tags?.height ?? '');
  const levels = Number.parseFloat(tags?.['building:levels'] ?? '');
  return Number.isFinite(explicit) && explicit > 0 ? Math.min(explicit, 150)
    : Number.isFinite(levels) && levels > 0 ? Math.min(levels * 3, 150) : 9;
}

function appearance(tags: Record<string, string> | undefined): BuildingAppearance | undefined {
  const color = (value: string | undefined) => value && /^#[\da-f]{6}$/i.test(value.trim()) ? value.trim() : undefined;
  const materials: Record<string, string> = { brick: '#a65c4a', stone: '#b2a693', wood: '#8b694d', concrete: '#aaa9a1' };
  const wallColor = color(tags?.['building:colour']) ?? materials[tags?.['building:material'] ?? ''];
  const roofColor = color(tags?.['roof:colour']);
  const shape = tags?.['roof:shape'];
  const roofShape = shape === 'flat' ? 'flat' : shape === 'gabled' ? 'gable' : shape === 'pyramidal' ? 'pyramid' : undefined;
  return wallColor || roofColor || roofShape ? { wallColor, roofColor, roofShape } : undefined;
}

function area(points: Point[]): number {
  return Math.abs(points.reduce((sum, p, i) => {
    const next = points[(i + 1) % points.length];
    return sum + p.x * next.z - next.x * p.z;
  }, 0)) / 2;
}

export function parseBuildings(data: unknown): Building[] {
  if (typeof data !== 'object' || data === null || !('elements' in data) || !Array.isArray(data.elements)) {
    throw new Error('Invalid Overpass response');
  }
  if ('remark' in data && typeof data.remark === 'string') throw new Error(`Overpass: ${data.remark}`);
  const elements = data.elements as Element[];
  const result: Building[] = [];
  const memberIds = new Set<number>();
  const seen = new Set<string>();
  for (const element of elements) {
    if (element.type !== 'relation') continue;
    if (!Number.isSafeInteger(element.id) || !Array.isArray(element.members)) throw new Error('Invalid building relation');
    const id = `relation/${element.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const outer: Coord[][] = [], inner: Coord[][] = [];
    for (const member of element.members) {
      if (member.role !== '' && member.role !== 'outer' && member.role !== 'inner') continue;
      if (member.type !== 'way' || !Number.isSafeInteger(member.ref) || !validGeometry(member.geometry)) {
        throw new Error(`Incomplete building relation ${element.id}`);
      }
      memberIds.add(member.ref);
      (member.role === 'inner' ? inner : outer).push(member.geometry);
    }
    if (!outer.length) throw new Error(`Building relation ${element.id} has no outer ring`);
    const footprints = rings(outer).map(ring => ({ outer: ring, holes: [] as Point[][] }));
    for (const hole of rings(inner)) {
      const containers = footprints.filter(footprint => insideRing(hole[0], footprint.outer)).sort((a, b) => area(a.outer) - area(b.outer));
      if (!containers.length) throw new Error(`Unassigned courtyard in building relation ${element.id}`);
      containers[0].holes.push(hole);
    }
    const style = appearance(element.tags);
    result.push({ id, footprints, height: height(element.tags), ...(style ? { appearance: style } : {}) });
  }
  for (const element of elements) {
    if (element.type !== 'way' || memberIds.has(element.id)) continue;
    if (!Number.isSafeInteger(element.id) || !validGeometry(element.geometry)) throw new Error('Incomplete building way in OSM data');
    const id = `way/${element.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!equal(element.geometry[0], element.geometry[element.geometry.length - 1])) {
      throw new Error(`Unclosed building way ${element.id}`);
    }
    const footprints = rings([element.geometry]).map(outer => ({ outer, holes: [] }));
    const style = appearance(element.tags);
    result.push({ id, footprints, height: height(element.tags), ...(style ? { appearance: style } : {}) });
  }
  return result;
}
