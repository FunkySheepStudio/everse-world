import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { collides, insideRing, terrainProfile, type Point, type TerrainAlignment } from './geo';
import { BUILDING_RADIUS, DETAIL_RADIUS, DETAIL_RELEASE, SLAB_HEIGHT, WALL_HEIGHT } from './building-geometry';
import { bake, disposeTree } from './building-bake';
import { BUILDING_GLASS_COLOR, buildingPalette } from './building-palette';
import { buildingStyle } from './building-style';
import { ConstructionError, type ConstructionPlan } from './construction';
import type { Building, BuildingAppearance, Footprint } from './osm';
import { createSurfaceMaterial, sharedSurfaceMaterial } from './surface-material';
import { zoneStorageKey } from './zones';

export type Part = 1 | 2 | 3;
type Saved = { seed: number; sides: Record<string, Part>; procedural: boolean };
export type Slab = { building: Building; footprint: Footprint; grid: TerrainAlignment };
export type Edge = { building: string; key: string; a: Point; b: Point; grid: TerrainAlignment };
const STORAGE_KEY = zoneStorageKey('everse.osm-constructions.v1');
const OPENING = 1.8;
const THICKNESS = 0.2;
const CELL = 128;
const BUILD_BUDGET = 1;
let glass: THREE.Material;
sharedSurfaceMaterial({ color: BUILDING_GLASS_COLOR, transparent: true, opacity: 0.55 }, 'glass', material => { glass = material; });
export function isSharedOsmMaterial(material: THREE.Material): boolean { return material === glass; }

function coordinate(point: Point): string {
  return `${Math.round(point.x * 100)},${Math.round(point.z * 100)}`;
}

export function edgeKey(a: Point, b: Point): string {
  const first = coordinate(a), second = coordinate(b);
  return first < second ? `${first}:${second}` : `${second}:${first}`;
}

function seedFor(id: string): number {
  let value = 2166136261;
  for (const char of id) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return value >>> 0;
}

export function edgeDistance(point: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dz = b.z - a.z, length = dx * dx + dz * dz;
  const t = length ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / length)) : 0;
  return Math.hypot(point.x - a.x - t * dx, point.z - a.z - t * dz);
}

function edges(slab: Slab): Edge[] {
  const result: Edge[] = [];
  for (const ring of [slab.footprint.outer, ...slab.footprint.holes]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      if (edgeDistance(a, b, b) < 0.01) continue;
      result.push({ building: slab.building.id, key: edgeKey(a, b), a, b, grid: slab.grid });
    }
  }
  return result;
}

// Fraction of segment a-b that runs along (within 0.3 m of) one of the rings' sides.
export function sharedFraction(a: Point, b: Point, rings: Point[][]): number {
  const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
  if (length < 0.01) return 0;
  const along = (p: Point) => ((p.x - a.x) * dx + (p.z - a.z) * dz) / length;
  const across = (p: Point) => Math.abs((p.x - a.x) * dz - (p.z - a.z) * dx) / length;
  const intervals: [number, number][] = [];
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const c = ring[i], d = ring[(i + 1) % ring.length];
    if (across(c) > 0.3 || across(d) > 0.3) continue;
    const start = Math.max(0, Math.min(along(c), along(d))), end = Math.min(length, Math.max(along(c), along(d)));
    if (end > start) intervals.push([start, end]);
  }
  intervals.sort((p, q) => p[0] - q[0]);
  let covered = 0, reached = 0;
  for (const [start, end] of intervals) {
    covered += Math.max(0, end - Math.max(start, reached));
    reached = Math.max(reached, end);
  }
  return covered / length;
}

// Two buildings sharing a wall would both build it, so the one with the greater id leaves it to the other.
export const SHARED_WALL = 0.6;

type IndexedFootprint = { building: string; footprint: Footprint; minX: number; maxX: number; minZ: number; maxZ: number };

function indexFootprints(buildings: Building[]): IndexedFootprint[] {
  return buildings.flatMap(building => building.footprints.map(footprint => {
    const xs = footprint.outer.map(point => point.x), zs = footprint.outer.map(point => point.z);
    return {
      building: building.id, footprint,
      minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs)
    };
  }));
}

function touchesAnotherBuilding(edge: Edge, neighbors: IndexedFootprint[]): boolean {
  const dx = edge.b.x - edge.a.x, dz = edge.b.z - edge.a.z, length = Math.hypot(dx, dz);
  if (!length) return false;
  const midpoint = { x: (edge.a.x + edge.b.x) / 2, z: (edge.a.z + edge.b.z) / 2 };
  const offset = 0.35;
  const sides = [
    { x: midpoint.x - dz / length * offset, z: midpoint.z + dx / length * offset },
    { x: midpoint.x + dz / length * offset, z: midpoint.z - dx / length * offset }
  ];
  return neighbors.some(({ building, footprint, minX, maxX, minZ, maxZ }) =>
    building !== edge.building && sides.some(point =>
      point.x >= minX && point.x <= maxX && point.z >= minZ && point.z <= maxZ &&
      insideRing(point, footprint.outer) && !footprint.holes.some(hole => insideRing(point, hole))));
}

export function edgeCollides(edge: Edge, part: Part, point: Point, radius: number): boolean {
  if (part !== 2) return edgeDistance(point, edge.a, edge.b) < radius + THICKNESS / 2;
  const length = Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z);
  const t1 = (length - OPENING) / (2 * length), t2 = 1 - t1;
  const interpolate = (t: number): Point => ({ x: edge.a.x + (edge.b.x - edge.a.x) * t, z: edge.a.z + (edge.b.z - edge.a.z) * t });
  return edgeDistance(point, edge.a, interpolate(t1)) < radius + THICKNESS / 2 ||
    edgeDistance(point, interpolate(t2), edge.b) < radius + THICKNESS / 2;
}

function readSaved(text: string): Map<string, Saved> {
  const data: unknown = JSON.parse(text);
  if (typeof data !== 'object' || data === null || !('version' in data) ||
      (data.version !== 1 && data.version !== 2) ||
      !('buildings' in data) || !Array.isArray(data.buildings)) throw new Error('Unsupported OSM construction save format');
  const version = data.version;
  const result = new Map<string, Saved>();
  for (const item of data.buildings) {
    if (!Array.isArray(item) || item.length !== (version === 1 ? 3 : 4) ||
        (version === 2 && typeof item[3] !== 'boolean') ||
        typeof item[0] !== 'string' || !/^(way|relation)\/\d+$/.test(item[0]) ||
        !Number.isInteger(item[1]) || item[1] < 0 || item[1] > 0xffffffff || !Array.isArray(item[2]) || result.has(item[0])) {
      throw new Error('Invalid OSM construction record');
    }
    const sides: Record<string, Part> = Object.create(null);
    for (const side of item[2]) {
      if (!Array.isArray(side) || side.length !== 2 || typeof side[0] !== 'string' ||
          !/^-?\d+,-?\d+:-?\d+,-?\d+$/.test(side[0]) || ![1, 2, 3].includes(side[1]) || side[0] in sides) {
        throw new Error('Invalid OSM construction side');
      }
      sides[side[0]] = side[1];
    }
    result.set(item[0], { seed: item[1], sides, procedural: version === 1 || item[3] });
  }
  return result;
}

function randomFraction(seed: number, key: string): number {
  let value = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < key.length; i++) value = Math.imul(value ^ key.charCodeAt(i), 16777619);
  return (value >>> 0) / 0x100000000;
}

export function proceduralWallParts(
  edges: Edge[],
  seed: number,
  excluded = new Set<string>(),
  doorForbidden = new Set<string>(),
  options: { windowRate?: number; multipleDoors?: boolean } = {}
): Map<string, Part> {
  const style = buildingStyle(seed);
  const windowRate = options.windowRate ?? style.windowRate;
  const eligible = edges.filter(edge => !excluded.has(edge.key) &&
    !doorForbidden.has(edge.key) &&
    Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z) >= OPENING + 0.2)
    .sort((a, b) => randomFraction(seed, a.key) - randomFraction(seed, b.key));
  // Larger buildings may get a second or third entrance; the first door is always kept.
  const doorCount = options.multipleDoors === false ? 1 :
    1 + (eligible.length >= 6 && style.multipleDoors > 0.55 ? 1 : 0) + (eligible.length >= 12 && style.multipleDoors > 0.85 ? 1 : 0);
  const doors = new Set(eligible.slice(0, doorCount));
  const parts = new Map<string, Part>();
  for (const edge of edges) {
    const length = Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z);
    const chance = Math.min(0.9, windowRate * (length >= 8 ? 1.25 : length < 4 ? 0.6 : 1));
    parts.set(edge.key, doors.has(edge) ? 2 :
      length >= OPENING + 0.2 && randomFraction(seed ^ 0x9e3779b9, edge.key) < chance ? 3 : 1);
  }
  return parts;
}

function addPanel(group: THREE.Group, edge: Edge, material: THREE.Material, x: number, bottom: number, width: number, height: number, depth = THICKNESS): THREE.Mesh {
  const length = Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z);
  const world = (localX: number): Point => {
    const t = (localX + length / 2) / length;
    return { x: edge.a.x + (edge.b.x - edge.a.x) * t, z: edge.a.z + (edge.b.z - edge.a.z) * t };
  };
  const start = x - width / 2, end = x + width / 2;
  const panelStart = start <= -length / 2 + 0.001 ? start - THICKNESS / 2 : start;
  const panelEnd = end >= length / 2 - 0.001 ? end + THICKNESS / 2 : end;
  const breaks = terrainProfile(world(panelStart), world(panelEnd), edge.grid);
  const positions: number[] = [];
  for (let i = 1; i < breaks.length; i++) {
    const x0 = panelStart + (panelEnd - panelStart) * breaks[i - 1];
    const x1 = panelStart + (panelEnd - panelStart) * breaks[i];
    const p0 = world(x0), p1 = world(x1);
    const y0 = edge.grid.height(p0.x, p0.z) + SLAB_HEIGHT + bottom;
    const y1 = edge.grid.height(p1.x, p1.z) + SLAB_HEIGHT + bottom;
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) throw new Error('Missing terrain elevation under wall');
    const vertices = [
      [x0, y0, -depth / 2], [x1, y1, -depth / 2], [x1, y1 + height, -depth / 2], [x0, y0 + height, -depth / 2],
      [x0, y0, depth / 2], [x1, y1, depth / 2], [x1, y1 + height, depth / 2], [x0, y0 + height, depth / 2]
    ];
    for (const n of [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
      3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]) positions.push(...vertices[n]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = !material.transparent;
  mesh.receiveShadow = !material.transparent;
  group.add(mesh);
  return mesh;
}

export function renderEdge(edge: Edge, part: Part, seed: number, previewMaterial?: THREE.Material, appearance?: BuildingAppearance): THREE.Group {
  const length = Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z);
  const group = new THREE.Group();
  group.position.set((edge.a.x + edge.b.x) / 2, 0, (edge.a.z + edge.b.z) / 2);
  group.rotation.y = -Math.atan2(edge.b.z - edge.a.z, edge.b.x - edge.a.x);
  group.userData.osmEdge = edge;
  const height = WALL_HEIGHT;
  const palette = buildingPalette(seed, 0, appearance);
  const wall = previewMaterial ?? createSurfaceMaterial({ color: palette.wall, shadowSide: THREE.BackSide }, 'stone');
  if (part === 1) addPanel(group, edge, wall, 0, 0, length, height);
  else {
    const pier = (length - OPENING) / 2, top = part === 2 ? 2.3 : 2.15;
    addPanel(group, edge, wall, -(OPENING + pier) / 2, 0, pier, height);
    addPanel(group, edge, wall, (OPENING + pier) / 2, 0, pier, height);
    addPanel(group, edge, wall, 0, top, OPENING, height - top);
    if (part === 3) {
      addPanel(group, edge, wall, 0, 0, OPENING, 1);
      addPanel(group, edge, previewMaterial ?? glass, 0, 1, OPENING, top - 1, 0.04);
      if (!previewMaterial) {
        const frame = createSurfaceMaterial({ color: palette.trim, shadowSide: THREE.BackSide }, 'wood');
        const parts = [-OPENING / 2 + 0.06, OPENING / 2 - 0.06].map(x =>
          addPanel(group, edge, frame, x, 1, 0.12, top - 1, THICKNESS + 0.06));
        parts.push(addPanel(group, edge, frame, 0, 1, OPENING, 0.1, THICKNESS + 0.06));
        parts.push(addPanel(group, edge, frame, 0, top - 0.1, OPENING, 0.1, THICKNESS + 0.06));
        const geometry = mergeGeometries(parts.map(mesh => mesh.geometry));
        for (const mesh of parts) { group.remove(mesh); mesh.geometry.dispose(); mesh.dispose(); }
        if (!geometry) { frame.dispose(); throw new Error('Could not merge window frame geometry'); }
        const mesh = new THREE.Mesh(geometry, frame);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.trim = true;
        group.add(mesh);
      }
    }
  }
  if (!previewMaterial && buildingStyle(seed).trim) {
    const material = createSurfaceMaterial({ color: palette.trim, shadowSide: THREE.BackSide }, 'wood');
    addPanel(group, edge, material, 0, height - 0.14, length, 0.14, THICKNESS + 0.04).userData.trim = true;
  }
  return group;
}

type Built = { objects: THREE.Object3D[]; cells: string[]; detailed: boolean };
type Extent = { minX: number; maxX: number; minZ: number; maxZ: number };

// Every OSM building gets a layout derived from its id unless the player has saved edits for it.
// Only buildings near the player are turned into geometry.
export class OsmConstructions {
  private saved: Map<string, Saved>;
  private readonly cells = new Map<string, Slab[]>();
  private readonly wallCells = new Map<string, { edge: Edge; part: Part }[]>();
  private readonly slabsByBuilding = new Map<string, Slab[]>();
  private readonly extents = new Map<string, Extent>();
  private readonly built = new Map<string, Built>();
  private footprints: IndexedFootprint[] = [];
  private pending: string[] = [];
  private focus?: Point;
  private planned?: Point;
  readonly group = new THREE.Group();
  warning = '';
  private revision = 0;

  constructor(private readonly storage?: Storage) {
    const text = storage?.getItem(STORAGE_KEY);
    this.saved = text == null ? new Map() : readSaved(text);
    this.group.name = 'osm-construction-walls';
  }

  private state(id: string): Saved {
    return this.saved.get(id) ?? { seed: seedFor(id), sides: {}, procedural: true };
  }

  private missingWarning(buildings: Building[]): string {
    const missing: string[] = [];
    for (const building of buildings) {
      const saved = this.saved.get(building.id);
      if (!saved) continue;
      const keys = new Set(building.footprints.flatMap(footprint =>
        [footprint.outer, ...footprint.holes].flatMap(ring => ring.map((point, i) => edgeKey(point, ring[(i + 1) % ring.length])))));
      if (Object.keys(saved.sides).some(key => !keys.has(key))) missing.push(building.id);
    }
    return missing.length ? `Saved OSM walls no longer match ${missing.length} building(s); data was retained.` : '';
  }

  private unbuild(id: string): void {
    const built = this.built.get(id);
    if (!built) return;
    for (const object of built.objects) {
      this.group.remove(object);
      disposeTree(object);
    }
    for (const key of built.cells) {
      const remaining = this.wallCells.get(key)?.filter(wall => wall.edge.building !== id);
      if (remaining?.length) this.wallCells.set(key, remaining); else this.wallCells.delete(key);
    }
    this.built.delete(id);
  }

  // True when a neighbouring building with a lower id already builds this wall.
  private sharedWithWinner(edge: Edge): boolean {
    const minX = Math.min(edge.a.x, edge.b.x) - 0.3, maxX = Math.max(edge.a.x, edge.b.x) + 0.3;
    const minZ = Math.min(edge.a.z, edge.b.z) - 0.3, maxZ = Math.max(edge.a.z, edge.b.z) + 0.3;
    const rings = this.footprints
      .filter(other => other.building < edge.building && other.maxX >= minX && other.minX <= maxX &&
        other.maxZ >= minZ && other.minZ <= maxZ && this.state(other.building).procedural)
      .flatMap(other => [other.footprint.outer, ...other.footprint.holes]);
    return rings.length > 0 && sharedFraction(edge.a, edge.b, rings) >= SHARED_WALL;
  }

  private build(id: string, forceDetailed = false): void {
    this.unbuild(id);
    const slabs = this.slabsByBuilding.get(id);
    if (!slabs) return;
    const state = this.state(id), buildingEdges = slabs.flatMap(edges);
    let generated: Map<string, Part> | undefined;
    if (state.procedural) {
      const forbiddenDoors = new Set(buildingEdges.filter(edge => touchesAnotherBuilding(edge, this.footprints)).map(edge => edge.key));
      generated = proceduralWallParts(buildingEdges, state.seed, new Set(Object.keys(state.sides)), forbiddenDoors);
    }
    // Individually editable walls are only needed within reach; farther buildings are merged into a few meshes.
    const detailed = forceDetailed || !this.focus || this.distance(id, this.focus) <= DETAIL_RADIUS;
    const built: Built = { objects: [], cells: [], detailed };
    this.built.set(id, built);
    const holder = new THREE.Group();
    for (const edge of buildingEdges) {
      const part = state.sides[edge.key] ?? generated?.get(edge.key);
      if (!part) continue;
      if (!state.sides[edge.key] && this.sharedWithWinner(edge)) continue;
      const length = Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z);
      if (part !== 1 && length < OPENING + 0.2) {
        this.warning = `Saved OSM opening is too narrow on ${edge.building}; data was retained.`;
        continue;
      }
      holder.add(renderEdge(edge, part, state.seed, undefined, slabs[0].building.appearance));
      for (let x = Math.floor((Math.min(edge.a.x, edge.b.x) - 1) / CELL); x <= Math.floor((Math.max(edge.a.x, edge.b.x) + 1) / CELL); x++) {
        for (let z = Math.floor((Math.min(edge.a.z, edge.b.z) - 1) / CELL); z <= Math.floor((Math.max(edge.a.z, edge.b.z) + 1) / CELL); z++) {
          const key = `${x},${z}`, cell = this.wallCells.get(key) ?? [];
          cell.push({ edge, part }); this.wallCells.set(key, cell); built.cells.push(key);
        }
      }
    }
    if (detailed) {
      built.objects.push(...holder.children);
      for (const wall of built.objects) this.group.add(wall);
    } else if (holder.children.length) {
      const baked = bake(holder, `osm-baked:${id}`);
      disposeTree(holder);
      built.objects.push(baked);
      this.group.add(baked);
    }
  }

  private distance(id: string, focus: Point): number {
    const extent = this.extents.get(id);
    if (!extent) return Infinity;
    return Math.hypot(Math.max(extent.minX - focus.x, 0, focus.x - extent.maxX), Math.max(extent.minZ - focus.z, 0, focus.z - extent.maxZ));
  }

  private plan(): void {
    const focus = this.focus;
    this.planned = focus;
    if (!focus) { this.pending = [...this.slabsByBuilding.keys()].filter(id => !this.built.has(id)); return; }
    const wanted: (readonly [string, number])[] = [];
    for (const id of this.slabsByBuilding.keys()) {
      const distance = this.distance(id, focus), built = this.built.get(id);
      if (built) {
        if (distance > BUILDING_RADIUS + 40) this.unbuild(id);
        else if (built.detailed ? distance > DETAIL_RELEASE : distance <= DETAIL_RADIUS) wanted.push([id, distance]);
      } else if (distance <= BUILDING_RADIUS) wanted.push([id, distance]);
    }
    this.pending = wanted.sort((a, b) => a[1] - b[1]).map(([id]) => id);
  }

  private drain(limit: number): void {
    for (let i = 0; i < limit && this.pending.length; i++) this.build(this.pending.shift()!);
  }

  // Called every frame; builds at most a few nearby buildings per call.
  update(x: number, z: number): void {
    this.focus = { x, z };
    if (!this.planned || Math.hypot(x - this.planned.x, z - this.planned.z) > 2) this.plan();
    this.drain(BUILD_BUDGET);
  }

  setSlabs(slabs: Slab[], buildings: Building[]): void {
    this.revision++;
    for (const id of [...this.built.keys()]) this.unbuild(id);
    this.cells.clear();
    this.wallCells.clear();
    this.slabsByBuilding.clear();
    this.extents.clear();
    this.group.clear();
    this.warning = this.missingWarning(buildings);
    this.footprints = indexFootprints(buildings);
    for (const slab of slabs) {
      const xs = slab.footprint.outer.map(p => p.x), zs = slab.footprint.outer.map(p => p.z);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
      for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) {
        for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); z++) {
          const key = `${x},${z}`, cell = this.cells.get(key) ?? [];
          cell.push(slab); this.cells.set(key, cell);
        }
      }
      const id = slab.building.id, group = this.slabsByBuilding.get(id) ?? [], extent = this.extents.get(id);
      group.push(slab);
      this.slabsByBuilding.set(id, group);
      this.extents.set(id, extent ? {
        minX: Math.min(extent.minX, minX), maxX: Math.max(extent.maxX, maxX),
        minZ: Math.min(extent.minZ, minZ), maxZ: Math.max(extent.maxZ, maxZ)
      } : { minX, maxX, minZ, maxZ });
    }
    this.plan();
    // Without a known player position everything is built at once.
    this.drain(this.focus ? BUILD_BUDGET : Infinity);
  }

  floor(x: number, z: number): number | undefined {
    const point = { x, z };
    const found = (this.cells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? [])
      .filter(slab => insideRing(point, slab.footprint.outer) && !slab.footprint.holes.some(hole => insideRing(point, hole)));
    return found.length ? Math.max(...found.map(slab => slab.grid.height(x, z) + SLAB_HEIGHT)) : undefined;
  }

  collides(x: number, z: number, footHeight?: number): boolean {
    return (this.wallCells.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? [])
      .some(({ edge, part }) => {
        const top = edge.grid.height(x, z) + SLAB_HEIGHT + WALL_HEIGHT;
        return (footHeight === undefined || footHeight < top - 0.01) && edgeCollides(edge, part, { x, z }, 0.6);
      });
  }

  blocksInterior(x: number, z: number, foot: number, head: number): boolean {
    const point = { x, z };
    const radius = 0.6;
    for (let cx = Math.floor((x - radius) / CELL); cx <= Math.floor((x + radius) / CELL); cx++) {
      for (let cz = Math.floor((z - radius) / CELL); cz <= Math.floor((z + radius) / CELL); cz++) {
        if ((this.cells.get(`${cx},${cz}`) ?? []).some(slab => {
          if (!collides(point, slab.footprint.outer, radius, slab.footprint.holes)) return false;
          const base = slab.grid.height(x, z) + SLAB_HEIGHT;
          return foot < base + WALL_HEIGHT && head > base;
        })) return true;
      }
    }
    return false;
  }

  nearest(slab: Slab, point: Point): Edge {
    const candidates = edges(slab);
    if (!candidates.length) throw new ConstructionError('OSM slab has no usable sides.');
    const nearest = candidates.reduce((best, edge) => edgeDistance(point, edge.a, edge.b) < edgeDistance(point, best.a, best.b) ? edge : best);
    if (edgeDistance(point, nearest.a, nearest.b) > 1.5) throw new ConstructionError('Aim closer to an edge of the OSM slab.');
    return nearest;
  }

  edgeFromObject(object: THREE.Object3D): Edge | undefined {
    let node: THREE.Object3D | null = object;
    while (node && node !== this.group) {
      if (node.userData.osmEdge) return node.userData.osmEdge as Edge;
      node = node.parent;
    }
    return undefined;
  }

  private validate(edge: Edge, tool: 'wall' | 'door' | 'window', player: Point): { part: Part; seed: number } {
    if (!this.storage) throw new ConstructionError('OSM construction storage is unavailable.');
    const state = this.state(edge.building);
    const generated = state.procedural
      ? proceduralWallParts((this.slabsByBuilding.get(edge.building) ?? []).flatMap(edges),
        state.seed, new Set(Object.keys(state.sides))).get(edge.key)
      : undefined;
    if (tool !== 'wall' && !state.sides[edge.key] && !generated) throw new ConstructionError('Place a wall on this side first.');
    if (tool !== 'wall' && Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z) < OPENING + 0.2) {
      throw new ConstructionError('This side is too short for an opening.');
    }
    if (tool !== 'wall' && Math.hypot(player.x - (edge.a.x + edge.b.x) / 2, player.z - (edge.a.z + edge.b.z) / 2) > 10) {
      throw new ConstructionError('Move within 10 m of the center of this side to add an opening.');
    }
    const part: Part = tool === 'wall' ? 1 : tool === 'door' ? 2 : 3;
    if (edgeCollides(edge, part, player, 0.6)) throw new ConstructionError('Move away from this wall before editing it.');
    return { part, seed: state.seed };
  }

  planEdit(edge: Edge, tool: 'wall' | 'door' | 'window', player: Point, buildings: Building[]): ConstructionPlan {
    const { part, seed } = this.validate(edge, tool, player);
    const original = this.group.children.find(child => {
      const current = this.edgeFromObject(child);
      return current?.building === edge.building && current.key === edge.key;
    });
    return {
      key: `osm:${this.revision}:${edge.building}:${edge.key}:${part}`,
      original,
      render: material => renderEdge(edge, part, seed, material),
      commit: () => this.edit(edge, tool, player, buildings)
    };
  }

  edit(edge: Edge, tool: 'wall' | 'door' | 'window', player: Point, buildings: Building[]): void {
    const { part, seed } = this.validate(edge, tool, player);
    if (!this.storage) throw new ConstructionError('OSM construction storage is unavailable.');
    const previous = this.saved.get(edge.building);
    const saved = new Map(this.saved);
    saved.set(edge.building, { seed, sides: { ...previous?.sides, [edge.key]: part }, procedural: true });
    const records = [...saved].map(([id, state]) => [id, state.seed, Object.entries(state.sides), state.procedural]);
    this.storage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, buildings: records }));
    this.saved = saved;
    this.revision++;
    this.warning = this.missingWarning(buildings);
    this.build(edge.building, true);
  }

  seed(id: string): number { return this.saved.get(id)?.seed ?? seedFor(id); }
}
