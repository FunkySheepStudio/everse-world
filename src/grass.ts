import * as THREE from 'three';
import type { BiomeKind, BiomeValues } from './biome';
import { hash, valueNoise } from './geo';
import { foliageShader } from './foliage-material';
import { grassSuitability } from './geology';
import { addSurfaceShader } from './surface-material';

// Grass lives in its own world-aligned grid, independent of tiles. Cells within GRASS_RADIUS of the player are
// loaded; a tuft is only 12 triangles, swaying and fading out in the vertex shader.
export const GRASS_CELL = 24;
export const GRASS_RADIUS = 2;
const CANDIDATES = 520;

export type GrassSample = { y: number; slope: number; biome: BiomeKind };
export type GrassTuft = { x: number; y: number; z: number; scale: number; rotation: number; tint: number; shade: number; biome: BiomeKind };

export function generateGrass(
  cellX: number, cellZ: number,
  sample: (x: number, z: number) => GrassSample | undefined,
  blocked: (x: number, z: number) => boolean, seed = 1937
): GrassTuft[] {
  const tufts: GrassTuft[] = [];
  for (let i = 0; i < CANDIDATES; i++) {
    const random = (salt: number) => hash(cellX * 211 + i, cellZ * 223 + salt, seed + 3100 + salt);
    const x = (cellX + random(1)) * GRASS_CELL, z = (cellZ + random(2)) * GRASS_CELL;
    const ground = sample(x, z);
    if (!ground) continue;
    if (!Number.isFinite(ground.y)) throw new Error('Missing elevation for grass');
    if (random(3) > grassSuitability(x, z, ground.slope, ground.biome)) continue;
    if (blocked(x, z)) continue;
    // Patches of taller grass break up the lawns.
    const tall = 1 + 0.8 * Math.max(0, Math.min(1, (valueNoise(x / 25, z / 25, 4802) - 0.6) / 0.2));
    tufts.push({
      x, y: ground.y - 0.03, z, scale: (0.55 + random(4) * 0.7) * tall, rotation: random(5) * Math.PI * 2,
      tint: valueNoise(x / 22, z / 22, 4803), shade: 0.82 + random(6) * 0.36, biome: ground.biome
    });
  }
  return tufts;
}

// Each tuft is a fan of 4 curved blades (3 triangles each); the vertex colors darken the base so the tufts read as volume.
function tuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [], colors: number[] = [];
  const blades = 4;
  for (let b = 0; b < blades; b++) {
    const random = (salt: number) => hash(b, salt, 4900);
    const angle = (b + random(1) * 0.4) / blades * Math.PI * 2, offset = 0.04 + random(2) * 0.08;
    const facing = angle + Math.PI / 2 + (random(3) - 0.5) * 0.6, height = 0.7 + random(4) * 0.45, lean = 0.15 + random(5) * 0.3, half = 0.085 + random(6) * 0.04;
    const dx = Math.cos(angle), dz = Math.sin(angle), cx = dx * offset, cz = dz * offset;
    const wx = Math.cos(facing) * half, wz = Math.sin(facing) * half;
    // Base, bent middle and tip: a quad for the lower half and a triangle for the pointed upper half.
    const mid = [cx + dx * lean * 0.35, height * 0.55, cz + dz * lean * 0.35], tip = [cx + dx * lean * 1.4, height, cz + dz * lean * 1.4];
    const base = 0.55 + random(7) * 0.1, middle = 0.9, top = 1.2;
    positions.push(
      cx - wx, 0, cz - wz, cx + wx, 0, cz + wz, mid[0] - wx * 0.7, mid[1], mid[2] - wz * 0.7,
      cx + wx, 0, cz + wz, mid[0] + wx * 0.7, mid[1], mid[2] + wz * 0.7, mid[0] - wx * 0.7, mid[1], mid[2] - wz * 0.7,
      mid[0] - wx * 0.7, mid[1], mid[2] - wz * 0.7, mid[0] + wx * 0.7, mid[1], mid[2] + wz * 0.7, tip[0], tip[1], tip[2]
    );
    colors.push(
      base, base, base, base, base, base, middle, middle, middle,
      base, base, base, middle, middle, middle, middle, middle, middle,
      middle, middle, middle, middle, middle, middle, top, top, top
    );
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

const geometry = tuftGeometry();
let material: THREE.Material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
foliageShader(material, { fadeStart: 32, fadeEnd: 46, wind: 0.35 });
addSurfaceShader(material, 'vegetation');
export function setGrassMaterial(gpuMaterial: THREE.Material): void { material = gpuMaterial; }
// [lush, dry] colors per biome, blended by a slow noise field so meadows shift between green and straw.
const PALETTE = ([[0x6fa03c, 0xc4b255], [0xc2a85c, 0xe0c27a], [0x8f9ae0, 0xd9a0e0],
  [0xb49342, 0xd6a653], [0x648f79, 0x9eae87]] satisfies BiomeValues<[number, number]>).map(pair => pair.map(hex => new THREE.Color(hex)));

export function renderGrass(tufts: GrassTuft[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, tufts.length);
  mesh.receiveShadow = true;
  mesh.name = 'grass';
  const transform = new THREE.Object3D(), tint = new THREE.Color();
  tufts.forEach((tuft, index) => {
    transform.position.set(tuft.x, tuft.y, tuft.z);
    transform.rotation.set(0, tuft.rotation, 0);
    transform.scale.set(tuft.scale * 1.3, tuft.scale, tuft.scale * 1.3);
    transform.updateMatrix();
    mesh.setMatrixAt(index, transform.matrix);
    const [lush, dry] = PALETTE[tuft.biome];
    mesh.setColorAt(index, tint.copy(lush).lerp(dry, Math.max(0, Math.min(1, (tuft.tint - 0.3) / 0.4))).multiplyScalar(tuft.shade));
  });
  mesh.computeBoundingSphere();
  return mesh;
}
