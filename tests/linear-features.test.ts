import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { LinearNetwork, parseLinearFeatures, type TerrainGrid } from '../src/linear-features';
import { toWorld } from '../src/geo';

const a = { lat: 44.6191, lon: 4.3900 };
const b = { lat: 44.6191, lon: 4.3905 };

describe('OpenStreetMap linear features', () => {
  it('classifies ways, uses widths, deduplicates, and excludes bridges and tunnels', () => {
    const features = parseLinearFeatures({ elements: [
      { type: 'way', id: 1, tags: { highway: 'residential', width: '7 m' }, geometry: [a, b] },
      { type: 'way', id: 1, tags: { highway: 'residential' }, geometry: [a, b] },
      { type: 'way', id: 2, tags: { highway: 'path' }, geometry: [a, b] },
      { type: 'way', id: 3, tags: { waterway: 'stream' }, geometry: [a, b] },
      { type: 'way', id: 4, tags: { highway: 'primary', bridge: 'yes' }, geometry: [a, b] },
      { type: 'way', id: 5, tags: { waterway: 'stream', tunnel: 'culvert' }, geometry: [a, b] }
    ] });
    expect(features.map(feature => [feature.kind, feature.width])).toEqual([['road', 7], ['path', 1.5], ['water', 3]]);
    expect(features[0].points[0]).toEqual(toWorld(a.lat, a.lon));
    expect(() => parseLinearFeatures({ elements: [{ type: 'way', id: 1, tags: { highway: 'path' } }] })).toThrow('Incomplete linear feature');
    expect(() => parseLinearFeatures({ elements: [], remark: 'timed out' })).toThrow('timed out');
  });

  it('clips to the loaded neighborhood, follows terrain, and keeps vegetation clear', () => {
    const network = new LinearNetwork([
      { kind: 'road', width: 4, points: [{ x: -100, z: 0 }, { x: 100, z: 0 }] }
    ], { minX: -10, maxX: 10, minZ: -10, maxZ: 10 });
    expect(network.blocksVegetation(0, 4)).toBe(true);
    expect(network.blocksVegetation(0, 6)).toBe(false);
    expect(network.blocksVegetation(90, 0)).toBe(false);
    const grid: TerrainGrid = {
      origin: { x: -10, z: -10 }, step: 5, columns: 4, rows: 4,
      heights: (column, row) => {
        const x = -10 + column * 5, z = -10 + row * 5;
        return [100 + x + z, 105 + x + z, 105 + x + z, 110 + x + z];
      }
    };
    const geometry = network.geometries(grid).get('road')!;
    const vertices = geometry.getAttribute('position');
    expect(vertices.count).toBeGreaterThan(6);
    for (let i = 0; i < vertices.count; i++) {
      expect(vertices.getX(i)).toBeGreaterThanOrEqual(-10);
      expect(vertices.getX(i)).toBeLessThanOrEqual(10);
      expect(vertices.getY(i)).toBeCloseTo(100 + vertices.getX(i) + vertices.getZ(i) + 0.04, 4);
    }
    expect(() => network.geometries({ ...grid, heights: () => [NaN, 0, 0, 0] })).toThrow('Missing terrain elevation');
    geometry.dispose();
  });

  it('conforms every triangle to uneven terrain and fills the outside of bends', () => {
    const bounds = { minX: 0, minZ: 0, maxX: 30, maxZ: 30 };
    const grid: TerrainGrid = {
      origin: { x: 0, z: 0 }, step: 10, columns: 3, rows: 3,
      heights: (x, z) => {
        const h = (column: number, row: number) => ((column + row) % 2) * 12;
        return [h(x, z), h(x + 1, z), h(x, z + 1), h(x + 1, z + 1)];
      }
    };
    const network = new LinearNetwork([{
      kind: 'road', width: 4, points: [{ x: 1, z: 10 }, { x: 15, z: 10 }, { x: 15, z: 25 }]
    }], bounds);
    const geometry = network.geometries(grid).get('road')!;
    const vertices = geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i += 3) {
      const x = (vertices.getX(i) + vertices.getX(i + 1) + vertices.getX(i + 2)) / 3;
      const z = (vertices.getZ(i) + vertices.getZ(i + 1) + vertices.getZ(i + 2)) / 3;
      const y = (vertices.getY(i) + vertices.getY(i + 1) + vertices.getY(i + 2)) / 3;
      const column = Math.min(2, Math.floor(x / 10)), row = Math.min(2, Math.floor(z / 10));
      const [a, b, c, d] = grid.heights(column, row);
      const u = x / 10 - column, v = z / 10 - row;
      const terrain = u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
      expect(y - terrain).toBeCloseTo(0.04, 4);
    }
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const ray = new THREE.Raycaster(new THREE.Vector3(16, 50, 9), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(mesh).length).toBeGreaterThan(0);
    geometry.dispose();
    mesh.material.dispose();
  });

  it('stacks ways from bottom to top: water banks and surfaces, road verges, paths, then road surfaces, narrow over wide', () => {
    const grid: TerrainGrid = { origin: { x: 0, z: -20 }, step: 10, columns: 8, rows: 6, heights: () => [0, 0, 0, 0] };
    const line = (kind: 'road' | 'path' | 'water', width: number) => ({ kind, width, points: [{ x: 0, z: 0 }, { x: 60, z: 0 }] });
    const network = new LinearNetwork([line('water', 12), line('water', 3), line('path', 2), line('road', 5), line('road', 12), line('road', 5)], { minX: 0, minZ: -20, maxX: 80, maxZ: 40 });
    const meshes = network.geometries(grid);
    // Layers by piece type: 0 surface, 1 surface cap, 2 casing, 3 casing cap.
    const layers = (kind: 'road' | 'path' | 'water', pieces: number[]) => {
      const layer = meshes.get(kind)!.getAttribute('layer'), lane = meshes.get(kind)!.getAttribute('lane');
      return Array.from({ length: layer.count }, (_, i) => ({ layer: layer.getX(i), piece: lane.getW(i) })).filter(v => pieces.includes(v.piece)).map(v => v.layer);
    };
    const waterCasing = layers('water', [2, 3]), waterSurface = layers('water', [0, 1]), roadCasing = layers('road', [2, 3]);
    const path = layers('path', [0, 1]), roadSurface = layers('road', [0, 1]), roadQuads = layers('road', [0]);
    expect(Math.max(...waterCasing)).toBeLessThan(Math.min(...waterSurface));
    expect(Math.max(...waterSurface)).toBeLessThan(Math.min(...roadCasing));
    expect(Math.max(...roadCasing)).toBeLessThan(Math.min(...path));
    expect(Math.max(...path)).toBeLessThan(Math.min(...roadSurface));
    // The 12 m road is under both 5 m roads, which differ from each other; the 3 m stream is above the 12 m river.
    expect(new Set(roadQuads).size).toBe(3);
    expect(Math.max(...layers('water', [0]))).toBeGreaterThan(Math.min(...layers('water', [0])));
    // Caps sit exactly one step under the quads they close.
    for (const cap of layers('road', [1])) expect(roadQuads.includes(cap + 1)).toBe(true);
    for (const kind of ['road', 'path', 'water'] as const) meshes.get(kind)!.dispose();
  });

  it('gives every vertex shader coordinates: lateral metres, distance along the way, half width, piece type and junction ends', () => {
    const grid: TerrainGrid = { origin: { x: 0, z: -10 }, step: 10, columns: 6, rows: 3, heights: () => [0, 0, 0, 0] };
    // Two segments of one way: the second starts 20 m along it. Width 6 gives a half width of 3.
    const network = new LinearNetwork([{ kind: 'water', width: 6, points: [{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 40, z: 0 }] }], { minX: 0, minZ: -10, maxX: 60, maxZ: 20 });
    const geometry = network.geometries(grid).get('water')!;
    const position = geometry.getAttribute('position'), lane = geometry.getAttribute('lane'), ends = geometry.getAttribute('ends'), node = geometry.getAttribute('node');
    expect(lane.count).toBe(position.count);
    expect(ends.count).toBe(position.count);
    expect(node.count).toBe(position.count);
    const pieces = new Set<number>(), spans = new Set<string>();
    for (let i = 0; i < lane.count; i++) {
      pieces.add(lane.getW(i));
      spans.add([ends.getX(i), ends.getY(i), ends.getZ(i), ends.getW(i)].join());
      expect(lane.getZ(i)).toBe(3);
      expect(lane.getY(i)).toBeCloseTo(position.getX(i), 3);
      // The way runs along +x, so the signed lateral distance is z everywhere, caps included.
      expect(lane.getX(i)).toBeCloseTo(position.getZ(i), 3);
      // Casings reach 1.4 m beyond the water.
      expect(Math.abs(lane.getX(i))).toBeLessThanOrEqual(lane.getW(i) >= 2 ? 4.4 + 1e-3 : 3 + 1e-3);
      // Caps know their node, strips do not; the node lies within the cap's radius.
      if (lane.getW(i) % 2 === 1) {
        expect(Math.hypot(position.getX(i) - node.getX(i), position.getZ(i) - node.getY(i))).toBeLessThanOrEqual((lane.getW(i) === 3 ? 4.4 : 3) + 1e-3);
        expect([0, 20, 40]).toContain(Math.round(node.getX(i)));
      } else expect([node.getX(i), node.getY(i)]).toEqual([0, 0]);
    }
    expect([...pieces].sort()).toEqual([0, 1, 2, 3]);
    // A way passing through a node is not a junction: the second segment starts where the first ends.
    expect([...spans].sort()).toEqual(['0,20,0,0', '20,40,0,0']);
    geometry.dispose();
  });

  it('flags a segment end as a junction only where it overlays another way, and not where bounds cut it', () => {
    const grid: TerrainGrid = { origin: { x: -10, z: -40 }, step: 10, columns: 6, rows: 8, heights: () => [0, 0, 0, 0] };
    const features = [
      { kind: 'road' as const, width: 6, points: [{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 40, z: 0 }] },
      { kind: 'road' as const, width: 5, points: [{ x: 20, z: -30 }, { x: 20, z: 0 }] },
      { kind: 'water' as const, width: 6, points: [{ x: 0, z: 20 }, { x: 40, z: 20 }] }
    ];
    const spans = (bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, kind: 'road' | 'water') => {
      const geometry = new LinearNetwork(features, bounds).geometries(grid).get(kind)!, ends = geometry.getAttribute('ends');
      const found = new Set(Array.from({ length: ends.count }, (_, i) => [ends.getX(i), ends.getY(i), ends.getZ(i), ends.getW(i)].join()));
      geometry.dispose();
      return [...found].sort();
    };
    // The 6 m road passes through the node under the 5 m side street: only the side street (on top) fades out there.
    expect(spans({ minX: -10, maxX: 50, minZ: -40, maxZ: 30 }, 'road')).toEqual(['0,20,0,0', '0,30,0,1', '20,40,0,0']);
    // Roads and water never form junctions with each other even when they share a node.
    expect(spans({ minX: -10, maxX: 50, minZ: -40, maxZ: 30 }, 'water')).toEqual(['0,40,0,0']);
    // A wide river under a narrow stream: the stream's end overlays the river, the river is left alone.
    const confluence = [
      { kind: 'water' as const, width: 12, points: [{ x: 0, z: 10 }, { x: 20, z: 10 }, { x: 40, z: 10 }] },
      { kind: 'water' as const, width: 3, points: [{ x: 20, z: -30 }, { x: 20, z: 10 }] }
    ];
    const water = new LinearNetwork(confluence, { minX: -10, maxX: 50, minZ: -40, maxZ: 30 }).geometries(grid).get('water')!;
    const flags = new Set(Array.from({ length: water.getAttribute('ends').count }, (_, i) => [water.getAttribute('ends').getZ(i), water.getAttribute('ends').getW(i)].join()));
    water.dispose();
    expect([...flags].sort()).toEqual(['0,0', '0,1']);
    // The bounds cut the first road at x = 10: that end is not a junction, and the segment starts 10 m along the way.
    expect(spans({ minX: 10, maxX: 50, minZ: -40, maxZ: 30 }, 'road')).toContain('10,20,0,0');
  });
});
