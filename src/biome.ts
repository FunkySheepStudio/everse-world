import { addComponent, addEntity, createWorld, removeEntity } from 'bitecs';
import { hash, tileOrigin, TILE_SIZE, valueNoise, type Tile } from './geo';

export type Imagery = { width: number; height: number; pixels: Uint8ClampedArray };
export const BIOMES = [0, 1, 2, 3, 4] as const;
export type BiomeKind = typeof BIOMES[number];
export type BiomeValues<T> = [T, T, T, T, T];
export const TREE_VARIANTS = [0, 1, 2, 3] as const;
export type TreeVariant = typeof TREE_VARIANTS[number];
export type Plant = { x: number; y: number; z: number; biome: BiomeKind; variant: TreeVariant; height: number; radius: number; aspect: number; rotation: number; tint: number };

// Imagery is a visual hint, not a scientific land-cover classification.
export function biomeProfileAt(imagery: Imagery, u: number, v: number, tile: Tile, seed: number): { biome: BiomeKind; treeDensity: number } {
  const x = Math.max(0, Math.min(imagery.width - 1, Math.floor(u * imagery.width)));
  const y = Math.max(0, Math.min(imagery.height - 1, Math.floor(v * imagery.height)));
  const i = (y * imagery.width + x) * 4;
  const red = imagery.pixels[i], green = imagery.pixels[i + 1], blue = imagery.pixels[i + 2];
  const gx = tile.x + u, gz = tile.y + v;
  const climate = valueNoise(gx / 3, gz / 3, seed + 31);
  const clusters = valueNoise(gx * 3, gz * 3, seed + 73);
  const region = valueNoise(gx / 4, gz / 4, seed + 151);
  const biome: BiomeKind = red > green * 1.12 && red > blue * 1.12 ? 1
    : region < 0.36 ? 4 : region > 0.64 ? 3 : climate > 0.53 ? 2 : 0;
  const greenness = Math.max(0, Math.min(1, (green - red) / 80 + 0.4));
  const clearing = Math.max(0, Math.min(1, (valueNoise(gx * 5, gz * 5, seed + 103) - 0.22) / 0.2));
  const forestCover = 0.12 + 0.88 * clearing * clearing * (3 - 2 * clearing);
  const treeDensity = biome === 1 ? 0.10 + clusters * 0.12
    : Math.min(0.94, 0.38 + clusters * 0.34 + greenness * 0.2) * forestCover;
  return { biome, treeDensity };
}

export function biomeAt(imagery: Imagery, u: number, v: number, tile: Tile, seed: number): BiomeKind {
  return biomeProfileAt(imagery, u, v, tile, seed).biome;
}

export class BiomeSimulation {
  private readonly ecs = createWorld();
  private readonly tile = { x: [] as number[], y: [] as number[] };
  private readonly plant = {
    x: [] as number[], y: [] as number[], z: [] as number[], biome: [] as BiomeKind[],
    height: [] as number[], radius: [] as number[], aspect: [] as number[], rotation: [] as number[],
    tint: [] as number[], variant: [] as TreeVariant[], owner: [] as number[]
  };
  private readonly owners = new Map<number, number[]>();

  constructor(private readonly seed = 1937) {}

  addTile(tile: Tile): number {
    const id = addEntity(this.ecs);
    addComponent(this.ecs, id, this.tile);
    this.tile.x[id] = tile.x;
    this.tile.y[id] = tile.y;
    this.owners.set(id, []);
    return id;
  }

  removeTile(id: number): void {
    this.clearPlants(id);
    this.owners.delete(id);
    delete this.tile.x[id];
    delete this.tile.y[id];
    removeEntity(this.ecs, id);
  }

  generate(id: number, imagery: Imagery, ground: (x: number, z: number) => number, blocked: (x: number, z: number, radius: number) => boolean,
    densityAt: (x: number, z: number, density: number) => number = (_x, _z, density) => density): Plant[] {
    if (!this.owners.has(id)) throw new Error('Cannot generate an unloaded biome tile');
    this.clearPlants(id);
    const tile = { x: this.tile.x[id], y: this.tile.y[id] };
    const origin = tileOrigin(tile);
    const grid = 42;
    for (let i = 0; i < grid * grid; i++) {
      const random = (salt: number) => hash(tile.x * 101 + i, tile.y * 103 + salt, this.seed + salt);
      const u = (i % grid + random(1)) / grid;
      const v = (Math.floor(i / grid) + random(2)) / grid;
      const { biome, treeDensity } = biomeProfileAt(imagery, u, v, tile, this.seed);
      const x = origin.x + u * TILE_SIZE, z = origin.z + v * TILE_SIZE;
      if (random(3) >= densityAt(x, z, treeDensity)) continue;
      const giant = biome !== 1 && random(4) < (biome === 2 ? 0.22 : 0.12);
      const height = giant ? 52 + random(5) * 28 : biome === 1 ? 5 + random(5) * 9 : 14 + random(5) * 24;
      const radius = height * (biome === 1 ? 0.11 : 0.2) * (0.8 + random(8) * 0.4);
      const aspect = 0.75 + random(9) * 0.5;
      if (blocked(x, z, radius * Math.max(1, aspect))) continue;
      const y = ground(x, z);
      if (!Number.isFinite(y)) throw new Error('Missing elevation for biome vegetation');
      const entity = addEntity(this.ecs);
      addComponent(this.ecs, entity, this.plant);
      this.plant.x[entity] = x;
      this.plant.y[entity] = y;
      this.plant.z[entity] = z;
      this.plant.biome[entity] = biome;
      this.plant.height[entity] = height;
      this.plant.radius[entity] = radius;
      this.plant.aspect[entity] = aspect;
      this.plant.rotation[entity] = random(6) * Math.PI * 2;
      this.plant.tint[entity] = 0.82 + random(10) * 0.28;
      this.plant.variant[entity] = TREE_VARIANTS[Math.floor(random(7) * TREE_VARIANTS.length)];
      this.plant.owner[entity] = id;
      this.owners.get(id)!.push(entity);
    }
    return this.plants(id);
  }

  plants(id: number): Plant[] {
    const entities = this.owners.get(id);
    if (!entities) throw new Error('Cannot query an unloaded biome tile');
    return entities.map(entity => ({
      x: this.plant.x[entity], y: this.plant.y[entity], z: this.plant.z[entity], biome: this.plant.biome[entity],
      height: this.plant.height[entity], radius: this.plant.radius[entity], aspect: this.plant.aspect[entity],
      rotation: this.plant.rotation[entity], tint: this.plant.tint[entity], variant: this.plant.variant[entity]
    }));
  }

  private clearPlants(id: number): void {
    const entities = this.owners.get(id);
    if (!entities) throw new Error('Cannot clear an unloaded biome tile');
    for (const entity of entities) {
      removeEntity(this.ecs, entity);
      delete this.plant.x[entity]; delete this.plant.y[entity]; delete this.plant.z[entity];
      delete this.plant.biome[entity]; delete this.plant.owner[entity];
      delete this.plant.height[entity]; delete this.plant.radius[entity]; delete this.plant.aspect[entity];
      delete this.plant.rotation[entity]; delete this.plant.tint[entity]; delete this.plant.variant[entity];
    }
    entities.length = 0;
  }
}
