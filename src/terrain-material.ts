import * as THREE from 'three';
import { windTime } from './foliage-material';
import { NOISE_GLSL, noiseTexture } from './surface-noise';

const varyings = /* glsl */`
varying vec3 vTerrainPosition;
varying float vGrass;`;

// Per-pixel ground detail on top of the per-vertex colors (one vertex every ~14 m is far too coarse for any texture):
//  - grass is blotchy and two-toned, with fine light flecks;
//  - dirt patches with crisp, darker rims break up lawns;
//  - steep faces get crisp sedimentary bands whose thickness and tone vary by region;
//  - slow cloud shadows drift over everything.
// All noise comes from one shared 256² texture, so the whole shader costs about fifteen texture fetches.
const detail = /* glsl */`
  vec2 xz = vTerrainPosition.xz;
  vec3 faceNormal = normalize(cross(dFdx(vTerrainPosition), dFdy(vTerrainPosition)));
  float cliff = 1.0 - smoothstep(0.62, 0.9, abs(faceNormal.y));
  vec2 warped = xz + (vec2(tn(0, xz, 0.0016), tn(0, xz + 37.0, 0.0016)) - 0.5) * 60.0;

  float broad = tn(0, xz, 0.0017);
  float blotch = tn(2, warped, 0.0105);
  float flecks = tn(3, xz, 0.039) * tn(3, xz.yx + 91.0, 0.0277);
  vec3 lawn = diffuseColor.rgb;
  lawn *= mix(vec3(0.8, 0.88, 0.82), vec3(1.2, 1.14, 0.86), smoothstep(0.3, 0.7, blotch));
  lawn *= 0.88 + 0.24 * broad;
  lawn += lawn * 0.35 * smoothstep(0.32, 0.5, flecks);

  float patchField = tn(1, warped, 0.0104) * 0.65 + tn(2, warped, 0.0156) * 0.35;
  float dirt = smoothstep(0.585, 0.6, patchField) * vGrass * (1.0 - cliff);
  float rim = (smoothstep(0.58, 0.592, patchField) - smoothstep(0.6, 0.64, patchField)) * vGrass;
  vec3 soil = mix(vec3(0.3, 0.15, 0.065), diffuseColor.rgb * 0.55, 0.25) * (0.85 + 0.3 * tn(3, xz, 0.0315));
  soil += 0.12 * smoothstep(0.9, 0.97, tn(3, xz, 0.125));
  vec3 ground = mix(lawn, soil, dirt) * (1.0 - 0.28 * rim * (1.0 - dirt));
  diffuseColor.rgb = mix(diffuseColor.rgb, ground, (1.0 - cliff) * (0.35 + 0.65 * vGrass));

  if (cliff > 0.0) {
    float thickness = mix(1.6, 5.5, tn(0, xz + 2800.0, 0.0015));
    float h = vTerrainPosition.y + (tn(1, xz, 0.0057) - 0.5) * 7.0 + (tn(2, xz, 0.014) - 0.5) * 1.4;
    float band = floor(h / thickness);
    float r = fract(sin(band * 12.9898 + floor(tn(0, xz, 0.0005) * 5.0) * 78.233) * 43758.5453);
    float line = smoothstep(0.0, 0.08, fract(h / thickness));
    vec3 tone = mix(vec3(0.72, 0.68, 0.7), vec3(1.2, 1.12, 1.05), r);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * tone * (0.8 + 0.2 * line), cliff);
  }

  float cloud = smoothstep(0.5, 0.72, tn(0, xz + vec2(windTime * 4.0, windTime * 1.3), 0.00125));
  diffuseColor.rgb *= 1.0 - 0.22 * cloud;`;

export function createTerrainMaterial(): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  material.onBeforeCompile = shader => {
    shader.uniforms.noiseMap = { value: noiseTexture() };
    shader.uniforms.windTime = windTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float grass;\n${varyings}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerrainPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvGrass = grass;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${varyings}\nuniform float windTime;\n${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${detail}`);
  };
  material.customProgramCacheKey = () => 'terrain-surface';
  return material;
}
