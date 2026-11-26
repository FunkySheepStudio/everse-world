import * as THREE from 'three';
import { biomeAt, type BiomeKind, type Imagery } from './biome';
import { hash, tileOrigin, TILE_SIZE, valueNoise, type Tile } from './geo';
import { landforms, mesaness, rockiness, rockPalette, smoothstep, type RockPalette } from './geology';
import { sharedSurfaceMaterial } from './surface-material';

export type RockKind = 'boulder' | 'slab' | 'stack' | 'cliff' | 'mass';
// width and depth are horizontal half-extents; templates have unit half-extents and unit height.
export type RockPiece = {
  x: number; y: number; z: number; kind: RockKind; variant: number; width: number; height: number; depth: number;
  rotation: number; tiltX: number; tiltZ: number; tint: number; biome: BiomeKind
};

export const ROCK_GRID = 16;
const DRESSING_GRID = 24;
const ESCARPMENT_GRID = 50;
// Level 0: everything. 1: simplified large formations. 2: minimal large formations. 3: nothing.
export const ROCK_LOD_DISTANCES = [0, 160, 450, 1000] as const;
export const ROCK_VARIANTS: Record<RockKind, number> = { boulder: 6, slab: 5, stack: 8, cliff: 6, mass: 6 };
// Distant levels share a few variants (one or two per kind) to keep draw calls low.
const LOD_BUCKETS = [0, 2, 1] as const;
const PATCHES = 3;
const KINDS: RockKind[] = ['boulder', 'slab', 'stack', 'cliff', 'mass'];
const LARGE: RockKind[] = ['stack', 'cliff', 'mass'];
let material: THREE.Material;
sharedSurfaceMaterial({ vertexColors: true, flatShading: true, shadowSide: THREE.BackSide }, 'stone', value => { material = value; });

type Builder = { positions: number[]; colors: number[] };

function rng(seed: number): () => number {
  let i = 0;
  return () => hash(i++, seed, 6001);
}

// Templates only carry neutral light/dark banding; each instance is tinted with its region's rock palette.
function strataColor(random: () => number, band = Math.floor(random() * 2)): THREE.Color {
  const value = band % 2 ? 0.66 + random() * 0.14 : 0.9 + random() * 0.1;
  return new THREE.Color(value, value, value);
}

function triangle(builder: Builder, color: THREE.Color, ...points: number[][]): void {
  for (const point of points) {
    builder.positions.push(point[0], point[1], point[2]);
    builder.colors.push(color.r, color.g, color.b);
  }
}

// One irregular closed prism. Sides share a uniform color so stacked layers read as crisp strata. Layers overhang the
// one below through ledges, shifts and ragged outlines, so every layer closes its underside; only the farthest level of
// detail skips it.
function layer(builder: Builder, random: () => number, cx: number, y0: number, cz: number, rx: number, rz: number, height: number, sides: number, top: number, turn: number, band: number, underside: boolean): void {
  const color = strataColor(random, band);
  const bottom: number[][] = [], upper: number[][] = [];
  const tilt = (random() - 0.5) * height * 0.25;
  for (let i = 0; i < sides; i++) {
    const angle = (i + (random() - 0.5) * 0.5) / sides * Math.PI * 2 + turn, wobble = 0.78 + random() * 0.42;
    const cos = Math.cos(angle) * wobble, sin = Math.sin(angle) * wobble;
    bottom.push([cx + cos * rx, y0, cz + sin * rz]);
    upper.push([cx + cos * rx * top, y0 + height + (random() - 0.5) * height * 0.12 + tilt * cos, cz + sin * rz * top]);
  }
  const center = [cx, y0 + height + tilt * 0.2, cz], floor = [cx, y0, cz];
  const shaded = color.clone().multiplyScalar(1.12), dark = color.clone().multiplyScalar(0.6);
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    triangle(builder, color, bottom[i], upper[i], upper[j]);
    triangle(builder, color, bottom[i], upper[j], bottom[j]);
    triangle(builder, shaded, center, upper[j], upper[i]);
    if (underside) triangle(builder, dark, floor, bottom[i], bottom[j]);
  }
}

function geometry(builder: Builder): THREE.BufferGeometry {
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(builder.positions, 3));
  result.setAttribute('color', new THREE.Float32BufferAttribute(builder.colors, 3));
  result.computeBoundingSphere();
  return result;
}

function thicknesses(random: () => number, count: number, total: number, spread = 1): number[] {
  const raw = Array.from({ length: count }, () => 1 - spread / 2 + 0.1 + random() * spread);
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map(value => value / sum * total);
}

// Stacks: 0 tapering pillar, 1 hoodoo with an overhanging cap, 2 stepped mesa, 3 cantilevered stair. Each profile has
// several seeds with their own layer count, thickness spread, ledge offsets and outline. Lower detail levels (used at
// mid and far range) keep the profile with fewer layers and simpler outlines.
function stack(variant: number, level = 0): THREE.BufferGeometry {
  const random = rng(7100 + variant), builder: Builder = { positions: [], colors: [] }, low = level > 0;
  const profile = variant % 4, sides = 6 + Math.floor(random() * 3), ledge = 0.08 + random() * 0.18, taper = 0.88 + random() * 0.1;
  const full = 4 + Math.floor(random() * 3), count = level === 2 ? 2 : low ? Math.ceil(full / 2) : full;
  const heights = thicknesses(random, count, 1.15, 0.5 + random() * 0.9);
  const lean = (random() - 0.5) * 0.5;
  let y = -0.15;
  heights.forEach((height, i) => {
    const t = i / (count - 1);
    const radius = profile === 0 ? 1 - t * 0.55 + (random() - 0.5) * 0.15
      : profile === 1 ? (i === count - 1 ? 1 : 0.5 + random() * 0.2 + (1 - t) * 0.15)
        : profile === 2 ? 1 - t * 0.5
          : 0.8 - t * 0.2 + (random() - 0.5) * 0.1;
    const shift = profile === 3 ? t * 0.55 : lean * t;
    layer(builder, random, shift + (random() - 0.5) * ledge, y, (random() - 0.5) * ledge, radius, radius * (0.85 + random() * 0.2), height, low ? 5 : sides + (i % 2), taper, random() * 0.6, i, level < 2);
    y += height;
  });
  return geometry(builder);
}

// Cliff ribs: 0 single wall, 1 two blocks, 2 ragged three-block crown, 3 wall with an overhanging cap.
function cliff(variant: number, level = 0): THREE.BufferGeometry {
  const random = rng(7200 + variant), builder: Builder = { positions: [], colors: [] }, low = level > 0;
  const profile = variant % 4;
  const blocks = profile === 0 ? [{ x: 0, width: 1, total: 1.15 }]
    : profile === 1 ? [{ x: -0.5, width: 0.62, total: 1.15 }, { x: 0.5, width: 0.62, total: 0.75 }]
      : profile === 2 ? [{ x: -0.66, width: 0.42, total: 0.7 }, { x: 0, width: 0.5, total: 1.15 }, { x: 0.68, width: 0.4, total: 0.85 }]
        : [{ x: 0, width: 0.9, total: 1.15 }];
  const full = 5 + Math.floor(random() * 3), ledge = 0.06 + random() * 0.12;
  for (const block of blocks) {
    const count = level === 2 ? 2 : low ? 3 : Math.max(4, Math.ceil(full * (blocks.length > 1 ? 0.75 : 1))), heights = thicknesses(random, count, block.total, 0.6 + random() * 0.8);
    let y = -0.15;
    heights.forEach((height, i) => {
      const cap = profile === 3 && i >= count - 2 ? 1.2 : 1;
      const width = block.width * (0.93 + random() * 0.1) * cap;
      layer(builder, random, block.x + (random() - 0.5) * ledge, y, (random() - 0.5) * 0.14, width, (0.42 + random() * 0.08) * cap, height, low ? 5 : 6, 0.97, 0, i, level < 2);
      y += height;
    });
  }
  return geometry(builder);
}

function slab(variant: number): THREE.BufferGeometry {
  const random = rng(7300 + variant), builder: Builder = { positions: [], colors: [] };
  const count = 2 + variant % 3, heights = thicknesses(random, count, 1.1, 0.4 + random());
  let y = -0.1;
  heights.forEach((height, i) => {
    const radius = 1 - i * (0.18 + random() * 0.15);
    layer(builder, random, (random() - 0.5) * 0.3, y, (random() - 0.5) * 0.3, radius, radius * (0.7 + random() * 0.2), height, 7 + Math.floor(random() * 2), 0.96, variant * i * 0.5, i, true);
    y += height;
  });
  return geometry(builder);
}

function boulder(variant: number): THREE.BufferGeometry {
  const random = rng(7400 + variant);
  const source = new THREE.IcosahedronGeometry(1, variant === 5 ? 1 : 0);
  const position = source.getAttribute('position'), colors: number[] = [];
  const roughness = 0.25 + random() * 0.3, flatten = 0.55 + random() * 0.35;
  const key = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    key.fromBufferAttribute(position, i);
    const factor = 1 - roughness / 2 + hash(Math.round(key.x * 1000), Math.round(key.y * 777) + Math.round(key.z * 1000), 7500 + variant) * roughness;
    position.setXYZ(i, key.x * factor, key.y * factor * flatten - 0.1, key.z * factor);
  }
  for (let i = 0; i < position.count; i += 3) {
    const centroid = (position.getY(i) + position.getY(i + 1) + position.getY(i + 2)) / 3;
    const shade = (0.62 + Math.max(0, Math.min(1, centroid + 0.6)) * 0.34) * (0.92 + random() * 0.16);
    for (let k = 0; k < 3; k++) colors.push(shade, shade, shade);
  }
  source.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  source.computeBoundingSphere();
  return source;
}

// Masses are heaps of fused, rounded boulders with large facets, like weathered sandstone domes; they are the
// dominant rock shape. Lower levels use fewer, coarser blobs (a single octahedron-sized blob at far range).
function mass(variant: number, level = 0): THREE.BufferGeometry {
  const random = rng(7600 + variant), positions: number[] = [], colors: number[] = [];
  const blobs = level === 2 ? 1 : level === 1 ? 3 : 4 + Math.floor(random() * 3), roughness = 0.18 + random() * 0.2;
  const key = new THREE.Vector3();
  for (let b = 0; b < blobs; b++) {
    const main = b === 0, angle = random() * Math.PI * 2, ring = main ? 0 : 0.5 + random() * 0.45;
    const radius = main ? 1 : 0.4 + random() * 0.4, squash = 0.7 + random() * 0.35;
    const cx = Math.cos(angle) * ring, cz = Math.sin(angle) * ring, cy = main ? 0.15 : random() * 0.35 - 0.1;
    const source = new THREE.IcosahedronGeometry(radius, level === 0 && b < 2 ? 1 : 0), position = source.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      key.fromBufferAttribute(position, i);
      const factor = 1 - roughness / 2 + hash(Math.round(key.x * 1000), Math.round(key.y * 777) + Math.round(key.z * 1000), 7650 + variant * 13 + b) * roughness;
      position.setXYZ(i, cx + key.x * factor, cy + key.y * factor * squash, cz + key.z * factor);
    }
    for (let i = 0; i < position.count; i += 3) {
      const centroid = (position.getY(i) + position.getY(i + 1) + position.getY(i + 2)) / 3;
      const shade = (0.7 + Math.max(0, Math.min(1, (centroid + 0.4) / 1.4)) * 0.3) * (0.9 + random() * 0.2);
      for (let k = 0; k < 3; k++) {
        positions.push(position.getX(i + k), position.getY(i + k), position.getZ(i + k));
        colors.push(shade, shade, shade);
      }
    }
    source.dispose();
  }
  // Normalize to unit half-extent and unit height, with the rounded underside buried below y = 0.
  let minY = Infinity, maxY = -Infinity, maxR = 0;
  for (let i = 0; i < positions.length; i += 3) {
    minY = Math.min(minY, positions[i + 1]); maxY = Math.max(maxY, positions[i + 1]);
    maxR = Math.max(maxR, Math.hypot(positions[i], positions[i + 2]));
  }
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] /= maxR; positions[i + 2] /= maxR;
    positions[i + 1] = (positions[i + 1] - minY) / (maxY - minY) * 1.2 - 0.2;
  }
  return geometry({ positions, colors });
}

const builders: Record<RockKind, (variant: number) => THREE.BufferGeometry> = { boulder, slab, stack, cliff, mass };
const templates = Object.fromEntries(KINDS.map(kind => [kind, Array.from({ length: ROCK_VARIANTS[kind] }, (_, variant) => builders[kind](variant))])) as Record<RockKind, THREE.BufferGeometry[]>;
const levelBuilders: Partial<Record<RockKind, (variant: number, level: number) => THREE.BufferGeometry>> = { stack, cliff, mass };
// Index 0 holds level 1 (mid range), index 1 holds level 2 (far range).
const simplified = [1, 2].map(level => Object.fromEntries(LARGE.map(kind =>
  [kind, Array.from({ length: LOD_BUCKETS[level] }, (_, variant) => levelBuilders[kind]!(variant, level))]))) as Partial<Record<RockKind, THREE.BufferGeometry[]>>[];

export function rockGeometry(kind: RockKind, variant: number): THREE.BufferGeometry {
  return templates[kind][variant];
}

// Style varies by region (neighboring outcrops share a style, distant ones differ) with some per-outcrop randomness.
function regionalVariant(kind: RockKind, x: number, z: number, random: number): number {
  const region = valueNoise(x / 350, z / 350, 4601 + KINDS.indexOf(kind));
  return Math.min(ROCK_VARIANTS[kind] - 1, Math.floor((region * 0.75 + random * 0.25) * ROCK_VARIANTS[kind]));
}

// Placement follows the terrain and shared geology instead of scattering objects uniformly:
//  - outcrops appear in rocky regions and on slopes, in the style of their region;
//  - layered ribs are embedded in steep faces along the contour lines, with talus boulders piled downhill;
//  - everything leans with the ground and sinks into it.
export function generateRocks(
  tile: Tile, imagery: Imagery, ground: (x: number, z: number) => number,
  blocked: (x: number, z: number, radius: number) => boolean, seed = 1937
): RockPiece[] {
  const origin = tileOrigin(tile), pieces: RockPiece[] = [];
  const gradient = (x: number, z: number, d: number): [number, number] => [(ground(x + d, z) - ground(x - d, z)) / (2 * d), (ground(x, z + d) - ground(x, z - d)) / (2 * d)];
  const anchor = (x: number, z: number, radius: number, height: number, depth: number): number => {
    let low = Infinity;
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) low = Math.min(low, ground(x + dx * radius * 0.6, z + dz * radius * 0.6));
    if (!Number.isFinite(low)) throw new Error('Missing elevation for rocks');
    return low - height * depth;
  };
  const add = (piece: Omit<RockPiece, 'tiltX' | 'tiltZ'>, grade: [number, number], follow: number, wobble: number, random: number) => {
    pieces.push({
      ...piece, tiltX: -Math.atan(grade[1]) * follow + (random - 0.5) * wobble,
      tiltZ: Math.atan(grade[0]) * follow + (hash(Math.round(piece.x * 10), Math.round(piece.z * 10), 4701) - 0.5) * wobble
    });
  };
  const clearanceRadius = (radius: number, height: number, grade: [number, number], follow: number, wobble: number) =>
    radius * 1.7 + height * Math.min(1, (Math.abs(Math.atan(grade[0])) + Math.abs(Math.atan(grade[1]))) * follow + wobble);
  const talus = (x: number, z: number, radius: number, height: number, grade: [number, number], biome: BiomeKind, count: number, salt: number, cell: number) => {
    const downhill = Math.atan2(-grade[1], -grade[0]);
    for (let s = 0; s < count; s++) {
      const r = (k: number) => hash(tile.x * 211 + cell, tile.y * 223 + s * 17 + salt + k, seed + 1300 + k);
      // Most satellites fall within a fan below the formation; a few sit beside it.
      const angle = r(1) < 0.75 ? downhill + (r(2) - 0.5) * 2.2 : r(2) * Math.PI * 2, distance = radius * (1.1 + r(3) * 1.8);
      const sx = x + Math.cos(angle) * distance, sz = z + Math.sin(angle) * distance;
      const pick = r(4), small = (0.1 + r(5) * 0.3) * height + 0.4;
      const kind: RockKind = pick < 0.7 ? 'boulder' : pick < 0.92 ? 'slab' : 'stack';
      const width = kind === 'boulder' ? small * (0.9 + r(6) * 0.5) : kind === 'slab' ? small * 1.6 : small * 0.55;
      const rockHeight = kind === 'boulder' ? width * (0.7 + r(7) * 0.3) : kind === 'slab' ? small * 0.35 : small * 1.6;
      const depth = width * (0.8 + r(10) * 0.4), localGrade = gradient(sx, sz, 2);
      const follow = kind === 'stack' ? 0.3 : 0.8, wobble = kind === 'boulder' ? 0.5 : 0.1;
      if (blocked(sx, sz, clearanceRadius(Math.max(width, depth), rockHeight, localGrade, follow, wobble))) continue;
      add({
        x: sx, y: anchor(sx, sz, width, rockHeight, 0.1 + r(8) * 0.2), z: sz, kind, variant: regionalVariant(kind, sx, sz, r(9)),
        width, height: rockHeight, depth, rotation: r(11) * Math.PI * 2, tint: 0.85 + r(12) * 0.3, biome
      }, localGrade, follow, wobble, r(13));
    }
  };

  for (let i = 0; i < ROCK_GRID * ROCK_GRID; i++) {
    const random = (salt: number) => hash(tile.x * 211 + i, tile.y * 223 + salt, seed + 900 + salt);
    const u = (i % ROCK_GRID + random(1)) / ROCK_GRID, v = (Math.floor(i / ROCK_GRID) + random(2)) / ROCK_GRID;
    let x = origin.x + u * TILE_SIZE, z = origin.z + v * TILE_SIZE;
    const biome = biomeAt(imagery, u, v, tile, seed);
    const near = gradient(x, z, 4), wide = gradient(x, z, 12);
    if (![...near, ...wide, ground(x, z)].every(Number.isFinite)) throw new Error('Missing elevation for rocks');
    const slope = Math.max(Math.hypot(...near), Math.hypot(...wide));
    const chance = Math.min(1, 0.3 + rockiness(x, z) * 0.7 * (biome === 1 ? 1.3 : 1) + smoothstep(0.35, 0.9, slope) * 0.5);
    if (random(3) > chance) continue;
    const size = 0.7 + random(5) ** 1.5 * 1.6, roll = random(4);
    // Rounded masses dominate; mesa country favors tall layered formations and steep ground gets cliff ribs.
    const mesa = mesaness(x, z);
    const kind: RockKind = slope > 0.8 || roll < 0.1 + mesa * 0.15 ? 'cliff' : roll < 0.6 ? 'mass' : roll < 0.82 ? 'stack' : 'slab';
    let height: number, width: number, depth: number;
    if (kind === 'cliff') { height = 10 * size + random(6) * 8; width = height * (0.7 + random(7) * 0.7); depth = width * 0.45; }
    else if (kind === 'mass') { height = 12 * size + random(6) * 14; width = height * (0.8 + random(7) * 0.5); depth = width * (0.8 + random(8) * 0.3); }
    else if (kind === 'stack') { height = 7 * size + random(6) * 7; width = height * (0.28 + random(7) * 0.2); depth = width * (0.85 + random(8) * 0.3); }
    else { height = 1.8 * size + random(6) * 2; width = 3.5 * size + random(7) * 3; depth = width * (0.7 + random(8) * 0.3); }
    const radius = Math.max(width, depth);
    // Ribs sit half-buried in the slope they belong to.
    const grade = slope > 0.15 ? wide : near, length = Math.hypot(...grade) || 1;
    if ((kind === 'cliff' || kind === 'mass') && slope > 0.3) { x += grade[0] / length * radius * 0.25; z += grade[1] / length * radius * 0.25; }
    const follow = kind === 'slab' ? 0.5 : kind === 'cliff' ? 0.12 : kind === 'mass' ? 0.25 : 0.1;
    const wobble = kind === 'stack' ? 0.08 : 0.04;
    if (blocked(x, z, clearanceRadius(radius, height, grade, follow, wobble))) continue;
    const contour = Math.atan2(-grade[0], -grade[1]);
    add({
      x, y: anchor(x, z, radius, height, 0.08 + random(14) * 0.1), z, kind, variant: regionalVariant(kind, x, z, random(11)), width, height, depth,
      rotation: kind === 'cliff' && slope > 0.12 ? contour : random(9) * Math.PI * 2, tint: 0.85 + random(10) * 0.3, biome
    }, grade, follow, wobble, random(15));
    talus(x, z, radius, height, grade, biome, 2 + Math.floor(random(12) * 4 * Math.min(1.4, size)), 0, i);
  }

  // Dressing pass: finer grid that only fires on steep faces, adding strata ribs with a talus fan below.
  for (let i = 0; i < DRESSING_GRID * DRESSING_GRID; i++) {
    const random = (salt: number) => hash(tile.x * 313 + i, tile.y * 317 + salt, seed + 2900 + salt);
    const u = (i % DRESSING_GRID + random(1)) / DRESSING_GRID, v = (Math.floor(i / DRESSING_GRID) + random(2)) / DRESSING_GRID;
    const x = origin.x + u * TILE_SIZE, z = origin.z + v * TILE_SIZE;
    const grade = gradient(x, z, 6), slope = Math.hypot(...grade);
    if (!Number.isFinite(slope)) throw new Error('Missing elevation for rocks');
    if (random(3) > 0.16 * smoothstep(0.7, 1.2, slope)) continue;
    // Long, low ledges that follow the contour so steep faces read as continuous strata rather than scattered debris.
    const height = 5 + random(4) * 7, width = height * (1.3 + random(5) * 1.0), depth = height * 0.35;
    const shiftedX = x + grade[0] / (slope || 1) * depth * 0.5;
    const shiftedZ = z + grade[1] / (slope || 1) * depth * 0.5;
    if (blocked(shiftedX, shiftedZ, clearanceRadius(width, height, grade, 0.12, 0.02))) continue;
    const biome = biomeAt(imagery, u, v, tile, seed);
    add({
      x: shiftedX, y: anchor(shiftedX, shiftedZ, width, height, 0.15 + random(6) * 0.15), z: shiftedZ,
      kind: 'cliff', variant: regionalVariant('cliff', x, z, random(7)), width, height, depth,
      rotation: Math.atan2(-grade[0], -grade[1]), tint: 0.85 + random(8) * 0.3, biome
    }, grade, 0.12, 0.02, random(9));
    talus(x, z, width * 0.6, height, grade, biome, 1 + Math.floor(random(10) * 2), 100, i + 1000);
  }

  // World-aligned overlapping cliff modules follow the terrain contours across tile boundaries.
  for (let gz = Math.ceil(origin.z / ESCARPMENT_GRID); gz * ESCARPMENT_GRID < origin.z + TILE_SIZE; gz++) {
    for (let gx = Math.ceil(origin.x / ESCARPMENT_GRID); gx * ESCARPMENT_GRID < origin.x + TILE_SIZE; gx++) {
      const x = gx * ESCARPMENT_GRID, z = gz * ESCARPMENT_GRID;
      const grade = gradient(x, z, 15), slope = Math.hypot(...grade);
      if (!Number.isFinite(slope)) throw new Error('Missing elevation for rocks');
      const forms = landforms(x, z);
      if (slope < 0.55 || Math.max(forms.mountain, forms.canyon, mesaness(x, z)) < 0.3) continue;
      const width = 32, depth = 11;
      // Include overhanging layers and the lean in the infrastructure clearance.
      const height = Math.min(42, Math.max(12, slope * 28));
      if (blocked(x, z, clearanceRadius(width, height, grade, 0.04, 0.01))) continue;
      const biome = biomeAt(imagery, (x - origin.x) / TILE_SIZE, (z - origin.z) / TILE_SIZE, tile, seed);
      add({
        x, y: anchor(x, z, depth, height, 0.18), z, kind: 'cliff', variant: 3,
        width, height, depth, rotation: Math.atan2(-grade[0], -grade[1]),
        tint: 0.9 + hash(gx, gz, seed + 4900) * 0.2, biome
      }, grade, 0.04, 0.01, hash(gx, gz, seed + 4901));
    }
  }
  return pieces;
}

export function renderRocks(pieces: RockPiece[], tile: Tile): THREE.Group {
  const group = new THREE.Group();
  group.name = 'procedural-rocks';
  const origin = tileOrigin(tile), patchSize = TILE_SIZE / PATCHES;
  const patches = new Map<string, RockPiece[]>();
  for (const piece of pieces) {
    const x = Math.min(PATCHES - 1, Math.max(0, Math.floor((piece.x - origin.x) / patchSize)));
    const z = Math.min(PATCHES - 1, Math.max(0, Math.floor((piece.z - origin.z) / patchSize)));
    const key = `${x},${z}`, patch = patches.get(key) ?? [];
    patch.push(piece);
    patches.set(key, patch);
  }
  const transform = new THREE.Object3D(), tint = new THREE.Color();
  const yaw = new THREE.Quaternion(), lean = new THREE.Quaternion(), euler = new THREE.Euler(), up = new THREE.Vector3(0, 1, 0);
  const palette: RockPalette = { dark: new THREE.Color(), light: new THREE.Color() };
  for (const [key, patch] of patches) {
    const [px, pz] = key.split(',').map(Number);
    const lod = new THREE.LOD();
    lod.name = 'rock-patch-lod';
    lod.position.set(origin.x + (px + 0.5) * patchSize, patch.reduce((sum, piece) => sum + piece.y, 0) / patch.length, origin.z + (pz + 0.5) * patchSize);
    // Near: everything. Mid and far: only simplified large formations, with fewer shared variants. Beyond: nothing.
    for (let level = 0; level < ROCK_LOD_DISTANCES.length; level++) {
      const content = new THREE.Group();
      content.name = `rock-lod-${level}`;
      if (level < 3) for (const kind of level === 0 ? KINDS : LARGE) {
        const buckets = level === 0 ? ROCK_VARIANTS[kind] : LOD_BUCKETS[level];
        for (let variant = 0; variant < buckets; variant++) {
          const items = patch.filter(piece => piece.kind === kind && (level === 0 ? piece.variant : piece.variant % buckets) === variant);
          if (!items.length) continue;
          const mesh = new THREE.InstancedMesh((level === 0 ? templates : simplified[level - 1])[kind]![variant], material, items.length);
          mesh.castShadow = level < 2;
          mesh.receiveShadow = true;
          items.forEach((piece, index) => {
            transform.position.set(piece.x - lod.position.x, piece.y - lod.position.y, piece.z - lod.position.z);
            yaw.setFromAxisAngle(up, piece.rotation);
            lean.setFromEuler(euler.set(piece.tiltX, 0, piece.tiltZ));
            transform.quaternion.copy(lean).multiply(yaw);
            transform.scale.set(piece.width, piece.height, piece.depth);
            transform.updateMatrix();
            mesh.setMatrixAt(index, transform.matrix);
            rockPalette(piece.x, piece.z, piece.biome, palette);
            mesh.setColorAt(index, tint.copy(palette.dark).lerp(palette.light, 0.72).multiplyScalar(piece.tint));
          });
          mesh.computeBoundingSphere();
          content.add(mesh);
        }
      }
      lod.addLevel(content, ROCK_LOD_DISTANCES[level], 0.1);
    }
    group.add(lod);
  }
  return group;
}
