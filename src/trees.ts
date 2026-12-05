import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BIOMES, TREE_VARIANTS, type BiomeKind, type BiomeValues, type Plant, type TreeVariant } from './biome';
import { hash, tileOrigin, TILE_SIZE, type Tile } from './geo';
import { sharedSurfaceMaterial } from './surface-material';

const PATCHES = 3;
export const TREE_LOD_DISTANCES = [0, 140, 320] as const;
const bark = ([0x7d4e40, 0x8b4f3c, 0x95667f, 0x744838, 0x655b50] satisfies BiomeValues<number>).map(color => new THREE.Color(color));
const foliage = ([0x86973f, 0xb8623b, 0xe3a3b9, 0xd47932, 0x427665] satisfies BiomeValues<number>).map(color => new THREE.Color(color));
// Per-instance shift toward autumn tones so a single mesh family still yields varied, warm canopies.
const warmTarget: BiomeValues<THREE.Color> = [new THREE.Color(1.7, 0.7, 0.35), new THREE.Color(1.15, 0.9, 0.7),
  new THREE.Color(1.2, 0.8, 1.1), new THREE.Color(1.3, 0.65, 0.4), new THREE.Color(0.8, 1.05, 0.95)];
const warmStrength: BiomeValues<number> = [1, 0.5, 0.6, 0.8, 0.35];
let treeMaterial: THREE.Material;
sharedSurfaceMaterial({ vertexColors: true, flatShading: true, shadowSide: THREE.BackSide }, 'vegetation', material => { treeMaterial = material; });

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = parts.map(geometry => geometry.index ? geometry.toNonIndexed() : geometry);
  const result = mergeGeometries(nonIndexed);
  nonIndexed.forEach(geometry => geometry.dispose());
  parts.forEach((geometry, index) => { if (geometry !== nonIndexed[index]) geometry.dispose(); });
  if (!result) throw new Error('Could not create procedural tree geometry');
  return result;
}

function branch(from: THREE.Vector3, to: THREE.Vector3, radius: number): THREE.BufferGeometry {
  const direction = to.clone().sub(from);
  const geometry = new THREE.CylinderGeometry(radius * 0.55, radius, direction.length(), 5);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize()));
  geometry.translate((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
  return geometry;
}

function colorParts(parts: THREE.BufferGeometry[], color: THREE.Color): void {
  for (const geometry of parts) {
    const colors = new Float32Array(geometry.getAttribute('position').count * 3);
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = color.r; colors[i + 1] = color.g; colors[i + 2] = color.b;
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
}

function template(biome: BiomeKind, variant: TreeVariant, level: number): THREE.BufferGeometry {
  const trunk: THREE.BufferGeometry[] = [];
  const crown: THREE.BufferGeometry[] = [];
  const sway = level === 2 ? 0 : (variant - 1.5) * 0.04;
  const trunkHeight = biome === 1 ? 0.75 : 0.70;
  const middle = new THREE.Vector3(sway * 0.4, trunkHeight * 0.48, 0);
  const top = new THREE.Vector3(sway, trunkHeight, 0);
  if (level === 2) {
    trunk.push(branch(new THREE.Vector3(0, 0, 0), top, 0.16));
  } else {
    trunk.push(branch(new THREE.Vector3(0, 0, 0), middle, 0.16));
    trunk.push(branch(middle, top, 0.09));
  }
  if (level === 0 && biome !== 1) {
    for (let i = 0; i < 4; i++) {
      const angle = i * Math.PI / 2 + variant * 0.4;
      trunk.push(branch(new THREE.Vector3(0, 0.12, 0),
        new THREE.Vector3(Math.cos(angle) * 0.28, 0.02, Math.sin(angle) * 0.28), 0.055));
    }
  }
  const branches = level === 0 ? 6 + variant : level === 1 ? 3 + variant % 2 : 0;
  for (let i = 0; i < branches; i++) {
    const angle = i * Math.PI * 2 / branches + biome * 0.4 + variant * 0.7;
    const height = 0.64 + (i % 3) * 0.08;
    const end = new THREE.Vector3(sway + Math.cos(angle) * 0.54, height, Math.sin(angle) * 0.54);
    trunk.push(branch(new THREE.Vector3(sway * 0.5, 0.34 + (i % 3) * 0.08, 0), end, 0.045));
    if (level === 0 && biome !== 1 && i % 2 === 0) {
      trunk.push(branch(end, new THREE.Vector3(end.x * 1.12, height + 0.12, end.z * 1.12), 0.025));
    }
  }
  if ((biome === 0 && variant === 1 && level !== 2) || biome === 4) {
    const tiers = level === 2 ? 1 : level === 0 ? 4 + (biome === 4 ? variant : 0) : 2 + (biome === 4 ? variant % 2 : 0);
    for (let i = 0; i < tiers; i++) {
      const t = tiers === 1 ? 0 : i / (tiers - 1);
      const cone = new THREE.ConeGeometry(0.73 - t * 0.3, level === 2 ? 0.8 : 0.40, level === 0 ? 6 : 5);
      cone.translate(sway, level === 2 ? 0.65 : 0.40 + t * 0.42, 0);
      crown.push(cone);
    }
  } else if (biome === 1) {
    const cap = new THREE.CylinderGeometry(0.20 + variant * 0.015, 0.25, 0.38, level === 2 ? 4 : 6);
    cap.translate(sway, 0.78, 0);
    crown.push(cap);
    const tips = level === 0 ? 4 + variant : level === 1 ? 2 : 0;
    for (let i = 0; i < tips; i++) {
      const angle = i * Math.PI * 2 / tips + variant * 0.4;
      const tip = new THREE.CylinderGeometry(0.12, 0.15, 0.24 + (i % 2) * 0.08, 5);
      tip.translate(sway + Math.cos(angle) * 0.54, 0.78 + (i % 3) * 0.08, Math.sin(angle) * 0.54);
      crown.push(tip);
    }
  } else {
    const count = level === 0 ? 6 + variant : level === 1 ? 3 : 1;
    for (let i = 0; i < count; i++) {
      const angle = i * Math.PI * 2 / count + variant * 0.5;
      const size = count === 1 ? 0.85 : 0.40;
      const offset = count === 1 ? 0 : 0.44;
      const leaf = new THREE.IcosahedronGeometry(size, 0);
      const vertical = biome === 2 ? 0.20 + variant * 0.08 : [0.65, 0.65, 0.35, 0.85][variant];
      leaf.scale(1, vertical, 1);
      leaf.translate(sway + Math.cos(angle) * offset, 0.72 + (i % 3) * (variant === 3 ? 0.10 : 0.05), Math.sin(angle) * offset);
      crown.push(leaf);
    }
    if (level === 0) {
      for (let i = 0; i < 3; i++) {
        const angle = i * Math.PI * 2 / 3 + variant * 0.5;
        const leaf = new THREE.IcosahedronGeometry(0.31, 0);
        leaf.scale(1, biome === 2 ? 0.35 : 0.7, 1);
        leaf.translate(sway + Math.cos(angle) * 0.20, 0.87 + (i % 2) * 0.05, Math.sin(angle) * 0.20);
        crown.push(leaf);
      }
    }
  }
  colorParts(trunk, bark[biome]);
  colorParts(crown, foliage[biome]);
  return merge([...trunk, ...crown]);
}

const templates = BIOMES.map(biome => TREE_VARIANTS.map(variant => [0, 1, 2].map(level => template(biome, variant, level))));

export function renderForest(plants: Plant[], tile: Tile): THREE.Group {
  const group = new THREE.Group();
  group.name = 'procedural-forest';
  const origin = tileOrigin(tile), patchSize = TILE_SIZE / PATCHES;
  const patches = new Map<string, Plant[]>();
  for (const plant of plants) {
    const x = Math.min(PATCHES - 1, Math.max(0, Math.floor((plant.x - origin.x) / patchSize)));
    const z = Math.min(PATCHES - 1, Math.max(0, Math.floor((plant.z - origin.z) / patchSize)));
    const key = `${x},${z}`, patch = patches.get(key) ?? [];
    patch.push(plant);
    patches.set(key, patch);
  }
  const transform = new THREE.Object3D();
  const tint = new THREE.Color();
  for (const [key, patch] of patches) {
    const [x, z] = key.split(',').map(Number);
    const lod = new THREE.LOD();
    lod.name = 'tree-patch-lod';
    lod.position.set(origin.x + (x + 0.5) * patchSize, patch.reduce((sum, plant) => sum + plant.y, 0) / patch.length, origin.z + (z + 0.5) * patchSize);
    for (let level = 0; level < 3; level++) {
      const content = new THREE.Group();
      content.name = `tree-lod-${level}`;
      for (const biome of BIOMES) for (const variant of level === 2 ? [0] as const : TREE_VARIANTS) {
        const items = patch.filter(plant => plant.biome === biome && (level === 2 || plant.variant === variant));
        if (!items.length) continue;
        const mesh = new THREE.InstancedMesh(templates[biome][variant][level], treeMaterial, items.length);
        mesh.castShadow = level < 2;
        mesh.receiveShadow = true;
        items.forEach((plant, index) => {
          transform.position.set(plant.x - lod.position.x, plant.y - lod.position.y, plant.z - lod.position.z);
          transform.rotation.set(0, plant.rotation, 0);
          transform.scale.set(plant.radius, plant.height, plant.radius * plant.aspect);
          transform.updateMatrix();
          mesh.setMatrixAt(index, transform.matrix);
          const warmth = Math.max(0, hash(Math.floor(plant.x * 7), Math.floor(plant.z * 7), 4201) - 0.35) / 0.65 * warmStrength[plant.biome];
          tint.setRGB(1, 1, 1).lerp(warmTarget[plant.biome], warmth).multiplyScalar(plant.tint);
          mesh.setColorAt(index, tint);
        });
        mesh.computeBoundingSphere();
        content.add(mesh);
      }
      lod.addLevel(content, TREE_LOD_DISTANCES[level], 0.1);
    }
    group.add(lod);
  }
  return group;
}
