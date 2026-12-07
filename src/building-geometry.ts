import * as THREE from 'three';
import { intersectTriangle, terrainProfile, type Point, type TerrainAlignment } from './geo';
import type { Footprint } from './osm';

export function footprintShape(footprint: Footprint): THREE.Shape {
  const shape = new THREE.Shape();
  footprint.outer.forEach((point, index) => index ? shape.lineTo(point.x, -point.z) : shape.moveTo(point.x, -point.z));
  shape.closePath();
  for (const ring of footprint.holes) {
    const hole = new THREE.Path();
    ring.forEach((point, index) => index ? hole.lineTo(point.x, -point.z) : hole.moveTo(point.x, -point.z));
    hole.closePath();
    shape.holes.push(hole);
  }
  return shape;
}

export const SLAB_HEIGHT = 0.12;
export const FLOOR_SPACING = 3.8;
// A small overlap accommodates centimetre-rounded saved floor elevations.
export const WALL_HEIGHT = FLOOR_SPACING - SLAB_HEIGHT + 0.01;
// Buildings closer than this to the player get generated walls, floors and roofs.
export const BUILDING_RADIUS = 160;
// Inside this distance (a little beyond the 10 m build reach) walls and floors stay individually editable;
// beyond DETAIL_RELEASE they are merged for speed.
export const DETAIL_RADIUS = 14;
export const DETAIL_RELEASE = 22;

export function terrainSlabGeometry(footprint: Footprint, grid: TerrainAlignment): THREE.BufferGeometry {
  const shape = new THREE.ShapeGeometry(footprintShape(footprint));
  const source = shape.getAttribute('position'), index = shape.getIndex();
  const triangles: Point[][] = [], topTriangles: Point[][] = [];
  const positions: number[] = [];
  const point = (i: number): Point => ({ x: source.getX(i), z: -source.getY(i) });
  const height = (p: Point): number => {
    const height = grid.height(p.x, p.z);
    if (!Number.isFinite(height)) throw new Error('Missing terrain elevation under building');
    return height;
  };
  let highest = -Infinity;
  const count = index ? index.count : source.count;
  for (let i = 0; i < count; i += 3) {
    const triangle = [point(index ? index.getX(i) : i), point(index ? index.getX(i + 1) : i + 1), point(index ? index.getX(i + 2) : i + 2)];
    const area = (triangle[1].x - triangle[0].x) * (triangle[2].z - triangle[0].z) -
      (triangle[1].z - triangle[0].z) * (triangle[2].x - triangle[0].x);
    if (Math.abs(area) >= 1e-8) topTriangles.push(area > 0 ? [triangle[0], triangle[2], triangle[1]] : triangle);
    const minX = Math.floor((Math.min(...triangle.map(p => p.x)) - grid.origin.x) / grid.step);
    const maxX = Math.floor((Math.max(...triangle.map(p => p.x)) - grid.origin.x) / grid.step);
    const minZ = Math.floor((Math.min(...triangle.map(p => p.z)) - grid.origin.z) / grid.step);
    const maxZ = Math.floor((Math.max(...triangle.map(p => p.z)) - grid.origin.z) / grid.step);
    for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
      const x0 = grid.origin.x + x * grid.step, z0 = grid.origin.z + z * grid.step, s = grid.step;
      const a = { x: x0, z: z0 }, b = { x: x0 + s, z: z0 }, c = { x: x0, z: z0 + s }, d = { x: x0 + s, z: z0 + s };
      for (const cell of [[a, b, c], [d, c, b]] as [Point, Point, Point][]) {
        const polygon = intersectTriangle(triangle, cell);
        for (let j = 1; j + 1 < polygon.length; j++) {
          const [p, q, r] = [polygon[0], polygon[j], polygon[j + 1]];
          const area = (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
          if (Math.abs(area) < 1e-8) continue;
          const ordered = area > 0 ? [p, r, q] : [p, q, r];
          triangles.push(ordered);
          for (const point of ordered) highest = Math.max(highest, height(point));
        }
      }
    }
  }
  shape.dispose();
  if (!Number.isFinite(highest)) throw new Error('Building footprint has no usable area');
  for (const triangle of topTriangles) {
    positions.push(...triangle.flatMap(p => [p.x, highest, p.z]));
  }
  for (const triangle of triangles) {
    const bottom = triangle.map(height);
    if (bottom.some(y => highest - y > 1e-6)) {
      for (let i = 2; i >= 0; i--) positions.push(triangle[i].x, bottom[i], triangle[i].z);
    }
  }
  for (const [ringIndex, ring] of [footprint.outer, ...footprint.holes].entries()) {
    const area = ring.reduce((sum, point, index) => {
      const next = ring[(index + 1) % ring.length];
      return sum + point.x * next.z - next.x * point.z;
    }, 0);
    const reverse = ringIndex === 0 ? area < 0 : area > 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length], breaks = terrainProfile(a, b, grid);
      const along = (t: number): Point => ({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      for (let j = 1; j < breaks.length; j++) {
        const p = along(breaks[j - 1]), q = along(breaks[j]);
        const topP = [p.x, highest, p.z], topQ = [q.x, highest, q.z];
        const heightP = height(p), heightQ = height(q);
        const groundP = [p.x, heightP, p.z], groundQ = [q.x, heightQ, q.z];
        if (reverse) {
          if (heightQ !== highest) positions.push(...topP, ...groundQ, ...topQ);
          if (heightP !== highest) positions.push(...topP, ...groundP, ...groundQ);
        } else {
          if (heightQ !== highest) positions.push(...topP, ...topQ, ...groundQ);
          if (heightP !== highest) positions.push(...topP, ...groundQ, ...groundP);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

// The roof stays level; walls below the extrusion follow the sampled terrain.
export function buildingGeometry(footprint: Footprint, height: number, ground: (x: number, z: number) => number): THREE.BufferGeometry {
  const shape = footprintShape(footprint);
  const paths: { point: Point; elevation: number }[][] = [];
  let base = -Infinity;
  for (const ring of [footprint.outer, ...footprint.holes]) {
    const path: { point: Point; elevation: number }[] = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 2));
      for (let j = 0; j < steps; j++) {
        const t = j / steps;
        const point = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        const elevation = ground(point.x, point.z);
        if (!Number.isFinite(elevation)) throw new Error('Missing terrain elevation under building');
        base = Math.max(base, elevation);
        path.push({ point, elevation });
      }
    }
    paths.push(path);
  }
  if (!Number.isFinite(base)) throw new Error('Building footprint has no perimeter');
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, base, 0);

  const positions = Array.from(geometry.getAttribute('position').array);
  const normals = Array.from(geometry.getAttribute('normal').array);
  const uvs = Array.from(geometry.getAttribute('uv').array);
  for (let ringIndex = 0; ringIndex < paths.length; ringIndex++) {
    const path = paths[ringIndex];
    for (let i = 0; i < path.length; i++) {
      const a = path[i], b = path[(i + 1) % path.length];
      const dx = b.point.x - a.point.x, dz = b.point.z - a.point.z;
      const length = Math.hypot(dx, dz);
      if (!length) continue;
      // Both sides are visible because OSM rings may have either winding.
      const vertices = [
        a.point.x, base, a.point.z, b.point.x, base, b.point.z, b.point.x, b.elevation - 0.25, b.point.z,
        a.point.x, base, a.point.z, b.point.x, b.elevation - 0.25, b.point.z, a.point.x, a.elevation - 0.25, a.point.z
      ];
      positions.push(...vertices);
      for (let vertex = 0; vertex < 6; vertex++) normals.push(dz / length, 0, -dx / length);
      uvs.push(0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0);
    }
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.clearGroups();
  geometry.computeBoundingSphere();
  return geometry;
}
