import * as THREE from 'three';
import { addSurfaceShader } from './surface-material';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { hash } from './geo';
import type { LandcoverKind } from './landcover';

// Time of day is a fraction of a day: 0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset.
export const DAY_SECONDS = 720;
export const START_TIME = 0.6;

type Key = { t: number; top: number; horizon: number; sun: number; sunI: number; hemiSky: number; hemiGround: number; hemiI: number; cloud: number };
// Warm, hazy stylized palette (sRGB); the sky horizon doubles as the fog color.
const KEYS: Key[] = [
  { t: 0.00, top: 0x050a1e, horizon: 0x1b2846, sun: 0xffb277, sunI: 2.0, hemiSky: 0x33447a, hemiGround: 0x1a1d30, hemiI: 0.75, cloud: 0x2c3556 },
  { t: 0.20, top: 0x172043, horizon: 0x3c3f6e, sun: 0xffa56b, sunI: 2.0, hemiSky: 0x3b4a82, hemiGround: 0x23233a, hemiI: 0.8, cloud: 0x4a4a7c },
  { t: 0.26, top: 0x5c76b4, horizon: 0xf6a883, sun: 0xffb074, sunI: 2.0, hemiSky: 0xd2a79a, hemiGround: 0x6d5047, hemiI: 1.0, cloud: 0xffb89d },
  { t: 0.34, top: 0x4f9bd6, horizon: 0xf3d5c4, sun: 0xffd9a3, sunI: 2.6, hemiSky: 0xe6d3b9, hemiGround: 0x8a6b55, hemiI: 1.15, cloud: 0xfff0e8 },
  { t: 0.50, top: 0x3f9bd4, horizon: 0xe9e0e2, sun: 0xfff1d6, sunI: 2.9, hemiSky: 0xe8e2d2, hemiGround: 0x8f7358, hemiI: 1.2, cloud: 0xffffff },
  { t: 0.66, top: 0x4f93cf, horizon: 0xf3cdb4, sun: 0xffc67c, sunI: 2.7, hemiSky: 0xedd0ae, hemiGround: 0x8c6249, hemiI: 1.15, cloud: 0xffe6da },
  { t: 0.75, top: 0x5750a0, horizon: 0xf2926c, sun: 0xff8c57, sunI: 2.1, hemiSky: 0xd6a28f, hemiGround: 0x5e4442, hemiI: 1.0, cloud: 0xffa98a },
  { t: 0.81, top: 0x2c326c, horizon: 0xa95b80, sun: 0xff7a5a, sunI: 2.0, hemiSky: 0x7c6a9c, hemiGround: 0x2f2a42, hemiI: 0.85, cloud: 0xa4608f },
  { t: 0.90, top: 0x070d26, horizon: 0x1d2a4a, sun: 0xff7a5a, sunI: 2.0, hemiSky: 0x33447a, hemiGround: 0x1a1d30, hemiI: 0.75, cloud: 0x2f3a5e },
  { t: 1.00, top: 0x050a1e, horizon: 0x1b2846, sun: 0xffb277, sunI: 2.0, hemiSky: 0x33447a, hemiGround: 0x1a1d30, hemiI: 0.75, cloud: 0x2c3556 }
];
const MOON_COLOR = new THREE.Color(0x8aa0e6);
const FOREST_HAZE = new THREE.Color(0xc3cfcc), SAND_HAZE = new THREE.Color(0xf1d6ae);
const MIRROR_SKY = new THREE.Color(0x26366e), MIRROR_HORIZON = new THREE.Color(0x8497c9);

export type Atmosphere = {
  top: THREE.Color; horizon: THREE.Color; sunColor: THREE.Color; hemiSky: THREE.Color; hemiGround: THREE.Color; cloud: THREE.Color;
  sunIntensity: number; moonIntensity: number; hemiIntensity: number;
  sunDirection: THREE.Vector3; moonDirection: THREE.Vector3;
  elevation: number; night: number;
};

export type SkyUniforms = {
  topColor: THREE.IUniform<THREE.Color>; horizonColor: THREE.IUniform<THREE.Color>; sunColor: THREE.IUniform<THREE.Color>;
  sunDirection: THREE.IUniform<THREE.Vector3>; moonDirection: THREE.IUniform<THREE.Vector3>;
  night: THREE.IUniform<number>; glow: THREE.IUniform<number>;
};

export function createAtmosphere(): Atmosphere {
  return {
    top: new THREE.Color(), horizon: new THREE.Color(), sunColor: new THREE.Color(), hemiSky: new THREE.Color(), hemiGround: new THREE.Color(), cloud: new THREE.Color(),
    sunIntensity: 0, moonIntensity: 0, hemiIntensity: 0, sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3(), elevation: 0, night: 0
  };
}

const scratch = new THREE.Color();
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
function mix(out: THREE.Color, a: number, b: number, u: number): void {
  out.set(a).lerp(scratch.set(b), u);
}

export function atmosphereAt(time: number, out: Atmosphere = createAtmosphere()): Atmosphere {
  const t = ((time % 1) + 1) % 1;
  let index = 0;
  while (index < KEYS.length - 2 && t >= KEYS[index + 1].t) index++;
  const a = KEYS[index], b = KEYS[index + 1];
  const raw = (t - a.t) / (b.t - a.t), u = raw * raw * (3 - 2 * raw);
  mix(out.top, a.top, b.top, u);
  mix(out.horizon, a.horizon, b.horizon, u);
  mix(out.sunColor, a.sun, b.sun, u);
  mix(out.hemiSky, a.hemiSky, b.hemiSky, u);
  mix(out.hemiGround, a.hemiGround, b.hemiGround, u);
  mix(out.cloud, a.cloud, b.cloud, u);
  out.hemiIntensity = a.hemiI + (b.hemiI - a.hemiI) * u;
  const angle = (t - 0.25) * Math.PI * 2;
  out.sunDirection.set(Math.cos(angle), Math.sin(angle), 0.35).normalize();
  out.moonDirection.copy(out.sunDirection).negate();
  out.elevation = out.sunDirection.y;
  out.night = smoothstep(0.08, -0.12, out.elevation);
  const sunI = a.sunI + (b.sunI - a.sunI) * u;
  out.sunIntensity = sunI * smoothstep(-0.03, 0.14, out.elevation);
  out.moonIntensity = 0.6 * out.night;
  return out;
}

export function formatTime(time: number): string {
  const minutes = Math.floor((((time % 1) + 1) % 1) * 1440);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

const skyVertex = /* glsl */`
varying vec3 vDirection;
void main() {
  vDirection = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const skyFragment = /* glsl */`
uniform vec3 topColor;
uniform vec3 horizonColor;
uniform vec3 sunColor;
uniform vec3 sunDirection;
uniform vec3 moonDirection;
uniform float night;
uniform float glow;
varying vec3 vDirection;
float hash31(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
void main() {
  vec3 dir = normalize(vDirection);
  float h = max(dir.y, 0.0);
  vec3 color = mix(horizonColor, topColor, pow(h, 0.5));
  float s = max(dot(dir, sunDirection), 0.0);
  float horizonBand = exp(-h * 7.0);
  color += sunColor * (pow(s, 5.0) * 0.28 * horizonBand + pow(s, 24.0) * 0.30 + pow(s, 400.0) * 0.55) * glow;
  color += sunColor * smoothstep(0.9988, 0.9993, s) * glow;
  float m = max(dot(dir, moonDirection), 0.0);
  color += vec3(0.72, 0.8, 1.0) * (smoothstep(0.9993, 0.9996, m) + pow(m, 60.0) * 0.12) * night * step(0.0, dir.y);
  vec3 cell = floor(dir * 70.0);
  float r = hash31(cell);
  float star = step(0.975, r) * smoothstep(0.4, 0.0, length(fract(dir * 70.0) - 0.5));
  color += vec3(0.9, 0.93, 1.0) * star * night * smoothstep(0.04, 0.3, dir.y);
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}`;

function cloudGeometry(seed: number, retainNormals: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const blobs = 4 + (seed % 3);
  for (let i = 0; i < blobs; i++) {
    const blob = new THREE.IcosahedronGeometry(1, 1);
    const r = (salt: number) => hash(seed * 17 + i, salt, 4001);
    const size = 0.55 + r(1) * 0.45;
    blob.scale(size * 1.3, size * 0.38, size);
    blob.translate((i / (blobs - 1) - 0.5) * 2.1 + (r(2) - 0.5) * 0.3, (r(3) - 0.4) * 0.12, (r(4) - 0.5) * 0.7);
    parts.push(blob);
  }
  const merged = mergeGeometries(parts);
  parts.forEach(part => part.dispose());
  if (!merged) throw new Error('Could not create cloud geometry');
  merged.computeVertexNormals();
  // Faceted top-lit shading baked into vertex colors keeps clouds unlit and cheap.
  const normals = merged.getAttribute('normal'), colors = new Float32Array(normals.count * 3);
  const lit = new THREE.Color(0xffffff), shade = new THREE.Color(0xc9b4c8);
  for (let i = 0; i < normals.count; i += 3) {
    const ny = (normals.getY(i) + normals.getY(i + 1) + normals.getY(i + 2)) / 3;
    scratch.copy(shade).lerp(lit, Math.max(0, Math.min(1, 0.45 + ny * 0.7)));
    for (let k = 0; k < 3; k++) { colors[(i + k) * 3] = scratch.r; colors[(i + k) * 3 + 1] = scratch.g; colors[(i + k) * 3 + 2] = scratch.b; }
  }
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (!retainNormals) merged.deleteAttribute('normal');
  return merged;
}

const CLOUD_COUNT = 30, CLOUD_RANGE = 2400;

export class Sky {
  readonly state = createAtmosphere();
  shadowsEnabled = true;
  private readonly dome: THREE.Mesh;
  private readonly uniforms: SkyUniforms;
  private readonly clouds: THREE.InstancedMesh[] = [];
  private readonly cloudMaterial: THREE.Material & { color: THREE.Color };
  private readonly cloudData: { x: number; z: number; altitude: number; scale: number; stretch: number; rotation: number; speed: number; mesh: number; index: number }[] = [];
  private readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  private readonly moon = new THREE.DirectionalLight(MOON_COLOR, 0);
  private readonly hemisphere = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  private readonly transform = new THREE.Object3D();
  private forestHaze = 0;
  private sandHaze = 0;
  private mirrorHaze = 0;
  private lastElapsed?: number;

  constructor(private readonly scene: THREE.Scene, gpuSky?: (uniforms: SkyUniforms) => THREE.Material,
    gpuCloud?: () => THREE.Material & { color: THREE.Color }) {
    this.cloudMaterial = gpuCloud ? gpuCloud() : new THREE.MeshBasicMaterial({ vertexColors: true, fog: true });
    if (!gpuCloud) addSurfaceShader(this.cloudMaterial, 'cloud');
    this.uniforms = {
      topColor: { value: new THREE.Color() }, horizonColor: { value: new THREE.Color() }, sunColor: { value: new THREE.Color() },
      sunDirection: { value: new THREE.Vector3() }, moonDirection: { value: new THREE.Vector3() }, night: { value: 0 }, glow: { value: 1 }
    };
    const material = gpuSky ? gpuSky(this.uniforms) : new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: skyVertex, fragmentShader: skyFragment, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1000, 24, 16), material);
    this.dome.name = 'sky-dome';
    this.dome.renderOrder = -1000;
    this.dome.frustumCulled = false;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.camera.left = -85;
    this.sun.shadow.camera.right = 85;
    this.sun.shadow.camera.top = 85;
    this.sun.shadow.camera.bottom = -85;
    this.sun.shadow.camera.near = 0.5;
    this.sun.shadow.camera.far = 400;
    this.sun.shadow.camera.updateProjectionMatrix();
    this.sun.shadow.bias = -0.00015;
    this.sun.shadow.normalBias = 0.05;
    scene.add(this.dome, this.hemisphere, this.sun, this.sun.target, this.moon);
    scene.fog = new THREE.Fog(0xffffff, 160, 1000);
    const variants = [0, 1, 2].map(seed => cloudGeometry(seed, !!gpuSky));
    const counts = [0, 0, 0];
    for (let i = 0; i < CLOUD_COUNT; i++) counts[i % 3]++;
    const next = [0, 0, 0];
    for (let i = 0; i < CLOUD_COUNT; i++) {
      const mesh = i % 3, r = (salt: number) => hash(i, salt, 4101);
      this.cloudData.push({
        x: r(1) * CLOUD_RANGE, z: r(2) * CLOUD_RANGE, altitude: 170 + r(3) * 150, scale: 70 + r(4) * 110,
        stretch: 0.8 + r(5) * 0.8, rotation: r(6) * Math.PI, speed: 3 + r(7) * 3, mesh, index: next[mesh]++
      });
    }
    variants.forEach((geometry, mesh) => {
      const clouds = new THREE.InstancedMesh(geometry, this.cloudMaterial, counts[mesh]);
      clouds.name = 'clouds';
      clouds.frustumCulled = false;
      this.clouds.push(clouds);
      scene.add(clouds);
    });
  }

  update(time: number, camera: THREE.Camera, elapsed: number, landcover?: LandcoverKind, mirror = false): void {
    const a = atmosphereAt(time, this.state);
    const dt = this.lastElapsed === undefined ? 0 : Math.max(0, Math.min(1, elapsed - this.lastElapsed));
    this.lastElapsed = elapsed;
    const blend = 1 - Math.exp(-dt / 4);
    this.forestHaze += ((landcover === 'forest' ? 1 : 0) - this.forestHaze) * blend;
    this.sandHaze += ((landcover === 'sand' ? 1 : 0) - this.sandHaze) * blend;
    this.mirrorHaze += ((mirror ? 1 : 0) - this.mirrorHaze) * blend;
    const position = camera.position;
    this.dome.position.copy(position);
    this.uniforms.topColor.value.copy(a.top);
    this.uniforms.topColor.value.lerp(MIRROR_SKY, this.mirrorHaze * 0.35);
    this.uniforms.horizonColor.value.copy(a.horizon);
    this.uniforms.horizonColor.value.lerp(FOREST_HAZE, this.forestHaze * 0.1 * (1 - a.night));
    this.uniforms.horizonColor.value.lerp(SAND_HAZE, this.sandHaze * 0.12 * (1 - a.night));
    this.uniforms.horizonColor.value.lerp(MIRROR_HORIZON, this.mirrorHaze * 0.22 * (1 - a.night));
    this.uniforms.sunColor.value.copy(a.sunColor);
    this.uniforms.sunDirection.value.copy(a.sunDirection);
    this.uniforms.moonDirection.value.copy(a.moonDirection);
    this.uniforms.night.value = a.night;
    this.uniforms.glow.value = smoothstep(-0.12, 0.05, a.elevation);
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(this.uniforms.horizonColor.value);
    fog.near = 160 - this.forestHaze * 35 - this.sandHaze * 15;
    fog.far = 1000 - this.forestHaze * 180 - this.sandHaze * 60;
    this.hemisphere.color.copy(a.hemiSky);
    this.hemisphere.groundColor.copy(a.hemiGround);
    this.hemisphere.intensity = a.hemiIntensity;
    this.sun.color.copy(a.sunColor);
    this.sun.intensity = a.sunIntensity;
    this.sun.castShadow = this.shadowsEnabled && a.sunIntensity > 0.02;
    this.sun.target.position.copy(position);
    this.sun.position.copy(position).addScaledVector(a.sunDirection, 180);
    this.moon.intensity = a.moonIntensity;
    this.moon.position.copy(a.moonDirection).multiplyScalar(100);
    this.cloudMaterial.color.copy(a.cloud);
    for (const cloud of this.cloudData) {
      const wrap = (value: number, center: number) => ((value - center + CLOUD_RANGE / 2) % CLOUD_RANGE + CLOUD_RANGE) % CLOUD_RANGE - CLOUD_RANGE / 2 + center;
      this.transform.position.set(wrap(cloud.x + elapsed * cloud.speed, position.x), position.y + cloud.altitude, wrap(cloud.z + elapsed * cloud.speed * 0.3, position.z));
      this.transform.rotation.set(0, cloud.rotation, 0);
      this.transform.scale.set(cloud.scale * cloud.stretch, cloud.scale * 0.5, cloud.scale);
      this.transform.updateMatrix();
      this.clouds[cloud.mesh].setMatrixAt(cloud.index, this.transform.matrix);
    }
    for (const clouds of this.clouds) clouds.instanceMatrix.needsUpdate = true;
  }
}
