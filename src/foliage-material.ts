import * as THREE from 'three';

// Shared wind clock, advanced once per frame by the render loop.
export const windTime = { value: 0 };

type Options = { fadeStart: number; fadeEnd: number; wind: number };

// Instanced foliage shrinks toward its base between fadeStart and fadeEnd metres from the camera, so cells loaded
// around the player never pop in or out. The optional wind bends the upper part of each instance, weighted by its height.
export function foliageShader(material: THREE.Material, { fadeStart, fadeEnd, wind }: Options): void {
  material.onBeforeCompile = shader => {
    shader.uniforms.windTime = windTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float windTime;')
      .replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
        vec3 anchor = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        transformed *= 1.0 - smoothstep(${fadeStart.toFixed(1)}, ${fadeEnd.toFixed(1)}, distance(anchor.xz, cameraPosition.xz));
        ${wind > 0 ? `
        float gust = sin(windTime * 1.6 + anchor.x * 0.35 + anchor.z * 0.27) + 0.4 * sin(windTime * 2.9 + anchor.x * 0.9 + anchor.z * 0.4);
        transformed.x += gust * transformed.y * ${wind.toFixed(2)};
        transformed.z += cos(windTime * 1.3 + anchor.z * 0.3) * transformed.y * ${(wind * 0.4).toFixed(2)};` : ''}`);
  };
  material.customProgramCacheKey = () => `foliage-${fadeStart}-${fadeEnd}-${wind}`;
}
