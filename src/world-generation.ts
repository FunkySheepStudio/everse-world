import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { tileKey, tileOrigin, TILE_SIZE, toWorld, worldToTile, type Point, type Tile } from './geo';
import { terrainSlabGeometry } from './building-geometry';
import { parseBuildings, type Building } from './osm';
import { LinearNetwork, parseLinearFeatures, type LinearFeature, type LinearKind } from './linear-features';
import { ProtectedLandscape, RELIEF_PROTECTION_REACH, shapeTerrain } from './landscape';
import { carveSea } from './sea';
import { activeZone } from './zones';
import { parseLandcover, type Landcover } from './landcover';
import { parseLandmarks, type Landmark } from './landmarks';

export type Neighborhood = { buildings: Building[]; lines: LinearFeature[]; protectedLines: LinearFeature[]; coastlines?: Point[][]; landcover?: Landcover[]; landmarks?: Landmark[] };
type Attribute = { array: Float32Array; itemSize: number };
export type GeometryData = Record<string, Attribute>;
export type PreparedNeighborhood = {
  heights: { tile: Tile; heights: Float32Array }[];
  buildingGeometry?: GeometryData;
  slabs: { building: number; footprint: number; start: number; end: number; min: number[]; max: number[] }[];
  lines: { kind: LinearKind; geometry: GeometryData }[];
};
export type PreparationInput = {
  center: Tile;
  resolution: number;
  neighborhood: Neighborhood;
  tiles: { tile: Tile; heights: Float32Array }[];
};

export function parseNeighborhood(text: string): Neighborhood {
  const data: unknown = JSON.parse(text);
  const lines = parseLinearFeatures(data);
  const protectedLines = parseLinearFeatures(data, true);
  if (typeof data !== 'object' || data === null || !('elements' in data) || !Array.isArray(data.elements)) {
    throw new Error('Invalid Overpass response');
  }
  const buildingElements = data.elements.filter(element =>
    typeof element === 'object' && element !== null && element.tags?.building && element.tags.building !== 'no');
  const coastlines = data.elements.filter(element => typeof element === 'object' && element !== null &&
    element.type === 'way' && element.tags?.natural === 'coastline' && Array.isArray(element.geometry))
    .map(element => (element.geometry as { lat: number; lon: number }[])
      .filter(point => Number.isFinite(point?.lat) && Number.isFinite(point?.lon)).map(point => toWorld(point.lat, point.lon)));
  const landcover = parseLandcover(data);
  const landmarks = parseLandmarks(data);
  return { buildings: parseBuildings({ elements: buildingElements }), lines, protectedLines, coastlines,
    ...(landcover.length ? { landcover } : {}), ...(landmarks.length ? { landmarks } : {}) };
}

export function sampleHeight(heights: Float32Array, resolution: number, u: number, v: number): number {
  const x = Math.max(0, Math.min(resolution, u * resolution));
  const y = Math.max(0, Math.min(resolution, v * resolution));
  const ix = Math.min(resolution - 1, Math.floor(x)), iy = Math.min(resolution - 1, Math.floor(y));
  const fx = x - ix, fy = y - iy;
  const a = heights[iy * (resolution + 1) + ix], b = heights[iy * (resolution + 1) + ix + 1];
  const c = heights[(iy + 1) * (resolution + 1) + ix], d = heights[(iy + 1) * (resolution + 1) + ix + 1];
  return fx + fy <= 1 ? a + (b - a) * fx + (c - a) * fy : d + (c - d) * (1 - fx) + (b - d) * (1 - fy);
}

function serialize(geometry: THREE.BufferGeometry): GeometryData {
  const result: GeometryData = {};
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (!(attribute instanceof THREE.BufferAttribute) || !(attribute.array instanceof Float32Array)) {
      throw new Error(`Unsupported geometry attribute: ${name}`);
    }
    result[name] = { array: attribute.array, itemSize: attribute.itemSize };
  }
  return result;
}

export function restoreGeometry(data: GeometryData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(data)) {
    geometry.setAttribute(name, new THREE.BufferAttribute(attribute.array, attribute.itemSize));
  }
  return geometry;
}

export function prepareNeighborhood(input: PreparationInput): PreparedNeighborhood {
  const { center, resolution, neighborhood } = input;
  const min = tileOrigin({ x: center.x - 1, y: center.y - 1 });
  const max = tileOrigin({ x: center.x + 2, y: center.y + 2 });
  const padding = (RELIEF_PROTECTION_REACH + TILE_SIZE / resolution * 1.01) * Math.SQRT2;
  const protectedArea = new ProtectedLandscape(neighborhood.buildings, neighborhood.protectedLines,
    { minX: min.x - padding, maxX: max.x + padding, minZ: min.z - padding, maxZ: max.z + padding });
  const heights = input.tiles.map(({ tile, heights }) => ({
    tile,
    heights: activeZone.maritime
      ? carveSea(heights, tile, resolution, neighborhood.coastlines)
      : shapeTerrain(tile, resolution, heights, protectedArea)
  }));
  const byTile = new Map(heights.map(data => [tileKey(data.tile), data.heights]));
  const ground = (x: number, z: number) => {
    const wanted = worldToTile(x, z);
    const tile = { x: Math.max(center.x - 1, Math.min(center.x + 1, wanted.x)), y: Math.max(center.y - 1, Math.min(center.y + 1, wanted.y)) };
    const values = byTile.get(tileKey(tile));
    if (!values) throw new Error('Missing nearby terrain tile');
    const origin = tileOrigin(tile);
    return sampleHeight(values, resolution, (x - origin.x) / TILE_SIZE, (z - origin.z) / TILE_SIZE);
  };
  const grid = { origin: min, step: TILE_SIZE / resolution, height: ground };
  const pieces: THREE.BufferGeometry[] = [];
  const slabs: PreparedNeighborhood['slabs'] = [];
  let triangles = 0;
  try {
    neighborhood.buildings.forEach((building, buildingIndex) => building.footprints.forEach((footprint, footprintIndex) => {
      const xs = footprint.outer.map(point => point.x), zs = footprint.outer.map(point => point.z);
      if (Math.max(...xs) < min.x || Math.min(...xs) > max.x || Math.max(...zs) < min.z || Math.min(...zs) > max.z) return;
      const geometry = terrainSlabGeometry(footprint, grid);
      pieces.push(geometry);
      geometry.computeBoundingBox();
      if (!geometry.boundingBox) throw new Error('Missing OSM slab bounds');
      const start = triangles;
      triangles += geometry.getAttribute('position').count / 3;
      slabs.push({ building: buildingIndex, footprint: footprintIndex, start, end: triangles,
        min: geometry.boundingBox.min.toArray(), max: geometry.boundingBox.max.toArray() });
    }));
    const merged = pieces.length ? mergeGeometries(pieces) : undefined;
    if (pieces.length && !merged) throw new Error('Could not merge building geometry');
    const buildingGeometry = merged ? serialize(merged) : undefined;
    merged?.dispose();
    const network = new LinearNetwork(neighborhood.lines, { minX: min.x, minZ: min.z, maxX: max.x, maxZ: max.z });
    const geometries = network.geometries({
      origin: min, step: TILE_SIZE / resolution, columns: 3 * resolution, rows: 3 * resolution,
      heights: (column, row) => {
        const tile = { x: center.x - 1 + Math.floor(column / resolution), y: center.y - 1 + Math.floor(row / resolution) };
        const values = byTile.get(tileKey(tile));
        if (!values) throw new Error('Missing terrain elevation under linear feature');
        const index = (row % resolution) * (resolution + 1) + column % resolution;
        return [values[index], values[index + 1], values[index + resolution + 1], values[index + resolution + 2]];
      }
    });
    const lines = [...geometries].map(([kind, geometry]) => {
      const data = serialize(geometry);
      geometry.dispose();
      return { kind, geometry: data };
    });
    return { heights, buildingGeometry, slabs, lines };
  } finally {
    pieces.forEach(geometry => geometry.dispose());
  }
}
