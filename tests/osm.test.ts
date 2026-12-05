import { describe, expect, it } from 'vitest';
import { collides, toWorld } from '../src/geo';
import { BuildingIndex, parseBuildings } from '../src/osm';

const a = { lat: 44.6190, lon: 4.3900 };
const b = { lat: 44.6190, lon: 4.3910 };
const c = { lat: 44.6200, lon: 4.3910 };
const d = { lat: 44.6200, lon: 4.3900 };
const e = { lat: 44.6193, lon: 4.3903 };
const f = { lat: 44.6193, lon: 4.3907 };
const g = { lat: 44.6197, lon: 4.3907 };
const h = { lat: 44.6197, lon: 4.3903 };

describe('OSM building footprints', () => {
  it('joins reversed relation members, preserves courtyards, and deduplicates member ways', () => {
    const buildings = parseBuildings({ elements: [
      { type: 'way', id: 1, geometry: [a, b, c, d, a] },
      { type: 'relation', id: 2, tags: { building: 'yes', 'building:levels': '4' }, members: [
        { type: 'way', ref: 1, role: 'outer', geometry: [a, b, c] },
        { type: 'way', ref: 3, role: 'outer', geometry: [a, d, c] },
        { type: 'way', ref: 4, role: 'inner', geometry: [e, f, g, h, e] }
      ] }
    ] });
    expect(buildings).toHaveLength(1);
    expect(buildings[0].height).toBe(12);
    const footprint = buildings[0].footprints[0];
    expect(footprint.holes).toHaveLength(1);
    expect(collides(toWorld(44.6195, 4.3905), footprint.outer, 0.6, footprint.holes)).toBe(false);
    expect(collides(toWorld(44.6191, 4.3905), footprint.outer, 0.6, footprint.holes)).toBe(true);
    expect(collides(toWorld(e.lat, e.lon), footprint.outer, 0.6, footprint.holes)).toBe(true);
  });

  it('rejects incomplete relations rather than pretending collision data is complete', () => {
    expect(() => parseBuildings({ elements: [{ type: 'relation', id: 2, members: [
      { type: 'way', ref: 1, role: 'outer', geometry: [a, b] }
    ] }] })).toThrow('Incomplete multipolygon');
    expect(() => parseBuildings({ elements: [], remark: 'runtime error: timed out' })).toThrow('timed out');
  });

  it('retains valid mapped building and roof colors without accepting arbitrary color strings', () => {
    const buildings = parseBuildings({ elements: [
      { type: 'way', id: 1, tags: { building: 'yes', 'building:colour': '#A1b2C3', 'roof:colour': '#995533', 'roof:shape': 'gabled' }, geometry: [a, b, c, d, a] },
      { type: 'way', id: 2, tags: { building: 'yes', 'building:colour': 'not-a-color' }, geometry: [a, b, c, d, a] },
      { type: 'way', id: 3, tags: { building: 'yes', 'building:material': 'brick' }, geometry: [a, b, c, d, a] }
    ] });
    expect(buildings[0].appearance).toEqual({ wallColor: '#A1b2C3', roofColor: '#995533', roofShape: 'gable' });
    expect(buildings[1].appearance).toBeUndefined();
    expect(buildings[2].appearance?.wallColor).toBe('#a65c4a');
  });

  it('indexes exact footprint collisions including courtyards, cell edges and clipped large buildings', () => {
    const ring = (minX: number, minZ: number, maxX: number, maxZ: number) => [
      { x: minX, z: minZ }, { x: maxX, z: minZ }, { x: maxX, z: maxZ }, { x: minX, z: maxZ }
    ];
    const buildings = [
      { id: 'courtyard', height: 9, footprints: [{ outer: ring(-140, -140, 140, 140), holes: [ring(-50, -50, 50, 50)] }] },
      { id: 'edge', height: 9, footprints: [{ outer: ring(260, 100, 400, 200), holes: [] }] },
      { id: 'small', height: 9, footprints: [{ outer: ring(-258, 160, -250, 170), holes: [] }] }
    ];
    const index = new BuildingIndex(buildings, { minX: -300, maxX: 300, minZ: -300, maxZ: 300 });
    expect(index.collides({ x: 0, z: 0 }, 3)).toBe(false);
    expect(index.collides({ x: 49, z: 0 }, 3)).toBe(true);
    expect(index.collides({ x: 258, z: 150 }, 3)).toBe(true);
    for (let x = -299; x <= 299; x += 7) for (let z = -299; z <= 299; z += 11) {
      for (const radius of [0.6, 3]) {
        const point = { x, z };
        const expected = buildings.some(building => building.footprints.some(footprint =>
          collides(point, footprint.outer, radius, footprint.holes)));
        expect(index.collides(point, radius)).toBe(expected);
      }
    }
  });
});
