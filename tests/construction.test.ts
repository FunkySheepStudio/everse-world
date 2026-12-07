import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  Constructions, constructionCollides, decodeConstructions, nearestSide, partAt, renderConstruction, withPart,
  type Construction
} from '../src/construction';
import { ConstructionPreview } from '../src/construction-preview';
import { MirrorWorld } from '../src/mirror-world';

function storage(initial: string | null = null): Storage {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key, next) => { value = next; },
    removeItem: () => { value = null; },
    clear: () => { value = null; },
    key: () => null,
    get length() { return value === null ? 0 : 1; }
  };
}

describe('player constructions', () => {
  it('uses player foundations for the mirror city and removes unloaded copies', () => {
    const scene = new THREE.Scene(), buildings = new Constructions(scene, storage());
    const mirror = new MirrorWorld(scene);
    buildings.create(10, 20, 100, 12345);
    buildings.sync(10, 20, () => true);
    mirror.setPlayerBuildings(buildings.mirrorBuildings());
    scene.updateMatrixWorld(true);
    const reflected = mirror.group.getObjectByName('mirror-towers')!;
    expect(new THREE.Box3().setFromObject(reflected).max.y).toBeCloseTo(620.12);
    const ray = new THREE.Raycaster(new THREE.Vector3(10, 105, 20), new THREE.Vector3(0, -1, 0), 0, 10);
    buildings.edit(buildings.intersect(ray)!.building, 0, 'wall', 10, 15);
    buildings.sync(10, 20, () => true);
    mirror.setPlayerBuildings(buildings.mirrorBuildings());
    expect(mirror.group.getObjectByName('mirror-towers')).toBe(reflected);
    buildings.sync(10, 20, () => false);
    mirror.setPlayerBuildings(buildings.mirrorBuildings());
    expect(mirror.group.getObjectByName('mirror-towers')).toBeUndefined();
  });

  it('round-trips the seed and independent side edits without storing geometry', () => {
    const store = storage();
    const scene = new THREE.Scene();
    const buildings = new Constructions(scene, store);
    buildings.create(10, 20, 100, 12345);
    buildings.sync(10, 20, () => true);
    scene.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(10, 105, 20), new THREE.Vector3(0, -1, 0), 0, 10);
    const selected = buildings.intersect(ray)!;
    expect(() => buildings.edit(selected.building, 0, 'wall', 10, 20)).toThrow('Move outside');
    buildings.edit(selected.building, 0, 'wall', 10, 15);
    buildings.sync(10, 20, () => true);
    scene.updateMatrixWorld(true);
    buildings.edit(buildings.intersect(ray)!.building, 0, 'door', 10, 15);
    const saved = store.getItem('everse.constructions.v1')!;
    const [record] = decodeConstructions(saved);
    expect(record).toEqual([1000, 2000, 10000, 12345, 2]);
    expect(saved).not.toContain('geometry');
    const restored = new Constructions(new THREE.Scene(), store);
    expect(restored.floor(10, 20)).toBeCloseTo(100.12);
    expect(restored.collides(10, 17)).toBe(true);
    expect(restored.collides(12, 17)).toBe(true);
    expect(restored.collides(10, 20)).toBe(true);
    expect(restored.blocksInterior(10, 20, 101, 102.7)).toBe(true);
    expect(restored.blocksInterior(10, 20, 110, 111.7)).toBe(false);
    expect(restored.collides(10, 14)).toBe(false);
  });

  it('uses the clicked side and creates aligned openings and wall collisions', () => {
    const slab: Construction = [0, 0, 0, 456, 0];
    expect([nearestSide(slab, 0, -3), nearestSide(slab, 3, 0), nearestSide(slab, 0, 3), nearestSide(slab, -3, 0)]).toEqual([0, 1, 2, 3]);
    let building = slab;
    for (let side = 0; side < 4; side++) building = withPart(building, side, 2);
    expect(partAt(building, 3)).toBe(2);
    const group = renderConstruction(building);
    group.updateMatrixWorld(true);
    for (const [x, z, dx, dz] of [[0, -5, 0, 1], [5, 0, -1, 0], [0, 5, 0, -1], [-5, 0, 1, 0]]) {
      const ray = new THREE.Raycaster(new THREE.Vector3(x, 1, z), new THREE.Vector3(dx, 0, dz), 0, 3);
      expect(ray.intersectObject(group, true)).toHaveLength(0);
    }
    expect(constructionCollides(building, 0, -3)).toBe(false);
    expect(constructionCollides(building, 1, -3)).toBe(true);
    building = withPart(building, 0, 3);
    expect(constructionCollides(building, 0, -3)).toBe(true);
  });

  it('aligns player-built walls with the next floor', () => {
    const building = withPart([0, 0, 10000, 456, 0], 0, 1);
    const group = renderConstruction(building);
    group.updateMatrixWorld(true);
    const wall = group.children.find(child => child.userData.side === 0)!;
    const wallTop = new THREE.Box3().setFromObject(wall).max.y;
    const ceilingBottom = 100.12 + 3.8 - 0.12;
    expect(wallTop - ceilingBottom).toBeGreaterThanOrEqual(0);
    expect(wallTop - ceilingBottom).toBeLessThan(0.02);
  });

  it('shares the wall material with the slab and keeps trim in front of wall faces', () => {
    const group = renderConstruction([0, 0, 0, 456, 85]);
    const slab = group.children[0] as THREE.Mesh;
    const walls: THREE.Mesh[] = [], trims: THREE.Mesh[] = [];
    group.traverse(object => {
      if (!(object instanceof THREE.Mesh) || object === slab || !(object.geometry instanceof THREE.BoxGeometry)) return;
      (object.geometry.parameters.height === 0.14 ? trims : walls).push(object);
    });
    expect(walls.length).toBeGreaterThan(0);
    expect(trims.length).toBeGreaterThan(0);
    for (const wall of walls) expect(wall.material).toBe(slab.material);
    for (const trim of trims) expect((trim.geometry as THREE.BoxGeometry).parameters.depth).toBeGreaterThan(0.2);
  });

  it('uses back faces for opaque construction shadows without changing transparent previews', () => {
    const group = renderConstruction([0, 0, 0, 456, 255]);
    let opaque = 0, transparent = 0;
    group.traverse(object => {
      if (!(object instanceof THREE.Mesh) || Array.isArray(object.material)) return;
      if (object.material.transparent) {
        transparent++;
        expect(object.castShadow).toBe(false);
      } else {
        opaque++;
        expect(object.castShadow).toBe(true);
        expect(object.material.shadowSide).toBe(THREE.BackSide);
      }
    });
    expect(opaque).toBeGreaterThan(1);
    expect(transparent).toBeGreaterThan(0);
    const preview = new THREE.MeshLambertMaterial({ transparent: true });
    renderConstruction([0, 0, 0, 456, 3], preview).traverse(object => {
      if (object instanceof THREE.Mesh) expect(object.castShadow).toBe(false);
    });
    expect(preview.shadowSide).toBeNull();
  });

  it('reconstructs the same procedural geometry and varies its style with the seed', () => {
    const record: Construction = [100, 200, 300, 123, 85];
    const snapshot = (building: Construction) => {
      const group = renderConstruction(building);
      return group.children.map(child => ({
        position: child.position.toArray(),
        rotation: child.rotation.toArray(),
        pieces: child.children.map(piece => {
          if (!(piece instanceof THREE.Mesh) || !(piece.geometry instanceof THREE.BoxGeometry) || !(piece.material instanceof THREE.MeshLambertMaterial)) throw new Error('Unexpected piece');
          return [piece.position.toArray(), piece.scale.toArray(), piece.geometry.parameters, piece.material.color.getHex()];
        })
      }));
    };
    expect(snapshot(record)).toEqual(snapshot([...record]));
    expect(snapshot(record)).not.toEqual(snapshot([100, 200, 300, 456, 85]));
  });

  it('rejects invalid saves, unsupported versions and failed writes without changing the world', () => {
    expect(() => decodeConstructions('{"version":2,"buildings":[]}')).toThrow();
    expect(() => decodeConstructions('{"version":1,"buildings":[[0,0,0,1,256]]}')).toThrow();
    expect(() => decodeConstructions('{"version":1,"buildings":[[0,0,0,1,0],[0,0,0,2,0]]}')).toThrow();
    const store = storage();
    const buildings = new Constructions(new THREE.Scene(), store);
    vi.spyOn(store, 'setItem').mockImplementation(() => { throw new Error('Storage full'); });
    expect(() => buildings.create(0, 0, 0, 1)).toThrow('Storage full');
    expect(buildings.floor(0, 0)).toBeUndefined();
  });

  it('requires a wall before an opening and streams meshes without losing data', () => {
    const scene = new THREE.Scene(), store = storage();
    const buildings = new Constructions(scene, store);
    buildings.create(0, 0, 0, 1);
    buildings.sync(0, 0, () => true);
    scene.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 5, 0), new THREE.Vector3(0, -1, 0));
    const selected = buildings.intersect(ray)!;
    expect(() => buildings.edit(selected.building, 0, 'window', 0, 0)).toThrow('wall');
    buildings.sync(0, 0, () => false);
    expect(scene.children).toHaveLength(0);
    buildings.sync(0, 0, () => true);
    expect(scene.children).toHaveLength(1);
    expect(decodeConstructions(store.getItem('everse.constructions.v1')!)).toHaveLength(1);
  });

  it('previews player slabs and a single edited side without saving until clicked', () => {
    const scene = new THREE.Scene(), store = storage(), buildings = new Constructions(scene, store);
    const preview = new ConstructionPreview(scene);
    const slabPlan = buildings.planCreate(0, 0, 10);
    preview.show(slabPlan);
    expect(store.getItem('everse.constructions.v1')).toBeNull();
    expect(scene.getObjectByName('construction-preview')).toBeDefined();
    preview.clear();
    buildings.create(0, 0, 10, 123);
    buildings.sync(0, 0, () => true);
    scene.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 15, 0), new THREE.Vector3(0, -1, 0));
    const selected = buildings.intersect(ray)!;
    const plan = buildings.planEdit(selected.building, 1, 'wall', 5, 0);
    preview.show(plan);
    expect(scene.getObjectByName('construction-preview')?.children).toHaveLength(1);
    expect(decodeConstructions(store.getItem('everse.constructions.v1')!)[0][4]).toBe(0);
    preview.clear();
    plan.commit();
    expect(partAt(decodeConstructions(store.getItem('everse.constructions.v1')!)[0], 1)).toBe(1);
  });

  it('disposes removed preview meshes without disposing their shared material', () => {
    const scene = new THREE.Scene(), buildings = new Constructions(scene, storage());
    const preview = new ConstructionPreview(scene);
    preview.show(buildings.planCreate(0, 0, 10));
    const mesh = scene.getObjectByName('construction-preview')!.children[0] as THREE.Mesh;
    const objectDispose = vi.fn(), geometryDispose = vi.fn(), materialDispose = vi.fn();
    mesh.addEventListener('dispose', objectDispose);
    mesh.geometry.addEventListener('dispose', geometryDispose);
    (mesh.material as THREE.Material).addEventListener('dispose', materialDispose);
    preview.clear();
    expect(objectDispose).toHaveBeenCalledOnce();
    expect(geometryDispose).toHaveBeenCalledOnce();
    expect(materialDispose).not.toHaveBeenCalled();
  });
});
