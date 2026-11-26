import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { terrainSlabGeometry } from './building-geometry';
import { renderConstruction } from './construction';
import { hash } from './geo';
import { UpperFloors, type FloorSource } from './upper-floors';

function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element ${id}`);
  return element as T;
}

const viewport = required<HTMLDivElement>('viewport');
const status = required<HTMLParagraphElement>('status');
const start = required<HTMLButtonElement>('start');
const mode = new URLSearchParams(location.search).get('renderer') ?? 'webgpu';
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9eb7c2);
const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 500);
camera.position.set(45, 37, 60);
camera.lookAt(0, 3, 0);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshLambertMaterial({ color: 0x82985a }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground, new THREE.HemisphereLight(0xe8e2d2, 0x8f7358, 1.1));
const sun = new THREE.DirectionalLight(0xffdfb8, 2.5);
sun.position.set(-80, 120, 45);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -85, right: 85, top: 85, bottom: -85, near: 0.5, far: 400 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.00015;
sun.shadow.normalBias = 0.05;
scene.add(sun);

const footprint = { outer: [{ x: -5, z: -5 }, { x: 5, z: -5 }, { x: 5, z: 5 }, { x: -5, z: 5 }], holes: [] };
const slab = new THREE.Mesh(
  terrainSlabGeometry(footprint, { origin: { x: 0, z: 0 }, step: 10, height: () => 0.12 }),
  new THREE.MeshLambertMaterial({ color: 0xb9a892, side: THREE.DoubleSide, shadowSide: THREE.BackSide })
);
slab.castShadow = true;
slab.receiveShadow = true;
scene.add(slab);
let saved: string | null = null;
const storage: Storage = {
  getItem: () => saved, setItem: (_key, value) => { saved = value; }, removeItem: () => { saved = null; },
  clear: () => { saved = null; }, key: () => null, get length() { return saved === null ? 0 : 1; }
};
const source: FloorSource = { id: 'osm:way/1', footprint, min: 0.12, max: 0.12, seed: 42, version: 'experiment' };
const floors = new UpperFloors(scene, storage);
floors.sync(id => id === source.id ? source : undefined);
floors.plan(source, 0, 'floor', { x: 0, z: 0 }).commit();
floors.plan(source, 0, 'stairs', { x: 0, z: 0 }).commit();
for (let i = 0; i < 10; i++) {
  const x = (i % 5 - 2) * 13, z = i < 5 ? -17 : 17;
  scene.add(renderConstruction([x * 100, z * 100, 0, 100 + i, 0x59]));
}
const trees = new THREE.InstancedMesh(
  new THREE.ConeGeometry(2.5, 8, 7).translate(0, 5, 0),
  new THREE.MeshLambertMaterial({ color: 0x527448, flatShading: true, shadowSide: THREE.BackSide }), 250
);
trees.castShadow = true;
trees.receiveShadow = true;
const transform = new THREE.Object3D();
for (let i = 0; i < trees.count; i++) {
  const angle = hash(i, 1, 1937) * Math.PI * 2, radius = 30 + hash(i, 2, 1937) * 60;
  transform.position.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
  transform.scale.setScalar(0.65 + hash(i, 3, 1937) * 0.8);
  transform.updateMatrix();
  trees.setMatrixAt(i, transform.matrix);
}
scene.add(trees);

async function initialize(): Promise<void> {
  if (mode !== 'webgl' && mode !== 'webgpu') throw new Error(`Unknown renderer: ${mode}`);
  let renderer: THREE.WebGLRenderer | WebGPURenderer;
  let backend: string;
  let failed = false;
  const fail = (message: string): void => {
    failed = true;
    start.disabled = true;
    status.textContent = `Renderer experiment failed: ${message}`;
    console.error(status.textContent);
  };
  if (mode === 'webgpu') {
    const gpu = new WebGPURenderer({ antialias: false, alpha: false, powerPreference: 'low-power' });
    await gpu.init();
    gpu.onDeviceLost = info => fail(`${info.api} device lost: ${info.message}`);
    backend = 'isWebGPUBackend' in gpu.backend ? 'WebGPU' : 'WebGL 2 fallback (WebGPU unavailable)';
    renderer = gpu;
  } else {
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'low-power' });
    backend = 'WebGL';
  }
  renderer.setPixelRatio(1);
  renderer.setSize(1280, 720, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  viewport.appendChild(renderer.domElement);
  status.textContent = `Active backend: ${backend}\nReady.`;
  start.disabled = false;

  let started = 0, last = 0, frames = 0, submission = 0, running = false;
  start.addEventListener('click', () => {
    if (document.hidden) {
      status.textContent = `Active backend: ${backend}\nKeep this tab visible to run the test.`;
      return;
    }
    running = true; started = 0; last = 0; frames = 0; submission = 0;
    start.disabled = true;
    status.textContent = `Active backend: ${backend}\nWarming up for 2 seconds…`;
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && running) {
      running = false;
      start.disabled = false;
      status.textContent = `Active backend: ${backend}\nTest interrupted because the tab was hidden.`;
    }
  });
  function frame(now: number): void {
    if (failed) return;
    const before = performance.now();
    try {
      renderer.render(scene, camera);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
      return;
    }
    const duration = performance.now() - before;
    requestAnimationFrame(frame);
    if (!running) return;
    if (!started) started = now;
    if (now - started < 2000) return;
    if (!last) {
      last = now;
      status.textContent = `Active backend: ${backend}\nMeasuring for 10 seconds…`;
      return;
    }
    frames++;
    submission += duration;
    const elapsed = now - last;
    if (elapsed < 10000) return;
    running = false;
    start.disabled = false;
    status.textContent = `Active backend: ${backend}\n${(frames * 1000 / elapsed).toFixed(1)} frames/s over ${(elapsed / 1000).toFixed(1)} s\nMean CPU render submission: ${(submission / frames).toFixed(2)} ms/frame (not GPU time).`;
  }
  requestAnimationFrame(frame);
}

initialize().catch(error => {
  console.error('Renderer experiment failed:', error);
  status.textContent = `Renderer initialization failed: ${error instanceof Error ? error.message : String(error)}`;
});
