import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { edgeKey, OsmConstructions, proceduralWallParts, renderEdge, type Slab } from '../src/osm-construction';
import { renderConstruction } from '../src/construction';
import { buildingPalette } from '../src/building-palette';
import { buildingStyle } from '../src/building-style';
import { ConstructionPreview } from '../src/construction-preview';
import type { Building } from '../src/osm';

function storage(): Storage {
  let value: string | null = null;
  return {
    getItem: () => value, setItem: (_key, next) => { value = next; },
    removeItem: () => { value = null; }, clear: () => { value = null; }, key: () => null,
    get length() { return value === null ? 0 : 1; }
  };
}

const building: Building = {
  id: 'relation/8', height: 9, footprints: [{
    outer: [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }, { x: 0, z: 10 }],
    holes: [[{ x: 3, z: 3 }, { x: 7, z: 3 }, { x: 7, z: 7 }, { x: 3, z: 7 }]]
  }]
};
const grid = { origin: { x: 0, z: 0 }, step: 10, height: () => 20 };
const slab: Slab = { building, footprint: building.footprints[0], grid };

describe('OSM construction', () => {
  it('blocks flight near a building across a spatial cell boundary', () => {
    const osm = new OsmConstructions(storage());
    osm.setSlabs([slab], [building]);
    expect(osm.blocksInterior(-0.3, 5, 21, 22.7)).toBe(true);
    expect(osm.blocksInterior(-0.7, 5, 21, 22.7)).toBe(false);
    expect(osm.blocksInterior(5, 5, 21, 22.7)).toBe(false);
    expect(osm.blocksInterior(-0.3, 5, 30, 31.7)).toBe(false);
  });

  it('merges coplanar wall segments without flattening a terrain bend', () => {
    const a = { x: 0, z: 0 }, b = { x: 10, z: 0 };
    const edge = { building: building.id, key: edgeKey(a, b), a, b };
    const flat = renderEdge({ ...edge, grid: { origin: a, step: 1, height: () => 20 } }, 1, 42,
      new THREE.MeshBasicMaterial());
    const bent = renderEdge({ ...edge, grid: { origin: a, step: 1, height: x => 20 + Math.max(0, x - 5) } }, 1, 42,
      new THREE.MeshBasicMaterial());
    expect((flat.children[0] as THREE.Mesh).geometry.getAttribute('position').count).toBe(36);
    expect((bent.children[0] as THREE.Mesh).geometry.getAttribute('position').count).toBe(72);
    for (const group of [flat, bent]) {
      const mesh = group.children[0] as THREE.Mesh;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
  });

  it('creates a repeatable mix of real wall, door and window parts', () => {
    const edges = [slab.footprint.outer, ...slab.footprint.holes].flatMap(ring =>
      ring.map((a, index) => {
        const b = ring[(index + 1) % ring.length];
        return { building: building.id, key: edgeKey(a, b), a, b, grid };
      }));
    const first = proceduralWallParts(edges, 42), second = proceduralWallParts(edges, 42);
    expect([...first]).toEqual([...second]);
    expect([...first.values()]).toContain(2);
    expect([...first.values()]).toContain(3);
  });

  it('builds nearby walls progressively while retaining slab floors', () => {
    const buildings = [0, 30, 60].map((offset, index): Building => ({
      id: `way/${100 + index}`, height: 9, footprints: [{
        outer: [{ x: offset, z: 0 }, { x: offset + 10, z: 0 }, { x: offset + 10, z: 10 }, { x: offset, z: 10 }],
        holes: []
      }]
    }));
    const slabs = buildings.map(item => ({ building: item, footprint: item.footprints[0], grid }));
    const osm = new OsmConstructions(storage());
    osm.update(5, 5);
    osm.setSlabs(slabs, buildings);
    expect(osm.collides(5, 0)).toBe(true);
    expect(osm.collides(35, 0)).toBe(false);
    expect(osm.floor(35, 5)).toBe(20.12);
    osm.update(5, 5);
    expect(osm.collides(35, 0)).toBe(true);
    expect(osm.collides(65, 0)).toBe(false);
    osm.update(5, 5);
    expect(osm.collides(65, 0)).toBe(true);
  });

  it('varies palettes, roofs and window density between seeds while staying repeatable', () => {
    const seeds = Array.from({ length: 200 }, (_, i) => i * 7919 + 1);
    const walls = new Set(seeds.map(seed => buildingPalette(seed).wall.getHexString()));
    const hues = new Set(seeds.map(seed => Math.round(buildingPalette(seed).wall.getHSL({ h: 0, s: 0, l: 0 }).h * 10)));
    expect(walls.size).toBeGreaterThan(150);
    expect(hues.size).toBeGreaterThan(4);
    expect(new Set(seeds.map(seed => buildingStyle(seed).roof))).toEqual(new Set(['flat', 'parapet', 'gable', 'pyramid']));
    expect(buildingStyle(42)).toEqual(buildingStyle(42));
    const edges = [0, 1, 2, 3].map(i => {
      const a = { x: i * 20, z: 0 }, b = { x: i * 20 + 12, z: 0 };
      return { building: building.id, key: edgeKey(a, b), a, b, grid };
    });
    const windows = new Set(seeds.map(seed => [...proceduralWallParts(edges, seed).values()].filter(part => part === 3).length));
    expect(windows.size).toBeGreaterThan(2);
  });

  it('adds extra entrances to large buildings but keeps one door on upper levels', () => {
    const edges = Array.from({ length: 14 }, (_, i) => {
      const a = { x: i * 20, z: 0 }, b = { x: i * 20 + 12, z: 0 };
      return { building: building.id, key: edgeKey(a, b), a, b, grid };
    });
    const doors = (seed: number, multipleDoors?: boolean) =>
      [...proceduralWallParts(edges, seed, undefined, undefined, { multipleDoors }).values()].filter(part => part === 2).length;
    const counts = Array.from({ length: 100 }, (_, i) => doors(i + 1));
    expect(Math.min(...counts)).toBe(1);
    expect(Math.max(...counts)).toBeGreaterThan(1);
    expect(Array.from({ length: 100 }, (_, i) => doors(i + 1, false)).every(count => count === 1)).toBe(true);
  });

  it('overlaps wall ends past their edge endpoints to close corner seams', () => {
    const edge = {
      building: building.id, key: edgeKey({ x: 0, z: 0 }, { x: 10, z: 0 }),
      a: { x: 0, z: 0 }, b: { x: 10, z: 0 }, grid
    };
    const wall = renderEdge(edge, 1, 42);
    const bounds = new THREE.Box3().setFromObject(wall);
    expect(bounds.min.x).toBeLessThan(0);
    expect(bounds.max.x).toBeGreaterThan(10);
  });

  it('uses the same seeded wall palette for OSM and player-built structures', () => {
    const palette = buildingPalette(42);
    const edge = {
      building: building.id, key: edgeKey({ x: 0, z: 0 }, { x: 10, z: 0 }),
      a: { x: 0, z: 0 }, b: { x: 10, z: 0 }, grid
    };
    const osmWall = (renderEdge(edge, 1, 42).children[0] as THREE.Mesh).material as THREE.MeshLambertMaterial;
    const playerBuilding = renderConstruction([0, 0, 0, 42, 1]);
    const firstWall = playerBuilding.children.find(child => child.userData.side === 0)!.children[0] as THREE.Mesh;
    expect(osmWall.color).toEqual(palette.wall);
    expect((firstWall.material as THREE.MeshLambertMaterial).color).toEqual(palette.wall);
  });

  it('renders mapped colors and window frames without changing preview geometry', () => {
    const edge = {
      building: building.id, key: edgeKey({ x: 0, z: 0 }, { x: 10, z: 0 }),
      a: { x: 0, z: 0 }, b: { x: 10, z: 0 }, grid
    };
    const wall = renderEdge(edge, 3, 42, undefined, { wallColor: '#abcdef' });
    expect(((wall.children[0] as THREE.Mesh).material as THREE.MeshLambertMaterial).color.getHexString()).toBe('abcdef');
    expect(wall.children.some(child => child.userData.trim)).toBe(true);
    const preview = renderEdge(edge, 3, 42, new THREE.MeshBasicMaterial());
    expect(preview.children.some(child => child.userData.trim)).toBe(false);
  });

  it('never places an automatic door in a wall adjoining another building', () => {
    const store = storage();
    store.setItem('everse.osm-constructions.v1', JSON.stringify({
      version: 2, buildings: [[building.id, 42, [], true]]
    }));
    const neighbor: Building = {
      id: 'way/9', height: 6, footprints: [{
        outer: [{ x: 10, z: 0 }, { x: 20, z: 0 }, { x: 20, z: 10 }, { x: 10, z: 10 }],
        holes: []
      }]
    };
    const osm = new OsmConstructions(store);
    osm.setSlabs([slab], [building, neighbor]);
    const shared = edgeKey({ x: 10, z: 0 }, { x: 10, z: 10 });
    const adjoiningWall = osm.group.children.find(child => osm.edgeFromObject(child)?.key === shared);
    expect(adjoiningWall).toBeDefined();
    expect(adjoiningWall!.children.filter(child => !child.userData.trim)).not.toHaveLength(3);
    expect(osm.group.children.some(child => child.children.filter(piece => !piece.userData.trim).length === 3)).toBe(true);
  });

  it('generates the layout from the seed, keeps a courtyard and stores only the edited sides', () => {
    const store = storage(), osm = new OsmConstructions(store);
    osm.setSlabs([slab], [building]);
    expect(osm.group.children).toHaveLength(8);
    expect(store.getItem('everse.osm-constructions.v1')).toBeNull();
    const again = new OsmConstructions(storage());
    again.setSlabs([slab], [building]);
    expect(again.group.children.map(child => child.children.length)).toEqual(osm.group.children.map(child => child.children.length));
    expect(osm.floor(1, 1)).toBe(20.12);
    expect(osm.floor(5, 5)).toBeUndefined();
    const edge = osm.nearest(slab, { x: 5, z: 0 });
    osm.edit(edge, 'wall', { x: 5, z: 5 }, [building]);
    expect(osm.collides(5, 0)).toBe(true);
    expect(osm.group.children).toHaveLength(8);
    expect(JSON.parse(store.getItem('everse.osm-constructions.v1')!).buildings[0][2]).toHaveLength(1);
    expect(osm.group.children.some(child => child.children.filter(piece => !piece.userData.trim).length === 5)).toBe(true);
    expect(osm.group.children.some(child => child.children.filter(piece => !piece.userData.trim).length === 3)).toBe(true);
    const wallTop = new THREE.Box3().setFromObject(osm.group.children[0]).max.y;
    expect(wallTop - (osm.floor(1, 1)! + 3.8 - 0.12)).toBeGreaterThanOrEqual(0);
    expect(wallTop - (osm.floor(1, 1)! + 3.8 - 0.12)).toBeLessThan(0.02);
    osm.edit(edge, 'door', { x: 5, z: 5 }, [building]);
    expect(osm.collides(5, 0)).toBe(false);
    expect(osm.collides(7, 0)).toBe(true);
    const saved = store.getItem('everse.osm-constructions.v1')!;
    expect(saved).toContain('"relation/8"');
    expect(saved).not.toContain('geometry');
    expect(JSON.parse(saved).version).toBe(2);
    expect(JSON.parse(saved).buildings[0][3]).toBe(true);
    const restored = new OsmConstructions(store);
    const reversed: Building = { ...building, footprints: [{ outer: [...slab.footprint.outer].reverse(), holes: slab.footprint.holes }] };
    restored.setSlabs([{ building: reversed, footprint: reversed.footprints[0], grid }], [reversed]);
    expect(restored.warning).toBe('');
    expect(restored.group.children).toHaveLength(8);
    expect(restored.collides(5, 0)).toBe(false);
    expect(restored.collides(7, 0)).toBe(true);
    restored.group.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(5, 21, -2), new THREE.Vector3(0, 0, 1), 0, 4);
    expect(ray.intersectObject(restored.group, true)).toHaveLength(0);
    expect(edgeKey({ x: 0, z: 0 }, { x: 10, z: 0 })).toBe(edgeKey({ x: 10, z: 0 }, { x: 0, z: 0 }));
  });

  it('only builds buildings near the player and unloads them after he moves away', () => {
    const distant: Building = {
      id: 'way/77', height: 6, footprints: [{
        outer: [{ x: 1000, z: 0 }, { x: 1010, z: 0 }, { x: 1010, z: 10 }, { x: 1000, z: 10 }], holes: []
      }]
    };
    const distantSlab: Slab = { building: distant, footprint: distant.footprints[0], grid };
    const osm = new OsmConstructions(storage());
    osm.update(5, 5);
    osm.setSlabs([slab, distantSlab], [building, distant]);
    expect(osm.group.children).toHaveLength(8);
    expect(osm.collides(7, 0)).toBe(true);
    osm.update(1005, 5);
    expect(osm.group.children).toHaveLength(4);
    expect(osm.collides(5, 0)).toBe(false);
    expect(osm.floor(1, 1)).toBe(20.12);
  });

  it('merges buildings beyond the edit range into a few draw calls and restores detail up close', () => {
    const meshCount = (osm: OsmConstructions) => { let count = 0; osm.group.traverse(o => { if (o instanceof THREE.Mesh) count++; }); return count; };
    const osm = new OsmConstructions(storage());
    osm.update(5, 5);
    osm.setSlabs([slab], [building]);
    const detailedMeshes = meshCount(osm);
    expect(detailedMeshes).toBeGreaterThan(8);
    osm.update(105, 5);
    expect(osm.group.children).toHaveLength(1);
    expect(osm.group.children[0].userData.baked).toBe(true);
    expect(meshCount(osm)).toBeLessThanOrEqual(3);
    expect(osm.collides(7, 0)).toBe(true);
    osm.update(5, 5);
    expect(osm.group.children).toHaveLength(8);
    expect(meshCount(osm)).toBe(detailedMeshes);
  });

  it('builds a wall shared by two buildings only once', () => {
    const neighbor: Building = {
      id: 'way/9', height: 6, footprints: [{
        outer: [{ x: 10, z: 2 }, { x: 20, z: 2 }, { x: 20, z: 8 }, { x: 10, z: 8 }], holes: []
      }]
    };
    const neighborSlab: Slab = { building: neighbor, footprint: neighbor.footprints[0], grid };
    const osm = new OsmConstructions(storage());
    osm.setSlabs([slab, neighborSlab], [building, neighbor]);
    const walls = osm.group.children.map(child => osm.edgeFromObject(child)!);
    expect(walls.filter(edge => edge.building === 'way/9')).toHaveLength(3);
    expect(walls.filter(edge => edge.building === building.id)).toHaveLength(8);
    expect(osm.collides(10, 5)).toBe(true);
  });

  it('supports courtyard walls and reports changed OSM geometry without deleting edits', () => {
    const store = storage(), osm = new OsmConstructions(store);
    osm.setSlabs([slab], [building]);
    const edge = osm.nearest(slab, { x: 5, z: 3 });
    osm.edit(edge, 'wall', { x: 1, z: 1 }, [building]);
    expect(osm.collides(5, 3)).toBe(true);
    const saved = store.getItem('everse.osm-constructions.v1');
    const changed: Building = { ...building, footprints: [{ outer: slab.footprint.outer, holes: [] }] };
    osm.setSlabs([{ building: changed, footprint: changed.footprints[0], grid }], [changed]);
    expect(osm.warning).toContain('no longer match');
    expect(store.getItem('everse.osm-constructions.v1')).toBe(saved);
  });

  it('restores procedural walls from a version 1 save and upgrades it on edit', () => {
    const store = storage();
    const firstEdge = edgeKey(building.footprints[0].outer[0], building.footprints[0].outer[1]);
    store.setItem('everse.osm-constructions.v1', JSON.stringify({
      version: 1, buildings: [[building.id, 42, [[firstEdge, 1]]]]
    }));
    const osm = new OsmConstructions(store);
    osm.setSlabs([slab], [building]);
    expect(osm.group.children).toHaveLength(8);
    const otherEdge = osm.nearest(slab, { x: 10, z: 5 });
    osm.edit(otherEdge, 'wall', { x: 5, z: 5 }, [building]);
    expect(osm.group.children).toHaveLength(8);
    expect(JSON.parse(store.getItem('everse.osm-constructions.v1')!).version).toBe(2);
  });

  it('rejects short openings, player-overlapping walls and failed saves', () => {
    const short: Building = { id: 'way/1', height: 5, footprints: [{ outer: [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 4 }, { x: 0, z: 4 }], holes: [] }] };
    const shortSlab: Slab = { building: short, footprint: short.footprints[0], grid };
    const store = storage(), osm = new OsmConstructions(store);
    osm.setSlabs([shortSlab], [short]);
    const edge = osm.nearest(shortSlab, { x: 0.5, z: 0 });
    expect(() => osm.edit(edge, 'wall', { x: 0.5, z: 0 }, [short])).toThrow('Move away');
    osm.edit(edge, 'wall', { x: 3, z: 3 }, [short]);
    expect(() => osm.edit(edge, 'door', { x: 3, z: 3 }, [short])).toThrow('too short');
    const before = store.getItem('everse.osm-constructions.v1');
    vi.spyOn(store, 'setItem').mockImplementation(() => { throw new Error('Storage full'); });
    const other = osm.nearest(shortSlab, { x: 1, z: 2 });
    expect(() => osm.edit(other, 'wall', { x: 3, z: 3 }, [short])).toThrow('Storage full');
    expect(store.getItem('everse.osm-constructions.v1')).toBe(before);
    expect(osm.group.children).toHaveLength(4);
  });

  it('rejects unsupported saves and openings too far from the player', () => {
    const store = storage();
    store.setItem('everse.osm-constructions.v1', '{"version":3,"buildings":[]}');
    expect(() => new OsmConstructions(store)).toThrow('Unsupported');
    store.clear();
    const osm = new OsmConstructions(store);
    osm.setSlabs([slab], [building]);
    const edge = osm.nearest(slab, { x: 5, z: 0 });
    osm.edit(edge, 'wall', { x: 5, z: 5 }, [building]);
    expect(() => osm.edit(edge, 'door', { x: 50, z: 50 }, [building])).toThrow('within 10 m');
    expect(osm.collides(5, 0)).toBe(true);
    expect(() => osm.nearest(slab, { x: 1.7, z: 1.7 })).toThrow('closer to an edge');
  });

  it('aligns a diagonal wall with the changing terrain at every slope break', () => {
    const angled: Building = { id: 'way/42', height: 5, footprints: [{
      outer: [{ x: 2, z: 1 }, { x: 18, z: 17 }, { x: 14, z: 21 }, { x: -2, z: 5 }], holes: []
    }] };
    const height = (x: number, z: number) => 30 + x * 0.1 + z * 0.2 + Math.max(0, x + z - 10) * 0.3;
    const tilted: Slab = { building: angled, footprint: angled.footprints[0], grid: { origin: { x: 0, z: 0 }, step: 10, height } };
    const osm = new OsmConstructions(storage());
    osm.setSlabs([tilted], [angled]);
    const edge = osm.nearest(tilted, { x: 8, z: 7 });
    osm.edit(edge, 'wall', { x: -5, z: -5 }, [angled]);
    const wall = osm.group.children[0];
    wall.updateMatrixWorld(true);
    const mesh = wall.children[0];
    expect(mesh).toBeInstanceOf(THREE.Mesh);
    const positions = (mesh as THREE.Mesh).geometry.getAttribute('position');
    let bottoms = 0;
    for (let i = 0; i < positions.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
      const nearestOnEdge = (point.x + point.z + 1) / 2;
      const x = nearestOnEdge, z = nearestOnEdge - 1;
      const difference = point.y - (height(x, z) + 0.12);
      if (Math.abs(difference) < 0.001) bottoms++;
      expect(difference).toBeGreaterThanOrEqual(-0.001);
    }
    expect(bottoms).toBeGreaterThan(12);
  });

  it('previews the actual replacement without saving and restores hidden walls', () => {
    const store = storage(), osm = new OsmConstructions(store);
    osm.setSlabs([slab], [building]);
    const edge = osm.nearest(slab, { x: 5, z: 0 });
    osm.edit(edge, 'wall', { x: 5, z: 5 }, [building]);
    const before = store.getItem('everse.osm-constructions.v1');
    const plan = osm.planEdit(edge, 'door', { x: 5, z: 5 }, [building]);
    const scene = new THREE.Scene(), preview = new ConstructionPreview(scene);
    preview.show(plan);
    expect(plan.original?.visible).toBe(false);
    expect(store.getItem('everse.osm-constructions.v1')).toBe(before);
    const ghost = scene.getObjectByName('construction-preview');
    expect(ghost).toBeDefined();
    const ghostMesh = ghost!.children[0] as THREE.Mesh;
    expect((ghostMesh.material as THREE.Material).transparent).toBe(true);
    expect(ghostMesh.castShadow).toBe(false);
    const position = Array.from(ghostMesh.geometry.getAttribute('position').array);
    preview.clear();
    expect(plan.original?.visible).toBe(true);
    expect(scene.getObjectByName('construction-preview')).toBeUndefined();
    plan.commit();
    const built = osm.group.children[0].children[0] as THREE.Mesh;
    expect(built.castShadow).toBe(true);
    expect((built.material as THREE.Material).shadowSide).toBe(THREE.BackSide);
    expect(Array.from(built.geometry.getAttribute('position').array)).toEqual(position);
  });
});
