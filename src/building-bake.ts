import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { sharedSurfaceMaterial } from './surface-material';

let stone: THREE.Material;
sharedSurfaceMaterial({
  color: 0xffffff, vertexColors: true, side: THREE.DoubleSide, shadowSide: THREE.BackSide, flatShading: true
}, 'stone', material => { stone = material; });

// Vertex-coloured material shared by every baked building.
export function bakedStone(): THREE.Material { return stone; }

export function disposeTree(root: THREE.Object3D): void {
  const materials = new Set<THREE.Material>();
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry.dispose();
    object.dispose();
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!material.userData.shared) materials.add(material);
    }
  });
  materials.forEach(material => material.dispose());
}

// Merges a detailed building into one mesh for all opaque parts plus one for glass, so a distant building costs
// a couple of draw calls instead of one per wall piece. Colours move into vertex colours; the source is left untouched.
export function bake(root: THREE.Object3D, name: string): THREE.Group {
  root.updateMatrixWorld(true);
  const parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const source = object.material as THREE.Material;
    const colored = source.transparent || (source as THREE.MeshLambertMaterial).vertexColors;
    const target = colored ? source : stone;
    const geometry = object.geometry.index ? object.geometry.toNonIndexed() : object.geometry.clone();
    for (const attribute of Object.keys(geometry.attributes)) {
      if (attribute !== 'position' && attribute !== 'normal' && !(colored && attribute === 'color')) geometry.deleteAttribute(attribute);
    }
    geometry.clearGroups();
    geometry.applyMatrix4(object.matrixWorld);
    if (!source.transparent && !geometry.getAttribute('color')) {
      const { r, g, b } = (source as THREE.MeshLambertMaterial).color;
      const colors = new Float32Array(geometry.getAttribute('position').count * 3);
      for (let i = 0; i < colors.length; i += 3) { colors[i] = r; colors[i + 1] = g; colors[i + 2] = b; }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    const list = parts.get(target) ?? [];
    list.push(geometry);
    parts.set(target, list);
  });
  const group = new THREE.Group();
  group.name = name;
  group.userData.baked = true;
  for (const [material, geometries] of parts) {
    const merged = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, false);
    if (!merged) throw new Error('Cannot merge building geometry');
    if (geometries.length > 1) geometries.forEach(geometry => geometry.dispose());
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, material);
    mesh.castShadow = !material.transparent;
    mesh.receiveShadow = !material.transparent;
    group.add(mesh);
  }
  return group;
}
