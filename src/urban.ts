import { biomeAt, type BiomeKind, type Imagery, type Plant, type TreeVariant } from './biome';
import { hash, tileOrigin, TILE_SIZE, type Point, type Tile } from './geo';
import { smoothstep } from './geology';

export type UrbanEnvironment = {
  roads: { a: Point; b: Point; width: number }[];
  // Bounding boxes of buildings in and around the tile, used for density and yard placement.
  buildings: { minX: number; maxX: number; minZ: number; maxZ: number }[];
  // Distance to the edge of the nearest road, path or waterway, accurate up to a few metres.
  clearance: (x: number, z: number) => number;
  insideBuilding: (x: number, z: number, radius: number) => boolean;
};

const DENSITY_CELL = 32;

// Count of buildings in the 3×3 block of density cells around a point: about the same as "buildings within ~50 m".
export function densityMap(buildings: UrbanEnvironment['buildings']): (x: number, z: number) => number {
  const counts = new Map<string, number>();
  for (const box of buildings) {
    const key = `${Math.floor((box.minX + box.maxX) / 2 / DENSITY_CELL)},${Math.floor((box.minZ + box.maxZ) / 2 / DENSITY_CELL)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return (x, z) => {
    let total = 0;
    const cx = Math.floor(x / DENSITY_CELL), cz = Math.floor(z / DENSITY_CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) total += counts.get(`${cx + dx},${cz + dz}`) ?? 0;
    return total;
  };
}

function urbanTree(x: number, y: number, z: number, biome: BiomeKind, random: (salt: number) => number, large: boolean): Plant {
  // Mostly round, leafy street trees, with the occasional conifer or slim ornamental tree.
  const roll = random(10);
  const variant: TreeVariant = biome === 0 ? (roll < 0.1 ? 1 : roll < 0.45 ? 0 : roll < 0.75 ? 3 : 2) : ((Math.floor(roll * 4)) as TreeVariant);
  const height = (large ? 8 : 5.5) + random(11) * (large ? 6 : 4.5);
  return {
    x, y, z, biome, variant, height, radius: height * (variant === 3 ? 0.22 : 0.3) * (0.85 + random(12) * 0.3),
    aspect: 0.9 + random(13) * 0.2, rotation: random(14) * Math.PI * 2, tint: 0.95 + random(15) * 0.25
  };
}

// Trees where people live: shade trees along streets that have buildings next to them, and garden trees around houses.
// Open country keeps the forest generator's trees; roads with no buildings nearby get none.
export function generateUrbanTrees(
  tile: Tile, imagery: Imagery, env: UrbanEnvironment,
  ground: (x: number, z: number) => number, blocked: (x: number, z: number, radius: number) => boolean, seed = 1937
): Plant[] {
  const origin = tileOrigin(tile), plants: Plant[] = [], placed = new Map<string, Point[]>();
  const density = densityMap(env.buildings);
  const inside = (x: number, z: number) => x >= origin.x && x < origin.x + TILE_SIZE && z >= origin.z && z < origin.z + TILE_SIZE;
  const free = (x: number, z: number, radius: number, spacing: number): boolean => {
    if (!inside(x, z) || env.clearance(x, z) < 1.6 || env.insideBuilding(x, z, radius + 1) || blocked(x, z, radius)) return false;
    const cx = Math.floor(x / 8), cz = Math.floor(z / 8);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (placed.get(`${cx + dx},${cz + dz}`)?.some(other => Math.hypot(other.x - x, other.z - z) < spacing)) return false;
    }
    return true;
  };
  const place = (x: number, z: number, random: (salt: number) => number, large: boolean) => {
    const biome = biomeAt(imagery, (x - origin.x) / TILE_SIZE, (z - origin.z) / TILE_SIZE, tile, seed);
    const y = ground(x, z);
    if (!Number.isFinite(y)) throw new Error('Missing elevation for urban trees');
    plants.push(urbanTree(x, y, z, biome, random, large));
    const key = `${Math.floor(x / 8)},${Math.floor(z / 8)}`, list = placed.get(key) ?? [];
    list.push({ x, z });
    placed.set(key, list);
  };

  for (const { a, b, width } of env.roads) {
    const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
    if (length < 1) continue;
    const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    // Streets with buildings along them get a tree line; the more built-up, the more regular.
    const urban = smoothstep(2, 9, density(mid.x, mid.z));
    if (urban <= 0) continue;
    const key = Math.round(a.x * 10) * 7919 + Math.round(a.z * 10);
    const spacing = 11 + (hash(Math.round(mid.x), Math.round(mid.z), seed + 5001) * 6);
    const expected = length / spacing;
    const count = Math.floor(expected) + (hash(Math.round(mid.x * 3), Math.round(mid.z * 3), seed + 5002) < expected % 1 ? 1 : 0);
    const nx = -dz / length, nz = dx / length;
    for (let i = 0; i < count; i++) for (const side of [-1, 1]) {
      const random = (salt: number) => hash(key + i * 31 + (side > 0 ? 7 : 0), salt, seed + 5100 + salt);
      if (random(1) > urban * 0.85) continue;
      const t = (i + 0.2 + random(2) * 0.6) / count;
      const offset = side * (width / 2 + 2.3 + random(3) * 0.8);
      const x = a.x + dx * t + nx * offset, z = a.z + dz * t + nz * offset;
      if (free(x, z, 1.8, 6)) place(x, z, random, false);
    }
  }

  for (let i = 0; i < env.buildings.length; i++) {
    const box = env.buildings[i], cx = (box.minX + box.maxX) / 2, cz = (box.minZ + box.maxZ) / 2;
    if (!inside(cx, cz)) continue;
    const half = Math.max(box.maxX - box.minX, box.maxZ - box.minZ) / 2, area = (box.maxX - box.minX) * (box.maxZ - box.minZ);
    // Houses and small buildings get gardens; big blocks and dense centers get fewer trees.
    const garden = (1 - smoothstep(150, 700, area)) * (1 - 0.6 * smoothstep(10, 26, density(cx, cz)));
    for (let k = 0; k < 3; k++) {
      const random = (salt: number) => hash(Math.round(cx * 7) + k * 101, Math.round(cz * 7) + salt, seed + 5200 + salt);
      if (random(1) > garden * 0.6) continue;
      const angle = random(2) * Math.PI * 2, distance = half + 3 + random(3) * 8;
      const x = cx + Math.cos(angle) * distance, z = cz + Math.sin(angle) * distance;
      if (free(x, z, 2.2, 5)) place(x, z, random, true);
    }
  }
  return plants;
}
