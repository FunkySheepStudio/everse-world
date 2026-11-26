import { describe, expect, it } from 'vitest';
import { cleanWays, sharedVertices, type RawWay } from '../src/junctions';
import { naturalizeWaterway } from '../src/rivers';
import { parseLinearFeatures } from '../src/linear-features';
import { toWorld } from '../src/geo';

const way = (kind: RawWay['kind'], width: number, id: number, ...points: [number, number][]): RawWay => ({ kind, width, id, points: points.map(([x, z]) => ({ x, z })) });

describe('cleaning OSM networks', () => {
  it('merges near-coincident nodes of different ways into one exact node and drops duplicate vertices', () => {
    const a = way('road', 5, 1, [0, 0], [0.1, 0.05], [50, 0], [100, 0]);
    const b = way('road', 5, 2, [50.4, -0.3], [50.5, -40]);
    cleanWays([a, b]);
    expect(a.points).toHaveLength(3);
    expect(a.points[1]).toEqual(b.points[0]);
    expect(Math.abs(a.points[1].x - 50.2)).toBeLessThan(0.5);
    expect(sharedVertices([a, b])).toEqual([[1], [0]]);
  });

  it('connects a loose end to the way beside it by inserting a node on its centreline', () => {
    const road = way('road', 5, 1, [0, 0], [100, 0]);
    const path = way('path', 1.5, 2, [50, 3.2], [50, 40]);
    cleanWays([road, path]);
    expect(road.points).toHaveLength(3);
    expect(road.points[1]).toEqual({ x: 50, z: 0 });
    expect(path.points[0]).toEqual(road.points[1]);
    expect(sharedVertices([road, path])).toEqual([[1], [0]]);
  });

  it('snaps to an existing vertex when the end is close to it, and shares one node between ends meeting at the same spot', () => {
    const road = way('road', 5, 1, [0, 0], [50, 0], [100, 0]);
    const near = way('path', 1.5, 2, [50.9, 2.5], [50, 40]);
    const left = way('path', 1.5, 3, [20, 2], [20, 30]), right = way('path', 1.5, 4, [20.2, -1.5], [20, -30]);
    cleanWays([road, near, left, right]);
    expect(near.points[0]).toEqual({ x: 50, z: 0 });
    expect(road.points).toHaveLength(4);
    expect(left.points[0]).toEqual(right.points[0]);
    expect(road.points[1]).toEqual(left.points[0]);
  });

  it('leaves distant ends alone, and never connects water to roads', () => {
    const road = way('road', 5, 1, [0, 0], [100, 0]);
    const far = way('path', 1.5, 2, [50, 12], [50, 40]);
    const stream = way('water', 3, 3, [30, 2], [30, 60]);
    cleanWays([road, far, stream]);
    expect(far.points[0]).toEqual({ x: 50, z: 12 });
    expect(stream.points[0]).toEqual({ x: 30, z: 2 });
    expect(road.points).toHaveLength(2);
  });

  it('connects a stream ending inside a river to the river centreline', () => {
    const river = way('water', 12, 1, [0, 0], [200, 0]);
    const stream = way('water', 3, 2, [80, 25], [80, 4]);
    cleanWays([river, stream]);
    expect(stream.points[1]).toEqual({ x: 80, z: 0 });
    expect(river.points[1]).toEqual({ x: 80, z: 0 });
  });
});

describe('rivers at junctions', () => {
  it('keeps the river exactly on its junction node while it meanders elsewhere', () => {
    const line = [{ x: 0, z: 0 }, { x: 300, z: 0 }, { x: 600, z: 0 }];
    const free = naturalizeWaterway(line, 31, 12);
    const pinned = naturalizeWaterway(line, 31, 12, [1]);
    const near = (points: { x: number; z: number }[]) => points.filter(point => Math.abs(point.x - 300) < 3);
    expect(Math.max(...near(pinned.points).map(point => Math.abs(point.z)))).toBeLessThan(0.45);
    expect(pinned.points.some(point => Math.abs(point.x - 300) < 1e-6 && Math.abs(point.z) < 1e-6)).toBe(true);
    expect(Math.max(...pinned.points.map(point => Math.abs(point.z)))).toBeGreaterThan(2);
    expect(free.points).not.toEqual(pinned.points);
    // Far from the pin the meanders are untouched.
    const far = (points: { x: number; z: number }[]) => points.filter(point => Math.abs(point.x - 300) > 60).map(point => point.z);
    expect(far(pinned.points)).toEqual(far(free.points));
  });

  it('parses a tributary that ends beside a river so that both meet at the same point', () => {
    const lat = 44.6191;
    const river = [{ lat, lon: 4.3900 }, { lat, lon: 4.3930 }];
    const stream = [{ lat: lat + 0.0003, lon: 4.3915 }, { lat: lat + 0.000012, lon: 4.3915 }];
    const features = parseLinearFeatures({ elements: [
      { type: 'way', id: 501, tags: { waterway: 'river' }, geometry: river },
      { type: 'way', id: 502, tags: { waterway: 'stream' }, geometry: stream }
    ] });
    const end = features[1].points[features[1].points.length - 1];
    expect(features[0].points.some(point => Math.hypot(point.x - end.x, point.z - end.z) < 1e-6)).toBe(true);
    const original = toWorld(stream[1].lat, stream[1].lon);
    expect(Math.hypot(original.x - end.x, original.z - end.z)).toBeGreaterThan(0.5);
  });

  it('ignores mapped sidewalks and crossings', () => {
    const geometry = [{ lat: 44.6191, lon: 4.3900 }, { lat: 44.6191, lon: 4.3905 }];
    const features = parseLinearFeatures({ elements: [
      { type: 'way', id: 1, tags: { highway: 'footway', footway: 'sidewalk' }, geometry },
      { type: 'way', id: 2, tags: { highway: 'footway', footway: 'crossing' }, geometry },
      { type: 'way', id: 3, tags: { highway: 'footway' }, geometry }
    ] });
    expect(features).toHaveLength(1);
  });
});
