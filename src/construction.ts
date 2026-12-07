import * as THREE from 'three';
import { collides, hash, tileKey, worldToTile } from './geo';
import { SLAB_HEIGHT, WALL_HEIGHT } from './building-geometry';
import { BUILDING_GLASS_COLOR, buildingPalette } from './building-palette';
import type { FloorSource } from './upper-floors';
import type { MirrorBuilding } from './mirror-world';
import { createSurfaceMaterial, sharedSurfaceMaterial } from './surface-material';
import { zoneStorageKey } from './zones';

export type WallTool = 'wall' | 'door' | 'window';
export type ConstructionTool = 'slab' | WallTool | 'floor';
export class ConstructionError extends Error {}
export type ConstructionPlan = {
  key: string;
  original?: THREE.Object3D;
  render: (material: THREE.Material) => THREE.Group;
  commit: () => void;
};
type Part = 0 | 1 | 2 | 3;
// Coordinates and height are in centimetres; each side uses two bits.
export type Construction = [number, number, number, number, number];
const SIZE = 6;
const HALF = SIZE / 2;
const FLOOR = SLAB_HEIGHT;
const THICKNESS = 0.2;
const OPENING = 1.8;
const STORAGE_KEY = zoneStorageKey('everse.constructions.v1');
let windowMaterial: THREE.Material;
sharedSurfaceMaterial({ color: BUILDING_GLASS_COLOR, transparent: true, opacity: 0.55, side: THREE.DoubleSide }, 'glass', material => { windowMaterial = material; });

function constructionFootprint(x: number, z: number): FloorSource['footprint'] {
  return { outer: [{ x: x - HALF, z: z - HALF }, { x: x + HALF, z: z - HALF },
    { x: x + HALF, z: z + HALF }, { x: x - HALF, z: z + HALF }], holes: [] };
}

export function decodeConstructions(text: string): Construction[] {
  const data: unknown = JSON.parse(text);
  if (typeof data !== 'object' || data === null || !('version' in data) || data.version !== 1 ||
      !('buildings' in data) || !Array.isArray(data.buildings)) throw new Error('Unsupported construction save format');
  const keys = new Set<string>();
  return data.buildings.map((item: unknown) => {
    if (!Array.isArray(item) || item.length !== 5 || !item.every(Number.isSafeInteger) ||
        Math.abs(item[0]) > 100000000 || Math.abs(item[1]) > 100000000 ||
        Math.abs(item[2]) > 10000000 || item[3] < 0 || item[3] > 0xffffffff ||
        item[4] < 0 || item[4] > 255) throw new Error('Invalid construction record');
    const key = `${item[0]},${item[1]}`;
    if (keys.has(key)) throw new Error('Duplicate construction position');
    keys.add(key);
    return [item[0], item[1], item[2], item[3], item[4]];
  });
}

export function partAt(building: Construction, side: number): Part {
  return ((building[4] >> (side * 2)) & 3) as Part;
}

export function withPart(building: Construction, side: number, part: Part): Construction {
  if (!Number.isInteger(side) || side < 0 || side > 3) throw new Error('Invalid wall side');
  const copy: Construction = [...building];
  copy[4] = (copy[4] & ~(3 << (side * 2))) | (part << (side * 2));
  return copy;
}

export function nearestSide(building: Construction, x: number, z: number): number {
  const dx = x - building[0] / 100, dz = z - building[1] / 100;
  return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 1 : 3) : (dz > 0 ? 2 : 0);
}

export function constructionCollides(building: Construction, x: number, z: number, radius = 0.6): boolean {
  const dx = x - building[0] / 100, dz = z - building[1] / 100;
  for (let side = 0; side < 4; side++) {
    const part = partAt(building, side);
    if (!part) continue;
    const along = side % 2 === 0 ? dx : dz;
    const across = side % 2 === 0 ? dz - (side === 0 ? -HALF : HALF) : dx - (side === 3 ? -HALF : HALF);
    const segments = part === 2 ? [[-HALF, -OPENING / 2], [OPENING / 2, HALF]] : [[-HALF, HALF]];
    for (const [start, end] of segments) {
      const nearest = Math.max(start, Math.min(end, along));
      if (Math.hypot(along - nearest, Math.max(0, Math.abs(across) - THICKNESS / 2)) < radius) return true;
    }
  }
  return false;
}

function box(group: THREE.Group, material: THREE.Material, x: number, y: number, z: number, width: number, height: number, depth: number): void {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  mesh.castShadow = !material.transparent;
  mesh.receiveShadow = !material.transparent;
  mesh.position.set(x, y, z);
  group.add(mesh);
}

export function renderConstruction(building: Construction, previewMaterial?: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  group.position.set(building[0] / 100, building[2] / 100, building[1] / 100);
  const palette = buildingPalette(building[3]);
  const walls = previewMaterial ?? createSurfaceMaterial({ color: palette.wall, shadowSide: THREE.BackSide }, 'stone');
  box(group, walls, 0, FLOOR / 2, 0, SIZE, FLOOR, SIZE);
  if (!building[4]) return group;
  const height = WALL_HEIGHT;
  let trim: THREE.Material | undefined;
  for (let side = 0; side < 4; side++) {
    const part = partAt(building, side);
    if (!part) continue;
    const wall = new THREE.Group();
    wall.userData.side = side;
    wall.rotation.y = -side * Math.PI / 2;
    group.add(wall);
    const add = (material: THREE.Material, x: number, bottom: number, width: number, height: number, depth = THICKNESS) =>
      box(wall, material, x, FLOOR + bottom + height / 2, -HALF, width, height, depth);
    if (part === 1) add(walls, 0, 0, SIZE, height);
    else {
      const pier = (SIZE - OPENING) / 2;
      add(walls, -(OPENING + pier) / 2, 0, pier, height);
      add(walls, (OPENING + pier) / 2, 0, pier, height);
      const top = part === 2 ? 2.3 : 2.15;
      add(walls, 0, top, OPENING, height - top);
      if (part === 3) {
        add(walls, 0, 0, OPENING, 1);
        add(previewMaterial ?? windowMaterial, 0, 1, OPENING, top - 1, 0.04);
      }
    }
    if (hash(side, 2, building[3]) > 0.4) {
      trim ??= previewMaterial ?? createSurfaceMaterial({ color: palette.trim, shadowSide: THREE.BackSide }, 'wood');
      add(trim, 0, height - 0.14, SIZE, 0.14, THICKNESS + 0.02);
    }
  }
  return group;
}

function dispose(group: THREE.Group): void {
  const materials = new Set<THREE.Material>();
  group.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry.dispose();
    object.dispose();
    const entries = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of entries) if (material !== windowMaterial) materials.add(material);
  });
  materials.forEach(material => material.dispose());
}

export class Constructions {
  private buildings: Construction[];
  private readonly tiles = new Map<string, Construction[]>();
  private readonly visible = new Map<string, THREE.Group>();
  private center = '';

  constructor(private readonly scene: THREE.Scene, private readonly storage: Storage) {
    const saved = storage.getItem(STORAGE_KEY);
    this.buildings = saved === null ? [] : decodeConstructions(saved);
    this.index();
  }

  private key(building: Construction): string { return `${building[0]},${building[1]}`; }

  private index(): void {
    this.tiles.clear();
    for (const building of this.buildings) {
      const key = tileKey(worldToTile(building[0] / 100, building[1] / 100));
      const cell = this.tiles.get(key) ?? [];
      cell.push(building);
      this.tiles.set(key, cell);
    }
  }

  private nearby(x: number, z: number): Construction[] {
    const tile = worldToTile(x, z);
    const buildings: Construction[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      buildings.push(...(this.tiles.get(tileKey({ x: tile.x + dx, y: tile.y + dz })) ?? []));
    }
    return buildings;
  }

  private save(buildings: Construction[]): void {
    this.storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, buildings }));
    this.buildings = buildings;
    this.index();
    this.center = '';
  }

  sync(x: number, z: number, ready: (x: number, z: number) => boolean): void {
    const tile = worldToTile(x, z);
    // Readiness can change without movement, so it must also be checked on each call.
    const active = this.nearby(x, z).filter(b => ready(b[0] / 100, b[1] / 100));
    const signature = `${tileKey(tile)}:${active.map(b => `${this.key(b)}:${b[4]}`).join(';')}`;
    if (signature === this.center) return;
    const wanted = new Set(active.map(b => this.key(b)));
    for (const [key, group] of this.visible) if (!wanted.has(key) || group.userData.mask !== active.find(b => this.key(b) === key)?.[4]) {
      this.scene.remove(group);
      dispose(group);
      this.visible.delete(key);
    }
    for (const building of active) {
      const key = this.key(building);
      if (this.visible.has(key)) continue;
      const group = renderConstruction(building);
      group.userData.mask = building[4];
      group.userData.key = key;
      this.visible.set(key, group);
      this.scene.add(group);
    }
    this.center = signature;
  }

  mirrorBuildings(): MirrorBuilding[] {
    return [...this.visible.entries()].map(([key, object]) => {
      const { x, y, z } = object.position;
      return {
        id: `player:${key}`, base: y + FLOOR, footprint: constructionFootprint(x, z)
      };
    });
  }

  intersect(ray: THREE.Raycaster): { building: Construction; point: THREE.Vector3; distance: number } | undefined {
    const hits = ray.intersectObjects([...this.visible.values()], true);
    const hit = hits[0];
    if (!hit) return;
    let object: THREE.Object3D | null = hit.object;
    while (object && !object.userData.key) object = object.parent;
    const building = this.buildings.find(b => this.key(b) === object?.userData.key);
    if (!building) throw new Error('Construction selection is out of sync');
    return { building, point: hit.point, distance: hit.distance };
  }

  collides(x: number, z: number, footHeight?: number): boolean {
    return this.blocksInterior(x, z, footHeight ?? -Infinity, footHeight === undefined ? Infinity : footHeight + 1.7) ||
      this.nearby(x, z).some(b => Math.abs(x - b[0] / 100) < 4 && Math.abs(z - b[1] / 100) < 4 &&
      (footHeight === undefined || footHeight < b[2] / 100 + FLOOR + WALL_HEIGHT - 0.01) &&
      constructionCollides(b, x, z));
  }

  blocksInterior(x: number, z: number, foot: number, head: number): boolean {
    return this.nearby(x, z).some(building => {
      if (!building[4]) return false;
      const base = building[2] / 100 + FLOOR;
      if (foot >= base + WALL_HEIGHT || head <= base) return false;
      const footprint = constructionFootprint(building[0] / 100, building[1] / 100);
      return collides({ x, z }, footprint.outer, 0.6);
    });
  }

  floor(x: number, z: number): number | undefined {
    const building = this.nearby(x, z).find(b => Math.abs(x - b[0] / 100) < HALF && Math.abs(z - b[1] / 100) < HALF);
    return building ? building[2] / 100 + FLOOR : undefined;
  }

  floorSource(building: Construction): FloorSource | undefined {
    const group = this.visible.get(this.key(building));
    if (!group) return;
    const x = building[0] / 100, z = building[1] / 100, elevation = building[2] / 100 + FLOOR;
    return {
      id: `player:${building[0]},${building[1]}`, min: elevation, max: elevation, seed: building[3], version: group.uuid,
      footprint: constructionFootprint(x, z)
    };
  }

  resolveFloorSource(id: string): FloorSource | undefined {
    const building = this.buildings.find(item => `player:${item[0]},${item[1]}` === id);
    return building && this.floorSource(building);
  }

  private newBuilding(x: number, z: number, elevation: number, seed: number): Construction {
    const building: Construction = [Math.round(x * 100), Math.round(z * 100), Math.round(elevation * 100), seed, 0];
    if (this.nearby(x, z).some(b => Math.abs(b[0] - building[0]) < 650 && Math.abs(b[1] - building[1]) < 650)) {
      throw new ConstructionError('Too close to another construction.');
    }
    return building;
  }

  create(x: number, z: number, elevation: number, seed: number): void {
    this.save([...this.buildings, this.newBuilding(x, z, elevation, seed)]);
  }

  edit(building: Construction, side: number, tool: WallTool, playerX: number, playerZ: number): void {
    const updated = this.updated(building, side, tool, playerX, playerZ);
    this.save(this.buildings.map(b => b === building ? updated : b));
  }

  private updated(building: Construction, side: number, tool: WallTool, playerX: number, playerZ: number): Construction {
    const current = partAt(building, side);
    if (tool !== 'wall' && current === 0) throw new ConstructionError('Place a wall on this side first.');
    const updated = withPart(building, side, tool === 'wall' ? 1 : tool === 'door' ? 2 : 3);
    if (!building[4] && Math.abs(playerX - building[0] / 100) < HALF + 0.6 &&
        Math.abs(playerZ - building[1] / 100) < HALF + 0.6) {
      throw new ConstructionError('Move outside the construction before placing its first wall.');
    }
    if (constructionCollides(updated, playerX, playerZ)) throw new ConstructionError('Move away from this wall before editing it.');
    return updated;
  }

  planEdit(building: Construction, side: number, tool: WallTool, playerX: number, playerZ: number): ConstructionPlan {
    const updated = this.updated(building, side, tool, playerX, playerZ);
    const group = this.visible.get(this.key(building));
    if (!group) throw new Error('Construction selection is out of sync');
    const original = group.children.find(child => child.userData.side === side);
    return {
      key: `player:${group.uuid}:${side}:${updated[4]}`,
      original,
      render: material => {
        const onlySide: Construction = [updated[0], updated[1], updated[2], updated[3], 0];
        const preview = renderConstruction(withPart(onlySide, side, partAt(updated, side)), material);
        const slab = preview.children[0];
        preview.remove(slab);
        if (slab instanceof THREE.Mesh) { slab.geometry.dispose(); slab.dispose(); }
        return preview;
      },
      commit: () => this.edit(building, side, tool, playerX, playerZ)
    };
  }

  planCreate(x: number, z: number, elevation: number): ConstructionPlan {
    const building = this.newBuilding(x, z, elevation, 0);
    return {
      key: `slab:${building[0]}:${building[1]}:${building[2]}`,
      render: material => renderConstruction(building, material),
      commit: () => this.create(x, z, elevation, crypto.getRandomValues(new Uint32Array(1))[0])
    };
  }
}
