import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { footprintShape } from './building-geometry';
import { hash, type Point } from './geo';
import type { Footprint } from './osm';

export const MIRROR_FLIGHT_HEIGHT = 180;
const MIRROR_OFFSET = 520;
const BRIDGE_REACH = 200;
const NEIGHBORS = 3;

export type MirrorBuilding = { id: string; footprint: Footprint; base: number };
type Tower = MirrorBuilding & {
  center: Point; top: number; bottom: number;
};

const towerMaterial = new THREE.MeshStandardMaterial({
  color: 0x182c45, emissive: 0x061627, emissiveIntensity: 0.6, metalness: 0.65, roughness: 0.4,
  side: THREE.DoubleSide
});
const bridgeMaterial = new THREE.MeshStandardMaterial({
  color: 0x263e58, emissive: 0x07192b, emissiveIntensity: 0.5, metalness: 0.7, roughness: 0.4
});
const neonMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
const neonColors = [0x27cfff, 0x82eaff, 0x438cff, 0xb47cff, 0xff55c6].map(color => new THREE.Color(color));

function tower(building: MirrorBuilding): Tower {
  const points = building.footprint.outer;
  const minX = Math.min(...points.map(point => point.x)), maxX = Math.max(...points.map(point => point.x));
  const minZ = Math.min(...points.map(point => point.z)), maxZ = Math.max(...points.map(point => point.z));
  const center = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
  const height = 180 + hash(Math.round(center.x), Math.round(center.z), 8100) * 100;
  const top = building.base + MIRROR_OFFSET;
  return { ...building, center, top, bottom: top - height };
}

function edgePoint(from: Tower, to: Tower): Point {
  const { center } = from, dx = to.center.x - center.x, dz = to.center.z - center.z;
  let closest = 1;
  const ring = from.footprint.outer;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ex = b.x - a.x, ez = b.z - a.z, denominator = dx * ez - dz * ex;
    if (Math.abs(denominator) < 1e-8) continue;
    const ax = a.x - center.x, az = a.z - center.z;
    const t = (ax * ez - az * ex) / denominator;
    const u = (ax * dz - az * dx) / denominator;
    if (t >= 0 && t <= closest && u >= 0 && u <= 1) closest = t;
  }
  return { x: center.x + dx * closest, z: center.z + dz * closest };
}

function segment(from: Point, to: Point, y: number, width: number, height: number): THREE.BufferGeometry {
  const dx = to.x - from.x, dz = to.z - from.z;
  const geometry = new THREE.BoxGeometry(Math.hypot(dx, dz), height, width);
  geometry.rotateY(-Math.atan2(dz, dx));
  geometry.translate((from.x + to.x) / 2, y, (from.z + to.z) / 2);
  return geometry;
}

function colorGeometry(geometry: THREE.BufferGeometry, color: THREE.Color): void {
  const colors = new Float32Array(geometry.getAttribute('position').count * 3);
  for (let i = 0; i < colors.length; i += 3) {
    colors[i] = color.r; colors[i + 1] = color.g; colors[i + 2] = color.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function mergedMesh(name: string, pieces: THREE.BufferGeometry[], material: THREE.Material): THREE.Mesh | undefined {
  if (!pieces.length) return;
  const compatible = pieces.map(piece => piece.index ? piece.toNonIndexed() : piece);
  const geometry = mergeGeometries(compatible);
  compatible.forEach((piece, index) => { if (piece !== pieces[index]) piece.dispose(); });
  if (!geometry) throw new Error(`Could not merge ${name} geometry`);
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  return mesh;
}

function makeCity(buildings: MirrorBuilding[]): THREE.Group {
  const group = new THREE.Group();
  const towers = buildings.map(tower).sort((a, b) => a.id.localeCompare(b.id));
  const shells: THREE.BufferGeometry[] = [], towerLights: THREE.BufferGeometry[] = [];
  const bridges: THREE.BufferGeometry[] = [], bridgeLights: THREE.BufferGeometry[] = [];
  try {
    for (const item of towers) {
      const height = item.top - item.bottom;
      const geometry = new THREE.ExtrudeGeometry(footprintShape(item.footprint), { depth: height, bevelEnabled: false });
      geometry.rotateX(-Math.PI / 2);
      geometry.translate(0, item.bottom, 0);
      geometry.clearGroups();
      shells.push(geometry);
      const edges = item.footprint.outer.map((point, index, ring) => {
        const next = ring[(index + 1) % ring.length];
        return { point, next, length: Math.hypot(next.x - point.x, next.z - point.z) };
      }).sort((a, b) => b.length - a.length);
      const sx = Math.round(item.center.x * 10), sz = Math.round(item.center.z * 10);
      const colorStart = Math.floor(hash(sx, sz, 8110) * neonColors.length);
      for (const [index, edge] of edges.slice(0, 2).entries()) {
        const lightHeight = height * (0.32 + hash(sx, sz, 8111) * 0.18 + index * 0.28);
        const lightWidth = 0.3 + hash(sx, sz, 8112 + index) * 0.9;
        const bottom = item.bottom + (height - lightHeight) * (0.15 + hash(sx, sz, 8114 + index) * 0.7);
        const light = new THREE.BoxGeometry(lightWidth, lightHeight, lightWidth);
        light.translate((edge.point.x + edge.next.x) / 2, bottom + lightHeight / 2,
          (edge.point.z + edge.next.z) / 2);
        colorGeometry(light, neonColors[(colorStart + index) % neonColors.length]);
        towerLights.push(light);
      }
    }

    const cells = new Map<string, number[]>();
    towers.forEach((item, index) => {
      const key = `${Math.floor(item.center.x / BRIDGE_REACH)},${Math.floor(item.center.z / BRIDGE_REACH)}`;
      const cell = cells.get(key) ?? [];
      cell.push(index);
      cells.set(key, cell);
    });
    const connected = new Set<string>();
    towers.forEach((item, index) => {
      const cx = Math.floor(item.center.x / BRIDGE_REACH), cz = Math.floor(item.center.z / BRIDGE_REACH);
      const nearest: { index: number; distance: number }[] = [];
      for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) {
        for (const otherIndex of cells.get(`${x},${z}`) ?? []) {
          if (otherIndex === index) continue;
          const other = towers[otherIndex];
          const distance = Math.hypot(item.center.x - other.center.x, item.center.z - other.center.z);
          if (distance < 2 || distance > BRIDGE_REACH ||
              Math.min(item.top, other.top) - Math.max(item.bottom, other.bottom) < 30) continue;
          const from = edgePoint(item, other), to = edgePoint(other, item);
          if (Math.hypot(to.x - from.x, to.z - from.z) < 2 ||
              (to.x - from.x) * (other.center.x - item.center.x) + (to.z - from.z) * (other.center.z - item.center.z) <= 0) continue;
          nearest.push({ index: otherIndex, distance });
          nearest.sort((a, b) => a.distance - b.distance || a.index - b.index);
          if (nearest.length > NEIGHBORS) nearest.pop();
        }
      }
      for (const neighbor of nearest) {
        const other = towers[neighbor.index];
        const key = `${Math.min(index, neighbor.index)},${Math.max(index, neighbor.index)}`;
        if (connected.has(key)) continue;
        connected.add(key);
        const [first, second] = item.id < other.id ? [item, other] : [other, item];
        const from = edgePoint(first, second), to = edgePoint(second, first);
        const bottom = Math.max(item.bottom, other.bottom), top = Math.min(item.top, other.top);
        const dx = to.x - from.x, dz = to.z - from.z, length = Math.hypot(dx, dz);
        const seedA = Math.floor(hash(Math.round(first.center.x * 10), Math.round(first.center.z * 10), 8101) * 0x100000000);
        const seedB = Math.floor(hash(Math.round(second.center.x * 10), Math.round(second.center.z * 10), 8101) * 0x100000000);
        const widthBase = 3.2 + hash(seedA, seedB, 8102) * 1.8;
        const style = Math.floor(hash(seedA, seedB, 8103) * 3);
        const colorStart = Math.floor(hash(seedA, seedB, 8104) * neonColors.length);
        for (const [level, fraction] of [0.25, 0.5, 0.75].entries()) {
          const y = bottom + (top - bottom) * fraction;
          const width = widthBase * [0.65, 1, 1.5][(level + style) % 3];
          const deckHeight = 0.6 + width * 0.1;
          bridges.push(segment(from, to, y, width, deckHeight));
          for (const [index, sign] of [-1, 1].entries()) {
            const salt = level * 2 + index;
            const lightWidth = 0.18 + hash(seedA, seedB, 8120 + salt) * 0.42;
            const start = 0.04 + hash(seedA, seedB, 8130 + salt) * 0.16;
            const end = 0.78 + hash(seedA, seedB, 8140 + salt) * 0.18;
            const sideOffset = (width - lightWidth) / 2 - 0.05;
            const side = { x: -dz / length * sideOffset * sign, z: dx / length * sideOffset * sign };
            const light = segment({ x: from.x + dx * start + side.x, z: from.z + dz * start + side.z },
              { x: from.x + dx * end + side.x, z: from.z + dz * end + side.z },
              y + (deckHeight + lightWidth) / 2 + 0.03, lightWidth, lightWidth);
            colorGeometry(light, neonColors[(colorStart + level) % neonColors.length]);
            bridgeLights.push(light);
          }
        }
      }
    });
    for (const [name, pieces, material] of [
      ['mirror-towers', shells, towerMaterial], ['mirror-tower-lights', towerLights, neonMaterial],
      ['mirror-bridges', bridges, bridgeMaterial], ['mirror-bridge-lights', bridgeLights, neonMaterial]
    ] as const) {
      const mesh = mergedMesh(name, pieces, material);
      if (mesh) group.add(mesh);
    }
    return group;
  } catch (error) {
    disposeCity(group);
    throw error;
  } finally {
    for (const piece of [...shells, ...towerLights, ...bridges, ...bridgeLights]) piece.dispose();
  }
}

function disposeCity(group: THREE.Group): void {
  group.traverse(object => {
    if (object instanceof THREE.Mesh) { object.geometry.dispose(); object.dispose(); }
  });
  group.removeFromParent();
}

export class MirrorWorld {
  readonly group = new THREE.Group();
  private city?: THREE.Group;
  private mapped: MirrorBuilding[] = [];
  private player: MirrorBuilding[] = [];
  private playerKey = '';

  constructor(scene: THREE.Scene) {
    this.group.name = 'mirror-world';
    scene.add(this.group);
  }

  setMappedBuildings(buildings: MirrorBuilding[]): void {
    this.rebuild(buildings, this.player);
    this.mapped = buildings;
  }

  setPlayerBuildings(buildings: MirrorBuilding[]): void {
    const key = buildings.map(building => `${building.id}:${building.base}`).sort().join(';');
    if (key === this.playerKey) return;
    this.rebuild(this.mapped, buildings);
    this.playerKey = key;
    this.player = buildings;
  }

  private rebuild(mapped: MirrorBuilding[], player: MirrorBuilding[]): void {
    const city = makeCity([...mapped, ...player]);
    if (this.city) disposeCity(this.city);
    this.city = city;
    this.group.add(city);
  }
}
