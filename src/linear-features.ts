import * as THREE from 'three';
import { intersectTriangle, toWorld, type Point } from './geo';
import { naturalizeWaterway } from './rivers';
import { cleanWays, nodeKey, sharedVertices, type RawWay } from './junctions';

export type LinearKind = 'road' | 'path' | 'water';
export type LinearFeature = { kind: LinearKind; width: number; points: Point[]; widths?: number[] };
type Segment = {
  a: Point; b: Point; width: number; kind: LinearKind; offset: number; way: number;
  // Depth rank of the way's surface (see geometries): higher draws over lower.
  rank: number;
  // Whether this segment end overlays another way meeting it there (never true where bounds cut it). Only the way on
  // top needs its edges and markings faded out: the way underneath is simply covered.
  startJunction: boolean; endJunction: boolean;
};

const band = (width: number) => width < 6 ? 2 : width < 10 ? 1 : 0;
// Depth ranks, from bottom to top: water banks 1, water surfaces 3-11 (wide rivers under narrow streams, so a tributary
// opens into its river), road verges 16, paths 17, road surfaces 18-29 (wide roads under narrow ones, so side streets
// open into avenues). `way % 3` is a fixed tie-break between equal ways.
const surfaceRank = (kind: LinearKind, width: number, way: number) =>
  kind === 'water' ? 3 + band(width) * 3 + way % 3 : kind === 'path' ? 17 : 18 + band(width) * 3 + way % 3;
const casingRank = (kind: LinearKind) => kind === 'water' ? 1 : 16;
export type Bounds = { minX: number; minZ: number; maxX: number; maxZ: number };
export type TerrainGrid = {
  origin: Point;
  step: number;
  columns: number;
  rows: number;
  heights: (column: number, row: number) => [number, number, number, number];
};

const highwayWidths: Record<string, number> = {
  motorway: 12, trunk: 10, primary: 8, secondary: 7, tertiary: 6,
  unclassified: 5, residential: 5, living_street: 4, service: 3,
  pedestrian: 4, track: 3, path: 1.5, footway: 1.5, cycleway: 2, bridleway: 2, steps: 1.5
};
const waterWidths: Record<string, number> = { river: 12, canal: 8, stream: 3, drain: 2, ditch: 1.5 };
const paths = new Set(['track', 'path', 'footway', 'cycleway', 'bridleway', 'steps']);

export function parseLinearFeatures(data: unknown, includeStructures = false): LinearFeature[] {
  if (typeof data !== 'object' || data === null || !('elements' in data) || !Array.isArray(data.elements)) {
    throw new Error('Invalid Overpass response');
  }
  if ('remark' in data && typeof data.remark === 'string') throw new Error(`Overpass: ${data.remark}`);
  const raw: RawWay[] = [];
  const seen = new Set<number>();
  for (const element of data.elements) {
    if (typeof element !== 'object' || element === null || element.type !== 'way') continue;
    const tags = element.tags as Record<string, string> | undefined;
    if (!tags) continue;
    const waterWidth = Object.prototype.hasOwnProperty.call(waterWidths, tags.waterway) ? waterWidths[tags.waterway] : undefined;
    const highwayWidth = Object.prototype.hasOwnProperty.call(highwayWidths, tags.highway) ? highwayWidths[tags.highway] : undefined;
    const defaultWidth = waterWidth ?? highwayWidth ?? (includeStructures && (tags.highway || tags.waterway) ? 40 : undefined);
    if (defaultWidth === undefined) continue;
    // Mapped sidewalks and crossings run alongside or across the road they belong to: drawn as separate strips they only
    // add overlapping slivers, and the road already stands for them.
    if (!includeStructures && (tags.footway === 'sidewalk' || tags.footway === 'crossing')) continue;
    if (!includeStructures && ((tags.bridge && tags.bridge !== 'no') || (tags.tunnel && tags.tunnel !== 'no') ||
      tags.covered === 'yes' || tags.area === 'yes' || Number(tags.layer) < 0)) continue;
    if (!Number.isSafeInteger(element.id) || !Array.isArray(element.geometry) || element.geometry.length < 2 ||
      !element.geometry.every((p: unknown) => typeof p === 'object' && p !== null &&
        'lat' in p && 'lon' in p && Number.isFinite(p.lat) && Number.isFinite(p.lon))) {
      throw new Error('Incomplete linear feature in OSM data');
    }
    if (seen.has(element.id)) continue;
    seen.add(element.id);
    const widthTag = tags.width?.trim();
    const explicitWidth = widthTag && /^\d+(?:\.\d+)?(?:\s*m)?$/.test(widthTag) ? Number.parseFloat(widthTag) : NaN;
    const width = Number.isFinite(explicitWidth) && explicitWidth > 0
      ? Math.max(0.5, includeStructures ? explicitWidth : Math.min(40, explicitWidth)) : defaultWidth;
    const kind: LinearKind = waterWidth ? 'water' : paths.has(tags.highway) ? 'path' : 'road';
    raw.push({ kind, width, id: element.id, points: element.geometry.map((p: { lat: number; lon: number }) => toWorld(p.lat, p.lon)) });
  }
  // Roads, paths and waterways are made consistent with each other before anything is built from them: this is what
  // gives clean junctions instead of overlapping, slightly misaligned ends.
  cleanWays(raw);
  const shared = sharedVertices(raw);
  return raw.map((way, i): LinearFeature => {
    if (way.kind !== 'water') return { kind: way.kind, width: way.width, points: way.points };
    const natural = naturalizeWaterway(way.points, way.id, way.width, shared[i]);
    return { kind: 'water', width: way.width, points: natural.points, widths: natural.widths };
  });
}

function clip(a: Point, b: Point, bounds: Bounds): [Point, Point] | undefined {
  const dx = b.x - a.x, dz = b.z - a.z;
  let start = 0, end = 1;
  for (const [p, q] of [[-dx, a.x - bounds.minX], [dx, bounds.maxX - a.x], [-dz, a.z - bounds.minZ], [dz, bounds.maxZ - a.z]]) {
    if (p === 0) { if (q < 0) return; continue; }
    const t = q / p;
    if (p < 0) start = Math.max(start, t);
    else end = Math.min(end, t);
    if (start > end) return;
  }
  return [{ x: a.x + dx * start, z: a.z + dz * start }, { x: a.x + dx * end, z: a.z + dz * end }];
}

const CELL = 64;

export class LinearNetwork {
  private readonly segments: Segment[] = [];
  private readonly cells = new Map<string, Segment[]>();

  constructor(features: LinearFeature[], bounds: Bounds) {
    // At every node, the ways that meet there with their depth rank. A segment end is a junction when another way, lying
    // under it, meets it at the node. Roads and paths meet each other, water stands apart.
    const nodes = new Map<string, { way: number; rank: number; ends: number }[]>();
    const groupKey = (feature: LinearFeature, point: Point) => `${feature.kind === 'water' ? 'w' : 'l'}${nodeKey(point)}`;
    const ranks = features.map((feature, way) => surfaceRank(feature.kind, feature.width, way));
    features.forEach((feature, way) => {
      for (let i = 1; i < feature.points.length; i++) for (const point of [feature.points[i - 1], feature.points[i]]) {
        const key = groupKey(feature, point), list = nodes.get(key) ?? [];
        const entry = list.find(item => item.way === way);
        if (entry) entry.ends++;
        else list.push({ way, rank: ranks[way], ends: 1 });
        nodes.set(key, list);
      }
    });
    const junction = (feature: LinearFeature, way: number, point: Point) => {
      const list = nodes.get(groupKey(feature, point)) ?? [];
      if (list.reduce((sum, item) => sum + item.ends, 0) < 3) return false;
      return list.some(item => item.way !== way && item.rank <= ranks[way]);
    };
    for (const [way, feature] of features.entries()) {
      // `offset` is the distance along the original way to the start of each (clipped) segment, so shaders can animate
      // flow and repeat road markings continuously along it.
      let travelled = 0;
      for (let i = 1; i < feature.points.length; i++) {
        const from = feature.points[i - 1], to = feature.points[i], start = travelled;
        travelled += Math.hypot(to.x - from.x, to.z - from.z);
        const clipped = clip(from, to, bounds);
        if (!clipped || Math.hypot(clipped[1].x - clipped[0].x, clipped[1].z - clipped[0].z) < 0.01) continue;
        const segment: Segment = {
          a: clipped[0], b: clipped[1], width: feature.widths ? (feature.widths[i - 1] + feature.widths[i]) / 2 : feature.width, kind: feature.kind,
          offset: start + Math.hypot(clipped[0].x - from.x, clipped[0].z - from.z), way, rank: ranks[way],
          startJunction: Math.hypot(clipped[0].x - from.x, clipped[0].z - from.z) < 1e-6 && junction(feature, way, from),
          endJunction: Math.hypot(clipped[1].x - to.x, clipped[1].z - to.z) < 1e-6 && junction(feature, way, to)
        };
        this.segments.push(segment);
        const padding = segment.width / 2 + 3;
        for (let x = Math.floor((Math.min(segment.a.x, segment.b.x) - padding) / CELL); x <= Math.floor((Math.max(segment.a.x, segment.b.x) + padding) / CELL); x++) {
          for (let z = Math.floor((Math.min(segment.a.z, segment.b.z) - padding) / CELL); z <= Math.floor((Math.max(segment.a.z, segment.b.z) + padding) / CELL); z++) {
            const key = `${x},${z}`;
            const cell = this.cells.get(key) ?? [];
            cell.push(segment);
            this.cells.set(key, cell);
          }
        }
      }
    }
  }

  // Road segments (wider than a track, narrower than a motorway) overlapping the given area.
  roadsIn(area: Bounds): { a: Point; b: Point; width: number }[] {
    return this.segments.filter(({ a, b, kind, width }) => kind === 'road' && width < 10 &&
      Math.max(a.x, b.x) >= area.minX && Math.min(a.x, b.x) <= area.maxX && Math.max(a.z, b.z) >= area.minZ && Math.min(a.z, b.z) <= area.maxZ);
  }

  // Distance from a point to the edge of the nearest road, path or waterway, accurate up to 3 m (the indexed padding).
  clearance(x: number, z: number): number {
    let nearest = 3;
    for (const { a, b, width } of this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []) {
      const dx = b.x - a.x, dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
      nearest = Math.min(nearest, Math.hypot(x - a.x - t * dx, z - a.z - t * dz) - width / 2);
    }
    return Math.max(0, nearest);
  }

  blocksVegetation(x: number, z: number): boolean {
    const cell = this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? [];
    return cell.some(({ a, b, width }) => {
      const dx = b.x - a.x, dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
      return Math.hypot(x - a.x - t * dx, z - a.z - t * dz) < width / 2 + 3;
    });
  }

  // Every way is built in two passes that share one mesh per kind. A `casing` (the verge of a road, the bank of a river)
  // is a wider strip drawn underneath, and the `surface` (asphalt, water) on top. All casings sit below all surfaces, and
  // surfaces are coloured from world-space noise, not from their own lane, so where ways overlap at a junction the
  // surfaces merge without a seam and no edge is drawn across another way. Vertex attributes for the shaders:
  //  - `lane` (signed lateral metres from the centreline, distance along the way, surface half width, piece type
  //    0 surface, 1 surface cap, 2 casing, 3 casing cap);
  //  - `node` (the centre of the rounded cap a vertex belongs to, zero on straight strips), from which shaders compute
  //    the exact radial distance per pixel: interpolating a distance across triangles would bend it;
  //  - `ends` (distance along the way at the start and end of the segment, and whether the segment overlays another way
  //    meeting it there), so edges and markings fade out toward a junction;
  //  - `layer`, a depth rank in steps pulled toward the camera by the vertex shader (see `surfaceRank`).
  geometries(grid: TerrainGrid): Map<LinearKind, THREE.BufferGeometry> {
    const positions: Record<LinearKind, number[]> = { road: [], path: [], water: [] };
    const lanes: Record<LinearKind, number[]> = { road: [], path: [], water: [] };
    const nodes: Record<LinearKind, number[]> = { road: [], path: [], water: [] };
    const ends: Record<LinearKind, number[]> = { road: [], path: [], water: [] };
    const layers: Record<LinearKind, number[]> = { road: [], path: [], water: [] };
    type Frame = { a: Point; dx: number; dz: number; offset: number; halfWidth: number; piece: number; layer: number; ends: number[]; center?: Point };
    const addPolygon = (polygon: Point[], kind: LinearKind, frame: Frame): void => {
      const minX = Math.min(...polygon.map(point => point.x)), maxX = Math.max(...polygon.map(point => point.x));
      const minZ = Math.min(...polygon.map(point => point.z)), maxZ = Math.max(...polygon.map(point => point.z));
      const firstX = Math.max(0, Math.floor((minX - grid.origin.x) / grid.step));
      const lastX = Math.min(grid.columns - 1, Math.floor((maxX - grid.origin.x) / grid.step));
      const firstZ = Math.max(0, Math.floor((minZ - grid.origin.z) / grid.step));
      const lastZ = Math.min(grid.rows - 1, Math.floor((maxZ - grid.origin.z) / grid.step));
      const offset = kind === 'water' ? 0.02 : kind === 'path' ? 0.03 : 0.04;
      const cap = frame.piece === 1 || frame.piece === 3;
      const lane = (point: Point): number[] => {
        const px = point.x - frame.a.x, pz = point.z - frame.a.z;
        return [px * -frame.dz + pz * frame.dx, frame.offset + px * frame.dx + pz * frame.dz, frame.halfWidth, frame.piece];
      };
      for (let row = firstZ; row <= lastZ; row++) for (let column = firstX; column <= lastX; column++) {
        const x = grid.origin.x + column * grid.step, z = grid.origin.z + row * grid.step;
        const a = { x, z }, b = { x: x + grid.step, z }, c = { x, z: z + grid.step }, d = { x: x + grid.step, z: z + grid.step };
        const triangles: [Point, Point, Point][] = [[a, b, c], [d, c, b]];
        for (let index = 0; index < triangles.length; index++) {
          const clipped = intersectTriangle(polygon, triangles[index]);
          if (clipped.length < 3) continue;
          const [ha, hb, hc, hd] = grid.heights(column, row);
          if (![ha, hb, hc, hd].every(Number.isFinite)) throw new Error('Missing terrain elevation under linear feature');
          const vertex = (point: Point): number[] => {
            const u = (point.x - x) / grid.step, v = (point.z - z) / grid.step;
            const height = index === 0 ? ha + (hb - ha) * u + (hc - ha) * v
              : hd + (hc - hd) * (1 - u) + (hb - hd) * (1 - v);
            return [point.x, height + offset, point.z];
          };
          for (let i = 1; i < clipped.length - 1; i++) {
            positions[kind].push(...vertex(clipped[0]), ...vertex(clipped[i + 1]), ...vertex(clipped[i]));
            lanes[kind].push(...lane(clipped[0]), ...lane(clipped[i + 1]), ...lane(clipped[i]));
            for (let corner = 0; corner < 3; corner++) {
              ends[kind].push(...frame.ends);
              nodes[kind].push(cap ? frame.center!.x : 0, cap ? frame.center!.z : 0);
            }
            // Caps sit one depth step below the segments they connect, so the quads always win over the rounded caps.
            const layer = frame.layer - (cap ? 1 : 0);
            layers[kind].push(layer, layer, layer);
          }
        }
      }
    };
    const margins: Record<LinearKind, number> = { road: 0.9, water: 1.4, path: 0 };
    const joins = new Set<string>();
    for (const { a, b, width, kind, offset, rank, startJunction, endJunction } of this.segments) {
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
      const ux = dx / length, uz = dz / length;
      const frame = { a, dx: ux, dz: uz, offset, halfWidth: width / 2, ends: [offset, offset + length, Number(startJunction), Number(endJunction)] };
      for (const casing of margins[kind] ? [true, false] : [false]) {
        const half = width / 2 + (casing ? margins[kind] : 0), nx = -uz * half, nz = ux * half;
        const layer = 2 * (casing ? casingRank(kind) : rank);
        addPolygon([
          { x: a.x + nx, z: a.z + nz }, { x: a.x - nx, z: a.z - nz },
          { x: b.x - nx, z: b.z - nz }, { x: b.x + nx, z: b.z + nz }
        ], kind, { ...frame, piece: casing ? 2 : 0, layer });
        for (const point of [a, b]) {
          // Water segments vary in width, so their shared nodes dedupe by position alone.
          const key = `${kind},${casing},${kind === 'water' ? '' : width},${point.x},${point.z}`;
          if (joins.has(key)) continue;
          joins.add(key);
          const ring: Point[] = [];
          for (let i = 0; i < 12; i++) {
            const angle = i * Math.PI * 2 / 12;
            ring.push({ x: point.x + Math.cos(angle) * half, z: point.z + Math.sin(angle) * half });
          }
          addPolygon(ring, kind, { ...frame, piece: casing ? 3 : 1, layer, center: point });
        }
      }
    }
    const result = new Map<LinearKind, THREE.BufferGeometry>();
    for (const kind of ['road', 'path', 'water'] as const) {
      if (!positions[kind].length) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions[kind], 3));
      geometry.setAttribute('lane', new THREE.Float32BufferAttribute(lanes[kind], 4));
      geometry.setAttribute('node', new THREE.Float32BufferAttribute(nodes[kind], 2));
      geometry.setAttribute('ends', new THREE.Float32BufferAttribute(ends[kind], 4));
      geometry.setAttribute('layer', new THREE.Float32BufferAttribute(layers[kind], 1));
      geometry.computeVertexNormals();
      result.set(kind, geometry);
    }
    return result;
  }
}
