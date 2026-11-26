import { describe, expect, it } from 'vitest';
import { bounds, collides, geoToTile, hash, ORIGIN, tileToGeo, toWorld, worldToTile } from '../src/geo';

describe('world coordinates', () => {
  it('round-trips an Aubenas coordinate and locates its tile', () => {
    const t = geoToTile(ORIGIN.lat, ORIGIN.lon);
    const geo = tileToGeo(t.x, t.y);
    expect(geo.lat).toBeCloseTo(ORIGIN.lat, 8);
    expect(geo.lon).toBeCloseTo(ORIGIN.lon, 8);
    expect(worldToTile(0, 0)).toEqual({ x: Math.floor(t.x), y: Math.floor(t.y) });
    expect(toWorld(ORIGIN.lat, ORIGIN.lon)).toEqual({ x: 0, z: 0 });
    const [south, west, north, east] = bounds(worldToTile(0, 0));
    expect(south).toBeLessThan(ORIGIN.lat);
    expect(north).toBeGreaterThan(ORIGIN.lat);
    expect(west).toBeLessThan(ORIGIN.lon);
    expect(east).toBeGreaterThan(ORIGIN.lon);
  });
  it('produces stable and location-dependent seeds', () => {
    expect(hash(100, 200)).toBe(hash(100, 200));
    expect(hash(100, 200)).not.toBe(hash(101, 200));
  });
});

describe('building collision', () => {
  const polygon = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }];
  it('blocks the interior and a player radius near the edge', () => {
    expect(collides({ x: 5, z: 5 }, polygon, 0.6)).toBe(true);
    expect(collides({ x: -0.5, z: 5 }, polygon, 0.6)).toBe(true);
    expect(collides({ x: -1, z: 5 }, polygon, 0.6)).toBe(false);
  });
});
