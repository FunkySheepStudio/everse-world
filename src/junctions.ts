import type { Point } from './geo';
import type { LinearKind } from './linear-features';

export type RawWay = { kind: LinearKind; width: number; points: Point[]; id: number };

// Vertices of different ways closer than this are the same junction, as OSM mappers intended.
export const SNAP = 1;
const CELL = 24;
const DUPLICATE = 0.3;

const groupOf = (way: RawWay) => way.kind === 'water' ? 'water' : 'land';
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

export function nodeKey(point: Point): string {
  return `${Math.round(point.x * 50)},${Math.round(point.z * 50)}`;
}

function removeDuplicates(ways: RawWay[]): void {
  for (const way of ways) {
    const kept = way.points.filter((point, i) => i === 0 || distance(point, way.points[i - 1]) >= DUPLICATE);
    if (kept.length >= 2) way.points = kept;
  }
}

// Overlapping nodes: OSM data often holds several vertices a few decimetres apart where ways meet (digitising noise,
// ways drawn on top of each other). Rendered as is, each of them becomes its own corner and cap, and the overlaps show
// as seams. Vertices of different ways within SNAP are merged into one node at their centroid.
function mergeNearNodes(ways: RawWay[]): void {
  const vertices: { way: number; index: number; point: Point }[] = [];
  ways.forEach((way, w) => way.points.forEach((point, index) => vertices.push({ way: w, index, point })));
  const grid = new Map<string, number[]>();
  vertices.forEach((vertex, i) => {
    const key = `${Math.floor(vertex.point.x / CELL)},${Math.floor(vertex.point.z / CELL)}`;
    const cell = grid.get(key) ?? [];
    cell.push(i);
    grid.set(key, cell);
  });
  const parent = vertices.map((_, i) => i);
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]));
  vertices.forEach((vertex, i) => {
    const cx = Math.floor(vertex.point.x / CELL), cz = Math.floor(vertex.point.z / CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of grid.get(`${cx + dx},${cz + dz}`) ?? []) {
        if (j <= i || vertices[j].way === vertex.way || distance(vertex.point, vertices[j].point) > SNAP) continue;
        parent[find(i)] = find(j);
      }
    }
  });
  const clusters = new Map<number, number[]>();
  vertices.forEach((_, i) => {
    const root = find(i), cluster = clusters.get(root) ?? [];
    cluster.push(i);
    clusters.set(root, cluster);
  });
  for (const cluster of clusters.values()) {
    if (cluster.length < 2) continue;
    const center = {
      x: cluster.reduce((sum, i) => sum + vertices[i].point.x, 0) / cluster.length,
      z: cluster.reduce((sum, i) => sum + vertices[i].point.z, 0) / cluster.length
    };
    // Cluster members share one coordinate object value, so every way meets exactly at the same position.
    for (const i of cluster) ways[vertices[i].way].points[vertices[i].index] = { x: center.x, z: center.z };
  }
}

// Ways that end next to another way without sharing a node (a path stopping 2 m from a road, a stream ending inside a
// river's banks) are connected: the end is moved onto the other way's centreline and a node is inserted there.
function connectEndpoints(ways: RawWay[]): void {
  const segments: { way: number; index: number }[] = [];
  const grid = new Map<string, number[]>();
  ways.forEach((way, w) => {
    const reach = way.width / 2 + 8;
    for (let i = 1; i < way.points.length; i++) {
      const a = way.points[i - 1], b = way.points[i], id = segments.length;
      segments.push({ way: w, index: i - 1 });
      for (let x = Math.floor((Math.min(a.x, b.x) - reach) / CELL); x <= Math.floor((Math.max(a.x, b.x) + reach) / CELL); x++) {
        for (let z = Math.floor((Math.min(a.z, b.z) - reach) / CELL); z <= Math.floor((Math.max(a.z, b.z) + reach) / CELL); z++) {
          const key = `${x},${z}`, cell = grid.get(key) ?? [];
          cell.push(id);
          grid.set(key, cell);
        }
      }
    }
  });
  const insertions = new Map<number, { index: number; t: number; point: Point }[]>();
  const moves: { way: number; end: 0 | 1; point: Point }[] = [];
  ways.forEach((way, w) => {
    if (way.points.length < 2) return;
    for (const end of [0, 1] as const) {
      const point = way.points[end ? way.points.length - 1 : 0];
      let best: { distance: number; segment: number; t: number; foot: Point } | undefined;
      const seen = new Set<number>();
      for (const id of grid.get(`${Math.floor(point.x / CELL)},${Math.floor(point.z / CELL)}`) ?? []) {
        if (seen.has(id) || segments[id].way === w) continue;
        seen.add(id);
        const other = ways[segments[id].way], a = other.points[segments[id].index], b = other.points[segments[id].index + 1];
        const dx = b.x - a.x, dz = b.z - a.z, length = dx * dx + dz * dz;
        if (!length) continue;
        const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / length));
        const foot = { x: a.x + dx * t, z: a.z + dz * t }, d = distance(point, foot);
        const tolerance = other.kind === 'water' ? other.width / 2 + 2 : Math.min(other.width / 2 + 1.5, 6);
        if (d <= tolerance && (!best || d < best.distance)) best = { distance: d, segment: id, t, foot };
      }
      // Already connected (a shared node), or nothing to connect to.
      if (!best || best.distance < 0.05) continue;
      const { way: otherWay, index } = segments[best.segment], other = ways[otherWay];
      const a = other.points[index], b = other.points[index + 1];
      if (distance(best.foot, a) < SNAP * 1.5) { moves.push({ way: w, end, point: { x: a.x, z: a.z } }); continue; }
      if (distance(best.foot, b) < SNAP * 1.5) { moves.push({ way: w, end, point: { x: b.x, z: b.z } }); continue; }
      const list = insertions.get(otherWay) ?? [];
      // Several ends meeting the same spot share one inserted node.
      let node = list.find(entry => entry.index === index && distance(entry.point, best!.foot) < 0.5);
      if (!node) { node = { index, t: best.t, point: best.foot }; list.push(node); }
      insertions.set(otherWay, list);
      moves.push({ way: w, end, point: { x: node.point.x, z: node.point.z } });
    }
  });
  for (const { way, end, point } of moves) ways[way].points[end ? ways[way].points.length - 1 : 0] = point;
  for (const [w, list] of insertions) {
    list.sort((a, b) => b.index - a.index || b.t - a.t);
    for (const { index, point } of list) ways[w].points.splice(index + 1, 0, { x: point.x, z: point.z });
  }
}

// Makes the ways of one OSM extract consistent in place: duplicate vertices removed, near-coincident nodes merged and
// loose ends connected. Roads and paths are cleaned together (they meet each other), water separately.
export function cleanWays(ways: RawWay[]): void {
  for (const group of ['land', 'water']) {
    const members = ways.filter(way => groupOf(way) === group);
    removeDuplicates(members);
    mergeNearNodes(members);
    connectEndpoints(members);
    removeDuplicates(members);
  }
}

// Indices of the vertices of each way that are shared with another way of the same group: junctions, which other code
// must keep exactly in place.
export function sharedVertices(ways: RawWay[]): number[][] {
  const owners = new Map<string, Set<number>>();
  const key = (way: RawWay, point: Point) => `${groupOf(way)}:${nodeKey(point)}`;
  ways.forEach((way, w) => way.points.forEach(point => {
    const set = owners.get(key(way, point)) ?? new Set<number>();
    set.add(w);
    owners.set(key(way, point), set);
  }));
  return ways.map(way => way.points.flatMap((point, i) => owners.get(key(way, point))!.size > 1 ? [i] : []));
}
