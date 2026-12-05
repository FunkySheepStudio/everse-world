import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { UpperFloors, upperLevels, type FloorSource } from '../src/upper-floors';
import { FLOOR_SPACING, WALL_HEIGHT } from '../src/building-geometry';
import { buildingPalette } from '../src/building-palette';
import { buildingStyle } from '../src/building-style';

function storage(initial: string | null = null): Storage {
  let value = initial;
  return {
    getItem: () => value, setItem: (_key, next) => { value = next; },
    removeItem: () => { value = null; }, clear: () => { value = null; }, key: () => null,
    get length() { return value === null ? 0 : 1; }
  };
}

const source: FloorSource = {
  id: 'osm:way/123', min: 100, max: 100, seed: 42, version: 'v1',
  footprint: { outer: [{ x: -4, z: -4 }, { x: 4, z: -4 }, { x: 4, z: 4 }, { x: -4, z: 4 }], holes: [] }
};

function setup(store = storage()): { floors: UpperFloors; scene: THREE.Scene; store: Storage } {
  const scene = new THREE.Scene(), floors = new UpperFloors(scene, store);
  floors.sync(id => id === source.id ? source : undefined);
  return { floors, scene, store };
}

describe('upper floors and stairs', () => {
  it('creates seeded, walkable floors and stairs for an edited building without storing geometry', () => {
    const first = setup(), second = setup();
    expect(first.floors.generateProcedural(source, source.seed)).toBe('created');
    expect(second.floors.generateProcedural(source, source.seed)).toBe('created');
    const saved = first.store.getItem('everse.upper-floors.v1')!;
    expect(saved).toBe(second.store.getItem('everse.upper-floors.v1'));
    expect(saved).not.toContain('geometry');
    expect(first.floors.generateProcedural(source, source.seed)).toBe('exists');
    const site = JSON.parse(saved).sites[0] as [string, number, number, number, number, number, unknown[]];
    expect(site[4]).toBeGreaterThan(0);
    expect(site[5]).toBe((1 << site[4]) - 1);
    expect(site[6].length).toBeGreaterThan(0);
    const centerX = site[1] / 100, centerZ = site[2] / 100;
    expect(first.floors.walkHeight(centerX - 0.8, centerZ - 2.2, 100, 100)).toBeGreaterThan(100);
    expect(first.scene.getObjectByName('upper-floors')?.children.some(child => child.userData.stairs)).toBe(true);
    const roof = first.scene.getObjectByName('generated-roof-surface') as THREE.Mesh;
    expect(roof).toBeDefined();
    const floor = first.scene.getObjectByName('upper-floors')!.children[0].children[0] as THREE.Mesh;
    expect((floor.material as THREE.MeshLambertMaterial).color).toEqual(buildingPalette(source.seed).wall);
    const staircase = first.scene.getObjectByName('upper-floors')!.children.find(child => child.userData.stairs)!;
    expect(((staircase.children[0] as THREE.Mesh).material as THREE.MeshLambertMaterial).color).toEqual(buildingPalette(source.seed).floor);
    const roofColor = roof.geometry.getAttribute('color');
    const roofTint = new THREE.Color().fromBufferAttribute(roofColor, 0), expectedRoof = buildingPalette(source.seed, site[4]).roof;
    expect(roofTint.r).toBeCloseTo(expectedRoof.r, 5);
    expect(roofTint.g).toBeCloseTo(expectedRoof.g, 5);
    expect(roofTint.b).toBeCloseTo(expectedRoof.b, 5);
    const roofBottom = new THREE.Box3().setFromObject(roof).min.y;
    expect(roofBottom).toBeCloseTo(100 + site[4] * FLOOR_SPACING + WALL_HEIGHT);
    const upper = first.scene.getObjectByName('upper-floors')!;
    const topWall = Math.max(...upper.children
      .filter(child => child.userData.upper?.level === site[4] && child.userData.upper?.edge)
      .map(child => new THREE.Box3().setFromObject(child).max.y));
    expect(roofBottom).toBeCloseTo(topWall);
    const restored = setup(first.store);
    expect(restored.scene.getObjectByName('generated-roof-surface')).toBeDefined();
  });

  it('restores generated and edited upper walls with their openings and collisions across restarts', () => {
    const first = setup();
    expect(first.floors.generateProcedural(source, source.seed)).toBe('created');
    first.floors.plan(source, 1, 'door', { x: 4, z: 0 }).commit();
    const saved = first.store.getItem('everse.upper-floors.v1');
    const walls = (scene: THREE.Scene) => scene.getObjectByName('upper-floors')!.children
      .filter(child => child.userData.upper?.edge)
      .map(child => [child.userData.upper.level, child.userData.upper.edge, child.children.length]);
    const expected = walls(first.scene);
    expect(expected.length).toBeGreaterThan(1);
    expect(first.floors.collides(4, 0, 103.8)).toBe(false);
    expect(first.floors.collides(4, 2, 103.8)).toBe(true);

    const restored = setup(first.store);
    expect(walls(restored.scene)).toEqual(expected);
    expect(restored.floors.collides(4, 0, 103.8)).toBe(false);
    expect(restored.floors.collides(4, 2, 103.8)).toBe(true);
    expect(first.store.getItem('everse.upper-floors.v1')).toBe(saved);
    restored.floors.plan(source, 1, 'window', { x: 4, z: 0 }).commit();
    expect(walls(setup(first.store).scene)).toEqual(walls(restored.scene));
    expect(walls(restored.scene)).toHaveLength(expected.length);
  });

  it('rejects malformed walls in roof-enabled saved records', () => {
    const invalid = JSON.stringify({ version: 1, sites: [[source.id, 0, 0, 10000, 1, 1, 'invalid', true]] });
    expect(() => new UpperFloors(new THREE.Scene(), storage(invalid))).toThrow('Invalid upper-floor walls');
  });

  it('continues to restore walls from older records without a roof flag', () => {
    const saved = JSON.stringify({ version: 1, sites: [
      [source.id, 0, 0, 10000, 1, 0, [[1, '400,-400:400,400', 1]]]
    ] });
    const restored = setup(storage(saved));
    expect(restored.floors.collides(4, 0, 103.8)).toBe(true);
    expect(restored.scene.getObjectByName('generated-roof-surface')).toBeUndefined();
  });

  it('generates and restores a roof when the footprint cannot fit a stairwell', () => {
    const small: FloorSource = {
      ...source,
      id: 'osm:way/456',
      footprint: { outer: [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 4 }, { x: 0, z: 4 }], holes: [] }
    };
    const store = storage(), scene = new THREE.Scene(), floors = new UpperFloors(scene, store);
    const resolve = (id: string) => id === small.id ? small : undefined;
    floors.sync(resolve);
    expect(floors.generateProcedural(small, source.seed)).toBe('created-roof');
    expect(scene.getObjectByName('generated-roof-surface')).toBeDefined();
    expect(scene.getObjectByName('upper-floors')?.children).toHaveLength(1);
    expect(JSON.parse(store.getItem('everse.upper-floors.v1')!).sites[0][4]).toBe(0);
    const restoredScene = new THREE.Scene(), restored = new UpperFloors(restoredScene, store);
    restored.sync(resolve);
    expect(restored.generateProcedural(small, source.seed)).toBe('exists');
    expect(restoredScene.getObjectByName('generated-roof-surface')).toBeDefined();
  });

  it('closes the roof above the stairs while leaving the floors open, including after reload', () => {
    const { floors, scene, store } = setup();
    expect(floors.generateProcedural(source, source.seed)).toBe('created');
    const site = JSON.parse(store.getItem('everse.upper-floors.v1')!).sites[0];
    const x = site[1] / 100, z = site[2] / 100;
    const check = (current: THREE.Scene) => {
      current.updateMatrixWorld(true);
      const roof = current.getObjectByName('generated-roof-surface')!;
      const floor = current.getObjectByName('upper-floors')!.children[0];
      const ray = new THREE.Raycaster(new THREE.Vector3(x, 130, z), new THREE.Vector3(0, -1, 0));
      expect(ray.intersectObject(roof, true).length).toBeGreaterThan(0);
      expect(ray.intersectObject(floor, true)).toHaveLength(0);
    };
    check(scene);
    check(setup(store).scene);
  });

  it('renders each roof style on a suitable footprint and falls back to a parapet otherwise', () => {
    const roofFor = (seed: number, footprint: FloorSource['footprint'], appearance?: FloorSource['appearance']): THREE.Mesh => {
      const roofSource: FloorSource = { ...source, seed, footprint, appearance };
      const store = storage(JSON.stringify({ version: 1, sites: [[source.id, 0, 0, 10000, 0, 0, [], true]] }));
      const scene = new THREE.Scene();
      new UpperFloors(scene, store).sync(id => id === source.id ? roofSource : undefined);
      return scene.getObjectByName('generated-roof-surface') as THREE.Mesh;
    };
    const seedFor = (kind: string) => Array.from({ length: 500 }, (_, i) => i + 1).find(seed => buildingStyle(seed).roof === kind)!;
    const rectangle = { outer: [{ x: -6, z: -4 }, { x: 6, z: -4 }, { x: 6, z: 4 }, { x: -6, z: 4 }], holes: [] };
    const lShape = { outer: [{ x: 0, z: 0 }, { x: 8, z: 0 }, { x: 8, z: 4 }, { x: 4, z: 4 }, { x: 4, z: 8 }, { x: 0, z: 8 }], holes: [] };
    const height = (mesh: THREE.Mesh) => { const box = new THREE.Box3().setFromObject(mesh); return box.max.y - box.min.y; };
    expect(height(roofFor(seedFor('flat'), rectangle))).toBeCloseTo(0.16);
    expect(height(roofFor(seedFor('gable'), rectangle))).toBeGreaterThan(0.8);
    expect(height(roofFor(seedFor('pyramid'), rectangle))).toBeGreaterThan(0.8);
    expect(height(roofFor(seedFor('gable'), lShape))).toBeCloseTo(0.66);
    const mapped = roofFor(seedFor('flat'), rectangle, { roofShape: 'gable', roofColor: '#123456' });
    expect(height(mapped)).toBeGreaterThan(0.8);
    expect(new THREE.Color().fromBufferAttribute(mapped.geometry.getAttribute('color'), 0).getHexString()).toBe('123456');
    const gable = roofFor(seedFor('gable'), rectangle);
    gable.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(1, 130, 1), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(gable)).toHaveLength(1);
    expect(new THREE.Box3().setFromObject(gable).min.y).toBeCloseTo(100 + WALL_HEIGHT);
  });

  it('preserves courtyard openings in the roof', () => {
    const courtyard: FloorSource = {
      ...source,
      footprint: {
        outer: [{ x: -6, z: -6 }, { x: 6, z: -6 }, { x: 6, z: 6 }, { x: -6, z: 6 }],
        holes: [[{ x: 3, z: 3 }, { x: 5, z: 3 }, { x: 5, z: 5 }, { x: 3, z: 5 }]]
      }
    };
    const store = storage(JSON.stringify({ version: 1, sites: [[source.id, -200, -200, 10000, 1, 1, [], true]] }));
    const scene = new THREE.Scene(), floors = new UpperFloors(scene, store);
    floors.sync(id => id === courtyard.id ? courtyard : undefined);
    scene.updateMatrixWorld(true);
    const roof = scene.getObjectByName('generated-roof-surface')!;
    expect(roof).toBeDefined();
    const ray = new THREE.Raycaster(new THREE.Vector3(4, 120, 4), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(roof, true)).toHaveLength(0);
  });

  it('previews, saves and reloads floors with an open stairwell', () => {
    const { floors, scene, store } = setup();
    const plan = floors.plan(source, 0, 'floor', { x: 0, z: 0 });
    const previewMaterial = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.4, side: THREE.DoubleSide });
    const preview = plan.render(previewMaterial);
    expect(store.getItem('everse.upper-floors.v1')).toBeNull();
    const previewPosition = Array.from((preview.children[0] as THREE.Mesh).geometry.getAttribute('position').array);
    plan.commit();
    scene.updateMatrixWorld(true);
    const floorsMesh = scene.getObjectByName('upper-floors')!;
    const built = floorsMesh.children[0].children[0] as THREE.Mesh;
    expect((built.material as THREE.Material).shadowSide).toBe(THREE.BackSide);
    expect(Array.from(built.geometry.getAttribute('position').array)).toEqual(previewPosition);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 110, 0), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(floorsMesh, true)).toHaveLength(0);
    ray.set(new THREE.Vector3(3, 110, 3), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(floorsMesh, true)[0].point.y).toBeCloseTo(103.8);
    expect(floorsMesh.getObjectByName('generated-roof-surface')).toBeUndefined();
    const restored = setup(store);
    expect(restored.scene.getObjectByName('upper-floors')?.children).toHaveLength(1);
    expect(store.getItem('everse.upper-floors.v1')).not.toContain('geometry');
  });

  it('walks up and down two alternating stair flights without falling off an upper floor', () => {
    const { floors } = setup();
    floors.plan(source, 0, 'floor', { x: 0, z: 0 }).commit();
    floors.plan(source, 0, 'stairs', { x: 0, z: 0 }).commit();
    floors.plan(source, 1, 'floor', { x: 0, z: 0 }).commit();
    floors.plan(source, 2, 'stairs', { x: 0, z: 0 }).commit();
    let height = 100;
    const step = (x: number, z: number) => {
      const next = floors.walkHeight(x, z, height, 100);
      expect(next).toBeDefined();
      expect(Math.abs(next! - height)).toBeLessThan(0.55);
      height = next!;
    };
    for (let z = -2.2; z <= 2.2; z += 0.1) step(-0.8, z);
    step(-0.8, 2.25);
    expect(height).toBeCloseTo(103.8);
    for (let x = -0.8; x <= 0.8; x += 0.1) step(x, 2.25);
    for (let z = 2.2; z >= -2.2; z -= 0.1) step(0.8, z);
    step(0.8, -2.25);
    expect(height).toBeCloseTo(107.6);
    expect(floors.walkHeight(5, 0, height, 100)).toBeUndefined();
    for (let z = -2.2; z <= 2.2; z += 0.1) step(0.8, z);
    step(0.8, 2.25);
    expect(height).toBeCloseTo(103.8);
  });

  it('previews open treads and walks at the height of the actual steps', () => {
    const { floors, scene } = setup();
    floors.plan(source, 0, 'floor', { x: 0, z: 0 }).commit();
    const plan = floors.plan(source, 0, 'stairs', { x: 0, z: 0 });
    const preview = plan.render(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    preview.updateMatrixWorld(true);
    const z = -2.2 + 8.5 * 4.4 / 18, top = 100 + 9 * 3.8 / 18;
    const ray = new THREE.Raycaster(new THREE.Vector3(-0.8, 100.5, z), new THREE.Vector3(0, 1, 0));
    const underside = ray.intersectObject(preview, true)[0];
    expect(underside.point.y).toBeCloseTo(top - 0.1);
    plan.commit();
    expect(floors.walkHeight(-0.8, z, top, 100)).toBeCloseTo(top);
    scene.updateMatrixWorld(true);
    const built = scene.getObjectByName('upper-floors')!.children.find(child => child.userData.stairs)!;
    const hit = ray.intersectObject(built, true)[0];
    expect(hit.point.y).toBeCloseTo(underside.point.y);
  });

  it('joins upper-level walls to the underside of the next floor', () => {
    const { floors, scene } = setup();
    floors.plan(source, 0, 'floor', { x: 0, z: 0 }).commit();
    floors.plan(source, 1, 'wall', { x: 4, z: 0 }).commit();
    floors.plan(source, 1, 'floor', { x: 0, z: 0 }).commit();
    const group = scene.getObjectByName('upper-floors')!;
    const wall = group.children.find(child => child.userData.upper?.level === 1 && child.userData.upper.edge)!;
    const ceiling = group.children.find(child => child.userData.upper?.level === 2)!;
    const wallTop = new THREE.Box3().setFromObject(wall).max.y;
    const ceilingBottom = new THREE.Box3().setFromObject(ceiling).min.y;
    expect(wallTop - ceilingBottom).toBeGreaterThanOrEqual(0);
    expect(wallTop - ceilingBottom).toBeLessThan(0.02);
  });

  it('builds walls and openings on the selected level without blocking the ground floor', () => {
    const { floors } = setup();
    floors.plan(source, 0, 'floor', { x: 0, z: 0 }).commit();
    const player = { x: 0, z: 0, foot: 103.8 };
    expect(() => floors.plan(source, 1, 'door', { x: 4, z: 0 }, player)).toThrow('wall');
    floors.plan(source, 1, 'wall', { x: 4, z: 0 }, player).commit();
    expect(floors.collides(4, 0, 103.8)).toBe(true);
    expect(floors.collides(4, 0, 100)).toBe(false);
    floors.plan(source, 1, 'door', { x: 4, z: 0 }, player).commit();
    expect(floors.collides(4, 0, 103.8)).toBe(false);
    expect(floors.collides(4, 2, 103.8)).toBe(true);
  });

  it('rejects unsafe footprints and failed writes without overwriting existing data', () => {
    const { floors, store } = setup();
    const narrow: FloorSource = { ...source, footprint: { outer: [{ x: 0, z: 0 }, { x: 3, z: 0 }, { x: 3, z: 3 }, { x: 0, z: 3 }], holes: [] } };
    expect(() => floors.plan(narrow, 0, 'floor', { x: 1, z: 1 })).toThrow('clear area');
    expect(() => floors.plan({ ...source, min: 98 }, 0, 'floor', { x: 0, z: 0 })).toThrow('uneven');
    const plan = floors.plan(source, 0, 'floor', { x: 0, z: 0 });
    vi.spyOn(store, 'setItem').mockImplementation(() => { throw new Error('Storage full'); });
    expect(() => plan.commit()).toThrow('Storage full');
    expect(store.getItem('everse.upper-floors.v1')).toBeNull();
    expect(() => new UpperFloors(new THREE.Scene(), storage('{"version":2,"sites":[]}'))).toThrow('Unsupported');
  });

  it('merges distant floors into a few meshes and keeps them editable once the player is close', () => {
    const resolve = (id: string) => id === source.id ? source : undefined;
    const scene = new THREE.Scene(), floors = new UpperFloors(scene, storage());
    const meshes = () => { let count = 0; scene.traverse(o => { if (o instanceof THREE.Mesh) count++; }); return count; };
    floors.sync(resolve, [source], { x: 0, z: 0 });
    const detailed = meshes();
    expect(detailed).toBeGreaterThan(10);
    floors.sync(resolve, [source], { x: 200, z: 0 });
    expect(meshes()).toBeLessThanOrEqual(4);
    expect(scene.getObjectByName('upper-floors-baked')).toBeDefined();
    expect(floors.intersect(new THREE.Raycaster(new THREE.Vector3(0, 130, 0), new THREE.Vector3(0, -1, 0)))).toBeUndefined();
    floors.sync(resolve, [source], { x: 10, z: 0 });
    expect(meshes()).toBe(detailed);
  });

  it('keeps only the levels within vertical reach editable and merges the others', () => {
    const tall: FloorSource = { ...source, id: 'osm:way/901', footprint: { outer: [{ x: -15, z: -12 }, { x: 15, z: -12 }, { x: 15, z: 12 }, { x: -15, z: 12 }], holes: [] } };
    const resolve = (id: string) => id === tall.id ? tall : undefined;
    const scene = new THREE.Scene(), store = storage(), floors = new UpperFloors(scene, store);
    floors.sync(resolve);
    for (let i = 0; i < 6; i++) floors.plan(tall, i, 'floor', { x: 0, z: 0 }).commit();
    const levels = () => new Set(scene.getObjectByName('upper-floors')!.children.map(child => child.userData.upper?.level).filter(Boolean));
    floors.sync(resolve, [tall], { x: 0, y: 101.7, z: 0 });
    expect([...levels()].sort()).toEqual([1, 2, 3]);
    expect(scene.getObjectByName('upper-floors-baked')).toBeDefined();
    floors.sync(resolve, [tall], { x: 0, y: 125, z: 0 });
    expect([...levels()].sort()).toEqual([3, 4, 5, 6]);
    floors.sync(resolve, [tall], { x: 0, z: 0 });
    expect([...levels()].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('leaves a shared upper-level wall to the neighbour with the lower id', () => {
    const twin: FloorSource = {
      ...source, id: 'osm:way/124',
      footprint: { outer: [{ x: 4, z: -4 }, { x: 12, z: -4 }, { x: 12, z: 4 }, { x: 4, z: 4 }], holes: [] }
    };
    const resolve = (id: string) => id === source.id ? source : id === twin.id ? twin : undefined;
    const scene = new THREE.Scene(), floors = new UpperFloors(scene, storage());
    floors.sync(resolve, [source, twin]);
    const shared = (id: string) => scene.children.flatMap(group => group.children)
      .filter(child => child.userData.upper?.edge === '400,-400:400,400' && child.userData.upper.key.startsWith(id));
    expect(shared(source.id).length).toBeGreaterThan(0);
    expect(shared(twin.id)).toHaveLength(0);
  });

  it('gives bigger footprints more floors than small ones', () => {
    const average = (area: number) => Array.from({ length: 100 }, (_, i) => upperLevels(area, i / 100))
      .reduce((sum, levels) => sum + levels, 0) / 100;
    const areas = [25, 60, 120, 250, 500, 1000];
    const means = areas.map(average);
    for (let i = 1; i < means.length; i++) expect(means[i]).toBeGreaterThan(means[i - 1]);
    for (const roll of [0, 0.3, 0.7, 0.99]) {
      const levels = areas.map(area => upperLevels(area, roll));
      expect(levels).toEqual([...levels].sort((a, b) => a - b));
    }
    expect(upperLevels(10000, 0.99)).toBeLessThanOrEqual(6);
    expect(upperLevels(1, 0)).toBe(1);
  });

  it('generates upper floors from the seed for nearby buildings and stores them only once edited', () => {
    const big: FloorSource = {
      ...source, id: 'osm:way/900',
      footprint: { outer: [{ x: -15, z: -12 }, { x: 15, z: -12 }, { x: 15, z: 12 }, { x: -15, z: 12 }], holes: [] }
    };
    const resolve = (id: string) => id === source.id ? source : id === big.id ? big : undefined;
    const scene = new THREE.Scene(), store = storage(), floors = new UpperFloors(scene, store);
    floors.sync(resolve, [source, big]);
    expect(scene.children.filter(child => child.name === 'upper-floors')).toHaveLength(2);
    expect(scene.getObjectByName('generated-roof-surface')).toBeDefined();
    expect(store.getItem('everse.upper-floors.v1')).toBeNull();
    const topOf = (current: THREE.Scene) => current.children.map(child => new THREE.Box3().setFromObject(child).max.y);
    const heights = topOf(scene);
    expect(heights[1]).toBeGreaterThan(heights[0]);
    const other = new THREE.Scene();
    new UpperFloors(other, storage()).sync(resolve, [source, big]);
    expect(topOf(other)).toEqual(heights);

    const before = scene.children.length;
    floors.plan(source, 1, 'door', { x: 4, z: 0 }).commit();
    const saved = JSON.parse(store.getItem('everse.upper-floors.v1')!);
    expect(saved.sites).toHaveLength(1);
    expect(saved.sites[0][0]).toBe(source.id);
    expect(scene.children).toHaveLength(before);
    floors.sync(resolve, []);
    expect(scene.children.filter(child => child.name === 'upper-floors')).toHaveLength(1);
    const restored = new THREE.Scene();
    new UpperFloors(restored, store).sync(resolve, [source, big]);
    expect(topOf(restored).sort()).toEqual(heights.slice().sort());
  });
});
