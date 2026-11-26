import * as THREE from 'three';
import { NOISE_GLSL, noiseTexture } from './surface-noise';

export type SurfaceKind = 'stone' | 'wood' | 'glass' | 'vegetation' | 'cloud';
type Options = THREE.MeshLambertMaterialParameters;
type Factory = (options: Options, kind: SurfaceKind) => THREE.Material;

const settings: Record<SurfaceKind, [number, number]> = {
  stone: [0.19, 0.16], wood: [0.11, 0.12], glass: [0.06, 0.05], vegetation: [0.09, 0.09], cloud: [0.02, 0.06]
};
let gpuFactory: Factory | undefined;
const refreshShared: (() => void)[] = [];

export function surfaceSettings(kind: SurfaceKind): [number, number] { return settings[kind]; }

export function createSurfaceMaterial(options: Options, kind: SurfaceKind): THREE.Material {
  let material: THREE.Material;
  if (gpuFactory) material = gpuFactory(options, kind);
  else {
    material = new THREE.MeshLambertMaterial(options);
    addSurfaceShader(material, kind);
  }
  material.userData.surfaceKind = kind;
  return material;
}

export function addSurfaceShader(material: THREE.Material, kind: SurfaceKind): void {
  const [scale, strength] = settings[kind];
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.noiseMap = { value: noiseTexture() };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSurfaceWorld;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 surfacePosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          surfacePosition = instanceMatrix * surfacePosition;
        #endif
        vSurfaceWorld = (modelMatrix * surfacePosition).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSurfaceWorld;\n${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 surfaceAxes = pow(abs(normalize(cross(dFdx(vSurfaceWorld), dFdy(vSurfaceWorld)))), vec3(4.0));
        surfaceAxes /= surfaceAxes.x + surfaceAxes.y + surfaceAxes.z + 1e-5;
        float surfaceNoise = tn(2, vSurfaceWorld.zy, ${scale}) * surfaceAxes.x
          + tn(2, vSurfaceWorld.xz, ${scale}) * surfaceAxes.y + tn(2, vSurfaceWorld.xy, ${scale}) * surfaceAxes.z;
        diffuseColor.rgb *= 1.0 + (surfaceNoise - 0.5) * ${strength};`);
  };
  material.customProgramCacheKey = () => `${previousKey()}-surface-${kind}`;
}

export function sharedSurfaceMaterial(options: Options, kind: SurfaceKind, assign: (material: THREE.Material) => void): void {
  let current = createSurfaceMaterial(options, kind);
  current.userData.shared = true;
  assign(current);
  refreshShared.push(() => {
    const next = createSurfaceMaterial(options, kind);
    next.userData.shared = true;
    current.dispose();
    current = next;
    assign(current);
  });
}

export function setGpuSurfaceFactory(factory: Factory): void {
  gpuFactory = factory;
  refreshShared.forEach(refresh => refresh());
}
