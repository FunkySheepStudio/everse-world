import { BiomeSimulation, biomeAt, type Imagery, type Plant, type TreeVariant } from './biome';
import { hash, tileKey, tileOrigin, TILE_SIZE, worldToTile, type Tile } from './geo';
import { treeSuitability } from './geology';
import { caveBounds, ProtectedLandscape, RELIEF_PROTECTION_REACH, type Cave } from './landscape';
import { BuildingIndex } from './osm';
import { LinearNetwork } from './linear-features';
import { generateRocks, type RockPiece } from './rocks';
import { generateUrbanTrees } from './urban';
import { sampleHeight, type Neighborhood } from './world-generation';
import { underwater } from './sea';
import { activeZone } from './zones';
import { LandcoverIndex } from './landcover';

export type VegetationInput = {
  tile: Tile;
  center: Tile;
  resolution: number;
  imagery: Imagery;
  neighborhood: Neighborhood;
  tiles: { tile: Tile; heights: Float32Array; cave?: Cave }[];
};
export type VegetationData = { rocks: RockPiece[]; trees: Plant[] };

export function generateTileVegetation(input: VegetationInput): VegetationData {
  const { tile, center, resolution, imagery, neighborhood } = input;
  const min = tileOrigin({ x: center.x - 1, y: center.y - 1 });
  const max = tileOrigin({ x: center.x + 2, y: center.y + 2 });
  const padding = (RELIEF_PROTECTION_REACH + TILE_SIZE / resolution * 1.01) * Math.SQRT2;
  const protection = new ProtectedLandscape(neighborhood.buildings, neighborhood.protectedLines,
    { minX: min.x - padding, maxX: max.x + padding, minZ: min.z - padding, maxZ: max.z + padding });
  const index = new BuildingIndex(neighborhood.buildings, { minX: min.x - 100, maxX: max.x + 100, minZ: min.z - 100, maxZ: max.z + 100 });
  const network = new LinearNetwork(neighborhood.lines, { minX: min.x, maxX: max.x, minZ: min.z, maxZ: max.z });
  const landcover = new LandcoverIndex(neighborhood.landcover ?? [], { minX: min.x, maxX: max.x, minZ: min.z, maxZ: max.z });
  const terrain = new Map(input.tiles.map(data => [tileKey(data.tile), data.heights]));
  const origin = tileOrigin(tile), localHeights = terrain.get(tileKey(tile));
  if (!localHeights) throw new Error('Missing terrain for vegetation');
  const ground = (x: number, z: number) => sampleHeight(localHeights, resolution, (x - origin.x) / TILE_SIZE, (z - origin.z) / TILE_SIZE);
  const worldGround = (x: number, z: number): number | undefined => {
    const owner = worldToTile(x, z), heights = terrain.get(tileKey(owner));
    if (!heights) return;
    const start = tileOrigin(owner);
    return sampleHeight(heights, resolution, (x - start.x) / TILE_SIZE, (z - start.z) / TILE_SIZE);
  };
  const slopeAt = (x: number, z: number) => {
    const east = worldGround(x + 3, z), west = worldGround(x - 3, z);
    const south = worldGround(x, z + 3), north = worldGround(x, z - 3);
    return east === undefined || west === undefined || south === undefined || north === undefined
      ? 0 : Math.hypot(east - west, south - north) / 6;
  };
  const nearCave = (x: number, z: number, margin: number) => input.tiles.some(data => {
    if (!data.cave) return false;
    const bounds = caveBounds(data.cave, margin);
    return x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
  });
  const submerged = (x: number, z: number) => {
    const height = worldGround(x, z);
    return height !== undefined && underwater(height);
  };
  const blocked = (x: number, z: number, radius: number) => {
    const margin = radius + 3;
    return submerged(x, z) ||
      protection.intersects({ minX: x - margin, maxX: x + margin, minZ: z - margin, maxZ: z + margin }) ||
      nearCave(x, z, margin);
  };
  const mappedTrees = (neighborhood.landmarks ?? []).filter(point => point.kind === 'tree' &&
    point.x >= origin.x - 100 && point.x < origin.x + TILE_SIZE + 100 &&
    point.z >= origin.z - 100 && point.z < origin.z + TILE_SIZE + 100 &&
    worldGround(point.x, point.z) !== undefined && !submerged(point.x, point.z) && !nearCave(point.x, point.z, 3) &&
    !index.collides({ x: point.x, z: point.z }, 1) && network.clearance(point.x, point.z) >= 1);
  const treeCells = new Map<string, typeof mappedTrees>();
  for (const tree of mappedTrees) {
    const key = `${Math.floor(tree.x / 64)},${Math.floor(tree.z / 64)}`, cell = treeCells.get(key) ?? [];
    cell.push(tree);
    treeCells.set(key, cell);
  }
  const nearMappedTree = (x: number, z: number, radius: number) => {
    if (!mappedTrees.length) return false;
    const cx = Math.floor(x / 64), cz = Math.floor(z / 64), reach = Math.ceil((radius + 5) / 64);
    for (let dx = -reach; dx <= reach; dx++) for (let dz = -reach; dz <= reach; dz++) {
      if (treeCells.get(`${cx + dx},${cz + dz}`)?.some(tree => Math.hypot(tree.x - x, tree.z - z) < radius + 5)) return true;
    }
    return false;
  };
  const rocks = activeZone.maritime ? [] : generateRocks(tile, imagery, (x, z) => worldGround(x, z) ?? ground(x, z),
    (x, z, radius) => blocked(x, z, radius) || landcover.blocksRocks(x, z, radius) || nearMappedTree(x, z, radius));
  const footprints = rocks.filter(rock => rock.kind !== 'boulder' || rock.width > 0.8)
    .map(rock => ({ x: rock.x, z: rock.z, radius: Math.max(rock.width, rock.depth) }));
  const nearRock = (x: number, z: number, radius: number) =>
    footprints.some(rock => Math.hypot(rock.x - x, rock.z - z) < rock.radius + radius);
  const biomes = new BiomeSimulation(), entity = biomes.addTile(tile);
  const plants = biomes.generate(entity, imagery, ground, (x, z, radius) =>
    blocked(x, z, radius) || landcover.blocksTrees(x, z, radius) || nearRock(x, z, radius) ||
      nearMappedTree(x, z, radius) ||
      hash(Math.round(x * 7), Math.round(z * 11), 4501) > treeSuitability(x, z, slopeAt(x, z)),
    (x, z, density) => landcover.at(x, z) === 'forest' ? Math.max(0.75, density) : density);
  biomes.removeTile(entity);
  for (const tree of mappedTrees) {
    if (tree.x < origin.x || tree.x >= origin.x + TILE_SIZE || tree.z < origin.z || tree.z >= origin.z + TILE_SIZE) continue;
    const height = tree.height ?? 8 + hash(tree.id, 0, 7052) * 8;
    const radius = height * 0.25;
    plants.push({
      x: tree.x, y: ground(tree.x, tree.z), z: tree.z,
      biome: biomeAt(imagery, (tree.x - origin.x) / TILE_SIZE, (tree.z - origin.z) / TILE_SIZE, tile, 1937),
      variant: Math.floor(hash(tree.id, 1, 7052) * 4) as TreeVariant, height, radius, aspect: 1,
      rotation: hash(tree.id, 2, 7052) * Math.PI * 2, tint: 1
    });
  }
  const area = { minX: origin.x - 60, maxX: origin.x + TILE_SIZE + 60, minZ: origin.z - 60, maxZ: origin.z + TILE_SIZE + 60 };
  const urban = generateUrbanTrees(tile, imagery, {
    roads: network.roadsIn(area), buildings: index.within(area),
    clearance: (x, z) => network.clearance(x, z), insideBuilding: (x, z, radius) => index.collides({ x, z }, radius)
  }, ground, (x, z, radius) => submerged(x, z) || nearCave(x, z, radius + 3) ||
    nearRock(x, z, radius) || nearMappedTree(x, z, radius) || slopeAt(x, z) > 0.7);
  return { rocks, trees: [...plants, ...urban] };
}
