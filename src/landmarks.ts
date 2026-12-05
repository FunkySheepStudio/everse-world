import * as THREE from 'three';
import { toWorld } from './geo';
import { flat, join, solidNatureMaterial } from './nature';

export type Landmark = { id: number; kind: 'tree' | 'viewpoint'; x: number; z: number; height?: number };

export function parseLandmarks(data: unknown): Landmark[] {
  if (typeof data !== 'object' || data === null || !('elements' in data) || !Array.isArray(data.elements)) {
    throw new Error('Invalid Overpass response');
  }
  const landmarks: Landmark[] = [], seen = new Set<number>();
  for (const element of data.elements) {
    if (typeof element !== 'object' || element === null || element.type !== 'node') continue;
    const kind = element.tags?.natural === 'tree' ? 'tree' : element.tags?.tourism === 'viewpoint' ? 'viewpoint' : undefined;
    if (!kind || seen.has(element.id)) continue;
    if (!Number.isSafeInteger(element.id) || !Number.isFinite(element.lat) || !Number.isFinite(element.lon)) {
      throw new Error('Incomplete landmark in OSM data');
    }
    seen.add(element.id);
    const point = toWorld(element.lat, element.lon);
    const heightText = element.tags.height?.trim();
    const height = heightText && /^\d+(?:\.\d+)?(?:\s*m)?$/.test(heightText) ? Number.parseFloat(heightText) : NaN;
    landmarks.push({ id: element.id, kind, ...point, ...(height > 0 && height <= 80 ? { height } : {}) });
  }
  return landmarks;
}

let viewpointGeometry: THREE.BufferGeometry | undefined;

export function renderViewpoints(points: { x: number; y: number; z: number; rotation: number }[]): THREE.InstancedMesh | undefined {
  if (!points.length) return;
  viewpointGeometry ??= join([
    flat(new THREE.CylinderGeometry(0.08, 0.1, 1.6, 6).translate(0, 0.8, 0), 0x705038),
    flat(new THREE.BoxGeometry(1.1, 0.48, 0.12).translate(0, 1.5, 0), 0xead8a8),
    flat(new THREE.BoxGeometry(0.75, 0.04, 0.14).translate(0, 1.5, 0), 0x496b72),
    flat(new THREE.BoxGeometry(1.3, 0.08, 0.4).translate(1.5, 0.5, 0), 0x8b5a2b),
    flat(new THREE.BoxGeometry(0.08, 0.5, 0.35).translate(1, 0.25, 0), 0x3b3f44),
    flat(new THREE.BoxGeometry(0.08, 0.5, 0.35).translate(2, 0.25, 0), 0x3b3f44)
  ]);
  const mesh = new THREE.InstancedMesh(viewpointGeometry, solidNatureMaterial(), points.length);
  const transform = new THREE.Object3D();
  points.forEach((point, index) => {
    transform.position.set(point.x, point.y, point.z);
    transform.rotation.y = point.rotation;
    transform.updateMatrix();
    mesh.setMatrixAt(index, transform.matrix);
  });
  mesh.name = 'osm-viewpoints';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}
