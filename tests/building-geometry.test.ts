import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildingGeometry, terrainSlabGeometry } from '../src/building-geometry';

describe('terrain-following building foundations', () => {
  it('keeps the roof flat and joins both outer and courtyard walls to sloped ground', () => {
    const footprint = {
      outer: [{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 20, z: 20 }, { x: 0, z: 20 }],
      holes: [[{ x: 6, z: 6 }, { x: 14, z: 6 }, { x: 14, z: 14 }, { x: 6, z: 14 }]]
    };
    const ground = (x: number, z: number) => 100 + x * 0.5 + z * 0.1;
    const geometry = buildingGeometry(footprint, 10, ground);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.updateMatrixWorld(true);
    const roof = new THREE.Raycaster(new THREE.Vector3(2, 200, 2), new THREE.Vector3(0, -1, 0));
    expect(roof.intersectObject(mesh)[0].point.y).toBeCloseTo(122);
    const courtyard = new THREE.Raycaster(new THREE.Vector3(10, 200, 10), new THREE.Vector3(0, -1, 0));
    expect(courtyard.intersectObject(mesh)).toHaveLength(0);
    for (const [x, z, direction] of [[0, 3, 1], [6, 9, 1]] as const) {
      const elevation = ground(x, z);
      const ray = new THREE.Raycaster(new THREE.Vector3(x - 1, elevation + 0.1, z), new THREE.Vector3(direction, 0, 0), 0, 2);
      expect(ray.intersectObject(mesh).length).toBeGreaterThan(0);
    }
    geometry.dispose();
    mesh.material.dispose();
  });

  it('rejects missing terrain instead of creating floating geometry', () => {
    const footprint = { outer: [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 4 }], holes: [] };
    expect(() => buildingGeometry(footprint, 10, () => NaN)).toThrow('Missing terrain elevation');
  });

  it('levels the slab at the highest terrain point while its underside follows the terrain', () => {
    const footprint = {
      outer: [{ x: 1, z: 1 }, { x: 19, z: 1 }, { x: 19, z: 19 }, { x: 1, z: 19 }],
      holes: [[{ x: 7, z: 7 }, { x: 13, z: 7 }, { x: 13, z: 13 }, { x: 7, z: 13 }]]
    };
    const height = (x: number, z: number) => {
      const ix = Math.floor(x / 10), iz = Math.floor(z / 10), fx = x / 10 - ix, fz = z / 10 - iz;
      const node = (i: number, j: number) => 100 + i * 2 + j * 3 + i * j * 2;
      const a = node(ix, iz), b = node(ix + 1, iz), c = node(ix, iz + 1), d = node(ix + 1, iz + 1);
      return fx + fz <= 1 ? a + (b - a) * fx + (c - a) * fz : d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
    };
    const geometry = terrainSlabGeometry(footprint, { origin: { x: 0, z: 0 }, step: 10, height });
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.updateMatrixWorld(true);
    for (const [x, z] of [[2, 2], [6, 6], [15, 3], [15, 15], [2, 16]]) {
      const ray = new THREE.Raycaster(new THREE.Vector3(x, 200, z), new THREE.Vector3(0, -1, 0));
      expect(ray.intersectObject(mesh)[0].point.y).toBeCloseTo(height(19, 19), 4);
      const underside = new THREE.Raycaster(new THREE.Vector3(x, 0, z), new THREE.Vector3(0, 1, 0));
      expect(underside.intersectObject(mesh)[0].point.y).toBeCloseTo(height(x, z), 4);
    }
    const courtyard = new THREE.Raycaster(new THREE.Vector3(10, 200, 10), new THREE.Vector3(0, -1, 0));
    expect(courtyard.intersectObject(mesh)).toHaveLength(0);
    const side = new THREE.Raycaster(new THREE.Vector3(20, height(19, 5) + 0.2, 5), new THREE.Vector3(-1, 0, 0), 0, 2);
    expect(side.intersectObject(mesh).length).toBeGreaterThan(0);
    geometry.dispose();
    mesh.material.dispose();
  });

  it('uses an interior terrain peak rather than only sampling the perimeter', () => {
    const footprint = { outer: [{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 20, z: 20 }, { x: 0, z: 20 }], holes: [] };
    const height = (x: number, z: number) => 100 + 10 * Math.max(0, 1 - Math.abs(x - 10) / 10 - Math.abs(z - 10) / 10);
    const geometry = terrainSlabGeometry(footprint, { origin: { x: 0, z: 0 }, step: 10, height });
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(2, 200, 2), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(mesh)[0].point.y).toBeCloseTo(110);
    geometry.dispose();
    mesh.material.dispose();
  });

  it('does not duplicate the underside where a level slab has no thickness', () => {
    const footprint = { outer: [{ x: 0, z: 0 }, { x: 8, z: 0 }, { x: 8, z: 8 }, { x: 0, z: 8 }], holes: [] };
    const geometry = terrainSlabGeometry(footprint, { origin: { x: 0, z: 0 }, step: 10, height: () => 100 });
    expect(geometry.getAttribute('position').count).toBe(6);
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(2, 110, 3), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(mesh)).toHaveLength(1);
    geometry.dispose();
    material.dispose();
  });

  it('keeps a level top to two triangles across terrain cells while retaining the sloped underside', () => {
    const footprint = { outer: [{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 20, z: 20 }, { x: 0, z: 20 }], holes: [] };
    const geometry = terrainSlabGeometry(footprint, {
      origin: { x: 0, z: 0 }, step: 2, height: (x, z) => 100 + x * 0.1 + z * 0.05
    });
    const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
    let topVertices = 0;
    for (let i = 0; i < positions.count; i++) if (normals.getY(i) > 0.99) topVertices++;
    expect(topVertices).toBe(6);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const ray = new THREE.Raycaster(new THREE.Vector3(5, 0, 7), new THREE.Vector3(0, 1, 0));
    expect(ray.intersectObject(mesh)[0].point.y).toBeCloseTo(100.85, 4);
    geometry.dispose();
    mesh.material.dispose();
  });

  it('orients exterior and courtyard faces outward regardless of ring winding', () => {
    const outer = [{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 20, z: 20 }, { x: 0, z: 20 }];
    const hole = [{ x: 6, z: 6 }, { x: 14, z: 6 }, { x: 14, z: 14 }, { x: 6, z: 14 }];
    for (const exterior of [outer, [...outer].reverse()]) for (const courtyard of [hole, [...hole].reverse()]) {
      const geometry = terrainSlabGeometry({ outer: exterior, holes: [courtyard] }, {
        origin: { x: 0, z: 0 }, step: 10, height: (x, z) => 100 + x * 0.1 + z * 0.05
      });
      const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.updateMatrixWorld(true);
      const outerHit = new THREE.Raycaster(new THREE.Vector3(-1, 102, 10), new THREE.Vector3(1, 0, 0), 0, 2).intersectObject(mesh)[0];
      const holeHit = new THREE.Raycaster(new THREE.Vector3(10, 102, 10), new THREE.Vector3(-1, 0, 0), 0, 5).intersectObject(mesh)[0];
      expect(outerHit.face!.normal.x).toBeCloseTo(-1);
      expect(holeHit.face!.normal.x).toBeCloseTo(1);
      geometry.dispose();
      material.dispose();
    }
  });
});
