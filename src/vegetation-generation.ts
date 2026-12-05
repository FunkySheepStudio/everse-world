import { BiomeSimulation, type Imagery, type Plant } from './biome';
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
  const rocks = activeZone.maritime ? [] : generateRocks(tile, imagery, (x, z) => worldGround(x, z) ?? ground(x, z), blocked);
  const footprints = rocks.filter(rock => rock.kind !== 'boulder' || rock.width > 0.8)
    .map(rock => ({ x: rock.x, z: rock.z, radius: Math.max(rock.width, rock.depth) }));
  const nearRock = (x: number, z: number, radius: number) =>
    footprints.some(rock => Math.hypot(rock.x - x, rock.z - z) < rock.radius + radius);
  const biomes = new BiomeSimulation(), entity = biomes.addTile(tile);
  const plants = biomes.generate(entity, imagery, ground, (x, z, radius) =>
    blocked(x, z, radius) || nearRock(x, z, radius) ||
      hash(Math.round(x * 7), Math.round(z * 11), 4501) > treeSuitability(x, z, slopeAt(x, z)));
  biomes.removeTile(entity);
  const area = { minX: origin.x - 60, maxX: origin.x + TILE_SIZE + 60, minZ: origin.z - 60, maxZ: origin.z + TILE_SIZE + 60 };
  const urban = generateUrbanTrees(tile, imagery, {
    roads: network.roadsIn(area), buildings: index.within(area),
    clearance: (x, z) => network.clearance(x, z), insideBuilding: (x, z, radius) => index.collides({ x, z }, radius)
  }, ground, (x, z, radius) => submerged(x, z) || nearCave(x, z, radius + 3) || nearRock(x, z, radius) || slopeAt(x, z) > 0.7);
  return { rocks, trees: [...plants, ...urban] };
}
