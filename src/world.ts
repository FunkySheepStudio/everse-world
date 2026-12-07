import * as THREE from 'three';
import { hash, insideRing, tileKey, tileOrigin, tileToGeo, TILE_SIZE, valueNoise, worldToTile, type Tile } from './geo';
import { ElevationSource } from './elevation';
import { BuildingIndex, type Building } from './osm';
import { BUILDING_RADIUS, SLAB_HEIGHT } from './building-geometry';
import { biomeAt, biomeProfileAt, type BiomeValues, type Imagery } from './biome';
import { fetchImagery } from './imagery';
import { LinearNetwork } from './linear-features';
import { generateNature, NATURE_CELLS, natureCellBounds, renderNature } from './nature';
import { generateUrbanProps, renderUrbanProps, type UrbanProp } from './urban-props';
import { generateGrass, GRASS_CELL, GRASS_RADIUS, renderGrass, type GrassSample } from './grass';
import { caveBounds, caveGround, createCaveGeometry, generateLandscape, ProtectedLandscape, RELIEF_PROTECTION_REACH, type Cave } from './landscape';
import { renderForest } from './trees';
import { renderRocks } from './rocks';
import { rockiness, rockPalette, type RockPalette } from './geology';
import { createTerrainMaterial } from './terrain-material';
import { createLinearMaterials } from './linear-material';
import { buildingPalette } from './building-palette';
import { OsmConstructions, type Slab } from './osm-construction';
import { ConstructionError, type ConstructionPlan } from './construction';
import type { FloorSource } from './upper-floors';
import { restoreGeometry, sampleHeight, type Neighborhood } from './world-generation';
import { WorldWorker } from './world-worker-client';
import { sharedSurfaceMaterial } from './surface-material';
import { SEA_LEVEL, seaSurface, underwater, WADING_DEPTH } from './sea';
import { activeZone } from './zones';
import { LandcoverIndex, type LandcoverKind } from './landcover';
import { renderViewpoints } from './landmarks';
import { MirrorWorld, MIRROR_FLIGHT_HEIGHT, type MirrorBuilding } from './mirror-world';

type State = 'loading' | 'ready' | 'error';
export type Landing = { height: number };
type TileData = {
  tile: Tile;
  group: THREE.Group;
  vegetation: THREE.Group;
  landscape: THREE.Group;
  water?: THREE.Mesh;
  cave?: Cave;
  rockFootprints?: { x: number; z: number; radius: number }[];
  terrain: State;
  imageryState: State;
  imagery?: Imagery;
  heights?: Float32Array;
  originalHeights?: Float32Array;
  error?: string;
  imageryError?: string;
  collisionReady: boolean;
  alive: boolean;
};

const RESOLUTION = 32;
const PUBLIC_OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
// In dev the local Overpass proxy is tried first; public servers are the fallback when it is not running.
const OVERPASS = import.meta.env.DEV ? ['/api/overpass', ...PUBLIC_OVERPASS] : PUBLIC_OVERPASS;
let terrainMaterial: THREE.Material = createTerrainMaterial();
let buildingMaterial: THREE.Material;
sharedSurfaceMaterial({
  color: 0xffffff, vertexColors: true, side: THREE.DoubleSide, shadowSide: THREE.BackSide, flatShading: true,
  polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
}, 'stone', material => { buildingMaterial = material; });
let linearMaterials = createLinearMaterials();
let rockMaterial: THREE.Material;
sharedSurfaceMaterial({ color: 0xa5705a, side: THREE.DoubleSide, flatShading: true }, 'stone', material => { rockMaterial = material; });

export function setWorldSurfaceMaterials(terrain: THREE.Material, linear: Record<'road' | 'path' | 'water', THREE.Material>): void {
  terrainMaterial = terrain;
  linearMaterials = linear;
}

// Palettes are sRGB hex converted to the linear working space used by vertex colors.
const rgb = (hex: number): [number, number, number] => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const GRASS = ([0x72ae3c, 0xdcae72, 0xb89cb2, 0xbda354, 0x769b80] satisfies BiomeValues<number>).map(rgb);
const DRY_EARTH = ([0xd2a566, 0xd08e58, 0xc9a28e, 0xc18a58, 0x9b9f82] satisfies BiomeValues<number>).map(rgb);
const SAND = rgb(0xdac89a);
const COVER_COLORS = { rock: rgb(0x9d9587), farmland: rgb(0xb39b6d), grass: rgb(0x82a85c) };
const SEABED = rgb(0x1d5663);
const waterMaterial = new THREE.MeshStandardMaterial({ color: 0x2a8fb4, transparent: true, opacity: 0.62, roughness: 0.12, metalness: 0, depthWrite: false });
// Opaque stand-in for the sea beyond the loaded tiles, close to the colour of deep water seen through the surface above.
const farSeaMaterial = new THREE.MeshStandardMaterial({ color: 0x257995, roughness: 0.25, metalness: 0 });
const FAR_SEA = 6000;
const STRATUM = 9;
const rockColors: RockPalette = { dark: new THREE.Color(), light: new THREE.Color() };
function smooth(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function sample(heights: Float32Array, u: number, v: number): number {
  return sampleHeight(heights, RESOLUTION, u, v);
}

export class World {
  private tiles = new Map<string, TileData>();
  private buildingIndex?: BuildingIndex;
  private buildingMesh?: THREE.Mesh;
  private readonly mirror: MirrorWorld;
  private slabRanges: { start: number; end: number; bounds: THREE.Box3; slab: Slab }[] = [];
  private slabsById = new Map<string, { start: number; end: number; bounds: THREE.Box3; slab: Slab }[]>();
  private nearbySources?: { key: string; sources: FloorSource[] };
  private osmBuildings: Building[] = [];
  private linearGroup?: THREE.Group;
  private farSea?: THREE.Mesh;
  private linearNetwork?: LinearNetwork;
  private buildingState: State = 'loading';
  private buildingError = '';
  private pendingBuildings?: Neighborhood;
  private activeNeighborhood?: Neighborhood;
  private landcover?: LandcoverIndex;
  private preparingRequest?: number;
  private cache = new Map<string, { data: Neighborhood; expires: number }>();
  private readonly elevationCache = new Map<string, Promise<Float32Array>>();
  private readonly worker = new WorldWorker();
  private readonly elevationSource = new ElevationSource(bytes => this.worker.elevation(bytes));
  private readonly elevation = (tile: Tile) => this.elevationSource.load(tile, RESOLUTION);
  private readonly imageryCache = new Map<string, Promise<Imagery>>();
  private prefetchTarget = '';
  private prefetchVersion = 0;
  private readonly neighborhoodRequests = new Map<string, Promise<Neighborhood>>();
  private prefetchFailure?: { key: string; error: unknown };
  private prefetchError = '';
  private request = 0;
  private lastRequest = 0;
  private centerKey = '';
  private position = { x: 0, z: 0 };
  private direction = { x: 0, z: 0 };
  private readonly details = new Map<string, THREE.Group>();
  private readonly grass = new Map<string, THREE.InstancedMesh | null>();
  private readonly detailQueue = new Map<string, () => void>();
  private readonly staleDetails = new Set<string>();
  private detailTimer?: ReturnType<typeof setTimeout>;
  private detailError = '';
  private activeCave?: Cave;
  private readonly vegetationQueue = new Set<TileData>();
  private vegetationTimer?: ReturnType<typeof setTimeout>;
  private vegetationBusy = false;

  constructor(
    private scene: THREE.Scene,
    private changed: () => void,
    private endpoints: string[] = OVERPASS,
    private readonly osmConstructions = new OsmConstructions()
  ) {
    this.scene.add(this.osmConstructions.group);
    this.mirror = new MirrorWorld(scene);
  }

  update(x: number, z: number): void {
    if (this.centerKey && (x !== this.position.x || z !== this.position.z)) {
      this.direction = { x: x - this.position.x, z: z - this.position.z };
    }
    this.position = { x, z };
    const center = worldToTile(x, z);
    const key = tileKey(center);
    if (key === this.centerKey) { this.updateDetails(); this.prefetch(center); return; }
    this.invalidateDetails();
    this.vegetationQueue.clear();
    this.centerKey = key;
    const wanted = new Set<string>();
    const coords: Tile[] = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) coords.push({ x: center.x + dx, y: center.y + dz });
    coords.sort((a, b) => Math.abs(a.x - center.x) + Math.abs(a.y - center.y) - Math.abs(b.x - center.x) - Math.abs(b.y - center.y));
    for (const tile of coords) {
      const id = tileKey(tile);
      wanted.add(id);
      if (!this.tiles.has(id)) this.add(tile);
    }
    for (const [id, data] of this.tiles) if (!wanted.has(id)) this.remove(id, data);
    this.loadBuildings(center);
    this.updateDetails();
    this.prefetch(center);
    this.changed();
  }

  private add(tile: Tile): void {
    const data: TileData = { tile, group: new THREE.Group(), vegetation: new THREE.Group(), landscape: new THREE.Group(), terrain: 'loading', imageryState: 'loading', collisionReady: false, alive: true };
    // Raw incoming terrain would otherwise meet an already-shaped neighbor at a different height.
    data.group.visible = !this.buildingIndex;
    data.group.add(data.vegetation, data.landscape);
    this.tiles.set(tileKey(tile), data);
    this.scene.add(data.group);
    void this.loadTerrain(data);
    void this.loadImagery(data);
  }

  private async loadImagery(data: TileData): Promise<void> {
    try {
      const imagery = await this.tileResource(this.imageryCache, data.tile, fetchImagery);
      if (!data.alive) return;
      data.imagery = imagery;
      data.imageryState = 'ready';
      this.colorTerrain(data);
      if (this.buildingState === 'ready' && data.terrain === 'ready') this.scheduleVegetation(data);
      this.updateDetails();
    } catch (error) {
      if (!data.alive) return;
      data.imageryState = 'error';
      data.imageryError = `Imagery: ${error instanceof Error ? error.message : String(error)}`;
      console.error(data.imageryError, error);
    }
    this.changed();
  }

  private async loadTerrain(data: TileData): Promise<void> {
    try {
      const heights = await this.tileResource(this.elevationCache, data.tile, this.elevation);
      if (!data.alive) return;
      data.heights = heights;
      data.originalHeights = heights;
      this.createTerrain(data, heights);
      data.terrain = 'ready';
      this.colorTerrain(data);
      if (this.buildingState === 'ready' && data.imageryState === 'ready') this.scheduleVegetation(data);
      this.updateDetails();
    } catch (error) {
      if (!data.alive) return;
      data.terrain = 'error';
      data.error = `Elevation: ${error instanceof Error ? error.message : String(error)}`;
      console.error(data.error, error);
    }
    this.applyBuildings();
    this.changed();
  }

  private tileResource<T>(cache: Map<string, Promise<T>>, tile: Tile, load: (tile: Tile) => Promise<T>): Promise<T> {
    const key = tileKey(tile);
    const existing = cache.get(key);
    if (existing) { cache.delete(key); cache.set(key, existing); return existing; }
    const promise = load(tile).catch(error => {
      if (cache.get(key) === promise) cache.delete(key);
      throw error;
    });
    cache.set(key, promise);
    while (cache.size > 24) cache.delete(cache.keys().next().value!);
    return promise;
  }

  private neighborhoodQuery(center: Tile): string {
    const margin = ((RELIEF_PROTECTION_REACH + TILE_SIZE / RESOLUTION * 1.01) * Math.SQRT2 + 40) / TILE_SIZE;
    const northWest = tileToGeo(center.x - 1 - margin, center.y - 1 - margin);
    const southEast = tileToGeo(center.x + 2 + margin, center.y + 2 + margin);
    const bbox = [southEast.lat, northWest.lon, northWest.lat, southEast.lon].join(',');
    const coastline = activeZone.maritime ? `;way["natural"="coastline"](${bbox})` : '';
    const covers = ['["landuse"~"^(forest|grass|meadow|farmland|orchard|vineyard)$"]',
      '["natural"~"^(wood|grassland|beach|sand|bare_rock|scree|shingle)$"]', '["leisure"="park"]'];
    const landcover = covers.map(filter => `;way${filter}(${bbox});relation${filter}["type"="multipolygon"](${bbox})`).join('');
    return `[out:json][timeout:25];(way["building"]["building"!="no"](${bbox});relation["building"]["building"!="no"](${bbox});way["highway"](${bbox});way["waterway"](${bbox});node["natural"="tree"](${bbox});node["tourism"="viewpoint"](${bbox})${coastline}${landcover};);out geom;`;
  }

  private cacheNeighborhood(key: string, data: Neighborhood): void {
    this.cache.delete(key);
    this.cache.set(key, { data, expires: Date.now() + 5 * 60 * 1000 });
    while (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value!);
  }

  private prefetch(center: Tile): void {
    if (this.buildingState !== 'ready') return;
    const origin = tileOrigin(center), margin = TILE_SIZE * 0.35;
    const distanceX = this.direction.x < 0 ? this.position.x - origin.x : origin.x + TILE_SIZE - this.position.x;
    const distanceZ = this.direction.z < 0 ? this.position.z - origin.z : origin.z + TILE_SIZE - this.position.z;
    const timeX = this.direction.x && distanceX < margin ? distanceX / Math.abs(this.direction.x) : Infinity;
    const timeZ = this.direction.z && distanceZ < margin ? distanceZ / Math.abs(this.direction.z) : Infinity;
    const dx = timeX <= timeZ && Number.isFinite(timeX) ? Math.sign(this.direction.x) : 0;
    const dz = timeZ < timeX && Number.isFinite(timeZ) ? Math.sign(this.direction.z) : 0;
    const target = dx || dz ? { x: center.x + dx, y: center.y + dz } : undefined;
    const key = target ? tileKey(target) : '';
    if (key === this.prefetchTarget) return;
    this.prefetchTarget = key;
    const version = ++this.prefetchVersion;
    this.prefetchError = '';
    this.prefetchFailure = undefined;
    this.changed();
    if (!target) return;
    for (let z = -1; z <= 1; z++) for (let x = -1; x <= 1; x++) {
      const tile = { x: target.x + x, y: target.y + z };
      if (this.tiles.has(tileKey(tile))) continue;
      for (const promise of [
        this.tileResource(this.elevationCache, tile, this.elevation),
        this.tileResource(this.imageryCache, tile, fetchImagery)
      ]) void promise.catch(error => {
        if (this.prefetchVersion !== version) return;
        this.prefetchError = `Preloading tiles: ${error instanceof Error ? error.message : String(error)}`;
        console.error(this.prefetchError, error);
        this.changed();
      });
    }
    void this.neighborhood(target).catch(error => {
      if (this.prefetchVersion !== version) return;
      this.prefetchFailure = { key, error };
      this.prefetchError = `Preloading buildings: ${error instanceof Error ? error.message : String(error)}`;
      console.error(this.prefetchError, error);
      this.changed();
    });
  }

  private neighborhood(center: Tile): Promise<Neighborhood> {
    const key = tileKey(center);
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve(cached.data);
    }
    const existing = this.neighborhoodRequests.get(key);
    if (existing) return existing;
    const promise = this.requestBuildings(this.neighborhoodQuery(center)).then(data => {
      this.cacheNeighborhood(key, data);
      return data;
    }).finally(() => {
      if (this.neighborhoodRequests.get(key) === promise) this.neighborhoodRequests.delete(key);
    });
    this.neighborhoodRequests.set(key, promise);
    return promise;
  }

  private loadBuildings(center: Tile): void {
    const request = ++this.request;
    this.pendingBuildings = undefined;
    this.buildingState = 'loading';
    this.buildingError = '';
    const promise = this.prefetchFailure?.key === tileKey(center)
      ? Promise.reject(this.prefetchFailure.error)
      : this.neighborhood(center);
    void promise.then(data => {
      if (request !== this.request) return;
      this.pendingBuildings = data;
      this.applyBuildings();
      this.changed();
    }).catch(error => {
      if (request !== this.request) return;
      this.buildingState = 'error';
      this.buildingError = `Buildings: ${error instanceof Error ? error.message : String(error)}`;
      console.error(this.buildingError, error);
      this.changed();
    });
  }

  private async requestBuildings(query: string): Promise<Neighborhood> {
    const errors: string[] = [];
    let emptyLocal: Neighborhood | undefined;
    for (const endpoint of this.endpoints) {
      for (let attempt = 0; attempt < 4; attempt++) try {
        const now = Date.now();
        const slot = Math.max(now, this.lastRequest + 2000);
        this.lastRequest = slot;
        if (slot > now) await new Promise(resolve => setTimeout(resolve, slot - now));
        const response = await fetch(`${endpoint}?data=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(35000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        if (text.trimStart().startsWith('<')) {
          if (text.includes('duplicate_query') && attempt < 3) {
            console.warn(`Overpass duplicate query; retrying (${attempt + 1}/3)`);
            await new Promise(resolve => setTimeout(resolve, 4000 * (attempt + 1)));
            continue;
          }
          throw new Error(text.includes('duplicate_query') ? 'Overpass duplicate query; retries exhausted' : 'Overpass returned XML instead of JSON');
        }
        const neighborhood = await this.worker.parse(text);
        // The local database only covers the zones it was imported with; an empty answer there is not authoritative.
        if (endpoint.startsWith('/') && this.endpoints.length > 1 && !neighborhood.buildings.length &&
            !neighborhood.lines.length && !neighborhood.coastlines?.length && !neighborhood.landcover?.length && !neighborhood.landmarks?.length) {
          emptyLocal = neighborhood;
          errors.push('local Overpass proxy: no data for this area');
          break;
        }
        return neighborhood;
      } catch (error) {
        const label = endpoint.startsWith('/') ? 'local Overpass proxy' : new URL(endpoint).hostname;
        errors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
    }
    if (emptyLocal) return emptyLocal;
    throw new Error(errors.join('; '));
  }

  private applyBuildings(): void {
    if (!this.pendingBuildings || this.preparingRequest === this.request ||
        [...this.tiles.values()].some(tile => tile.terrain !== 'ready')) return;
    const request = this.request;
    const neighborhood = this.pendingBuildings;
    const tiles = [...this.tiles.values()];
    const [x, y] = this.centerKey.split(',').map(Number);
    this.preparingRequest = request;
    void this.prepareBuildings(request, neighborhood, tiles, { x, y });
  }

  private async prepareBuildings(request: number, neighborhood: Neighborhood, tiles: TileData[], center: Tile): Promise<void> {
    try {
      const prepared = await this.worker.prepare({
        center, resolution: RESOLUTION, neighborhood,
        tiles: tiles.map(tile => {
          if (!tile.originalHeights) throw new Error('Missing terrain for procedural relief');
          return { tile: tile.tile, heights: tile.originalHeights };
        })
      });
      if (request !== this.request || tiles.some(tile => !tile.alive)) return;
      const min = tileOrigin({ x: center.x - 1, y: center.y - 1 });
      const max = tileOrigin({ x: center.x + 2, y: center.y + 2 });
      const reliefPadding = (RELIEF_PROTECTION_REACH + TILE_SIZE / RESOLUTION * 1.01) * Math.SQRT2;
      const protectedArea = new ProtectedLandscape(neighborhood.buildings, neighborhood.protectedLines,
        { minX: min.x - reliefPadding, maxX: max.x + reliefPadding, minZ: min.z - reliefPadding, maxZ: max.z + reliefPadding });
      const buildingIndex = new BuildingIndex(neighborhood.buildings,
        { minX: min.x - 100, maxX: max.x + 100, minZ: min.z - 100, maxZ: max.z + 100 });
      const network = new LinearNetwork(neighborhood.lines, { minX: min.x, minZ: min.z, maxX: max.x, maxZ: max.z });
      const slabRanges = prepared.slabs.map(item => {
        const building = neighborhood.buildings[item.building], footprint = building.footprints[item.footprint];
        const bounds = new THREE.Box3(new THREE.Vector3().fromArray(item.min), new THREE.Vector3().fromArray(item.max));
        const slab: Slab = { building, footprint, grid: { origin: min, step: TILE_SIZE / RESOLUTION, height: () => bounds.max.y - SLAB_HEIGHT } };
        return { start: item.start, end: item.end, bounds, slab };
      });
      const merged = prepared.buildingGeometry ? restoreGeometry(prepared.buildingGeometry) : undefined;
      if (merged) {
        const colors = new Float32Array(merged.getAttribute('position').count * 3);
        for (const { start, end, slab } of slabRanges) {
          const color = buildingPalette(this.osmConstructions.seed(slab.building.id), 0, slab.building.appearance).wall;
          for (let vertex = start * 3; vertex < end * 3; vertex++) {
            const offset = vertex * 3;
            colors[offset] = color.r; colors[offset + 1] = color.g; colors[offset + 2] = color.b;
          }
        }
        merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      }
      const lines = prepared.lines.map(line => ({ kind: line.kind, geometry: restoreGeometry(line.geometry) }));
      for (const data of prepared.heights) {
        const tile = this.tiles.get(tileKey(data.tile));
        if (!tile) throw new Error('Missing terrain tile during generation');
        this.applyTerrainHeights(tile, data.heights);
      }
      this.updateFarSea(center);
      if (this.buildingMesh) { this.scene.remove(this.buildingMesh); this.buildingMesh.geometry.dispose(); this.buildingMesh.dispose(); }
      if (this.linearGroup) {
        this.scene.remove(this.linearGroup);
        this.linearGroup.traverse(object => { if (object instanceof THREE.Mesh) { object.geometry.dispose(); object.dispose(); } });
      }
      this.buildingMesh = merged ? new THREE.Mesh(merged, buildingMaterial) : undefined;
      if (this.buildingMesh) { this.buildingMesh.castShadow = true; this.buildingMesh.receiveShadow = true; }
      if (this.buildingMesh) this.scene.add(this.buildingMesh);
      this.mirror.setMappedBuildings(slabRanges.map(({ slab, bounds }) => ({
        id: `osm:${slab.building.id}:${slab.building.footprints.indexOf(slab.footprint)}`,
        footprint: slab.footprint, base: bounds.max.y
      })));
      this.slabRanges = slabRanges;
      this.slabsById = new Map();
      for (const range of slabRanges) {
        const id = `osm:${range.slab.building.id}`;
        this.slabsById.set(id, [...this.slabsById.get(id) ?? [], range]);
      }
      this.nearbySources = undefined;
      this.osmBuildings = neighborhood.buildings;
      this.osmConstructions.update(this.position.x, this.position.z);
      this.osmConstructions.setSlabs(slabRanges.map(range => range.slab), this.osmBuildings);
      this.linearGroup = new THREE.Group();
      this.linearGroup.name = 'osm-linear-features';
      for (const { kind, geometry } of lines) {
        const mesh = new THREE.Mesh(geometry, linearMaterials[kind]);
        mesh.receiveShadow = true;
        mesh.name = kind;
        this.linearGroup.add(mesh);
      }
      this.scene.add(this.linearGroup);
      this.linearNetwork = network;
      this.buildingIndex = buildingIndex;
      this.activeNeighborhood = neighborhood;
      this.landcover = new LandcoverIndex(neighborhood.landcover ?? [], { minX: min.x, maxX: max.x, minZ: min.z, maxZ: max.z });
      for (const tile of this.tiles.values()) this.colorTerrain(tile);
      for (const tile of this.tiles.values()) this.createLandscape(tile, protectedArea);
      this.pendingBuildings = undefined;
      this.buildingState = 'ready';
      for (const tile of this.tiles.values()) {
        tile.collisionReady = true;
        tile.group.visible = true;
        if (tile.imageryState === 'ready') this.scheduleVegetation(tile);
      }
      this.invalidateDetails();
      this.updateDetails();
      this.prefetch(center);
    } catch (error) {
      if (request !== this.request) return;
      this.buildingState = 'error';
      for (const tile of this.tiles.values()) tile.collisionReady = false;
      this.pendingBuildings = undefined;
      this.buildingError = `Building geometry: ${error instanceof Error ? error.message : String(error)}`;
      console.error(this.buildingError, error);
    } finally {
      if (this.preparingRequest === request) this.preparingRequest = undefined;
      if (request === this.request) this.changed();
    }
  }

  private createTerrain(data: TileData, heights: Float32Array): void {
    const origin = tileOrigin(data.tile);
    const positions: number[] = [], colors: number[] = [], indices: number[] = [];
    for (let y = 0; y <= RESOLUTION; y++) for (let x = 0; x <= RESOLUTION; x++) {
      positions.push(origin.x + x / RESOLUTION * TILE_SIZE, heights[y * (RESOLUTION + 1) + x], origin.z + y / RESOLUTION * TILE_SIZE);
      const tint = hash(data.tile.x * RESOLUTION + x, data.tile.y * RESOLUTION + y) * 0.06;
      colors.push(GRASS[0][0] + tint, GRASS[0][1] + tint, GRASS[0][2] + tint);
      if (x < RESOLUTION && y < RESOLUTION) {
        const a = y * (RESOLUTION + 1) + x, b = a + 1, c = a + RESOLUTION + 1, d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setAttribute('grass', new THREE.Float32BufferAttribute(new Float32Array(positions.length / 3).fill(1), 1));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const terrain = new THREE.Mesh(geometry, terrainMaterial);
    terrain.receiveShadow = true;
    data.group.add(terrain);
  }

  private colorTerrain(data: TileData): void {
    if (!data.imagery || !data.heights) return;
    const mesh = data.group.children.find(child => child instanceof THREE.Mesh);
    if (!(mesh instanceof THREE.Mesh)) return;
    const color = mesh.geometry.getAttribute('color'), grassWeight = mesh.geometry.getAttribute('grass');
    const origin = tileOrigin(data.tile);
    const step = TILE_SIZE / RESOLUTION, heights = data.heights;
    for (let y = 0; y <= RESOLUTION; y++) for (let x = 0; x <= RESOLUTION; x++) {
      const { biome, treeDensity } = biomeProfileAt(data.imagery, Math.min(1, x / RESOLUTION), Math.min(1, y / RESOLUTION), data.tile, 1937);
      const wx = origin.x + x * step, wz = origin.z + y * step, height = heights[y * (RESOLUTION + 1) + x];
      const tint = (hash(data.tile.x * RESOLUTION + x, data.tile.y * RESOLUTION + y) - 0.5) * 0.07;
      const left = Math.max(0, x - 1), right = Math.min(RESOLUTION, x + 1);
      const top = Math.max(0, y - 1), bottom = Math.min(RESOLUTION, y + 1);
      const slopeX = (heights[y * (RESOLUTION + 1) + right] - heights[y * (RESOLUTION + 1) + left]) / ((right - left) * step);
      const slopeZ = (heights[bottom * (RESOLUTION + 1) + x] - heights[top * (RESOLUTION + 1) + x]) / ((bottom - top) * step);
      const rocky = smooth(0.2, 0.7, Math.hypot(slopeX, slopeZ));
      // Dry earth patches and rocky-region gravel break up the grass; cliffs take their region's rock palette.
      const dry = smooth(0.5, 0.75, valueNoise(wx / 85, wz / 85, 3301)) * (biome === 1 ? 0.5 : biome === 2 ? 0.85 : 0.45);
      const gravel = rockiness(wx, wz) * 0.8;
      const stratum = hash(Math.floor((height + valueNoise(wx / 60, wz / 60, 3302) * 6) / STRATUM), 3303);
      const palette = rockPalette(wx, wz, biome, rockColors);
      const grass = GRASS[biome], earth = DRY_EARTH[biome];
      // Dense forest darkens the ground beneath it, so the forest floor reads as shade rather than open lawn.
      const forest = 1 - 0.22 * treeDensity * (1 - rocky) * (biome === 1 ? 0.3 : 1);
      const brightness = (1 + (valueNoise(wx / 140, wz / 140, 3304) - 0.5) * 0.25) * forest;
      const index = y * (RESOLUTION + 1) + x;
      const channel = (i: 'r' | 'g' | 'b', k: number) => {
        const rock = palette.dark[i] + (palette.light[i] - palette.dark[i]) * stratum;
        const ground = (grass[k] + (earth[k] - grass[k]) * dry) * (1 - gravel) + rock * 1.05 * gravel;
        return (ground + (rock - ground) * rocky) * brightness + tint;
      };
      const channels = [channel('r', 0), channel('g', 1), channel('b', 2)];
      const cover = this.landcover?.at(wx, wz);
      const coverColor = cover === 'sand' ? SAND : cover && cover !== 'forest' ? COVER_COLORS[cover] : undefined;
      if (coverColor) for (let k = 0; k < 3; k++) channels[k] += (coverColor[k] - channels[k]) * (1 - rocky) * 0.8;
      let waterWeight = 0;
      if (activeZone.maritime) {
        // Sand turns into deeper blue-green with depth so the water reads as shallow near the coast and deep offshore.
        waterWeight = smooth(0.35, -0.2, height);
        const depth = smooth(-0.5, -7, height);
        for (let k = 0; k < 3; k++) {
          channels[k] += (SAND[k] + (SEABED[k] - SAND[k]) * depth - channels[k]) * waterWeight;
        }
      }
      color.setXYZ(index, channels[0], channels[1], channels[2]);
      // The shader only paints dirt patches and grass detail where the ground is not rock; deserts keep fewer patches.
      grassWeight.setX(index, (1 - rocky) * (1 - gravel) * (biome === 1 ? 0.5 : 1) * (1 - waterWeight) *
        (cover === 'sand' || cover === 'rock' || cover === 'farmland' ? 0 : 1));
    }
    color.needsUpdate = true;
    grassWeight.needsUpdate = true;
  }

  private createLandscape(data: TileData, protectedArea: ProtectedLandscape): void {
    if (!data.heights) throw new Error('Missing terrain for landscape');
    const generated = activeZone.maritime ? {} : generateLandscape(data.tile, RESOLUTION, data.heights, protectedArea);
    const origin = tileOrigin(data.tile), heights = data.heights;
    data.landscape.traverse(object => { if (object instanceof THREE.Mesh) { object.geometry.dispose(); object.dispose(); } });
    data.landscape.clear();
    data.cave = generated.cave;
    const terrain = data.group.children.find(child => child instanceof THREE.Mesh);
    if (!(terrain instanceof THREE.Mesh)) throw new Error('Missing terrain mesh for landscape');
    const indices: number[] = [];
    for (let z = 0; z < RESOLUTION; z++) for (let x = 0; x < RESOLUTION; x++) {
      if (data.cave?.column === x && data.cave.row === z) continue;
      const a = z * (RESOLUTION + 1) + x, b = a + 1, c = a + RESOLUTION + 1, d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
    terrain.geometry.setIndex(indices);
    terrain.geometry.computeVertexNormals();
    if (data.cave) {
      const cave = new THREE.Mesh(createCaveGeometry(data.cave,
        (x, z) => sample(heights, (x - origin.x) / TILE_SIZE, (z - origin.z) / TILE_SIZE)), rockMaterial);
      cave.receiveShadow = true;
      cave.name = 'procedural-cave';
      cave.userData.cave = data.cave;
      data.landscape.add(cave);
      for (const [x, y] of [[data.cave.x + 0.6, data.cave.northWest], [data.cave.x + data.cave.step - 0.6, data.cave.northEast]]) {
        const marker = new THREE.ConeGeometry(1.2, 4, 5);
        marker.translate(x, y + 1.8, data.cave.z - 0.5);
        const mesh = new THREE.Mesh(marker, rockMaterial);
        mesh.name = 'cave-marker';
        data.landscape.add(mesh);
      }
    }
  }

  private applyTerrainHeights(data: TileData, heights: Float32Array): void {
    data.heights = heights;
    const terrain = data.group.children.find(child => child instanceof THREE.Mesh);
    if (!(terrain instanceof THREE.Mesh)) throw new Error('Missing terrain mesh for procedural relief');
    const position = terrain.geometry.getAttribute('position');
    for (let i = 0; i < data.heights.length; i++) position.setY(i, data.heights[i]);
    position.needsUpdate = true;
    terrain.geometry.computeVertexNormals();
    terrain.geometry.computeBoundingSphere();
    this.colorTerrain(data);
    this.updateWater(data);
  }

  private updateWater(data: TileData): void {
    if (!activeZone.maritime || !data.heights) return;
    if (data.water) {
      data.group.remove(data.water);
      data.water.geometry.dispose();
      data.water = undefined;
    }
    const positions = seaSurface(data.heights, data.tile, RESOLUTION);
    if (!positions) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(positions.length).map((_, i) => i % 3 === 1 ? 1 : 0), 3));
    data.water = new THREE.Mesh(geometry, waterMaterial);
    data.water.name = 'sea';
    data.group.add(data.water);
  }

  private updateFarSea(center: Tile): void {
    if (!activeZone.maritime) return;
    const ring = (tile: Tile) => this.tiles.get(tileKey(tile))?.heights;
    // A side of the loaded area is open sea when most of its edge is underwater; the sea is then continued past it.
    const open = (edge: (tile: Tile, i: number) => number | undefined, tiles: Tile[]) => {
      let wet = 0, total = 0;
      for (const tile of tiles) for (let i = 0; i <= RESOLUTION; i++) {
        const height = edge(tile, i);
        if (height === undefined) continue;
        total++;
        if (height < SEA_LEVEL) wet++;
      }
      return total > 0 && wet >= total / 2;
    };
    const across = [-1, 0, 1];
    const row = (y: number) => across.map(dx => ({ x: center.x + dx, y }));
    const column = (x: number) => across.map(dy => ({ x, y: center.y + dy }));
    const north = open((tile, i) => ring(tile)?.[i], row(center.y - 1));
    const south = open((tile, i) => ring(tile)?.[RESOLUTION * (RESOLUTION + 1) + i], row(center.y + 1));
    const west = open((tile, i) => ring(tile)?.[i * (RESOLUTION + 1)], column(center.x - 1));
    const east = open((tile, i) => ring(tile)?.[i * (RESOLUTION + 1) + RESOLUTION], column(center.x + 1));
    const min = tileOrigin({ x: center.x - 1, y: center.y - 1 }), max = tileOrigin({ x: center.x + 2, y: center.y + 2 });
    const positions: number[] = [];
    const rectangle = (x0: number, z0: number, x1: number, z1: number) => positions.push(
      x0, SEA_LEVEL, z0, x0, SEA_LEVEL, z1, x1, SEA_LEVEL, z0, x1, SEA_LEVEL, z0, x0, SEA_LEVEL, z1, x1, SEA_LEVEL, z1);
    if (north) rectangle(min.x, min.z - FAR_SEA, max.x, min.z);
    if (south) rectangle(min.x, max.z, max.x, max.z + FAR_SEA);
    if (west) rectangle(min.x - FAR_SEA, min.z, min.x, max.z);
    if (east) rectangle(max.x, min.z, max.x + FAR_SEA, max.z);
    if (north && west) rectangle(min.x - FAR_SEA, min.z - FAR_SEA, min.x, min.z);
    if (north && east) rectangle(max.x, min.z - FAR_SEA, max.x + FAR_SEA, min.z);
    if (south && west) rectangle(min.x - FAR_SEA, max.z, min.x, max.z + FAR_SEA);
    if (south && east) rectangle(max.x, max.z, max.x + FAR_SEA, max.z + FAR_SEA);
    if (this.farSea) {
      this.scene.remove(this.farSea);
      this.farSea.geometry.dispose();
      this.farSea = undefined;
    }
    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(positions.map((_, i) => i % 3 === 1 ? 1 : 0), 3));
    this.farSea = new THREE.Mesh(geometry, farSeaMaterial);
    this.farSea.name = 'far-sea';
    this.scene.add(this.farSea);
  }

  private scheduleVegetation(data: TileData): void {
    this.vegetationQueue.add(data);
    if (this.vegetationTimer !== undefined || this.vegetationBusy) return;
    this.vegetationTimer = setTimeout(() => {
      this.vegetationTimer = undefined;
      void this.processVegetation();
    }, 0);
  }

  private async processVegetation(): Promise<void> {
    const data = this.vegetationQueue.values().next().value as TileData | undefined;
    if (!data) return;
    this.vegetationQueue.delete(data);
    this.vegetationBusy = true;
    const request = this.request;
    try {
      if (!data.alive || this.buildingState !== 'ready' || data.terrain !== 'ready' || data.imageryState !== 'ready') return;
      if (!data.imagery || !this.activeNeighborhood) throw new Error('Missing data for vegetation generation');
      const [x, y] = this.centerKey.split(',').map(Number);
      const result = await this.worker.vegetation({
        tile: data.tile, center: { x, y }, resolution: RESOLUTION, imagery: data.imagery,
        neighborhood: this.activeNeighborhood,
        tiles: [...this.tiles.values()].map(tile => {
          if (!tile.heights) throw new Error('Missing terrain for vegetation generation');
          return { tile: tile.tile, heights: tile.heights, cave: tile.cave };
        })
      });
      if (request !== this.request || !data.alive) return;
      data.vegetation.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
      data.vegetation.clear();
      data.rockFootprints = result.rocks.filter(rock => rock.kind !== 'boulder' || rock.width > 0.8)
        .map(rock => ({ x: rock.x, z: rock.z, radius: Math.max(rock.width, rock.depth) }));
      data.vegetation.add(renderRocks(result.rocks, data.tile), renderForest(result.trees, data.tile));
    } catch (error) {
      if (request === this.request && data.alive) {
        data.imageryState = 'error';
        data.imageryError = `Vegetation: ${error instanceof Error ? error.message : String(error)}`;
        console.error(data.imageryError, error);
      }
    } finally {
      this.vegetationBusy = false;
      if (this.vegetationQueue.size) {
        this.scheduleVegetation(this.vegetationQueue.values().next().value!);
      } else if (request === this.request && this.buildingState === 'ready') {
        this.invalidateDetails();
        this.updateDetails();
      }
      this.changed();
    }
  }

  private nearCave(x: number, z: number, margin: number): boolean {
    for (const tile of this.tiles.values()) if (tile.cave && this.insideBounds(x, z, caveBounds(tile.cave, margin))) return true;
    return false;
  }

  private blocksNature(x: number, z: number): boolean {
    if (!this.buildingIndex) throw new Error('Missing building collision index');
    const cover = this.landcover?.at(x, z);
    return cover === 'sand' || cover === 'rock' || cover === 'farmland' ||
      !!this.linearNetwork?.blocksVegetation(x, z) || this.buildingIndex.collides({ x, z }, 3) || this.nearCave(x, z, 3) || this.underwater(x, z);
  }

  private urbanProps(tile: Tile, cellX: number, cellZ: number, ground: (x: number, z: number) => number): UrbanProp[] {
    const index = this.buildingIndex, network = this.linearNetwork;
    if (!index || !network) throw new Error('Missing building collision index');
    const cell = natureCellBounds(tile, cellX, cellZ), padding = 60;
    const area = { minX: cell.minX - padding, maxX: cell.maxX + padding, minZ: cell.minZ - padding, maxZ: cell.maxZ + padding };
    return generateUrbanProps(tile, cellX, cellZ, {
      roads: network.roadsIn(area), buildings: index.within(area),
      clearance: (x, z) => network.clearance(x, z), insideBuilding: (x, z, radius) => index.collides({ x, z }, radius)
    }, ground, (x, z) => this.nearCave(x, z, 1) || this.underwater(x, z));
  }

  private blocksGrass(x: number, z: number): boolean {
    if (!this.buildingIndex) return true;
    const cover = this.landcover?.at(x, z);
    if (cover === 'sand' || cover === 'rock' || cover === 'farmland') return true;
    if (this.linearNetwork?.blocksVegetation(x, z) || this.buildingIndex.collides({ x, z }, 1) || this.underwater(x, z)) return true;
    const data = this.tiles.get(tileKey(worldToTile(x, z)));
    if (data?.cave && this.insideBounds(x, z, caveBounds(data.cave, 1))) return true;
    return !!data?.rockFootprints?.some(rock => Math.hypot(rock.x - x, rock.z - z) < rock.radius * 0.9);
  }

  landcoverAt(x: number, z: number): LandcoverKind | undefined {
    return this.landcover?.at(x, z);
  }

  private grassSample(x: number, z: number): GrassSample | undefined {
    const data = this.tiles.get(tileKey(worldToTile(x, z)));
    if (!data?.imagery || !data.heights || data.terrain !== 'ready' || data.imageryState !== 'ready') return undefined;
    const origin = tileOrigin(data.tile), heights = data.heights;
    const at = (px: number, pz: number) => sample(heights, (px - origin.x) / TILE_SIZE, (pz - origin.z) / TILE_SIZE);
    const step = 1.5, slope = Math.hypot(at(x + step, z) - at(x - step, z), at(x, z + step) - at(x, z - step)) / (2 * step);
    return { y: at(x, z), slope, biome: biomeAt(data.imagery, (x - origin.x) / TILE_SIZE, (z - origin.z) / TILE_SIZE, data.tile, 1937) };
  }

  private insideBounds(x: number, z: number, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }): boolean {
    return x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
  }

  // Existing details stay visible until their replacement is built, so the ground never goes bare while they regenerate.
  private invalidateDetails(): void {
    this.detailQueue.clear();
    for (const key of this.details.keys()) this.staleDetails.add(`nature:${key}`);
    for (const key of this.grass.keys()) this.staleDetails.add(`grass:${key}`);
  }

  private removeNature(key: string): void {
    const group = this.details.get(key);
    if (!group) return;
    this.scene.remove(group);
    group.traverse(object => { if (object instanceof THREE.InstancedMesh) object.dispose(); });
    this.details.delete(key);
  }

  private removeGrass(key: string): void {
    const mesh = this.grass.get(key);
    if (mesh) {
      this.scene.remove(mesh);
      mesh.dispose();
    }
    this.grass.delete(key);
  }

  private scheduleDetail(key: string, task: () => void): void {
    if (this.detailError) return;
    this.detailQueue.set(key, task);
    if (this.detailTimer !== undefined) return;
    this.detailTimer = setTimeout(() => {
      this.detailTimer = undefined;
      const next = this.detailQueue.entries().next().value as [string, () => void] | undefined;
      if (!next) return;
      this.detailQueue.delete(next[0]);
      try {
        next[1]();
      } catch (error) {
        this.detailQueue.clear();
        this.detailError = `Ground details: ${error instanceof Error ? error.message : String(error)}`;
        console.error(this.detailError, error);
        this.changed();
        return;
      }
      const following = this.detailQueue.entries().next().value as [string, () => void] | undefined;
      if (following) this.scheduleDetail(following[0], following[1]);
    }, 0);
  }

  // Grass cells that are not fully backed by validated terrain wait for the next update instead of being built partially.
  private updateGrass(build: boolean): void {
    const cellX = Math.floor(this.position.x / GRASS_CELL), cellZ = Math.floor(this.position.z / GRASS_CELL);
    const wanted = new Set<string>();
    for (let dz = -GRASS_RADIUS; dz <= GRASS_RADIUS; dz++) for (let dx = -GRASS_RADIUS; dx <= GRASS_RADIUS; dx++) {
      const x = cellX + dx, z = cellZ + dz, key = `${x},${z}`;
      wanted.add(key);
      if (!build || this.grass.has(key) && !this.staleDetails.has(`grass:${key}`)) continue;
      const corners = [[x, z], [x + 1, z], [x, z + 1], [x + 1, z + 1]];
      if (!corners.every(([cx, cz]) => this.grassSample(cx * GRASS_CELL, cz * GRASS_CELL))) continue;
      this.scheduleDetail(`grass:${key}`, () => {
        const tufts = generateGrass(x, z, (px, pz) => this.grassSample(px, pz), (px, pz) => this.blocksGrass(px, pz));
        const mesh = tufts.length ? renderGrass(tufts) : null;
        if (mesh) this.scene.add(mesh);
        this.removeGrass(key);
        this.staleDetails.delete(`grass:${key}`);
        this.grass.set(key, mesh);
      });
    }
    for (const key of this.detailQueue.keys()) if (key.startsWith('grass:') && !wanted.has(key.slice(6))) this.detailQueue.delete(key);
    for (const key of [...this.grass.keys()]) if (!wanted.has(key)) {
      this.removeGrass(key);
      this.staleDetails.delete(`grass:${key}`);
    }
  }

  // While buildings load, nothing new is built but cells that left the area are still freed.
  private updateDetails(): void {
    const build = this.buildingState === 'ready';
    const tile = worldToTile(this.position.x, this.position.z);
    const origin = tileOrigin(tile);
    const step = TILE_SIZE / NATURE_CELLS;
    const centerX = tile.x * NATURE_CELLS + Math.min(NATURE_CELLS - 1, Math.floor((this.position.x - origin.x) / step));
    const centerZ = tile.y * NATURE_CELLS + Math.min(NATURE_CELLS - 1, Math.floor((this.position.z - origin.z) / step));
    const wanted = new Set<string>();
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const x = centerX + dx, z = centerZ + dz, key = `${x},${z}`;
      const owner = { x: Math.floor(x / NATURE_CELLS), y: Math.floor(z / NATURE_CELLS) };
      const data = this.tiles.get(tileKey(owner));
      wanted.add(key);
      if (!build || !data?.imagery || data.terrain !== 'ready' || data.imageryState !== 'ready' || !data.heights) continue;
      if (this.details.has(key) && !this.staleDetails.has(`nature:${key}`)) continue;
      const imagery = data.imagery, heights = data.heights, tileStart = tileOrigin(owner);
      this.scheduleDetail(`nature:${key}`, () => {
        const items = generateNature(owner, x - owner.x * NATURE_CELLS, z - owner.y * NATURE_CELLS, imagery,
          (px, pz) => sample(heights, (px - tileStart.x) / TILE_SIZE, (pz - tileStart.z) / TILE_SIZE),
          (px, pz) => this.blocksNature(px, pz));
        const group = renderNature(items);
        const urbanProps = renderUrbanProps(this.urbanProps(owner, x - owner.x * NATURE_CELLS, z - owner.y * NATURE_CELLS,
          (px, pz) => sample(heights, (px - tileStart.x) / TILE_SIZE, (pz - tileStart.z) / TILE_SIZE)));
        if (urbanProps.length) group.add(...urbanProps);
        const bounds = natureCellBounds(owner, x - owner.x * NATURE_CELLS, z - owner.y * NATURE_CELLS);
        const viewpoints = (this.activeNeighborhood?.landmarks ?? []).filter(point => point.kind === 'viewpoint' &&
          point.x >= bounds.minX && point.x < bounds.maxX && point.z >= bounds.minZ && point.z < bounds.maxZ)
          .flatMap(point => {
            const rotation = hash(point.id, 0, 7051) * Math.PI * 2;
            const bx = point.x + Math.cos(rotation) * 1.5, bz = point.z - Math.sin(rotation) * 1.5;
            if (worldToTile(bx, bz).x !== owner.x || worldToTile(bx, bz).y !== owner.y ||
                this.blocksNature(point.x, point.z) || this.blocksNature(bx, bz) ||
                this.blocksGrass(point.x, point.z) || this.blocksGrass(bx, bz)) return [];
            const y = sample(heights, (point.x - tileStart.x) / TILE_SIZE, (point.z - tileStart.z) / TILE_SIZE);
            const benchY = sample(heights, (bx - tileStart.x) / TILE_SIZE, (bz - tileStart.z) / TILE_SIZE);
            return Math.abs(y - benchY) <= 0.5 ? [{ x: point.x, z: point.z, y, rotation }] : [];
          });
        const marker = renderViewpoints(viewpoints);
        if (marker) group.add(marker);
        this.removeNature(key);
        this.staleDetails.delete(`nature:${key}`);
        this.details.set(key, group);
        this.scene.add(group);
      });
    }
    for (const key of this.detailQueue.keys()) if (key.startsWith('nature:') && !wanted.has(key.slice(7))) this.detailQueue.delete(key);
    for (const key of [...this.details.keys()]) if (!wanted.has(key)) {
      this.removeNature(key);
      this.staleDetails.delete(`nature:${key}`);
    }
    this.updateGrass(build);
  }

  private remove(id: string, data: TileData): void {
    data.alive = false;
    this.vegetationQueue.delete(data);
    this.scene.remove(data.group);
    data.group.traverse(object => {
      if (object instanceof THREE.InstancedMesh) object.dispose();
      else if (object instanceof THREE.Mesh) { object.geometry.dispose(); object.dispose(); }
    });
    this.tiles.delete(id);
  }

  private rawHeight(x: number, z: number): number | undefined {
    const data = this.tiles.get(tileKey(worldToTile(x, z)));
    if (!data?.heights) return;
    const origin = tileOrigin(data.tile);
    return sample(data.heights, (x - origin.x) / TILE_SIZE, (z - origin.z) / TILE_SIZE);
  }

  ground(x: number, z: number): number | undefined {
    const height = this.rawHeight(x, z);
    return height === undefined || !activeZone.maritime ? height : Math.max(height, SEA_LEVEL);
  }

  isMirrorFlight(x: number, z: number, eyeHeight: number): boolean {
    const ground = this.ground(x, z);
    return ground !== undefined && eyeHeight >= ground + MIRROR_FLIGHT_HEIGHT;
  }

  landing(x: number, z: number, eyeHeight: number): Landing | undefined {
    if (!this.tileCollisionReady(x, z) || this.isMirrorFlight(x, z, eyeHeight)) return undefined;
    if (!this.canWalkGround(x, z)) return undefined;
    const terrain = this.ground(x, z), floor = this.osmConstructions.floor(x, z);
    return terrain === undefined ? undefined : { height: Math.max(terrain, floor ?? terrain) };
  }

  private underwater(x: number, z: number): boolean {
    const height = this.rawHeight(x, z);
    return height !== undefined && underwater(height);
  }

  collisionReady(): boolean {
    return this.tileCollisionReady(this.position.x, this.position.z);
  }

  private tileCollisionReady(x: number, z: number): boolean {
    const tile = this.tiles.get(tileKey(worldToTile(x, z)));
    return !!this.buildingIndex && !!tile?.collisionReady && tile.terrain === 'ready';
  }

  canFly(x: number, z: number): boolean {
    return this.tileCollisionReady(x, z);
  }

  blocksInterior(x: number, z: number, foot: number, head: number): boolean {
    return this.osmConstructions.blocksInterior(x, z, foot, head);
  }

  constructionTarget(ray: THREE.Raycaster): THREE.Intersection | undefined {
    const meshes: THREE.Object3D[] = [];
    const terrainMeshes = new Set<THREE.Object3D>();
    for (const tile of this.tiles.values()) {
      if (!tile.collisionReady || !tile.group.visible) continue;
      const terrain = tile.group.children.find(child => child instanceof THREE.Mesh);
      if (terrain) { meshes.push(terrain); terrainMeshes.add(terrain); }
    }

    meshes.push(this.osmConstructions.group);
    let nearest = ray.intersectObjects(meshes, true)[0];
    if (!this.buildingMesh) return nearest;
    const point = new THREE.Vector3(), geometry = this.buildingMesh.geometry;
    try {
      for (const range of this.slabRanges) {
        const nearestLimit = nearest ? nearest.distance + (terrainMeshes.has(nearest.object) ? 0.001 : 0) : Infinity;
        if (!ray.ray.intersectBox(range.bounds, point) ||
            point.distanceTo(ray.ray.origin) > Math.min(ray.far, nearestLimit)) continue;
        geometry.setDrawRange(range.start * 3, (range.end - range.start) * 3);
        const hit = ray.intersectObject(this.buildingMesh, false)[0];
        if (hit && (!nearest || hit.distance < nearest.distance ||
            (terrainMeshes.has(nearest.object) && hit.distance <= nearest.distance + 0.001))) nearest = hit;
      }
    } finally {
      geometry.setDrawRange(0, Infinity);
    }
    return nearest;
  }

  private floorSource(range: { bounds: THREE.Box3; slab: Slab }): FloorSource {
    const elevation = range.slab.grid.height(0, 0) + SLAB_HEIGHT;
    return {
      id: `osm:${range.slab.building.id}`, footprint: range.slab.footprint,
      min: elevation, max: elevation,
      seed: this.osmConstructions.seed(range.slab.building.id),
      appearance: range.slab.building.appearance,
      version: this.buildingMesh?.uuid ?? ''
    };
  }

  floorSourceFromHit(hit: THREE.Intersection): FloorSource | undefined {
    if (hit.object !== this.buildingMesh || hit.faceIndex == null) return;
    const range = this.slabRanges.find(item => hit.faceIndex! < item.end);
    return range && this.floorSource(range);
  }

  resolveFloorSource(id: string, x: number, z: number): FloorSource | undefined {
    if (!this.tileCollisionReady(x, z)) return;
    const point = { x, z };
    const range = this.slabsById.get(id)?.find(item =>
      insideRing(point, item.slab.footprint.outer) && !item.slab.footprint.holes.some(hole => insideRing(point, hole)));
    return range && this.floorSource(range);
  }

  // Buildings within reach of the player, nearest first; the list is only rebuilt after moving a few metres.
  floorSourcesNear(): FloorSource[] {
    const { x, z } = this.position;
    const key = `${Math.round(x / 8)},${Math.round(z / 8)}:${this.buildingMesh?.uuid}`;
    if (this.nearbySources?.key === key) return this.nearbySources.sources;
    const sources = this.slabRanges
      .map(range => {
        const { min, max } = range.bounds;
        const distance = Math.hypot(Math.max(min.x - x, 0, x - max.x), Math.max(min.z - z, 0, z - max.z));
        return { range, distance };
      })
      .filter(({ range, distance }) => distance <= BUILDING_RADIUS &&
        this.tileCollisionReady((range.bounds.min.x + range.bounds.max.x) / 2, (range.bounds.min.z + range.bounds.max.z) / 2))
      .sort((a, b) => a.distance - b.distance)
      .map(({ range }) => this.floorSource(range));
    this.nearbySources = { key, sources };
    return sources;
  }

  // Called every frame so buildings around the player are built a few at a time.
  tick(): void {
    this.osmConstructions.update(this.position.x, this.position.z);
  }

  syncMirror(buildings: MirrorBuilding[] = []): void {
    this.mirror.setPlayerBuildings(buildings);
  }

  planOsmConstruction(hit: THREE.Intersection, tool: 'slab' | 'wall' | 'door' | 'window', playerX: number, playerZ: number): ConstructionPlan | undefined {
    let edge = this.osmConstructions.edgeFromObject(hit.object);
    if (!edge && hit.object === this.buildingMesh) {
      if (hit.faceIndex == null) throw new Error('Cannot identify the OSM slab.');
      const slab = this.slabRanges.find(range => hit.faceIndex! < range.end)?.slab;
      if (!slab) throw new Error('Cannot identify the OSM slab.');
      edge = this.osmConstructions.nearest(slab, hit.point);
    }
    if (!edge) return;
    if (tool === 'slab') throw new ConstructionError('This OSM building already has a slab. Select wall, door or window.');
    return this.osmConstructions.planEdit(edge, tool, { x: playerX, z: playerZ }, this.osmBuildings);
  }

  editOsmConstruction(hit: THREE.Intersection, tool: 'slab' | 'wall' | 'door' | 'window', playerX: number, playerZ: number): boolean {
    const plan = this.planOsmConstruction(hit, tool, playerX, playerZ);
    if (!plan) return false;
    plan.commit();
    return true;
  }

  constructionElevation(x: number, z: number): number {
    if (!this.buildingIndex || !this.linearNetwork) throw new ConstructionError('Wait for local world data to load.');
    if (this.buildingIndex.collides({ x, z }, 4.9)) throw new ConstructionError('Too close to a mapped building.');
    const heights: number[] = [];
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
      const px = x + dx, pz = z + dz, ground = this.ground(px, pz);
      if (ground === undefined || !this.canWalk(px, pz)) throw new ConstructionError('Choose clear, validated ground away from caves.');
      if (this.linearNetwork.clearance(px, pz) < 0.8) throw new ConstructionError('Too close to a road or waterway.');
      heights.push(ground);
    }
    const highest = Math.max(...heights);
    if (highest - Math.min(...heights) > 0.6) throw new ConstructionError('The ground is too steep for a slab.');
    return highest;
  }

  leaveCave(): void {
    this.activeCave = undefined;
  }

  inCave(): boolean { return this.activeCave !== undefined; }

  canWalk(x: number, z: number, footHeight?: number): boolean {
    return this.canWalkGround(x, z, footHeight);
  }

  private canWalkGround(x: number, z: number, footHeight?: number): boolean {
    if (!this.tileCollisionReady(x, z) || this.ground(x, z) === undefined) return false;
    if (activeZone.maritime && (this.rawHeight(x, z) ?? 0) < SEA_LEVEL - WADING_DEPTH) return false;
    if ([...this.tiles.values()].some(tile => tile.cave && this.insideBounds(x, z,
      { minX: tile.cave.x, maxX: tile.cave.x + tile.cave.step, minZ: tile.cave.z, maxZ: tile.cave.z + tile.cave.step }))) return false;
    if (!this.buildingIndex) throw new Error('Missing building collision index');
    return !this.buildingIndex.collides({ x, z }, 0.6) && !this.osmConstructions.collides(x, z, footHeight);
  }

  playerGround(x: number, z: number): number | undefined {
    if (this.activeCave) return caveGround(this.activeCave, x, z);
    const ground = this.ground(x, z), floor = this.osmConstructions.floor(x, z);
    return ground === undefined || floor === undefined ? ground : Math.max(ground, floor);
  }

  movePlayer(fromX: number, fromZ: number, x: number, z: number, footHeight?: number): boolean {
    if (!this.collisionReady()) return false;
    if (this.activeCave) {
      const cave = this.activeCave;
      if (x < cave.x + 0.6 || x > cave.x + cave.step - 0.6 || z > cave.z + 3 * cave.step - 0.6) return false;
      if (z < cave.z) {
        if (!this.canWalk(x, z, footHeight)) return false;
        this.activeCave = undefined;
      }
      return true;
    }
    for (const tile of this.tiles.values()) {
      const cave = tile.cave;
      if (!cave || !this.insideBounds(x, z, { minX: cave.x, maxX: cave.x + cave.step, minZ: cave.z, maxZ: cave.z + cave.step })) continue;
      if (!this.tileCollisionReady(x, z)) return false;
      if (fromZ > cave.z || fromX < cave.x + 0.6 || fromX > cave.x + cave.step - 0.6 ||
        x < cave.x + 0.6 || x > cave.x + cave.step - 0.6) return false;
      this.activeCave = cave;
      return true;
    }
    return this.canWalk(x, z, footHeight);
  }

  retry(): void {
    if (this.detailError) {
      this.detailError = '';
      this.updateDetails();
    }
    for (const data of this.tiles.values()) {
      if (data.terrain === 'error') { data.terrain = 'loading'; data.error = undefined; void this.loadTerrain(data); }
      if (data.imageryState === 'error') { data.imageryState = 'loading'; data.imageryError = undefined; void this.loadImagery(data); }
    }
    this.prefetchFailure = undefined;
    if (this.buildingState === 'error') {
      const [x, y] = this.centerKey.split(',').map(Number);
      this.loadBuildings({ x, y });
    }
    if (this.prefetchError) {
      this.prefetchTarget = '';
      this.prefetchError = '';
      const [x, y] = this.centerKey.split(',').map(Number);
      this.prefetch({ x, y });
    }
    this.applyBuildings();
    this.changed();
  }

  status(): { text: string; hasErrors: boolean } {
    const tiles = [...this.tiles.values()];
    const terrain = tiles.filter(t => t.terrain === 'ready').length;
    const imagery = tiles.filter(t => t.imageryState === 'ready').length;
    const terrainError = tiles.find(t => t.terrain === 'error')?.error;
    const imageryError = tiles.find(t => t.imageryState === 'error')?.imageryError;
    const caves = tiles.filter(tile => tile.cave).length;
    const hasErrors = !!terrainError || !!imageryError || this.buildingState === 'error' || !!this.prefetchError || !!this.detailError;
    const safe = this.collisionReady();
    return {
      text: `Terrain ${terrain}/${tiles.length}  |  Buildings ${this.buildingState}\nImagery ${imagery}/${tiles.length}${this.vegetationQueue.size || this.vegetationBusy ? `  |  Vegetation ${this.vegetationQueue.size + Number(this.vegetationBusy)} pending` : ''}\n${hasErrors ? `${terrainError ?? (this.buildingState === 'error' ? this.buildingError : imageryError ?? (this.prefetchError || this.detailError))}\n${safe ? 'Walking remains available in validated areas; retry failed data.' : 'Walking is disabled until local collision data is available.'}` : this.buildingState !== 'ready' || terrain < tiles.length ? safe ? 'Loading nearby tiles. Walking remains available in validated areas.' : 'Loading nearby tiles. Walking unlocks when local collision data is ready.' : `Nearby collision data ready. ${caves} procedural caves nearby. Roads, paths and waterways are visual only.`}${this.osmConstructions.warning ? `\n${this.osmConstructions.warning}` : ''}${this.worker.warning ? `\n${this.worker.warning}` : ''}`,
      hasErrors
    };
  }
}
