import { describe, expect, it } from 'vitest';
import { naturalizeWaterway } from '../src/rivers';
import { parseLinearFeatures } from '../src/linear-features';
import { toWorld } from '../src/geo';

const straight = (length: number, steps = 3) => Array.from({ length: steps }, (_, i) => ({ x: i * length / (steps - 1), z: 0 }));

describe('natural waterways', () => {
  it('keeps the ends in place, is deterministic and differs per way', () => {
    const line = straight(600);
    const river = naturalizeWaterway(line, 123456, 12);
    expect(river.points[0]).toEqual(line[0]);
    expect(river.points[river.points.length - 1].x).toBeCloseTo(600);
    expect(river.points[river.points.length - 1].z).toBeCloseTo(0);
    expect(naturalizeWaterway(line, 123456, 12)).toEqual(river);
    expect(naturalizeWaterway(line, 987654, 12).points.map(point => point.z)).not.toEqual(river.points.map(point => point.z));
    expect(river.widths).toHaveLength(river.points.length);
  });

  it('meanders on both sides of a straight way, within a bounded distance, and is no longer straight', () => {
    const river = naturalizeWaterway(straight(800), 42, 12);
    const offsets = river.points.map(point => point.z);
    expect(Math.max(...offsets)).toBeGreaterThan(2);
    expect(Math.min(...offsets)).toBeLessThan(-2);
    expect(Math.max(...offsets.map(Math.abs))).toBeLessThan(12 * 0.5 * 1.05);
    let length = 0;
    for (let i = 1; i < river.points.length; i++) length += Math.hypot(river.points[i].x - river.points[i - 1].x, river.points[i].z - river.points[i - 1].z);
    expect(length).toBeGreaterThan(800 * 1.005);
    // Fades out at both ends so connected ways still meet.
    expect(Math.abs(river.points[1].z)).toBeLessThan(0.5);
  });

  it('rounds sharp corners without cutting across them or turning abruptly', () => {
    const corner = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }];
    const result = naturalizeWaterway(corner, 7, 6);
    const turn = (i: number) => {
      const a = Math.atan2(result.points[i].z - result.points[i - 1].z, result.points[i].x - result.points[i - 1].x);
      const b = Math.atan2(result.points[i + 1].z - result.points[i].z, result.points[i + 1].x - result.points[i].x);
      return Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
    };
    const worst = Math.max(...result.points.slice(1, -1).map((_, i) => turn(i + 1)));
    expect(worst).toBeLessThan(0.5);
    expect(Math.min(...result.points.map(point => Math.hypot(point.x - 100, point.z)))).toBeLessThan(15);
    expect(result.points.some(point => point.x > 0 && point.x < 100 && Math.abs(point.z) > 0.5)).toBe(true);
  });

  it('varies the width slowly, never too far from the mapped width', () => {
    const river = naturalizeWaterway(straight(900), 5, 12);
    expect(Math.min(...river.widths)).toBeGreaterThan(12 * 0.8);
    expect(Math.max(...river.widths)).toBeLessThan(12 * 1.2);
    expect(Math.max(...river.widths) - Math.min(...river.widths)).toBeGreaterThan(1);
    for (let i = 1; i < river.widths.length; i++) expect(Math.abs(river.widths[i] - river.widths[i - 1])).toBeLessThan(0.8);
  });

  it('leaves very short ways alone and applies only to waterways when parsing', () => {
    const short = straight(10);
    expect(naturalizeWaterway(short, 1, 12)).toEqual({ points: short, widths: [12, 12, 12] });
    const a = { lat: 44.6191, lon: 4.3900 }, b = { lat: 44.6191, lon: 4.3920 };
    const [water, road] = parseLinearFeatures({ elements: [
      { type: 'way', id: 77, tags: { waterway: 'river' }, geometry: [a, b] },
      { type: 'way', id: 78, tags: { highway: 'residential' }, geometry: [a, b] }
    ] });
    expect(water.points.length).toBeGreaterThan(5);
    expect(water.widths).toHaveLength(water.points.length);
    expect(water.width).toBe(12);
    expect(water.points[0]).toEqual(toWorld(a.lat, a.lon));
    expect(road.points).toEqual([toWorld(a.lat, a.lon), toWorld(b.lat, b.lon)]);
    expect(road.widths).toBeUndefined();
  });
});
