import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { tileOrigin, tileToGeo, TILE_SIZE, toWorld, worldToTile } from '../src/geo';
import { World } from '../src/world';
import { NATURE_CELLS } from '../src/nature';
import type { Cave } from '../src/landscape';
import { OsmConstructions } from '../src/osm-construction';
import { UpperFloors } from '../src/upper-floors';
import { WorldWorker } from '../src/world-worker-client';
import { prepareNeighborhood } from '../src/world-generation';
import { generateTileVegetation } from '../src/vegetation-generation';
import { buildingPalette } from '../src/building-palette';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mockElevation(red = 129, green = 44, slope = false): void {
  const pixels = new Uint8ClampedArray(32 * 32 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = red; pixels[i + 1] = green + (slope ? Math.floor((i / 4) % 32) * 5 : 0); pixels[i + 3] = 255;
  }
  vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage: () => {}, getImageData: () => ({ data: pixels }) }) }) });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 32, height: 32, close: () => {} }));
}

function osmResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
}

describe('streaming world', () => {
  it('keeps the mirror world flight-only and permits landing again near the ground', async () => {
    vi.useFakeTimers();
    mockElevation();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [] }) : { ok: true, blob: async () => new Blob() }));
    const scene = new THREE.Scene(), world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(5000);
    const ground = world.ground(0, 0)!;
    expect(scene.getObjectByName('mirror-world')).toBeDefined();
    expect(scene.getObjectByName('mirror-towers')).toBeUndefined();
    expect(world.isMirrorFlight(0, 0, ground + 500)).toBe(true);
    expect(world.landing(0, 0, ground + 500)).toBeUndefined();
    expect(world.isMirrorFlight(0, 0, ground + 20)).toBe(false);
    expect(world.landing(0, 0, ground + 20)?.height).toBeCloseTo(ground);
    expect(world.canWalk(5 * TILE_SIZE, 0)).toBe(false);
    world.update(5 * TILE_SIZE, 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(scene.getObjectByName('mirror-world')).toBeDefined();
    expect(scene.getObjectByName('mirror-towers')).toBeUndefined();
  });

  it('streams a mapped viewpoint as one nearby decorative landmark', async () => {
    vi.useFakeTimers();
    mockElevation();
    const tile = worldToTile(0, 0), origin = tileOrigin(tile);
    const x = origin.x + TILE_SIZE / 2, z = origin.z + TILE_SIZE / 2;
    const location = tileToGeo(tile.x + 0.5, tile.y + 0.5);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [{ type: 'node', id: 937, tags: { tourism: 'viewpoint' }, ...location }] })
      : { ok: true, blob: async () => new Blob() }));
    const prepare = vi.spyOn(WorldWorker.prototype, 'prepare').mockImplementation(async input => {
      const prepared = prepareNeighborhood(input);
      for (const heights of prepared.heights) heights.heights.fill(20);
      return prepared;
    });
    try {
      const scene = new THREE.Scene(), world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
      world.update(x, z);
      await vi.advanceTimersByTimeAsync(5000);
      const markers: THREE.InstancedMesh[] = [];
      scene.traverse(object => { if (object instanceof THREE.InstancedMesh && object.name === 'osm-viewpoints') markers.push(object); });
      expect(markers).toHaveLength(1);
      expect(markers[0].count).toBe(1);
      expect(world.canWalk(x, z)).toBe(true);
      world.update(x + 4 * TILE_SIZE, z);
      expect(scene.getObjectByName('osm-viewpoints')).toBeUndefined();
      await vi.advanceTimersByTimeAsync(5000);
      world.update(x, z);
      await vi.advanceTimersByTimeAsync(5000);
      expect(scene.getObjectByName('osm-viewpoints')).toBeDefined();
    } finally {
      prepare.mockRestore();
    }
  });

  it('discards a late neighborhood generation after moving to another tile', async () => {
    vi.useFakeTimers();
    mockElevation();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [] }) : { ok: true, blob: async () => new Blob() }));
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const prepare = vi.spyOn(WorldWorker.prototype, 'prepare').mockImplementationOnce(async input => {
      await pending;
      return prepareNeighborhood(input);
    });
    try {
      const scene = new THREE.Scene(), world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
      world.update(0, 0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(prepare).toHaveBeenCalledTimes(1);
      const terrain: THREE.Mesh[] = [];
      scene.traverse(object => {
        if (object instanceof THREE.Mesh && object.geometry.getAttribute('grass')) terrain.push(object);
      });
      expect(terrain).toHaveLength(9);
      const removed = vi.fn(), kept = vi.fn();
      terrain[0].addEventListener('dispose', removed);
      terrain[0].geometry.addEventListener('dispose', removed);
      const sharedMaterial = terrain[0].material as THREE.Material;
      sharedMaterial.addEventListener('dispose', kept);
      const origin = tileOrigin(worldToTile(0, 0));
      const nextX = origin.x + 3 * TILE_SIZE + 1;
      world.update(nextX, 0);
      expect(removed).toHaveBeenCalledTimes(2);
      expect(kept).not.toHaveBeenCalled();
      sharedMaterial.removeEventListener('dispose', kept);
      await vi.advanceTimersByTimeAsync(5000);
      expect(world.status().text).toContain('Buildings ready');
      expect(world.canWalk(nextX, 0)).toBe(true);
      const committed = scene.getObjectByName('osm-linear-features');
      expect(committed).toBeDefined();
      release();
      await vi.advanceTimersByTimeAsync(1000);
      expect(scene.getObjectByName('osm-linear-features')).toBe(committed);
      expect(world.canWalk(nextX, 0)).toBe(true);
    } finally {
      prepare.mockRestore();
    }
  });

  it('discards vegetation for an unloaded tile and continues generating the new neighborhood', async () => {
    vi.useFakeTimers();
    mockElevation();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [] }) : { ok: true, blob: async () => new Blob() }));
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const vegetation = vi.spyOn(WorldWorker.prototype, 'vegetation').mockImplementationOnce(async input => {
      await pending;
      return generateTileVegetation(input);
    });
    try {
      const scene = new THREE.Scene(), world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
      world.update(0, 0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(vegetation).toHaveBeenCalledTimes(1);
      const oldGroups = new Set(scene.children);
      const origin = tileOrigin(worldToTile(0, 0));
      world.update(origin.x + 3 * TILE_SIZE + 1, 0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(world.status().text).toContain('Buildings ready');
      release();
      await vi.advanceTimersByTimeAsync(5000);
      expect(world.status().text).not.toContain('Vegetation');
      expect(vegetation.mock.calls.length).toBeGreaterThan(1);
      expect(scene.children.filter(child => oldGroups.has(child) && child.children.some(object => object.name === 'procedural-forest'))).toHaveLength(0);
      expect(scene.getObjectByName('procedural-forest')).toBeDefined();
    } finally {
      vegetation.mockRestore();
    }
  });

  it('keeps sloped terrain intact under a level OSM slab and builds upper floors', async () => {
    vi.useFakeTimers();
    mockElevation(129, 44, true);
    const geometry = [
      { lat: 44.61900, lon: 4.39015 }, { lat: 44.61900, lon: 4.39045 },
      { lat: 44.61920, lon: 4.39045 }, { lat: 44.61920, lon: 4.39015 },
      { lat: 44.61900, lon: 4.39015 }
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [{ type: 'way', id: 2, geometry, tags: { building: 'yes' } }] })
      : { ok: true, blob: async () => new Blob() }));
    const storage: Storage = {
      getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {}, key: () => null, length: 0
    };
    const scene = new THREE.Scene(), osm = new OsmConstructions(storage);
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter'], osm);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(20000);
    expect(world.status().text).toContain('Buildings ready');
    const low = toWorld(44.6191, 4.39017), high = toWorld(44.6191, 4.390445);
    expect(world.ground(high.x, high.z)! - world.ground(low.x, low.z)!).toBeGreaterThan(0.6);
    expect(world.playerGround(high.x, high.z)).toBeCloseTo(world.playerGround(low.x, low.z)!, 3);
    scene.updateMatrixWorld(true);
    const terrainMeshes: THREE.Mesh[] = [];
    scene.traverse(object => {
      if (object instanceof THREE.Mesh && object.geometry.getAttribute('grass')) terrainMeshes.push(object);
    });
    for (const point of [low, high]) {
      const terrainRay = new THREE.Raycaster(new THREE.Vector3(point.x, 500, point.z), new THREE.Vector3(0, -1, 0));
      expect(terrainRay.intersectObjects(terrainMeshes)[0].point.y).toBeCloseTo(world.ground(point.x, point.z)!, 3);
    }
    const hit = world.constructionTarget(new THREE.Raycaster(new THREE.Vector3(high.x, 500, high.z), new THREE.Vector3(0, -1, 0)));
    expect(hit?.point.y).toBeCloseTo(world.playerGround(high.x, high.z)!, 3);
    const source = world.floorSourceFromHit(hit!);
    expect(source).toBeDefined();
    const peak = toWorld(44.61900, 4.39045);
    expect(source!.max).toBeCloseTo(world.ground(peak.x, peak.z)!, 3);
    expect(world.editOsmConstruction(hit!, 'wall', 0, 0)).toBe(true);
    const wall = osm.group.children[0].children[0] as THREE.Mesh;
    wall.geometry.computeBoundingBox();
    expect(wall.geometry.boundingBox!.min.y).toBeCloseTo(source!.min, 3);
    const floors = new UpperFloors(scene, storage);
    floors.sync(() => source);
    expect(() => floors.plan(source!, 0, 'floor', { x: 0, z: 0 }).commit()).not.toThrow();
  });

  it('streams OSM slabs and rebuilds edited walls and openings', async () => {
    vi.useFakeTimers();
    mockElevation();
    const geometry = [
      { lat: 44.6194, lon: 4.39025 }, { lat: 44.6194, lon: 4.39035 },
      { lat: 44.6195, lon: 4.39035 }, { lat: 44.6195, lon: 4.39025 },
      { lat: 44.6194, lon: 4.39025 }
    ];
    const fetchMock = vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [{ type: 'way', id: 1, geometry, tags: { building: 'yes' } }] })
      : { ok: true, blob: async () => new Blob() });
    vi.stubGlobal('fetch', fetchMock);
    let saved: string | null = JSON.stringify({ version: 2, buildings: [['way/1', 123456, [], false]] });
    const storage: Storage = {
      getItem: () => saved, setItem: (_key, value) => { saved = value; }, removeItem: () => { saved = null; },
      clear: () => { saved = null; }, key: () => null, get length() { return saved === null ? 0 : 1; }
    };
    const scene = new THREE.Scene();
    const osm = new OsmConstructions(storage);
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'], osm);
    world.update(0, 0);
    expect(world.canWalk(0, 0)).toBe(false);
    expect(() => world.constructionElevation(0, 0)).toThrow('Wait for local world data');
    await vi.advanceTimersByTimeAsync(20000);
    expect(world.status().text).toContain('Terrain 9/9  |  Buildings ready');
    expect(world.ground(0, 0)).toBeGreaterThanOrEqual(300);
    expect(world.canWalk(0, 0)).toBe(true);
    const inside = toWorld(44.61945, 4.3903);
    expect(world.ground(inside.x, inside.z)).toBeCloseTo(300);
    expect(world.canWalk(inside.x, inside.z)).toBe(false);
    expect(world.landing(inside.x, inside.z, 320)).toBeUndefined();
    expect(world.blocksInterior(inside.x, inside.z, 300.1, 301.8)).toBe(true);
    expect(world.blocksInterior(inside.x, inside.z, 340, 341.7)).toBe(false);
    expect(world.playerGround(inside.x, inside.z)).toBeCloseTo(300, 1);
    const aim = toWorld(44.61941, 4.3903), edge = toWorld(44.6194, 4.3903);
    scene.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(aim.x, 400, aim.z), new THREE.Vector3(0, -1, 0));
    const hit = world.constructionTarget(ray);
    expect(hit).toBeDefined();
    expect((hit!.object as THREE.Mesh).material).toMatchObject({ shadowSide: THREE.BackSide });
    const slab = hit!.object as THREE.Mesh, color = slab.geometry.getAttribute('color');
    const tower = scene.getObjectByName('mirror-towers') as THREE.Mesh;
    expect(tower).toBeDefined();
    tower.geometry.computeBoundingBox();
    expect(tower.geometry.boundingBox!.max.y).toBeCloseTo(820);
    expect(tower.geometry.boundingBox!.min.y).toBeLessThanOrEqual(640);
    const vertex = hit!.faceIndex! * 3, wallColor = buildingPalette(123456).wall;
    expect(color.getX(vertex)).toBeCloseTo(wallColor.r);
    expect(color.getY(vertex)).toBeCloseTo(wallColor.g);
    expect(color.getZ(vertex)).toBeCloseTo(wallColor.b);
    expect(world.editOsmConstruction(hit!, 'wall', inside.x, inside.z)).toBe(true);
    let foundMatchingWall = false;
    osm.group.traverse(object => {
      if (object instanceof THREE.Mesh && object.material instanceof THREE.MeshLambertMaterial && !object.material.transparent && !object.userData.trim) {
        expect(object.material.color.equals(wallColor)).toBe(true);
        foundMatchingWall = true;
      }
    });
    expect(foundMatchingWall).toBe(true);
    expect(world.canWalk(edge.x, edge.z)).toBe(false);
    expect(world.editOsmConstruction(hit!, 'door', inside.x, inside.z)).toBe(true);
    world.syncMirror();
    expect(scene.getObjectByName('mirror-towers')).toBe(tower);
    expect(world.canWalk(edge.x, edge.z)).toBe(false);
    expect(saved).toContain('"way/1"');
    expect(() => world.constructionElevation(inside.x, inside.z)).toThrow('mapped building');
    expect(world.canFly(inside.x, inside.z)).toBe(true);
    const grass = scene.getObjectByName('grass');
    expect(grass).toBeInstanceOf(THREE.InstancedMesh);
    const grassDisposed = vi.fn(), grassMaterialDisposed = vi.fn();
    grass!.addEventListener('dispose', grassDisposed);
    ((grass as THREE.InstancedMesh).material as THREE.Material).addEventListener('dispose', grassMaterialDisposed);
    const origin = tileOrigin(worldToTile(0, 0));
    const crossedX = origin.x + TILE_SIZE + 1;
    expect(world.canWalk(crossedX, 0)).toBe(true);
    world.update(crossedX, 0);
    expect(grassDisposed).toHaveBeenCalledOnce();
    expect(grassMaterialDisposed).not.toHaveBeenCalled();
    ((grass as THREE.InstancedMesh).material as THREE.Material).removeEventListener('dispose', grassMaterialDisposed);
    expect(world.canWalk(crossedX, 0)).toBe(true);
    await vi.advanceTimersByTimeAsync(10000);
    expect(world.status().text).toContain('Terrain 9/9  |  Buildings ready');
    expect(world.canWalk(crossedX, 0)).toBe(true);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(world.status().text).toContain('Buildings ready');
    expect(world.canWalk(edge.x, edge.z)).toBe(false);
    expect(osm.group.children.length).toBeGreaterThan(0);
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('overpass')).length).toBeGreaterThanOrEqual(2);
  });

  it('preloads ahead and keeps validated tiles walkable while a neighborhood request is delayed', async () => {
    vi.useFakeTimers();
    mockElevation();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let overpassCalls = 0;
    const tile = worldToTile(0, 0);
    const geometry = [
      tileToGeo(tile.x + 1.58, tile.y + 0.48), tileToGeo(tile.x + 1.62, tile.y + 0.48),
      tileToGeo(tile.x + 1.62, tile.y + 0.52), tileToGeo(tile.x + 1.58, tile.y + 0.52),
      tileToGeo(tile.x + 1.58, tile.y + 0.48)
    ];
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('overpass')) {
        overpassCalls++;
        if (overpassCalls === 2) await pending;
        return osmResponse({ elements: [{ type: 'way', id: 1, geometry, tags: { building: 'yes' } }] });
      }
      return { ok: true, blob: async () => new Blob() };
    });
    vi.stubGlobal('fetch', fetchMock);
    const origin = tileOrigin(worldToTile(0, 0));
    const z = origin.z + TILE_SIZE / 2;
    const scene = new THREE.Scene();
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
    world.update(origin.x + TILE_SIZE / 2, z);
    await vi.advanceTimersByTimeAsync(5000);
    expect(overpassCalls).toBe(1);
    const before = fetchMock.mock.calls.length;
    world.update(origin.x + TILE_SIZE * 0.8, z);
    await vi.advanceTimersByTimeAsync(2500);
    expect(overpassCalls).toBe(2);
    expect(fetchMock.mock.calls.length - before).toBe(7);
    const prefetchedCalls = fetchMock.mock.calls.length;
    const crossed = origin.x + TILE_SIZE + 1;
    world.update(crossed, z);
    await vi.advanceTimersByTimeAsync(100);
    expect(overpassCalls).toBe(2);
    expect(fetchMock.mock.calls).toHaveLength(prefetchedCalls);
    expect(world.status().text).toContain('Walking remains available in validated areas');
    expect(world.canWalk(crossed, z)).toBe(true);
    expect(world.canWalk(origin.x + TILE_SIZE * 1.6, z)).toBe(false);
    expect(world.canWalk(origin.x + TILE_SIZE * 1.4, z)).toBe(true);
    expect(world.canWalk(origin.x + TILE_SIZE * 2 + 1, z)).toBe(false);
    expect(world.canFly(origin.x + TILE_SIZE * 2 + 1, z)).toBe(false);
    const terrainTiles = () => scene.children.filter(group => group.children.some(child =>
      child instanceof THREE.Mesh && child.geometry.getAttribute('position').count === 33 * 33));
    expect(terrainTiles().filter(group => !group.visible)).toHaveLength(3);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(world.status().text).toContain('Buildings ready');
    expect(world.canWalk(origin.x + TILE_SIZE * 2 + 1, z)).toBe(true);
    expect(terrainTiles().every(group => group.visible)).toBe(true);
  });

  it('reuses an in-flight prefetch when movement changes direction and returns', async () => {
    vi.useFakeTimers();
    mockElevation();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('overpass')) {
        requests.push(url);
        if (requests.length === 2) await pending;
        return osmResponse({ elements: [] });
      }
      return { ok: true, blob: async () => new Blob() };
    }));
    const origin = tileOrigin(worldToTile(0, 0)), z = origin.z + TILE_SIZE / 2;
    const world = new World(new THREE.Scene(), () => {}, ['https://overpass-api.de/api/interpreter']);
    world.update(origin.x + TILE_SIZE / 2, z);
    await vi.advanceTimersByTimeAsync(5000);
    world.update(origin.x + TILE_SIZE * 0.8, z);
    await vi.advanceTimersByTimeAsync(2500);
    expect(requests).toHaveLength(2);
    const east = requests[1];
    world.update(origin.x + TILE_SIZE * 0.2, z);
    await vi.advanceTimersByTimeAsync(2500);
    world.update(origin.x + TILE_SIZE * 0.8, z);
    await vi.advanceTimersByTimeAsync(2500);
    expect(requests.filter(url => url === east)).toHaveLength(1);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    world.update(origin.x + TILE_SIZE + 1, z);
    await vi.advanceTimersByTimeAsync(1000);
    expect(world.status().text).toContain('Buildings ready');
    expect(world.status().hasErrors).toBe(false);
  });

  it('falls back to a public Overpass when the local one has no data for the area', async () => {
    vi.useFakeTimers();
    mockElevation();
    const requested: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.includes('overpass') && !url.startsWith('/api')) return { ok: true, blob: async () => new Blob() };
      requested.push(url.split('?')[0]);
      return url.startsWith('/api') ? osmResponse({ elements: [] }) : osmResponse({ elements: [{
        type: 'way', id: 7, tags: { building: 'yes' },
        geometry: [{ lat: 44.6190, lon: 4.3900 }, { lat: 44.6190, lon: 4.3910 }, { lat: 44.6200, lon: 4.3910 }, { lat: 44.6190, lon: 4.3900 }]
      }] });
    }));
    const world = new World(new THREE.Scene(), () => {}, ['/api/overpass', 'https://overpass-api.de/api/interpreter']);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(10000);
    expect(requested).toEqual(['/api/overpass', 'https://overpass-api.de/api/interpreter']);
    expect(world.status().hasErrors).toBe(false);
  });

  it('retries an Overpass duplicate query response instead of reporting a JSON parse error', async () => {
    vi.useFakeTimers();
    mockElevation();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.includes('overpass')) return { ok: true, blob: async () => new Blob() };
      calls++;
      return calls === 1
        ? new Response('<remark>duplicate_query</remark>', { headers: { 'content-type': 'application/json' } })
        : osmResponse({ elements: [] });
    }));
    try {
      const world = new World(new THREE.Scene(), () => {}, ['https://overpass-api.de/api/interpreter']);
      world.update(0, 0);
      await vi.advanceTimersByTimeAsync(10000);
      expect(calls).toBe(2);
      expect(warning).toHaveBeenCalledOnce();
      expect(world.status().hasErrors).toBe(false);
      expect(world.collisionReady()).toBe(true);
    } finally {
      warning.mockRestore();
    }
  });

  it('reports duplicate queries after bounded automatic retries', async () => {
    vi.useFakeTimers();
    mockElevation();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.includes('overpass')) return { ok: true, blob: async () => new Blob() };
      calls++;
      return new Response('<remark>duplicate_query</remark>');
    }));
    try {
      const world = new World(new THREE.Scene(), () => {}, ['https://overpass-api.de/api/interpreter']);
      world.update(0, 0);
      await vi.advanceTimersByTimeAsync(40000);
      expect(calls).toBe(4);
      expect(world.status().text).toContain('Overpass duplicate query; retries exhausted');
      expect(world.status().hasErrors).toBe(true);
      expect(world.collisionReady()).toBe(false);
    } finally {
      warning.mockRestore();
      error.mockRestore();
    }
  });

  it('keeps safe areas usable after an updating neighborhood fails and retries it', async () => {
    vi.useFakeTimers();
    mockElevation();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let overpassCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.includes('overpass')) return { ok: true, blob: async () => new Blob() };
      overpassCalls++;
      return overpassCalls === 2 ? { ok: false, status: 503 } : osmResponse({ elements: [] });
    }));
    try {
      const origin = tileOrigin(worldToTile(0, 0)), z = origin.z + TILE_SIZE / 2;
      const world = new World(new THREE.Scene(), () => {}, ['https://overpass-api.de/api/interpreter']);
      world.update(origin.x + TILE_SIZE / 2, z);
      await vi.advanceTimersByTimeAsync(5000);
      world.update(origin.x + TILE_SIZE * 0.8, z);
      await vi.advanceTimersByTimeAsync(2500);
      expect(world.status().hasErrors).toBe(true);
      const crossed = origin.x + TILE_SIZE + 1;
      world.update(crossed, z);
      await vi.advanceTimersByTimeAsync(100);
      expect(world.canWalk(crossed, z)).toBe(true);
      expect(world.canWalk(origin.x + TILE_SIZE * 2 + 1, z)).toBe(false);
      expect(world.status().text).toContain('HTTP 503');
      world.retry();
      await vi.advanceTimersByTimeAsync(5000);
      expect(world.status().hasErrors).toBe(false);
      expect(world.canWalk(origin.x + TILE_SIZE * 2 + 1, z)).toBe(true);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('uses the fallback endpoint and renders OSM slabs with courtyard holes', async () => {
    vi.useFakeTimers();
    mockElevation();
    const outer = [
      { lat: 44.6188, lon: 4.3898 }, { lat: 44.6188, lon: 4.3908 },
      { lat: 44.6194, lon: 4.3908 }, { lat: 44.6194, lon: 4.3898 },
      { lat: 44.6188, lon: 4.3898 }
    ];
    const hole = [
      { lat: 44.6190, lon: 4.3902 }, { lat: 44.6190, lon: 4.3904 },
      { lat: 44.6192, lon: 4.3904 }, { lat: 44.6192, lon: 4.3902 },
      { lat: 44.6190, lon: 4.3902 }
    ];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('overpass-api.de')) return { ok: false, status: 502 };
      if (url.includes('overpass.kumi')) return osmResponse({ elements: [{
        type: 'relation', id: 8, tags: { building: 'yes' }, members: [
          { type: 'way', ref: 1, role: 'outer', geometry: outer },
          { type: 'way', ref: 2, role: 'inner', geometry: hole }
        ]
      }] });
      return { ok: true, blob: async () => new Blob() };
    }));
    const scene = new THREE.Scene();
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(world.status().text).toContain('Buildings ready');
    expect(world.canWalk(0, 0)).toBe(true);
    const wall = toWorld(44.6189, 4.3903);
    expect(world.canWalk(wall.x, wall.z)).toBe(false);
    expect(world.blocksInterior(0, 0, 300.1, 301.8)).toBe(false);
    expect(world.blocksInterior(wall.x, wall.z, 300.1, 301.8)).toBe(true);
    const mesh = scene.children.find(child => child instanceof THREE.Mesh);
    expect(mesh).toBeDefined();
    scene.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 400, 0), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(mesh!).length).toBe(0);
    ray.set(new THREE.Vector3(wall.x, 400, wall.z), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(mesh!).length).toBeGreaterThan(0);
  });

  it('surfaces provider failures and keeps collision-dependent movement locked', async () => {
    vi.useFakeTimers();
    mockElevation();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? { ok: false, status: 503 }
      : { ok: true, blob: async () => new Blob() }));
    try {
      const world = new World(new THREE.Scene(), () => {}, ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']);
      world.update(0, 0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(world.status().hasErrors).toBe(true);
      expect(world.status().text).toContain('overpass-api.de: HTTP 503');
      expect(world.status().text).toContain('overpass.kumi.systems: HTTP 503');
      expect(world.canWalk(0, 0)).toBe(false);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('allows walking when imagery fails and retries the failed imagery', async () => {
    vi.useFakeTimers();
    mockElevation();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let failImagery = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('overpass')) return osmResponse({ elements: [] });
      if (url.includes('arcgisonline') && failImagery) return { ok: false, status: 503 };
      return { ok: true, blob: async () => new Blob() };
    }));
    try {
      const world = new World(new THREE.Scene(), () => {}, ['https://overpass-api.de/api/interpreter']);
      world.update(0, 0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(world.status().text).toContain('Imagery: Esri imagery HTTP 503');
      expect(world.collisionReady()).toBe(true);
      expect(world.canWalk(0, 0)).toBe(true);
      failImagery = false;
      world.retry();
      await vi.advanceTimersByTimeAsync(1000);
      expect(world.status().hasErrors).toBe(false);
      expect(world.status().text).toContain('Imagery 9/9');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('streams visual OSM roads and water without blocking movement', async () => {
    vi.useFakeTimers();
    mockElevation();
    const fetchMock = vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [
        { type: 'way', id: 11, tags: { highway: 'residential' }, geometry: [
          { lat: 44.6191, lon: 4.3900 }, { lat: 44.6191, lon: 4.3906 }
        ] },
        { type: 'way', id: 12, tags: { waterway: 'stream' }, geometry: [
          { lat: 44.6190, lon: 4.3900 }, { lat: 44.6190, lon: 4.3906 }
        ] }
      ] })
      : { ok: true, blob: async () => new Blob() });
    vi.stubGlobal('fetch', fetchMock);
    const scene = new THREE.Scene();
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(5000);
    const group = scene.getObjectByName('osm-linear-features')!;
    expect(group.getObjectByName('road')).toBeDefined();
    expect(group.getObjectByName('water')).toBeDefined();
    expect(world.canWalk(0, 0)).toBe(true);
    const road = group.getObjectByName('road') as THREE.Mesh;
    expect(world.ground(0, 0)).toBeCloseTo(300);
    scene.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 310, 0), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(road).length).toBeGreaterThan(0);
    const waterPoint = toWorld(44.6190, 4.39003);
    ray.set(new THREE.Vector3(waterPoint.x, 310, waterPoint.z), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(group.getObjectByName('water')!).length).toBeGreaterThan(0);
    expect(world.canWalk(waterPoint.x, waterPoint.z)).toBe(true);
    const dispose = vi.spyOn(road.geometry, 'dispose');
    const crossing = tileOrigin(worldToTile(0, 0)).x + TILE_SIZE + 1;
    world.update(crossing, 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(dispose).toHaveBeenCalledOnce();
    expect(scene.getObjectByName('osm-linear-features')).not.toBe(group);
    const query = decodeURIComponent(fetchMock.mock.calls.find(([url]) => url.includes('overpass'))![0]);
    expect(query).toContain('way["highway"]');
    expect(query).toContain('way["waterway"]');
  });

  it('streams nearby detail cells within a terrain tile and disposes cells left behind', async () => {
    vi.useFakeTimers();
    mockElevation(40, 100);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [] })
      : { ok: true, blob: async () => new Blob() }));
    const scene = new THREE.Scene();
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(5000);
    const before = scene.children.filter(child => child.name === 'nature-details');
    expect(before).toHaveLength(9);
    const spies = before.flatMap(group => group.children.map(mesh => vi.spyOn(mesh as THREE.InstancedMesh, 'dispose')));
    const origin = tileOrigin(worldToTile(0, 0));
    const step = TILE_SIZE / NATURE_CELLS;
    const cell = Math.floor(-origin.x / step);
    const targetCell = cell < NATURE_CELLS - 1 ? cell + 1 : cell - 1;
    world.update(origin.x + (targetCell + 0.5) * step, 0);
    await vi.advanceTimersByTimeAsync(100);
    const after = scene.children.filter(child => child.name === 'nature-details');
    expect(after).toHaveLength(9);
    expect(after.filter(group => before.includes(group))).toHaveLength(6);
    expect(spies.some(spy => spy.mock.calls.length > 0)).toBe(true);
  });

  it('keeps ground details visible while they regenerate after the neighborhood changes', async () => {
    vi.useFakeTimers();
    mockElevation(40, 100);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [] })
      : { ok: true, blob: async () => new Blob() }));
    const scene = new THREE.Scene();
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(5000);
    const before = scene.children.filter(child => child.name === 'nature-details');
    expect(before).toHaveLength(9);
    const internals = world as unknown as { invalidateDetails(): void; updateDetails(): void };
    internals.invalidateDetails();
    internals.updateDetails();
    expect(scene.children.filter(child => child.name === 'nature-details')).toHaveLength(9);
    await vi.advanceTimersByTimeAsync(5000);
    const after = scene.children.filter(child => child.name === 'nature-details');
    expect(after).toHaveLength(9);
    expect(after.some(group => before.includes(group))).toBe(false);
  });

  it('disposes forest instances on tile unload without disposing their shared geometry', async () => {
    vi.useFakeTimers();
    mockElevation(40, 100);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [] })
      : { ok: true, blob: async () => new Blob() }));
    const scene = new THREE.Scene();
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(5000);
    const forest = scene.getObjectByName('procedural-forest')!;
    let instance: THREE.InstancedMesh | undefined;
    forest.traverse(object => { if (!instance && object instanceof THREE.InstancedMesh) instance = object; });
    expect(instance).toBeDefined();
    const geometry = instance!.geometry;
    const instanceDispose = vi.spyOn(instance!, 'dispose');
    const geometryDispose = vi.spyOn(geometry, 'dispose');
    world.update(TILE_SIZE * 4, 0);
    expect(instanceDispose).toHaveBeenCalledOnce();
    expect(geometryDispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    // Return to the same biome; distant tiles can use different tree templates.
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(5000);
    let reused = false;
    scene.traverse(object => {
      if (object instanceof THREE.InstancedMesh && object.geometry === geometry) reused = true;
    });
    expect(reused).toBe(true);
    geometryDispose.mockRestore();
  });

  it('lets the player enter and leave an underground cave while blocking its walls', async () => {
    vi.useFakeTimers();
    mockElevation();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.includes('overpass')
      ? osmResponse({ elements: [] })
      : { ok: true, blob: async () => new Blob() }));
    const scene = new THREE.Scene();
    const world = new World(scene, () => {}, ['https://overpass-api.de/api/interpreter']);
    world.update(0, 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(scene.getObjectByName('rock-spire')).toBeUndefined();
    expect(world.canWalk(90.43599, 30.98417)).toBe(true);
    const terrains = scene.children.flatMap(group => group.children.filter(child =>
      child instanceof THREE.Mesh && child.geometry.getAttribute('position').count === 33 * 33)) as THREE.Mesh[];
    expect(terrains.length).toBe(9);
    expect(terrains.every(terrain => (terrain.material as THREE.MeshLambertMaterial).flatShading)).toBe(true);
    const shades = terrains.flatMap(terrain => {
      const color = terrain.geometry.getAttribute('color');
      return Array.from({ length: color.count }, (_, i) => color.getX(i) - color.getY(i));
    });
    expect(Math.max(...shades) - Math.min(...shades)).toBeGreaterThan(0.05);
    const mesh = scene.getObjectByName('procedural-cave') as THREE.Mesh;
    expect(mesh).toBeDefined();
    const cave = mesh.userData.cave as Cave;
    const x = cave.x + cave.step / 2;
    expect(world.movePlayer(cave.x - 0.1, cave.z + cave.step / 2, cave.x + 0.1, cave.z + cave.step / 2)).toBe(false);
    expect(world.canWalk(x, cave.z + 0.1)).toBe(false);
    expect(world.movePlayer(x, cave.z - 0.1, x, cave.z + 0.1)).toBe(true);
    expect(world.playerGround(x, cave.z + cave.step)).toBeCloseTo(cave.floor);
    expect(world.movePlayer(x, cave.z + cave.step, cave.x - 1, cave.z + cave.step)).toBe(false);
    expect(world.movePlayer(x, cave.z + 2 * cave.step, x, cave.z + 3 * cave.step)).toBe(false);
    expect(world.movePlayer(x, cave.z + 0.1, x, cave.z - 0.1)).toBe(true);
    expect(world.playerGround(x, cave.z - 0.1)).toBeCloseTo(world.ground(x, cave.z - 0.1)!);
    expect(world.movePlayer(x, cave.z - 0.1, x, cave.z + 0.1)).toBe(true);
    world.leaveCave();
    expect(world.playerGround(x, cave.z + cave.step)).toBeCloseTo(world.ground(x, cave.z + cave.step)!);
    scene.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(x, Math.max(cave.northWest, cave.northEast) + 50, cave.z + cave.step / 2), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(mesh).length).toBeGreaterThan(0);
    const terrain = mesh.parent!.parent!.children.find(child => child instanceof THREE.Mesh)!;
    expect(ray.intersectObject(terrain)).toHaveLength(0);
  });
});
