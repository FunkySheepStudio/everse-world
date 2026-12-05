import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { renderForest } from '../src/trees';
import { tileOrigin, type Tile } from '../src/geo';
import type { Plant } from '../src/biome';

describe('instanced forest LOD', () => {
  it('switches the same giant trees between increasingly simple distance levels', () => {
    const tile: Tile = { x: 33567, y: 23672 }, origin = tileOrigin(tile);
    const plant: Plant = { x: origin.x + 5, y: 300, z: origin.z + 5, biome: 0, variant: 1, height: 70, radius: 14, aspect: 1, rotation: 0, tint: 1 };
    const forest = renderForest([plant], tile);
    const lod = forest.children[0] as THREE.LOD;
    expect(lod).toBeInstanceOf(THREE.LOD);
    expect(lod.autoUpdate).toBe(true);
    expect(lod.levels).toHaveLength(3);
    expect((lod.levels[0].object.children[0] as THREE.InstancedMesh).castShadow).toBe(true);
    expect(((lod.levels[0].object.children[0] as THREE.InstancedMesh).material as THREE.Material).shadowSide).toBe(THREE.BackSide);
    expect((lod.levels[2].object.children[0] as THREE.InstancedMesh).castShadow).toBe(false);
    const vertices = lod.levels.map(level => level.object.children.reduce((sum, object) => {
      const mesh = object as THREE.InstancedMesh;
      expect(level.object.children).toHaveLength(1);
      expect(mesh.count).toBe(1);
      expect((mesh.material as THREE.MeshLambertMaterial).vertexColors).toBe(true);
      const colors = mesh.geometry.getAttribute('color');
      expect(colors.count).toBe(mesh.geometry.getAttribute('position').count);
      const distinctColors = new Set(Array.from({ length: colors.count }, (_, i) =>
        `${colors.getX(i)},${colors.getY(i)},${colors.getZ(i)}`));
      expect(distinctColors.size).toBe(2);
      const transform = new THREE.Matrix4();
      mesh.getMatrixAt(0, transform);
      const scale = new THREE.Vector3().setFromMatrixScale(transform);
      expect(scale.y).toBeCloseTo(70);
      return sum + mesh.geometry.getAttribute('position').count;
    }, 0));
    expect(vertices[0]).toBeGreaterThan(vertices[1]);
    expect(vertices[1]).toBeGreaterThan(vertices[2]);
    const camera = new THREE.PerspectiveCamera();
    forest.updateMatrixWorld(true);
    for (const [distance, expected] of [[10, 0], [200, 1], [400, 2]] as const) {
      camera.position.set(lod.position.x, lod.position.y, lod.position.z + distance);
      camera.updateMatrixWorld(true);
      lod.update(camera);
      expect(lod.getCurrentLevel()).toBe(expected);
      expect(lod.levels.filter(level => level.object.visible)).toHaveLength(1);
    }
    forest.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
  });

  it('renders distinct silhouettes nearby and batches their instances together at the far LOD', () => {
    const tile: Tile = { x: 33567, y: 23672 }, origin = tileOrigin(tile);
    for (const biome of [0, 1, 2, 3, 4] as const) {
      const plants: Plant[] = ([0, 1, 2, 3] as const).map((variant, i) => ({
        x: origin.x + 10 + i, y: 300, z: origin.z + 10, biome, variant,
        height: 30, radius: 6, aspect: 0.8 + i * 0.1, rotation: i, tint: 0.85 + i * 0.05
      }));
      const forest = renderForest(plants, tile);
      const lod = forest.children[0] as THREE.LOD;
      const near = lod.levels[0].object.children as THREE.InstancedMesh[];
      expect(near).toHaveLength(4);
      expect(new Set(near.map(mesh => mesh.geometry.getAttribute('position').count)).size).toBeGreaterThan(1);
      for (const level of lod.levels) for (const object of level.object.children) {
        const mesh = object as THREE.InstancedMesh;
        const positions = mesh.geometry.getAttribute('position');
        for (let i = 0; i < positions.count; i++) {
          expect(Math.hypot(positions.getX(i), positions.getZ(i))).toBeLessThanOrEqual(1);
        }
      }
      const far = lod.levels[2].object.children as THREE.InstancedMesh[];
      expect(far).toHaveLength(1);
      expect(far[0].count).toBe(4);
      expect(far[0].instanceColor?.count).toBe(4);
      forest.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
    }
  });
});
