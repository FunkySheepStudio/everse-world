import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUILDING_RADIUS, DETAIL_RADIUS, DETAIL_RELEASE, FLOOR_SPACING, SLAB_HEIGHT, WALL_HEIGHT, footprintShape } from './building-geometry';
import { ConstructionError, type ConstructionPlan, type WallTool } from './construction';
import { insideRing, intersectTriangle, type Point } from './geo';
import { edgeCollides, edgeDistance, edgeKey, proceduralWallParts, renderEdge, SHARED_WALL, sharedFraction, type Edge } from './osm-construction';
import { bake, bakedStone, disposeTree } from './building-bake';
import { buildingPalette } from './building-palette';
import { buildingStyle } from './building-style';
import type { BuildingAppearance, Footprint } from './osm';
import { createSurfaceMaterial } from './surface-material';
import { zoneStorageKey } from './zones';

export type FloorSource = { id: string; footprint: Footprint; min: number; max: number; seed: number; version: string; appearance?: BuildingAppearance };
type Wall = [number, string, 1 | 2 | 3];
type Site = [string, number, number, number, number, number, Wall[], boolean];
type Focus = Point & { y?: number };
type Active = {
  site: Site; source: FloorSource; group: THREE.Group; detailed: boolean; reach: string;
  waiting: boolean; layout: number; edges: Map<number, Edge[]>;
};
const STORAGE_KEY = zoneStorageKey('everse.upper-floors.v1');
const RISE = FLOOR_SPACING;
const MAX_LEVELS = 6;
const GENERATION_BUDGET = 3;
const HALF_WIDTH = 1.6;
const HALF_LENGTH = 2.2;
const LANE = 0.8;
const STAIR_WIDTH = 1.25;
const STEPS = 18;
const STEP_THICKNESS = 0.1;
const bounds = new WeakMap<Footprint, { minX: number; maxX: number; minZ: number; maxZ: number }>();

function footprintBounds(footprint: Footprint) {
  let found = bounds.get(footprint);
  if (!found) {
    const xs = footprint.outer.map(p => p.x), zs = footprint.outer.map(p => p.z);
    found = { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
    bounds.set(footprint, found);
  }
  return found;
}

function distanceTo(footprint: Footprint, focus: Point): number {
  const { minX, maxX, minZ, maxZ } = footprintBounds(footprint);
  return Math.hypot(Math.max(minX - focus.x, 0, focus.x - maxX), Math.max(minZ - focus.z, 0, focus.z - maxZ));
}

// Levels (comma separated) a player at height `y` can reach with the 10 m build ray; 'all' when the height is unknown.
// The roof belongs to the top level.
function reachableLevels(site: Site, y: number | undefined): string {
  if (y === undefined) return 'all';
  const levels: number[] = [];
  for (let level = Math.max(site[4], 1); level >= 0; level--) {
    const base = site[3] / 100 + level * RISE;
    if (base + WALL_HEIGHT >= y - 11 && base - 1 <= y + 11) levels.push(level);
  }
  return levels.join(',');
}

function inside(point: Point, footprint: Footprint): boolean {
  return insideRing(point, footprint.outer) && !footprint.holes.some(hole => insideRing(point, hole));
}

function shaftFits(footprint: Footprint, x: number, z: number): boolean {
  const margin = 0.3, w = HALF_WIDTH + margin, h = HALF_LENGTH + margin;
  const a = { x: x - w, z: z - h }, b = { x: x + w, z: z - h };
  const c = { x: x - w, z: z + h }, d = { x: x + w, z: z + h };
  const shape = new THREE.ShapeGeometry(footprintShape(footprint));
  const positions = shape.getAttribute('position'), index = shape.getIndex();
  const point = (i: number): Point => ({ x: positions.getX(i), z: -positions.getY(i) });
  let area = 0;
  for (let i = 0; i < (index ? index.count : positions.count); i += 3) {
    const triangle = [point(index ? index.getX(i) : i), point(index ? index.getX(i + 1) : i + 1), point(index ? index.getX(i + 2) : i + 2)];
    for (const clip of [[a, b, c], [d, c, b]] as [Point, Point, Point][]) {
      const polygon = intersectTriangle(triangle, clip);
      area += Math.abs(polygon.reduce((sum, p, j) => {
        const q = polygon[(j + 1) % polygon.length];
        return sum + (p.x - x) * (q.z - z) - (q.x - x) * (p.z - z);
      }, 0)) / 2;
    }
  }
  shape.dispose();
  return Math.abs(area - 4 * w * h) < 0.01;
}

function floorGeometry(source: FloorSource, site: Site, level: number): THREE.BufferGeometry {
  const x = site[1] / 100, z = site[2] / 100;
  const shape = footprintShape(source.footprint);
  const hole = new THREE.Path();
  hole.moveTo(x - HALF_WIDTH, -(z - HALF_LENGTH));
  hole.lineTo(x + HALF_WIDTH, -(z - HALF_LENGTH));
  hole.lineTo(x + HALF_WIDTH, -(z + HALF_LENGTH));
  hole.lineTo(x - HALF_WIDTH, -(z + HALF_LENGTH));
  hole.closePath();
  shape.holes.push(hole);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: SLAB_HEIGHT, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, site[3] / 100 + level * RISE - SLAB_HEIGHT, 0);
  return geometry;
}

function renderFloor(source: FloorSource, site: Site, level: number, mat: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  group.userData.upper = { key: siteKey(site), level };
  const mesh = new THREE.Mesh(floorGeometry(source, site, level), mat);
  mesh.castShadow = !mat.transparent;
  mesh.receiveShadow = !mat.transparent;
  group.add(mesh);
  return group;
}

function renderFloorPreview(source: FloorSource, site: Site, level: number, mat: THREE.Material): THREE.Group {
  const group = renderFloor(source, site, level, mat);
  const x = site[1] / 100, z = site[2] / 100, y = site[3] / 100 + (level - 1) * RISE + 0.03;
  for (const [px, pz, width, depth] of [
    [x, z - HALF_LENGTH, HALF_WIDTH * 2, 0.08], [x, z + HALF_LENGTH, HALF_WIDTH * 2, 0.08],
    [x - HALF_WIDTH, z, 0.08, HALF_LENGTH * 2], [x + HALF_WIDTH, z, 0.08, HALF_LENGTH * 2]
  ]) {
    const marker = new THREE.Mesh(new THREE.BoxGeometry(width, 0.03, depth), mat);
    marker.position.set(px, y, pz);
    group.add(marker);
  }
  return group;
}

function renderStairs(site: Site, level: number, mat: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  group.userData.upper = { key: siteKey(site), level };
  group.userData.stairs = true;
  const x = site[1] / 100 + (level % 2 ? -LANE : LANE), z = site[2] / 100;
  const base = site[3] / 100 + (level - 1) * RISE;
  const run = HALF_LENGTH * 2;
  const steps: THREE.BufferGeometry[] = [];
  for (let i = 0; i < STEPS; i++) {
    const height = RISE * (i + 1) / STEPS;
    const along = -HALF_LENGTH + (i + 0.5) * run / STEPS;
    const step = new THREE.BoxGeometry(STAIR_WIDTH, STEP_THICKNESS, run / STEPS + 0.002);
    step.translate(x, base + height - STEP_THICKNESS / 2, z + (level % 2 ? along : -along));
    steps.push(step);
  }
  const mesh = new THREE.Mesh(mergeGeometries(steps, false)!, mat);
  steps.forEach(step => step.dispose());
  mesh.castShadow = !mat.transparent;
  mesh.receiveShadow = !mat.transparent;
  group.add(mesh);
  return group;
}

function ringArea(ring: Point[]): number {
  return Math.abs(ring.reduce((sum, p, i) => {
    const q = ring[(i + 1) % ring.length];
    return sum + p.x * q.z - q.x * p.z;
  }, 0)) / 2;
}

function footprintArea(footprint: Footprint): number {
  return ringArea(footprint.outer) - footprint.holes.reduce((sum, hole) => sum + ringArea(hole), 0);
}

// The expected count grows with the logarithm of the area (about 1.2 more floors each time it doubles),
// and `roll` in [0, 1) rounds it stochastically, so bigger footprints are never shorter for the same roll.
export function upperLevels(area: number, roll: number): number {
  const expected = 1.2 * Math.log2(Math.max(area, 1) / 30);
  return Math.max(1, Math.min(MAX_LEVELS, Math.floor(expected + roll)));
}

function isConvex(ring: Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], c = ring[(i + 2) % ring.length];
    const cross = (b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) continue;
    if (sign && Math.sign(cross) !== sign) return false;
    sign = Math.sign(cross);
  }
  return sign !== 0;
}

function isRectangle(ring: Point[]): boolean {
  if (ring.length !== 4 || !isConvex(ring)) return false;
  return ring.every((a, i) => {
    const b = ring[(i + 1) % 4], c = ring[(i + 2) % 4];
    const abx = b.x - a.x, abz = b.z - a.z, bcx = c.x - b.x, bcz = c.z - b.z;
    return Math.abs(abx * bcx + abz * bcz) < 0.26 * Math.hypot(abx, abz) * Math.hypot(bcx, bcz);
  });
}

// Triangles of a pitched roof whose base lies at `y`; null when the footprint cannot carry one.
function pitchedRoofTriangles(footprint: Footprint, kind: 'gable' | 'pyramid', pitch: number, y: number): number[] | null {
  const ring = footprint.outer;
  if (footprint.holes.length || !isConvex(ring)) return null;
  const point = (p: Point, height = 0): number[] => [p.x, y + height, p.z];
  const positions: number[] = [];
  const triangle = (...points: number[][]) => points.forEach(p => positions.push(...p));
  if (kind === 'gable' && isRectangle(ring)) {
    const length = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);
    const turn = length(ring[0], ring[1]) + length(ring[2], ring[3]) >= length(ring[1], ring[2]) + length(ring[3], ring[0]) ? 0 : 1;
    const [p0, p1, p2, p3] = [0, 1, 2, 3].map(i => ring[(i + turn) % 4]);
    const span = Math.min(length(p1, p2), length(p3, p0));
    const rise = Math.max(0.8, Math.min(3.2, span / 2 * pitch));
    const m12 = { x: (p1.x + p2.x) / 2, z: (p1.z + p2.z) / 2 }, m30 = { x: (p3.x + p0.x) / 2, z: (p3.z + p0.z) / 2 };
    triangle(point(p0), point(p1), point(m12, rise));
    triangle(point(p0), point(m12, rise), point(m30, rise));
    triangle(point(p2), point(p3), point(m30, rise));
    triangle(point(p2), point(m30, rise), point(m12, rise));
    triangle(point(p1), point(p2), point(m12, rise));
    triangle(point(p3), point(p0), point(m30, rise));
    return positions;
  }
  const center = { x: ring.reduce((sum, p) => sum + p.x, 0) / ring.length, z: ring.reduce((sum, p) => sum + p.z, 0) / ring.length };
  let nearest = Infinity;
  for (let i = 0; i < ring.length; i++) nearest = Math.min(nearest, edgeDistance(center, ring[i], ring[(i + 1) % ring.length]));
  const rise = Math.max(0.8, Math.min(3.2, nearest * pitch));
  for (let i = 0; i < ring.length; i++) triangle(point(ring[i]), point(ring[(i + 1) % ring.length]), point(center, rise));
  return positions;
}

function parapetGeometries(footprint: Footprint, y: number): THREE.BufferGeometry[] {
  const result: THREE.BufferGeometry[] = [];
  for (const ring of [footprint.outer, ...footprint.holes]) for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 0.01) continue;
    const box = new THREE.BoxGeometry(length + 0.2, 0.5, 0.2).toNonIndexed();
    box.rotateY(-Math.atan2(b.z - a.z, b.x - a.x));
    box.translate((a.x + b.x) / 2, y + 0.16 + 0.25, (a.z + b.z) / 2);
    result.push(box);
  }
  return result;
}

function renderRoof(source: FloorSource, site: Site): THREE.Group {
  const style = buildingStyle(source.seed), base = site[3] / 100 + site[4] * RISE + WALL_HEIGHT;
  if (source.appearance?.roofShape) style.roof = source.appearance.roofShape;
  let geometry: THREE.BufferGeometry | undefined;
  if (style.roof === 'gable' || style.roof === 'pyramid') {
    const positions = pitchedRoofTriangles(source.footprint, style.roof, style.pitch, base);
    if (positions) {
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.computeVertexNormals();
    }
  }
  if (!geometry) {
    const deck = new THREE.ExtrudeGeometry(footprintShape(source.footprint), { depth: 0.16, bevelEnabled: false });
    deck.rotateX(-Math.PI / 2);
    deck.translate(0, base, 0);
    deck.deleteAttribute('uv');
    // Pitched styles on unsuitable footprints get a parapet rather than a bare deck.
    geometry = style.roof === 'flat' ? deck : mergeGeometries([deck, ...parapetGeometries(source.footprint, base)
      .map(box => { box.deleteAttribute('uv'); return box; })])!;
  }
  const color = buildingPalette(source.seed, site[4], source.appearance).roof;
  const colors = new Float32Array(geometry.getAttribute('position').count * 3);
  for (let i = 0; i < colors.length; i += 3) {
    colors[i] = color.r; colors[i + 1] = color.g; colors[i + 2] = color.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  const group = new THREE.Group();
  group.name = 'generated-roof';
  group.userData.upper = { key: siteKey(site), level: site[4] };
  const mesh = new THREE.Mesh(geometry, bakedStone());
  mesh.name = 'generated-roof-surface';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}

function levelEdges(source: FloorSource, site: Site, level: number): Edge[] {
  const floor = site[3] / 100 + level * RISE;
  const grid = { origin: { x: 0, z: 0 }, step: 1000000000, height: () => floor - SLAB_HEIGHT };
  const result: Edge[] = [];
  for (const ring of [source.footprint.outer, ...source.footprint.holes]) for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if (Math.hypot(a.x - b.x, a.z - b.z) >= 0.01) result.push({ building: source.id, key: edgeKey(a, b), a, b, grid });
  }
  return result;
}

function renderWall(source: FloorSource, site: Site, level: number, edge: Edge, part: 1 | 2 | 3, mat?: THREE.Material): THREE.Group {
  const group = renderEdge(edge, part, source.seed, mat, source.appearance);
  group.userData.upper = { key: siteKey(site), level, edge: edge.key };
  return group;
}

function siteKey(site: Site): string { return `${site[0]}|${site[1]}|${site[2]}`; }

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function readSites(text: string): Site[] {
  const data: unknown = JSON.parse(text);
  if (typeof data !== 'object' || data === null || !('version' in data) || data.version !== 1 ||
      !('sites' in data) || !Array.isArray(data.sites)) throw new Error('Unsupported upper-floor save format');
  const keys = new Set<string>();
  return data.sites.map((item: unknown) => {
    const roofOnly = Array.isArray(item) && item.length === 8 && item[7] === true &&
      typeof item[0] === 'string' && item[0].startsWith('osm:') && item[4] === 0 && item[5] === 0;
    if (!Array.isArray(item) || (item.length !== 6 && item.length !== 7 && item.length !== 8) ||
        (item.length === 8 && typeof item[7] !== 'boolean') || typeof item[0] !== 'string' ||
        !/^(osm:(way|relation)\/\d+|player:-?\d+,-?\d+)$/.test(item[0]) ||
        !item.slice(1, 6).every(Number.isSafeInteger) || Math.abs(item[1]) > 100000000 ||
        Math.abs(item[2]) > 100000000 || Math.abs(item[3]) > 10000000 ||
        item[4] < (roofOnly ? 0 : 1) || item[4] > MAX_LEVELS || item[5] < 0 || item[5] >= 2 ** item[4]) {
      throw new Error('Invalid upper-floor record');
    }
    const walls: Wall[] = [], seen = new Set<string>();
    if (item.length >= 7) {
      if (!Array.isArray(item[6])) throw new Error('Invalid upper-floor walls');
      for (const wall of item[6]) {
        if (!Array.isArray(wall) || wall.length !== 3 || !Number.isInteger(wall[0]) || wall[0] < 1 || wall[0] > item[4] ||
            typeof wall[1] !== 'string' || !/^-?\d+,-?\d+:-?\d+,-?\d+$/.test(wall[1]) ||
            ![1, 2, 3].includes(wall[2]) || seen.has(`${wall[0]}:${wall[1]}`)) throw new Error('Invalid upper-floor wall');
        seen.add(`${wall[0]}:${wall[1]}`);
        walls.push([wall[0], wall[1], wall[2]]);
      }
    }
    const site: Site = [item[0], item[1], item[2], item[3], item[4], item[5], walls, item[7] === true];
    if (keys.has(siteKey(site))) throw new Error('Duplicate upper-floor record');
    keys.add(siteKey(site));
    return site;
  });
}

function virtualKey(source: FloorSource): string {
  const first = source.footprint.outer[0];
  return `${source.id}#${Math.round(first.x * 100)},${Math.round(first.z * 100)}`;
}

function generateSite(source: FloorSource, seed: number): { site: Site; result: 'created' | 'created-roof' } | undefined {
  if (source.max - source.min > 0.6) return;
  const xs = source.footprint.outer.map(point => point.x), zs = source.footprint.outer.map(point => point.z);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const random = seededRandom(seed);
  const pick = (accept: (x: number, z: number) => boolean): Point | undefined => {
    for (let attempt = 0; attempt < 48; attempt++) {
      const x = Math.round((minX + random() * (maxX - minX)) * 2) / 2;
      const z = Math.round((minZ + random() * (maxZ - minZ)) * 2) / 2;
      if (accept(x, z)) return { x, z };
    }
  };
  const position = pick((x, z) => shaftFits(source.footprint, x, z));
  if (!position) {
    const spot = pick((x, z) => inside({ x, z }, source.footprint));
    if (!spot) return;
    return {
      result: 'created-roof',
      site: [source.id, Math.round(spot.x * 100), Math.round(spot.z * 100), Math.round(source.max * 100), 0, 0, [], true]
    };
  }

  // Taller buildings are the big ones: the floor count grows with the footprint area.
  const levels = upperLevels(footprintArea(source.footprint), random());
  const site: Site = [
    source.id, Math.round(position.x * 100), Math.round(position.z * 100),
    Math.round(source.max * 100), levels, (1 << levels) - 1, [], true
  ];
  const windowRate = buildingStyle(source.seed).windowRate;
  for (let level = 1; level <= levels; level++) {
    const parts = proceduralWallParts(levelEdges(source, site, level), (seed ^ Math.imul(level, 0x9e3779b9)) >>> 0,
      undefined, undefined, { windowRate, multipleDoors: false });
    for (const [key, part] of parts) site[6].push([level, key, part]);
  }
  return { site, result: 'created' };
}

export class UpperFloors {
  private sites: Site[] = [];
  private sitesById = new Map<string, Site[]>();
  private readonly active = new Map<string, Active>();
  // Layouts derived from the building seed; they are only stored once the player changes them.
  private readonly generated = new Map<string, { elevation: number; site?: Site }>();
  private nearby: FloorSource[] = [];
  private focus?: Point;
  // Bumped whenever a building gains a layout, so buildings waiting on a neighbour can be rebuilt.
  private layout = 0;
  private resolver?: (id: string, x: number, z: number) => FloorSource | undefined;
  warning = '';

  constructor(private readonly scene: THREE.Scene, private readonly storage: Storage) {
    const text = storage.getItem(STORAGE_KEY);
    this.setSites(text === null ? [] : readSites(text));
  }

  private setSites(sites: Site[]): void {
    this.sites = sites;
    this.layout++;
    this.sitesById.clear();
    for (const site of sites) this.sitesById.set(site[0], [...this.sitesById.get(site[0]) ?? [], site]);
  }

  private saved(source: FloorSource): Site | undefined {
    return this.sitesById.get(source.id)?.find(site => inside({ x: site[1] / 100, z: site[2] / 100 }, source.footprint));
  }

  private siteFor(source: FloorSource): Site | undefined {
    return this.saved(source) ?? this.generated.get(virtualKey(source))?.site;
  }

  generateProcedural(source: FloorSource, seed: number): 'created' | 'created-roof' | 'exists' | 'no-fit' {
    if (this.saved(source)) return 'exists';
    const generated = generateSite(source, seed);
    if (!generated) return 'no-fit';
    this.save(generated.site);
    return generated.result;
  }

  private edgesOf(active: Active, level: number): Edge[] {
    let edges = active.edges.get(level);
    if (!edges) { edges = levelEdges(active.source, active.site, level); active.edges.set(level, edges); }
    return edges;
  }

  // Upper-level walls shared with a neighbour of lower id (up to its own height) are left to that neighbour.
  // `waiting` is true while such a neighbour has no layout yet, so the result must be recomputed later.
  private yielded(source: FloorSource, site: Site): { hidden: Set<string>; waiting: boolean } {
    const hidden = new Set<string>();
    if (site[4] < 1) return { hidden, waiting: false };
    const { minX, maxX, minZ, maxZ } = footprintBounds(source.footprint);
    let waiting = false;
    const neighbors: { levels: number; rings: Point[][] }[] = [];
    for (const other of this.nearby) {
      if (other.id >= source.id) continue;
      const box = footprintBounds(other.footprint);
      if (box.maxX < minX - 0.3 || box.minX > maxX + 0.3 || box.maxZ < minZ - 0.3 || box.minZ > maxZ + 0.3) continue;
      const known = this.saved(other) ?? this.generated.get(virtualKey(other))?.site;
      if (!known && !this.generated.has(virtualKey(other))) waiting = true;
      if (known && known[4] > 0) neighbors.push({ levels: known[4], rings: [other.footprint.outer, ...other.footprint.holes] });
    }
    for (let level = 1; level <= site[4]; level++) {
      const rings = neighbors.filter(item => item.levels >= level).flatMap(item => item.rings);
      if (!rings.length) continue;
      for (const edge of levelEdges(source, site, level)) {
        if (sharedFraction(edge.a, edge.b, rings) >= SHARED_WALL) hidden.add(`${level}:${edge.key}`);
      }
    }
    return { hidden, waiting };
  }

  // Layouts are generated for `nearby` buildings. Beyond the detail radius of `focus` a building is merged into a few
  // meshes, and close up only the levels within vertical reach (`focus.y`) stay individually editable.
  sync(resolve: (id: string, x: number, z: number) => FloorSource | undefined, nearby: FloorSource[] = this.nearby,
    focus: Focus | undefined = this.focus): void {
    this.resolver = resolve;
    this.nearby = nearby;
    this.focus = focus;
    const entries: { site: Site; source: FloorSource }[] = [];
    for (const site of this.sites) {
      const source = resolve(site[0], site[1] / 100, site[2] / 100);
      if (source) entries.push({ site, source });
    }
    let budget = GENERATION_BUDGET;
    for (const source of nearby) {
      if (this.saved(source)) continue;
      const key = virtualKey(source), elevation = Math.round(source.max * 100);
      let entry = this.generated.get(key);
      if (!entry || entry.elevation !== elevation) {
        if (budget-- <= 0) continue;
        entry = { elevation, site: generateSite(source, source.seed)?.site };
        this.generated.set(key, entry);
        this.layout++;
      }
      if (entry.site) entries.push({ site: entry.site, source });
    }
    const wanted = new Set<string>();
    let warning = '', rebuilt = 0;
    for (const { site, source } of entries) {
      const key = siteKey(site);
      const current = this.active.get(key);
      const distance = focus ? distanceTo(source.footprint, focus) : 0;
      const detailed = current?.detailed ? distance <= DETAIL_RELEASE : distance <= DETAIL_RADIUS;
      const reach = detailed ? reachableLevels(site, focus?.y) : '';
      if (current && current.site === site && current.source.version === source.version &&
          current.detailed === detailed && current.reach === reach && !(current.waiting && current.layout !== this.layout)) {
        wanted.add(key);
        continue;
      }
      if (Math.abs(source.max - site[3] / 100) > 0.6 ||
          (site[4] > 0 && !shaftFits(source.footprint, site[1] / 100, site[2] / 100))) {
        warning = 'A saved upper floor no longer fits its source building; its data was retained.';
        continue;
      }
      wanted.add(key);
      // Rebuilding is bounded per call, except for changes the player just made.
      if (current && rebuilt >= GENERATION_BUDGET && current.site === site) continue;
      rebuilt++;
      this.remove(key);
      const { hidden, waiting } = this.yielded(source, site);
      let group = new THREE.Group();
      group.name = 'upper-floors';
      if (site[4] > 0) {
        const floorMaterial = createSurfaceMaterial({
          color: buildingPalette(source.seed, 0, source.appearance).wall, side: THREE.DoubleSide, shadowSide: THREE.BackSide
        }, 'stone');
        let stairsMaterial: THREE.Material | undefined;
        for (let level = 1; level <= site[4]; level++) {
          group.add(renderFloor(source, site, level, floorMaterial));
          if (site[5] & (1 << (level - 1))) {
            stairsMaterial ??= createSurfaceMaterial({
              color: buildingPalette(source.seed, 0, source.appearance).floor, side: THREE.DoubleSide, shadowSide: THREE.BackSide
            }, 'wood');
            group.add(renderStairs(site, level, stairsMaterial));
          }
          const edges = levelEdges(source, site, level);
          for (const [, key, part] of site[6].filter(wall => wall[0] === level)) {
            if (hidden.has(`${level}:${key}`)) continue;
            const edge = edges.find(candidate => candidate.key === key);
            if (!edge || (part !== 1 && Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z) < 2)) {
              warning = 'A saved upper-floor wall no longer matches its OSM footprint; its data was retained.';
              continue;
            }
            group.add(renderWall(source, site, level, edge, part));
          }
        }
      }
      if (site[7]) group.add(renderRoof(source, site));
      if (!detailed) {
        const baked = bake(group, 'upper-floors-baked');
        disposeTree(group);
        group = baked;
      } else if (reach !== 'all') {
        // Levels beyond the build reach cannot be aimed at, so they are merged into one mesh.
        const far = group.children.filter(child => !reach.split(',').includes(String(child.userData.upper?.level)));
        if (far.length) {
          const holder = new THREE.Group();
          holder.add(...far);
          const baked = bake(holder, 'upper-floors-baked');
          disposeTree(holder);
          group.add(baked);
        }
      }
      this.scene.add(group);
      this.active.set(key, { site, source, group, detailed, reach, waiting, layout: this.layout, edges: new Map() });
    }
    for (const key of this.active.keys()) if (!wanted.has(key)) this.remove(key);
    this.warning = warning;
  }

  private remove(key: string): void {
    const active = this.active.get(key);
    if (!active) return;
    this.scene.remove(active.group);
    disposeTree(active.group);
    this.active.delete(key);
  }

  private save(site: Site): void {
    const key = siteKey(site), sites = this.sites.filter(item => siteKey(item) !== key);
    sites.push(site);
    this.storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, sites }));
    this.setSites(sites);
    if (this.resolver) this.sync(this.resolver);
  }

  intersect(ray: THREE.Raycaster): { source: FloorSource; level: number; edge?: string; point: THREE.Vector3; distance: number } | undefined {
    // Merged (baked) parts are out of build reach and carry no selection data.
    for (const hit of ray.intersectObjects([...this.active.values()].filter(item => item.detailed).map(item => item.group), true)) {
      let node: THREE.Object3D | null = hit.object;
      while (node && !node.userData.upper) node = node.parent;
      const data: { key: string; level: number; edge?: string } | undefined = node?.userData.upper;
      if (!data) continue;
      const active = this.active.get(data.key);
      if (!active) throw new Error('Upper-floor selection is out of sync');
      return { source: active.source, level: data.level, edge: data.edge, point: hit.point, distance: hit.distance };
    }
  }

  plan(source: FloorSource, level: number, tool: 'floor' | 'stairs' | WallTool, point: Point,
    player?: { x: number; z: number; foot: number }, selectedEdge?: string): ConstructionPlan {
    let site = this.siteFor(source);
    if (!site) {
      if (tool !== 'floor' || level !== 0) throw new ConstructionError('Build an upper floor first.');
      if (source.max - source.min > 0.6) throw new ConstructionError('The ground floor is too uneven for an upper floor.');
      const x = source.id.startsWith('player:') ? Number(source.id.slice(7).split(',')[0]) / 100 : Math.round(point.x * 2) / 2;
      const z = source.id.startsWith('player:') ? Number(source.id.slice(7).split(',')[1]) / 100 : Math.round(point.z * 2) / 2;
      if (!shaftFits(source.footprint, x, z)) throw new ConstructionError('Aim inside a clear area at least 3.8 by 5 m for the stairwell.');
      site = [source.id, Math.round(x * 100), Math.round(z * 100), Math.round(source.max * 100), 0, 0, [], false];
    }
    if (Math.abs(source.max - site[3] / 100) > 0.6 || !shaftFits(source.footprint, site[1] / 100, site[2] / 100)) {
      throw new ConstructionError('This upper floor no longer fits its source building.');
    }
    if (tool !== 'floor' && tool !== 'stairs') {
      if (level < 1 || level > site[4]) throw new ConstructionError('Aim at an upper floor.');
      const edges = levelEdges(source, site, level);
      const edge = selectedEdge ? edges.find(candidate => candidate.key === selectedEdge) : edges.reduce<Edge | undefined>(
        (best, candidate) => !best || edgeDistance(point, candidate.a, candidate.b) < edgeDistance(point, best.a, best.b) ? candidate : best, undefined);
      if (!edge || (!selectedEdge && edgeDistance(point, edge.a, edge.b) > 1.5)) throw new ConstructionError('Aim closer to an edge of the upper floor.');
      const current = site[6].find(wall => wall[0] === level && wall[1] === edge.key);
      if (tool !== 'wall' && !current) throw new ConstructionError('Place a wall on this side first.');
      if (tool !== 'wall' && Math.hypot(edge.b.x - edge.a.x, edge.b.z - edge.a.z) < 2) throw new ConstructionError('This side is too short for an opening.');
      if (tool !== 'wall' && player && Math.hypot(player.x - (edge.a.x + edge.b.x) / 2, player.z - (edge.a.z + edge.b.z) / 2) > 10) {
        throw new ConstructionError('Move within 10 m of the center of this side to add an opening.');
      }
      const part = tool === 'wall' ? 1 : tool === 'door' ? 2 : 3;
      const base = site[3] / 100 + level * RISE, top = base + WALL_HEIGHT;
      if (player && player.foot + 1.7 > base && player.foot < top && edgeCollides(edge, part, player, 0.6)) {
        throw new ConstructionError('Move away from this wall before editing it.');
      }
      const next: Site = [...site]; next[6] = [...site[6].filter(wall => wall[0] !== level || wall[1] !== edge.key), [level, edge.key, part]];
      const original = this.active.get(siteKey(site))?.group.children.find(child =>
        child.userData.upper?.level === level && child.userData.upper?.edge === edge.key);
      return {
        key: `upper-wall:${siteKey(next)}:${level}:${edge.key}:${part}:${source.version}`,
        original,
        render: mat => renderWall(source, next, level, edge, part, mat),
        commit: () => this.save(next)
      };
    }
    if (tool === 'floor') {
      if (level !== site[4]) throw new ConstructionError('Aim at the highest floor to add another.');
      if (site[4] >= MAX_LEVELS) throw new ConstructionError(`This building already has ${MAX_LEVELS} upper floors.`);
      const next: Site = [...site]; next[4]++;
      return {
        key: `upper:${siteKey(next)}:${next[4]}:${source.version}`,
        render: mat => renderFloorPreview(source, next, next[4], mat),
        commit: () => this.save(next)
      };
    }
    const target = level === 0 ? 1 : level;
    if (target > site[4]) throw new ConstructionError('Build the upper floor before its stairs.');
    if (site[5] & (1 << (target - 1))) throw new ConstructionError('This floor already has stairs.');
    const next: Site = [...site]; next[5] |= 1 << (target - 1);
    return {
      key: `stairs:${siteKey(next)}:${target}:${source.version}`,
      render: mat => renderStairs(next, target, mat),
      commit: () => this.save(next)
    };
  }

  walkHeight(x: number, z: number, current: number, ground: number): number | undefined {
    const stairs: number[] = [], floors: number[] = [];
    for (const { site, source } of this.active.values()) {
      if (distanceTo(source.footprint, { x, z }) > 0 || !inside({ x, z }, source.footprint)) continue;
      const dx = x - site[1] / 100, dz = z - site[2] / 100, base = site[3] / 100;
      const inShaft = Math.abs(dx) < HALF_WIDTH && Math.abs(dz) < HALF_LENGTH;
      if (!inShaft) for (let level = 1; level <= site[4]; level++) floors.push(base + level * RISE);
      for (let level = 1; level <= site[4]; level++) {
        if (!(site[5] & (1 << (level - 1))) || Math.abs(dx - (level % 2 ? -LANE : LANE)) > STAIR_WIDTH / 2 || Math.abs(dz) > HALF_LENGTH) continue;
        const t = (level % 2 ? dz + HALF_LENGTH : HALF_LENGTH - dz) / (HALF_LENGTH * 2);
        const step = Math.min(STEPS - 1, Math.floor(t * STEPS));
        stairs.push(base + (level - 1 + (step + 1) / STEPS) * RISE);
      }
    }
    const reachable = stairs.filter(height => Math.abs(height - current) <= 0.55).sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
    if (reachable.length) return reachable[0];
    const supported = [ground, ...floors].filter(height => Math.abs(height - current) <= 0.55)
      .sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
    if (supported.length) return supported[0];
    if (Math.abs(current - ground) <= 1) return ground;
    return undefined;
  }

  collides(x: number, z: number, foot: number): boolean {
    for (const active of this.active.values()) {
      const { site, source } = active;
      if (!site[6].length || distanceTo(source.footprint, { x, z }) > 1) continue;
      for (const [level, key, part] of site[6]) {
        const base = site[3] / 100 + level * RISE, top = base + WALL_HEIGHT;
        if (foot + 1.7 <= base || foot >= top - 0.01) continue;
        const edge = this.edgesOf(active, level).find(candidate => candidate.key === key);
        if (edge && edgeCollides(edge, part, { x, z }, 0.6)) return true;
      }
    }
    return false;
  }
}
