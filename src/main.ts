import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { World, setWorldSurfaceMaterials } from './world';
import { setGrassMaterial } from './grass';
import { setNatureMaterials } from './nature';
import { setGpuSurfaceFactory } from './surface-material';
import { flightDelta } from './flight';
import { DAY_SECONDS, formatTime, Sky, START_TIME, type SkyUniforms } from './atmosphere';
import { windTime } from './foliage-material';
import { ConstructionError, Constructions, nearestSide, type ConstructionPlan, type ConstructionTool } from './construction';
import { ConstructionPreview } from './construction-preview';
import { OsmConstructions } from './osm-construction';
import { UpperFloors } from './upper-floors';
import './style.css';

function required<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element ${selector}`);
  return element;
}

async function start(): Promise<void> {
const viewport = required<HTMLDivElement>('#viewport');
const status = required<HTMLParagraphElement>('#status');
const mode = required<HTMLParagraphElement>('#mode');
const lookStatus = required<HTMLParagraphElement>('#look-status');
const retry = required<HTMLButtonElement>('#retry');
const enter = required<HTMLButtonElement>('#enter');
const clockLabel = required<HTMLParagraphElement>('#clock');
const rendererLabel = required<HTMLParagraphElement>('#renderer-status');
const shadowLabel = required<HTMLParagraphElement>('#shadow-status');
const buildStatus = required<HTMLParagraphElement>('#build-status');
const scene = new THREE.Scene();
const requestedGpu = new URLSearchParams(location.search).get('renderer') !== 'webgl';
let gpuActive = false;
let gpuLost = false;
let gpuSky: ((uniforms: SkyUniforms) => THREE.Material) | undefined;
let gpuCloud: (() => THREE.Material & { color: THREE.Color }) | undefined;
let renderer: THREE.WebGLRenderer | WebGPURenderer;
if (requestedGpu) {
  let candidate: WebGPURenderer | undefined;
  try {
    const { WebGPURenderer, DirectionalLight, HemisphereLight } = await import('three/webgpu');
    if (DirectionalLight !== THREE.DirectionalLight || HemisphereLight !== THREE.HemisphereLight) {
      throw new Error('Three.js modules are inconsistent. Stop and restart the development server, then reload the page.');
    }
    candidate = new WebGPURenderer({ antialias: false, alpha: false, powerPreference: 'low-power' });
    await candidate.init();
    if ('isWebGPUBackend' in candidate.backend) {
      gpuSky = (await import('./gpu-sky')).createGpuSky;
      gpuActive = true;
      renderer = candidate;
      candidate.onDeviceLost = info => {
        gpuLost = true;
        console.error('WebGPU device lost:', info);
        rendererLabel.textContent = `WebGPU device lost: ${info.message}. Reload with ?renderer=webgl to use WebGL.`;
      };
    } else {
      candidate.dispose();
      rendererLabel.textContent = 'WebGPU unavailable; using the original WebGL renderer.';
      renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'low-power' });
    }
  } catch (error) {
    console.error('WebGPU initialization failed:', error);
    candidate?.dispose();
    rendererLabel.textContent = `WebGPU initialization failed; using WebGL: ${error instanceof Error ? error.message : String(error)}`;
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'low-power' });
  }
} else {
  rendererLabel.textContent = 'Renderer: WebGL';
  renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'low-power' });
}
if (gpuActive) {
  const { createGpuTerrainMaterial, createGpuLinearMaterial, createGpuFoliageMaterial, createGpuSurfaceMaterial, createGpuCloudMaterial } = await import('./gpu-materials');
  gpuCloud = createGpuCloudMaterial;
  setGpuSurfaceFactory(createGpuSurfaceMaterial);
  setWorldSurfaceMaterials(createGpuTerrainMaterial(), {
    road: createGpuLinearMaterial('road'), path: createGpuLinearMaterial('path'), water: createGpuLinearMaterial('water')
  });
  setGrassMaterial(createGpuFoliageMaterial({ fadeStart: 32, fadeEnd: 46, wind: 0.35, side: THREE.DoubleSide }));
  setNatureMaterials(
    createGpuFoliageMaterial({ fadeStart: 38, fadeEnd: 56, wind: 0 }),
    createGpuFoliageMaterial({ fadeStart: 38, fadeEnd: 56, wind: 0.2, side: THREE.DoubleSide })
  );
  rendererLabel.textContent = 'Renderer: WebGPU (experimental).';
}
const sky = new Sky(scene, gpuSky, gpuCloud);
let timeOfDay = START_TIME;
const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 1200);
camera.rotation.order = 'YXZ';
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
viewport.appendChild(renderer.domElement);

let world: World;
let spawned = false;
let flying = false;
let controls: 'inactive' | 'locked' | 'drag' = 'inactive';
let dragPosition: { x: number; y: number } | undefined;
let upperFloors: UpperFloors | undefined;
const keys = new Set<string>();
function refresh(): void {
  const state = world.status();
  status.textContent = `${state.text}${upperFloors?.warning ? `\n${upperFloors.warning}` : ''}`;
  retry.hidden = !state.hasErrors;
}
let osmConstructions: OsmConstructions;
let osmStorageError = '';
try {
  osmConstructions = new OsmConstructions(window.localStorage);
} catch (error) {
  console.error('OSM construction storage unavailable:', error);
  osmStorageError = `OSM construction disabled: ${error instanceof Error ? error.message : String(error)}`;
  osmConstructions = new OsmConstructions();
}
world = new World(scene, refresh, undefined, osmConstructions);
world.update(0, 0);
let constructions: Constructions | undefined;
try {
  constructions = new Constructions(scene, window.localStorage);
} catch (error) {
  console.error('Construction storage unavailable:', error);
  buildStatus.textContent = `Construction disabled: ${error instanceof Error ? error.message : String(error)}`;
}
if (osmStorageError) buildStatus.textContent = osmStorageError;
try {
  upperFloors = new UpperFloors(scene, window.localStorage);
} catch (error) {
  console.error('Upper-floor storage unavailable:', error);
  buildStatus.textContent = `Upper-floor construction disabled: ${error instanceof Error ? error.message : String(error)}`;
}
let buildTool: ConstructionTool = 'wall';
const buildTools: ConstructionTool[] = ['slab', 'wall', 'door', 'window', 'floor', 'stairs'];
const buildRay = new THREE.Raycaster();
const preview = new ConstructionPreview(scene);
let nextPreview = 0;
let previewMessage = '';
let dragged = false;

function resize(): void {
  camera.aspect = viewport.clientWidth / viewport.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(viewport.clientWidth, viewport.clientHeight);
}
new ResizeObserver(resize).observe(viewport);
resize();

function useDragControls(error: unknown): void {
  console.warn('Mouse capture unavailable; using drag-to-look.', error);
  controls = 'drag';
  document.body.classList.add('playing');
  lookStatus.textContent = 'Mouse capture unavailable: hold the left mouse button and drag to look. Esc exits.';
}
enter.addEventListener('click', () => {
  if (!renderer.domElement.requestPointerLock) {
    useDragControls(new Error('Pointer Lock API is unavailable'));
    return;
  }
  void renderer.domElement.requestPointerLock().catch(useDragControls);
});
retry.addEventListener('click', () => world.retry());
document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === renderer.domElement;
  if (locked) {
    controls = 'locked';
    document.body.classList.add('playing');
    lookStatus.textContent = 'Mouse to look · Esc to release';
  } else if (controls === 'locked') {
    controls = 'inactive';
    document.body.classList.remove('playing');
    keys.clear();
  }
});
renderer.domElement.addEventListener('mousedown', event => {
  if (controls !== 'drag' || event.button !== 0) return;
  dragPosition = { x: event.clientX, y: event.clientY };
  dragged = false;
  event.preventDefault();
});
window.addEventListener('mouseup', () => { dragPosition = undefined; });
document.addEventListener('mousemove', event => {
  let dx: number, dy: number;
  if (controls === 'locked' && document.pointerLockElement === renderer.domElement) {
    dx = event.movementX; dy = event.movementY;
  } else if (controls === 'drag' && dragPosition) {
    dx = event.clientX - dragPosition.x; dy = event.clientY - dragPosition.y;
    if (dx || dy) dragged = true;
    dragPosition = { x: event.clientX, y: event.clientY };
  } else return;
  camera.rotation.y -= dx * 0.002;
  camera.rotation.x = Math.max(-1.45, Math.min(1.45, camera.rotation.x - dy * 0.002));
});
function constructionPlan(): ConstructionPlan {
  if (!constructions) throw new ConstructionError('Construction storage is unavailable.');
  camera.updateMatrixWorld(true);
  buildRay.setFromCamera(new THREE.Vector2(0, 0), camera);
  buildRay.far = 10;
  const target = world.constructionTarget(buildRay);
  const selected = constructions.intersect(buildRay);
  const upper = upperFloors?.intersect(buildRay);
  if (upper && (!target || upper.distance < target.distance) && (!selected || upper.distance < selected.distance)) {
    if (buildTool === 'slab') throw new ConstructionError('Select a wall, floor or stairs for an upper level.');
    return upperFloors!.plan(upper.source, upper.level, buildTool, upper.point,
      { x: camera.position.x, z: camera.position.z, foot: camera.position.y - 1.7 }, upper.edge);
  }
  if (selected && (!target || selected.distance < target.distance)) {
    if (buildTool === 'floor' || buildTool === 'stairs') {
      if (!upperFloors) throw new ConstructionError('Upper-floor storage is unavailable.');
      const source = constructions.floorSource(selected.building);
      if (!source) throw new Error('Construction selection is out of sync');
      return upperFloors.plan(source, 0, buildTool, selected.point);
    }
    if (buildTool === 'slab') throw new ConstructionError('Choose wall, door or window to edit this construction.');
    return constructions.planEdit(selected.building, nearestSide(selected.building, selected.point.x, selected.point.z),
      buildTool, camera.position.x, camera.position.z);
  }
  if (buildTool === 'floor' || buildTool === 'stairs') {
    if (!upperFloors) throw new ConstructionError('Upper-floor storage is unavailable.');
    const source = target && world.floorSourceFromHit(target);
    if (!source || !target) throw new ConstructionError('Aim at a building slab or upper floor.');
    return upperFloors.plan(source, 0, buildTool, target.point);
  }
  const osmPlan = target && world.planOsmConstruction(target, buildTool, camera.position.x, camera.position.z);
  if (osmPlan) return osmPlan;
  if (!target || buildTool !== 'slab') throw new ConstructionError('Aim at a nearby slab or wall.');
  const x = Math.round(target.point.x * 100) / 100, z = Math.round(target.point.z * 100) / 100;
  return constructions.planCreate(x, z, world.constructionElevation(x, z));
}

renderer.domElement.addEventListener('click', event => {
  if (!constructions || !spawned || controls === 'inactive' || event.button !== 0 || (controls === 'drag' && dragged)) return;
  try {
    preview.clear();
    scene.updateMatrixWorld(true);
    const plan = constructionPlan();
    plan.commit();
    constructions.sync(camera.position.x, camera.position.z, (x, z) => world.canFly(x, z));
    buildStatus.textContent = `${osmStorageError ? `${osmStorageError} ` : ''}Build: ${buildTool} saved locally.`;
    previewMessage = '';
    nextPreview = 0;
  } catch (error) {
    console.error('Construction:', error);
    buildStatus.textContent = `Build: ${error instanceof Error ? error.message : String(error)}`;
  }
});
window.addEventListener('keydown', event => {
  if (controls !== 'inactive' && !event.repeat && /^Digit[1-6]$/.test(event.code)) {
    buildTool = buildTools[Number(event.code.slice(-1)) - 1];
    if (constructions) buildStatus.textContent = `${osmStorageError ? `${osmStorageError} ` : ''}Build: ${buildTool} selected. Click within reach.`;
    previewMessage = '';
    nextPreview = 0;
    event.preventDefault();
    return;
  }
  if (event.code === 'KeyT' && !event.repeat && controls !== 'inactive') {
    timeOfDay += 1 / 24;
    return;
  }
  if (event.code === 'KeyH' && !event.repeat && controls !== 'inactive') {
    sky.shadowsEnabled = !sky.shadowsEnabled;
    shadowLabel.textContent = `Sun shadows ${sky.shadowsEnabled ? 'on' : 'off'} · H to toggle`;
    event.preventDefault();
    return;
  }
  if (event.code === 'Escape' && controls === 'drag') {
    controls = 'inactive';
    dragPosition = undefined;
    keys.clear();
    document.body.classList.remove('playing');
    lookStatus.textContent = '';
    event.preventDefault();
    return;
  }
  if (event.code === 'KeyF' && !event.repeat && spawned && controls !== 'inactive') {
    if (flying) {
      if (!world.canWalk(camera.position.x, camera.position.z) || constructions?.collides(camera.position.x, camera.position.z)) {
        mode.textContent = 'Cannot land here. Move above clear, validated ground.';
        return;
      }
      flying = false;
      const terrain = world.playerGround(camera.position.x, camera.position.z);
      const slab = constructions?.floor(camera.position.x, camera.position.z);
      if (terrain !== undefined) camera.position.y = Math.max(terrain, slab ?? terrain) + 1.7;
      mode.textContent = 'Walk mode · F to fly';
    } else {
      const ground = world.ground(camera.position.x, camera.position.z);
      if (ground === undefined) {
        mode.textContent = 'Cannot fly until local terrain is loaded.';
        return;
      }
      world.leaveCave();
      camera.position.y = Math.max(camera.position.y, ground + 20);
      flying = true;
      mode.textContent = 'Flight · ← → move sideways · ↑ ↓ altitude · W/Z and S forward/back · F to land';
    }
    keys.clear();
    event.preventDefault();
  }
  if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.code)) {
    if (controls !== 'inactive') {
      keys.add(event.code);
      event.preventDefault();
    }
  }
});
window.addEventListener('keyup', event => keys.delete(event.code));
window.addEventListener('blur', () => { keys.clear(); dragPosition = undefined; });

const clock = new THREE.Clock();
function animate(): void {
  if (gpuLost) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  timeOfDay = (timeOfDay + dt / DAY_SECONDS) % 1;
  const label = formatTime(timeOfDay);
  if (clockLabel.dataset.time !== label) {
    clockLabel.dataset.time = label;
    clockLabel.textContent = `Time ${label} · T to skip an hour`;
  }
  sky.update(timeOfDay, camera, clock.elapsedTime);
  windTime.value = clock.elapsedTime;
  constructions?.sync(camera.position.x, camera.position.z, (x, z) => world.canFly(x, z));
  if (upperFloors) {
    const previousWarning = upperFloors.warning;
    world.tick();
    upperFloors.sync((id, x, z) => id.startsWith('osm:')
      ? world.resolveFloorSource(id, x, z) : constructions?.resolveFloorSource(id), world.floorSourcesNear(),
    { x: camera.position.x, y: camera.position.y, z: camera.position.z });
    if (upperFloors.warning !== previousWarning) refresh();
  } else world.tick();
  const terrainGround = flying ? world.ground(camera.position.x, camera.position.z) : world.playerGround(camera.position.x, camera.position.z);
  const floor = flying ? undefined : constructions?.floor(camera.position.x, camera.position.z);
  const ground = terrainGround === undefined || floor === undefined ? terrainGround : Math.max(terrainGround, floor);
  if (ground !== undefined) {
    if (flying) camera.position.y = Math.max(camera.position.y, ground + 2);
    else if (!spawned) camera.position.y = ground + 1.7;
    else {
      const height = upperFloors && !world.inCave()
        ? upperFloors.walkHeight(camera.position.x, camera.position.z, camera.position.y - 1.7, ground) : ground;
      if (height !== undefined) camera.position.y = height + 1.7;
    }
  }
  if (!spawned && world.canWalk(0, 0) && !constructions?.collides(0, 0)) spawned = true;
  if (!spawned && world.collisionReady()) {
    for (let radius = 4; radius <= 120 && !spawned; radius += 4) {
      for (let angle = 0; angle < Math.PI * 2; angle += Math.PI / 8) {
        const x = Math.cos(angle) * radius, z = Math.sin(angle) * radius;
        if (!constructions?.collides(x, z) && world.movePlayer(camera.position.x, camera.position.z, x, z)) {
          camera.position.x = x;
          camera.position.z = z;
          spawned = true;
          world.update(x, z);
          break;
        }
      }
    }
    if (!spawned) status.textContent = 'Could not find a safe spawn point near the starting location.';
  }
  if (spawned && controls !== 'inactive') {
    if (flying) {
      const delta = flightDelta(keys, camera.rotation.y, dt);
      const x = camera.position.x + delta.x, z = camera.position.z + delta.z;
      if (world.canFly(x, z)) {
        camera.position.x = x;
        camera.position.z = z;
        const surface = world.ground(x, z);
        if (surface !== undefined) camera.position.y = Math.max(surface + 2, camera.position.y + delta.y);
        if (delta.x || delta.z) world.update(x, z);
      }
    } else {
      const forward = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
      const sideways = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
      const length = Math.hypot(forward, sideways);
      if (length) {
        const yaw = camera.rotation.y, speed = 7 * dt / length;
        const x = camera.position.x + (sideways * Math.cos(yaw) - forward * Math.sin(yaw)) * speed;
        const z = camera.position.z + (-forward * Math.cos(yaw) - sideways * Math.sin(yaw)) * speed;
        const terrain = world.playerGround(x, z), slab = constructions?.floor(x, z);
        const base = terrain === undefined || slab === undefined ? terrain : Math.max(terrain, slab);
        const foot = base === undefined ? undefined : upperFloors && !world.inCave()
          ? upperFloors.walkHeight(x, z, camera.position.y - 1.7, base) : base;
        const wasInCave = world.inCave();
        if (foot !== undefined && !upperFloors?.collides(x, z, foot) && !constructions?.collides(x, z, foot) &&
            world.movePlayer(camera.position.x, camera.position.z, x, z, foot)) {
          camera.position.x = x;
          camera.position.z = z;
          const transitionedGround = wasInCave !== world.inCave() ? world.playerGround(x, z) : undefined;
          camera.position.y = (transitionedGround ?? foot) + 1.7;
          world.update(x, z);
        }
      }
    }
  }
  if (spawned && controls !== 'inactive' && performance.now() >= nextPreview) {
    nextPreview = performance.now() + 100;
    try {
      preview.show(constructionPlan());
      if (previewMessage) {
        buildStatus.textContent = `${osmStorageError ? `${osmStorageError} ` : ''}Build: ${buildTool} preview. Click to build.`;
        previewMessage = '';
      }
    } catch (error) {
      preview.clear();
      const message = error instanceof Error ? error.message : String(error);
      if (message !== previewMessage) {
        if (!(error instanceof ConstructionError)) console.error('Construction preview:', error);
        buildStatus.textContent = `Build: ${message}`;
        previewMessage = message;
      }
    }
  } else if (controls === 'inactive' || !spawned) {
    preview.clear();
  }
  try {
    renderer.render(scene, camera);
  } catch (error) {
    console.error('World rendering failed:', error);
    rendererLabel.textContent = `Rendering failed: ${error instanceof Error ? error.message : String(error)}.${gpuActive ? ' Reload with ?renderer=webgl to use WebGL.' : ''}`;
    return;
  }
  requestAnimationFrame(animate);
}
animate();
}

void start().catch(error => {
  console.error('World initialization failed:', error);
  const status = document.querySelector('#status');
  if (status) status.textContent = `World initialization failed: ${error instanceof Error ? error.message : String(error)}`;
});
