import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { biomeProfileAt, type BiomeKind, type BiomeValues, type Imagery } from './biome';
import { foliageShader } from './foliage-material';
import { hash, tileOrigin, TILE_SIZE, valueNoise, type Tile } from './geo';
import { rockiness } from './geology';
import { addSurfaceShader } from './surface-material';

export const NATURE_CELLS = 8;
export type NatureKind = 'shrub' | 'rock' | 'flower' | 'mushroom' | 'agave' | 'log' | 'stump' | 'fern' | 'cactus' | 'pebbles' | 'crystal';
export type NatureDetail = { x: number; y: number; z: number; biome: BiomeKind; kind: NatureKind; variant: number; size: number; rotation: number };
export const NATURE_KINDS: NatureKind[] = ['shrub', 'rock', 'flower', 'mushroom', 'agave', 'log', 'stump', 'fern', 'cactus', 'pebbles', 'crystal'];

const FLOWER_COLORS = [0xf6d65a, 0xf08a4b, 0xf27fb4, 0xb48cf0, 0xf4efe6, 0xe5533d];
const MUSHROOM_CAPS = [0xd0443a, 0xa8754a, 0xe08a3a, 0xb86ad8];
const VARIANTS: Record<NatureKind, number> = {
  shrub: 1, rock: 3, flower: FLOWER_COLORS.length, mushroom: MUSHROOM_CAPS.length, agave: 1, log: 2, stump: 2, fern: 1, cactus: 1, pebbles: 1, crystal: 1
};
// Relative frequency per biome: temperate, desert, alien, autumn, boreal.
const WEIGHTS: Record<NatureKind, BiomeValues<number>> = {
  shrub: [0.14, 0.10, 0.12, 0.14, 0.13], rock: [0.08, 0.18, 0.08, 0.08, 0.10],
  flower: [0.22, 0.03, 0.16, 0.22, 0.19], mushroom: [0.10, 0, 0.18, 0.13, 0.14],
  agave: [0, 0.14, 0.05, 0, 0], log: [0.08, 0.03, 0.05, 0.08, 0.10],
  stump: [0.06, 0.02, 0.04, 0.06, 0.07], fern: [0.18, 0, 0.10, 0.18, 0.18],
  cactus: [0, 0.22, 0, 0, 0], pebbles: [0.06, 0.22, 0.05, 0.06, 0.06], crystal: [0, 0, 0.17, 0, 0]
};
const DENSITY: BiomeValues<number> = [0.9, 0.4, 0.8, 0.9, 0.9];

function modifier(kind: NatureKind, rocky: number, forest: number): number {
  const woods = 0.4 + 1.2 * forest;
  switch (kind) {
    case 'flower': return (1 - 0.7 * rocky) * (1.5 - forest);
    case 'fern': return (1 - 0.7 * rocky) * woods;
    case 'mushroom': case 'log': case 'stump': return woods;
    case 'rock': case 'pebbles': return 1 + 2.5 * rocky;
    case 'crystal': return 1 + 1.5 * rocky;
    default: return 1;
  }
}

function pickKind(biome: BiomeKind, rocky: number, forest: number, roll: number): NatureKind {
  const weights = NATURE_KINDS.map(kind => WEIGHTS[kind][biome] * modifier(kind, rocky, forest));
  let target = roll * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < weights.length; i++) {
    target -= weights[i];
    if (target < 0) return NATURE_KINDS[i];
  }
  return NATURE_KINDS[0];
}

// Candidate positions tried per cell, before the biome and the blocked areas thin them out.
const ATTEMPTS = 480;

export function natureCellBounds(tile: Tile, cellX: number, cellZ: number): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const origin = tileOrigin(tile), step = TILE_SIZE / NATURE_CELLS;
  return { minX: origin.x + cellX * step, maxX: origin.x + (cellX + 1) * step, minZ: origin.z + cellZ * step, maxZ: origin.z + (cellZ + 1) * step };
}

export function generateNature(
  tile: Tile, cellX: number, cellZ: number, imagery: Imagery,
  ground: (x: number, z: number) => number, blocked: (x: number, z: number) => boolean, seed = 1937
): NatureDetail[] {
  const origin = tileOrigin(tile);
  const result: NatureDetail[] = [];
  const cellIdX = tile.x * NATURE_CELLS + cellX, cellIdZ = tile.y * NATURE_CELLS + cellZ;
  for (let i = 0; i < ATTEMPTS; i++) {
    const random = (salt: number) => hash(cellIdX * 131 + i, cellIdZ * 137 + salt, seed + salt);
    const u = (cellX + random(1)) / NATURE_CELLS, v = (cellZ + random(2)) / NATURE_CELLS;
    const { biome, treeDensity } = biomeProfileAt(imagery, u, v, tile, seed);
    if (random(3) > DENSITY[biome]) continue;
    const x = origin.x + u * TILE_SIZE, z = origin.z + v * TILE_SIZE;
    if (blocked(x, z)) continue;
    const y = ground(x, z);
    if (!Number.isFinite(y)) throw new Error('Missing elevation for nature details');
    const kind = pickKind(biome, rockiness(x, z), treeDensity, random(4));
    // Flowers, mushrooms and ferns grow in clumps that share a variant; flower colors also drift by region.
    const members = kind === 'flower' ? 3 + Math.floor(random(9) * 5) : kind === 'mushroom' ? 2 + Math.floor(random(9) * 3) : kind === 'fern' ? 2 + Math.floor(random(9) * 2) : 1;
    const variant = kind === 'flower' ? Math.min(VARIANTS.flower - 1, Math.floor((valueNoise(x / 30, z / 30, 4811) * 0.65 + random(8) * 0.35) * VARIANTS.flower))
      : kind === 'mushroom' ? (biome === 2 ? 3 : Math.floor(random(8) * 3)) : Math.floor(random(8) * VARIANTS[kind]);
    const spread = kind === 'flower' ? 1.5 : kind === 'mushroom' ? 0.8 : 1.1;
    for (let member = 0; member < members; member++) {
      const r = (salt: number) => hash(cellIdX * 131 + i, cellIdZ * 137 + salt + member * 17, seed + salt + 500);
      const px = member ? x + Math.cos(r(20) * Math.PI * 2) * Math.sqrt(r(21)) * spread : x;
      const pz = member ? z + Math.sin(r(20) * Math.PI * 2) * Math.sqrt(r(21)) * spread : z;
      if (member && blocked(px, pz)) continue;
      const py = member ? ground(px, pz) : y;
      if (!Number.isFinite(py)) throw new Error('Missing elevation for nature details');
      const base = 0.7 + r(5) * 0.6;
      const size = kind === 'rock' ? base * (1 + r(7) ** 2 * 2.5) : kind === 'agave' ? base * 1.3 : kind === 'log' ? 1 + r(5) * 1.8
        : kind === 'cactus' ? 0.9 + r(5) * 1.3 : kind === 'crystal' ? 0.8 + r(5) * 1.7 : kind === 'stump' ? 0.8 + r(5) * 0.8 : base;
      result.push({ x: px, y: py, z: pz, biome, kind, variant, size, rotation: r(6) * Math.PI * 2 });
    }
  }
  return result;
}

export function flat(geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const result = geometry.index ? geometry.toNonIndexed() : geometry;
  if (result !== geometry) geometry.dispose();
  const paint = new THREE.Color(color), position = result.getAttribute('position'), colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) colors.set([paint.r, paint.g, paint.b], i * 3);
  result.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return result;
}

// Brightness gradient from the lowest to the highest vertex, so shapes are darker at the base.
function shaded(geometry: THREE.BufferGeometry, low: number, high: number): THREE.BufferGeometry {
  const result = flat(geometry, 0xffffff), position = result.getAttribute('position'), colors = result.getAttribute('color');
  result.computeBoundingBox();
  const { min, max } = result.boundingBox!;
  for (let i = 0; i < position.count; i++) {
    const value = low + (high - low) * (position.getY(i) - min.y) / Math.max(1e-6, max.y - min.y);
    colors.setXYZ(i, value, value, value);
  }
  return result;
}

export function join(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const result = mergeGeometries(parts);
  parts.forEach(part => part.dispose());
  if (!result) throw new Error('Could not create nature detail geometry');
  return result;
}

const rad = (degrees: number) => degrees * Math.PI / 180;

function flowerGeometry(head: number): THREE.BufferGeometry {
  return join([
    flat(new THREE.CylinderGeometry(0.02, 0.03, 0.55, 4).translate(0, 0.275, 0), 0x587f3b),
    flat(new THREE.ConeGeometry(0.07, 0.24, 3).rotateZ(rad(70)).translate(0.1, 0.2, 0), 0x6c9446),
    flat(new THREE.CylinderGeometry(0.17, 0.12, 0.05, 6).translate(0, 0.57, 0), head),
    flat(new THREE.IcosahedronGeometry(0.06, 0).translate(0, 0.61, 0), 0xf2c14e)
  ]);
}

function mushroomGeometry(cap: number): THREE.BufferGeometry {
  return join([
    flat(new THREE.CylinderGeometry(0.07, 0.09, 0.32, 6).translate(0, 0.16, 0), 0xeee3cf),
    flat(new THREE.SphereGeometry(0.26, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.3, 0), cap),
    // The disc closing the cap starts at the sphere's ring phase (pi) so both 7-gons coincide.
    flat(new THREE.CircleGeometry(0.26, 7, Math.PI).rotateX(Math.PI / 2).translate(0, 0.3, 0), 0xd9c3a0)
  ]);
}

function shrubGeometry(): THREE.BufferGeometry {
  return join([
    shaded(new THREE.IcosahedronGeometry(0.8, 0).translate(0, 0.6, 0), 0.7, 1.05),
    shaded(new THREE.IcosahedronGeometry(0.55, 0).translate(0.55, 0.4, 0.2), 0.7, 1.05),
    shaded(new THREE.IcosahedronGeometry(0.5, 0).translate(-0.45, 0.4, -0.3), 0.7, 1.05)
  ]);
}

function rockGeometry(variant: number): THREE.BufferGeometry {
  if (variant === 0) return shaded(new THREE.DodecahedronGeometry(0.7, 0).scale(1, 0.65, 0.8).translate(0, 0.25, 0), 0.75, 1);
  if (variant === 1) return shaded(new THREE.IcosahedronGeometry(0.7, 0).scale(1.1, 0.6, 0.9).translate(0, 0.2, 0), 0.75, 1);
  return join([
    shaded(new THREE.DodecahedronGeometry(0.6, 0).scale(0.9, 0.85, 1).translate(0, 0.3, 0), 0.75, 1),
    shaded(new THREE.DodecahedronGeometry(0.3, 0).scale(1, 0.7, 1).translate(0.7, 0.1, 0.2), 0.75, 1)
  ]);
}

function agaveGeometry(): THREE.BufferGeometry {
  const blades: THREE.BufferGeometry[] = [];
  for (const [count, tilt, length] of [[7, 1.0, 1.0], [4, 0.45, 1.35]] as const) {
    for (let i = 0; i < count; i++) {
      const blade = new THREE.ConeGeometry(0.13, length, 3).toNonIndexed();
      blade.scale(1, 1, 0.4);
      blade.translate(0, length / 2, 0);
      blade.rotateX(tilt);
      blade.rotateY(i * Math.PI * 2 / count + tilt);
      blades.push(shaded(blade, 0.6, 1.1));
    }
  }
  return join(blades);
}

// A closed cylinder whose caps share the barrel's vertices exactly (no gaps), colored per face: barrel vs cut ends.
function solidCylinder(radiusTop: number, radiusBottom: number, height: number, sides: number, barrel: number, cap: number): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, sides).toNonIndexed();
  const normal = geometry.getAttribute('normal'), colors = new Float32Array(normal.count * 3);
  for (let i = 0; i < normal.count; i++) {
    const value = Math.abs(normal.getY(i)) > 0.9 ? cap : barrel;
    colors.set([value, value, value], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

// A fallen trunk lying along x: tapered bark, lighter cut ends and a few branch stubs.
function logGeometry(variant: number): THREE.BufferGeometry {
  const length = 2, base = 0.28 - variant * 0.03, tip = 0.2, lift = base * 0.9;
  const parts = [solidCylinder(tip, base, length, 7, 0.75, 1.15).rotateZ(Math.PI / 2).translate(0, lift, 0)];
  const stubs = variant === 0 ? [[-0.4, 1, 0.9], [0.45, -1, 0.7]] : [[-0.6, 1, 0.8], [0.1, -1, 0.9], [0.55, 1, 0.6]];
  for (const [x, side, tilt] of stubs) {
    parts.push(solidCylinder(0.03, 0.06, 0.5, 4, 0.75, 1.15).translate(0, 0.25, 0).rotateX(side * tilt).translate(x, lift + 0.1, 0));
  }
  return join(parts);
}

function stumpGeometry(variant: number): THREE.BufferGeometry {
  const height = 0.4 + variant * 0.3;
  return join([
    solidCylinder(0.34, 0.44, height, 7, 0.75, 1.15).translate(0, height / 2, 0),
    solidCylinder(0.44, 0.62, 0.16, 7, 0.8, 0.8).translate(0, 0.08, 0)
  ]);
}

function fernGeometry(): THREE.BufferGeometry {
  const positions: number[] = [], colors: number[] = [], fronds = 8, segments = 4;
  for (let f = 0; f < fronds; f++) {
    const random = (salt: number) => hash(f, salt, 5200);
    const angle = (f + random(1) * 0.5) / fronds * Math.PI * 2, length = 0.7 + random(2) * 0.3, arch = 0.3 + random(3) * 0.25;
    const dx = Math.cos(angle), dz = Math.sin(angle);
    const edges: number[][][] = [];
    for (let s = 0; s <= segments; s++) {
      const t = s / segments, r = t * length, h = 0.05 + Math.sin(t * Math.PI * 0.7) * arch, w = 0.15 * Math.sin(Math.PI * t ** 0.7);
      edges.push([[dx * r + dz * w, h, dz * r - dx * w], [dx * r - dz * w, h, dz * r + dx * w]]);
    }
    for (let s = 0; s < segments; s++) {
      const [l0, r0] = edges[s], [l1, r1] = edges[s + 1], v0 = 0.55 + 0.55 * s / segments, v1 = 0.55 + 0.55 * (s + 1) / segments;
      positions.push(...l0, ...r0, ...l1, ...r0, ...r1, ...l1);
      colors.push(v0, v0, v0, v0, v0, v0, v1, v1, v1, v0, v0, v0, v1, v1, v1, v1, v1, v1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function cactusGeometry(): THREE.BufferGeometry {
  const parts = [
    flat(new THREE.CylinderGeometry(0.2, 0.24, 1.6, 7).translate(0, 0.8, 0), 0xffffff),
    flat(new THREE.SphereGeometry(0.2, 7, 3, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.6, 0), 0xffffff)
  ];
  for (const [side, y] of [[1, 0.7], [-1, 1.0]]) {
    parts.push(
      flat(new THREE.CylinderGeometry(0.11, 0.11, 0.45, 6).rotateZ(Math.PI / 2).translate(side * 0.35, y, 0), 0xebebeb),
      flat(new THREE.CylinderGeometry(0.11, 0.12, 0.55, 6).translate(side * 0.57, y + 0.27, 0), 0xebebeb),
      flat(new THREE.SphereGeometry(0.11, 6, 3, 0, Math.PI * 2, 0, Math.PI / 2).translate(side * 0.57, y + 0.55, 0), 0xebebeb)
    );
  }
  return join(parts);
}

function pebblesGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const random = (salt: number) => hash(i, salt, 5300), angle = random(1) * Math.PI * 2, distance = Math.sqrt(random(2)) * 0.5, size = 0.06 + random(3) * 0.09;
    const value = 0.82 + random(4) * 0.3;
    parts.push(flat(new THREE.DodecahedronGeometry(size, 0).scale(1, 0.6, 0.9).rotateY(random(5) * 3).translate(Math.cos(angle) * distance, size * 0.35, Math.sin(angle) * distance), new THREE.Color(value, value, value)));
  }
  return join(parts);
}

function crystalGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 4; i++) {
    const random = (salt: number) => hash(i, salt, 5400), height = 0.5 + random(1) * 0.55, radius = 0.09 + random(2) * 0.05, angle = i / 4 * Math.PI * 2 + random(3);
    const body = flat(new THREE.CylinderGeometry(radius, radius * 1.15, height, 5).translate(0, height / 2, 0), 0xf2f2f2);
    const tip = flat(new THREE.ConeGeometry(radius, 0.28, 5).translate(0, height + 0.14, 0), 0xffffff);
    const crystal = join([body, tip]);
    crystal.rotateX((random(4) - 0.5) * 0.7).rotateZ((random(5) - 0.5) * 0.7).translate(Math.cos(angle) * 0.14, 0, Math.sin(angle) * 0.14);
    parts.push(crystal);
  }
  return join(parts);
}

const geometries: Record<NatureKind, THREE.BufferGeometry[]> = {
  shrub: [shrubGeometry()],
  rock: [0, 1, 2].map(rockGeometry),
  flower: FLOWER_COLORS.map(flowerGeometry),
  mushroom: MUSHROOM_CAPS.map(mushroomGeometry),
  agave: [agaveGeometry()],
  log: [0, 1].map(logGeometry),
  stump: [0, 1].map(stumpGeometry),
  fern: [fernGeometry()],
  cactus: [cactusGeometry()],
  pebbles: [pebblesGeometry()],
  crystal: [crystalGeometry()]
};
// Flowers and mushrooms carry their own colors; everything else is tinted per biome.
const TINTS: Partial<Record<NatureKind, BiomeValues<number>>> = {
  shrub: [0x7f9a3c, 0xa56a3e, 0xc590ab, 0xc87938, 0x608375],
  rock: [0xa57862, 0xb9694b, 0x8f6d7c, 0x967568, 0x829394],
  agave: [0x5f9150, 0x86a35a, 0xc88fb6, 0x85965b, 0x6e9985],
  log: [0x8a6a4c, 0x9b7f5e, 0x8e7090, 0x86543d, 0x78685d],
  stump: [0x8f6f50, 0xa08a66, 0x907690, 0x8f6044, 0x807064],
  fern: [0x4f8a3c, 0x8c9a4a, 0x7d9ad0, 0x9a8b38, 0x4f806b],
  cactus: [0x6f9e5a, 0x7aa65d, 0x8fb0d8, 0x79955c, 0x6a9080],
  pebbles: [0xb09a88, 0xc4a37c, 0x9d8fa3, 0xa88e7e, 0x9caaa8],
  crystal: [0x9ad0e8, 0xe3a3a3, 0xa98cf0, 0xd5b49b, 0x9bc7c9]
};
let solid: THREE.Material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
let thin: THREE.Material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
// Details are loaded in cells around the player; fade them out before the edge of the loaded area.
foliageShader(solid, { fadeStart: 38, fadeEnd: 56, wind: 0 });
foliageShader(thin, { fadeStart: 38, fadeEnd: 56, wind: 0.2 });
addSurfaceShader(solid, 'vegetation');
addSurfaceShader(thin, 'vegetation');
export function setNatureMaterials(solidMaterial: THREE.Material, thinMaterial: THREE.Material): void {
  solid = solidMaterial;
  thin = thinMaterial;
}

export const solidNatureMaterial = (): THREE.Material => solid;

export function renderNature(details: NatureDetail[]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'nature-details';
  const transform = new THREE.Object3D(), tint = new THREE.Color();
  for (const kind of NATURE_KINDS) for (let variant = 0; variant < VARIANTS[kind]; variant++) {
    const items = details.filter(detail => detail.kind === kind && detail.variant === variant);
    if (!items.length) continue;
    const mesh = new THREE.InstancedMesh(geometries[kind][variant], kind === 'fern' ? thin : solid, items.length);
    mesh.receiveShadow = true;
    mesh.name = kind;
    items.forEach((detail, index) => {
      transform.position.set(detail.x, detail.y, detail.z);
      transform.rotation.set(0, detail.rotation, 0);
      transform.scale.setScalar(detail.size);
      transform.updateMatrix();
      mesh.setMatrixAt(index, transform.matrix);
      const variation = 0.85 + (detail.rotation * 7 % 1) * 0.3, palette = TINTS[kind];
      mesh.setColorAt(index, palette ? tint.set(palette[detail.biome]).multiplyScalar(variation) : tint.setRGB(variation, variation, variation));
    });
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return group;
}
