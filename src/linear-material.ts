import * as THREE from 'three';
import { windTime } from './foliage-material';
import type { LinearKind } from './linear-features';
import { NOISE_GLSL, noiseTexture } from './surface-noise';

// Vertex attributes (see LinearNetwork.geometries):
//   lane = (lateral metres, distance along the way, surface half width, piece: 0 surface, 1 surface cap, 2 casing, 3 casing cap)
//   ends = (distance at the segment start, at its end, junction at the start, junction at the end)
const varyings = /* glsl */`
varying vec4 vLane;
varying vec4 vEnds;
varying vec2 vNode;
varying vec3 vWorld;`;

// Distance from the centreline, in metres: straight strips use the (linear, exact) lateral coordinate, rounded caps the
// radial distance from their node, computed per pixel because it is not linear across a triangle.
// junctionAmount: how much the current pixel is part of a junction where this way overlays another (0 in open stretches,
// 1 at the node). Everything that depends on the way's own geometry (edges, markings, ripples, ruts) is faded out by it,
// so ways melt into each other where they meet.
const junction = /* glsl */`
float lateralDistance() {
  bool cap = fract(vLane.w * 0.5) > 0.25;
  return cap ? length(vWorld.xz - vNode) : abs(vLane.x);
}
float junctionAmount() {
  float f = 2.0 * vLane.z + 2.0;
  float s = vEnds.z * (1.0 - smoothstep(0.3 * f, f, vLane.y - vEnds.x));
  float e = vEnds.w * (1.0 - smoothstep(0.3 * f, f, vEnds.y - vLane.y));
  return max(s, e);
}`;

// Roads: the casing is a gravel verge that dissolves into the grass; the surface is weathered asphalt coloured only
// from world-space noise, so overlapping surfaces are identical and the junction has no seam. Centre dashes and the
// darkened edge belong to a single way and fade out toward its junctions.
const road = /* glsl */`
  vec2 xz = vWorld.xz;
  float lat = lateralDistance();
  float hw = max(vLane.z, 0.5);
  float J = junctionAmount();
  if (vLane.w > 1.5) {
    float reach = lat - hw + (tn(3, xz, 0.21) - 0.5) * 0.55;
    if (reach > 0.7) discard;
    vec3 gravel = vec3(0.36, 0.28, 0.19) * (0.8 + 0.4 * tn(3, xz, 0.09));
    diffuseColor.rgb = mix(gravel, vec3(0.17, 0.27, 0.08), smoothstep(0.25, 0.7, reach));
  } else {
    float grain = tn(3, xz, 0.09);
    float patchy = tn(2, xz, 0.03);
    vec3 asphalt = diffuseColor.rgb * (0.86 + 0.28 * patchy) * (0.92 + 0.16 * grain);
    float crack = 1.0 - smoothstep(0.0, 0.012, abs(tn(2, xz, 0.045) - 0.5));
    asphalt *= 1.0 - 0.35 * crack * smoothstep(0.25, 0.55, patchy);
    float edgeWear = smoothstep(0.8, 1.0, lat / hw) * (1.0 - J) * step(vLane.w, 0.5);
    asphalt = mix(asphalt, vec3(0.3, 0.25, 0.19), 0.4 * edgeWear);
    float dash = step(2.9, hw) * (1.0 - step(0.13, lat)) * step(fract(vLane.y / 9.0), 0.5) * step(vLane.w, 0.5);
    dash *= smoothstep(0.2, 0.5, tn(3, xz, 0.18)) * (1.0 - J);
    diffuseColor.rgb = mix(asphalt, vec3(0.62, 0.58, 0.42), dash * 0.85);
  }`;

// Paths have no casing: their ragged border dissolves into the grass, except near a junction, where it opens fully so
// the trail flows into the road or path it meets.
const path = /* glsl */`
  vec2 xz = vWorld.xz;
  float hw = max(vLane.z, 0.4);
  float edge = lateralDistance() / hw;
  float J = junctionAmount();
  float ragged = tn(3, xz, 0.09) * 0.6 + tn(2, xz, 0.05) * 0.4;
  float reach = edge * (1.0 - 0.8 * J) + (ragged - 0.5) * 0.7 * (1.0 - J);
  if (reach > 0.92) discard;
  vec3 dirt = diffuseColor.rgb * (0.82 + 0.3 * tn(2, xz, 0.04));
  float rut = (1.0 - smoothstep(0.0, 0.2, abs(edge - 0.45))) * step(1.4, hw) * (1.0 - J) * step(vLane.w, 0.5);
  dirt *= 1.0 - 0.2 * rut;
  dirt += 0.1 * smoothstep(0.9, 0.97, tn(3, xz, 0.125));
  dirt = mix(dirt, vec3(0.14, 0.26, 0.06), 0.55 * smoothstep(0.55, 0.92, reach));
  diffuseColor.rgb = dirt;`;

// Water flows along the way (OSM ways run downstream): the casing is a muddy bank that dissolves into the grass; the
// surface has flat-shaded banded ripples that scroll with `windTime`, deep centres, light shallows and foam on the
// edges. Banks, shallows and foam fade out toward a junction so a tributary opens into its river.
const water = /* glsl */`
  vec2 xz = vWorld.xz;
  float lat = lateralDistance();
  float hw = max(vLane.z, 1.0);
  float J = junctionAmount();
  if (vLane.w > 1.5) {
    float outside = lat - hw;
    float reach = outside + (tn(3, xz, 0.19) - 0.5) * 0.7;
    if (reach > 1.0) discard;
    vec3 mud = vec3(0.34, 0.27, 0.18) * (0.8 + 0.4 * tn(2, xz, 0.05));
    vec3 bank = mix(mud, vec3(0.2, 0.3, 0.1), smoothstep(0.3, 1.0, reach));
    diffuseColor.rgb = bank * (1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.5, outside)));
  } else {
    float edge = clamp(lat / hw, 0.0, 1.0) * (1.0 - J);
    float across = vLane.x;
    vec2 flowA = vec2(across, vLane.y - windTime * 1.3);
    vec2 flowB = vec2(across * 1.7 + 11.0, vLane.y * 1.3 - windTime * 2.1);
    float wave = tn(2, flowA, 0.05) * 0.6 + tn(3, flowB, 0.07) * 0.4;
    float banded = mix(floor(wave * 5.0) / 5.0, 0.5, 0.6 * J);
    vec3 deep = diffuseColor.rgb * 0.8;
    vec3 shallow = vec3(0.12, 0.42, 0.4);
    vec3 surface = mix(deep, shallow, smoothstep(0.3, 0.97, edge)) * (0.86 + 0.3 * banded);
    float glint = smoothstep(0.88, 0.94, tn(3, flowB + vec2(5.0, 0.0), 0.25)) * (1.0 - edge * 0.5);
    float foam = smoothstep(0.84, 0.95, edge + (tn(3, vec2(across, vLane.y - windTime * 0.5), 0.15) - 0.5) * 0.3);
    diffuseColor.rgb = mix(surface, vec3(0.85, 0.92, 0.9), clamp(foam * 0.8 + glint * 0.55, 0.0, 1.0));
  }`;

const shaders: Record<LinearKind, string> = { road, path, water };
const colors: Record<LinearKind, number> = { road: 0x6f6a66, path: 0xb78a55, water: 0x2d86b5 };

function create(kind: LinearKind): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ color: colors[kind], side: THREE.DoubleSide });
  material.onBeforeCompile = shader => {
    shader.uniforms.noiseMap = { value: noiseTexture() };
    shader.uniforms.windTime = windTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 lane;\nattribute vec4 ends;\nattribute vec2 node;\nattribute float layer;\n${varyings}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLane = lane;\nvEnds = ends;\nvNode = node;\nvWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;')
      // A constant clip-space depth bias per layer is the same few depth-buffer steps at any distance, unlike a world-space lift.
      .replace('#include <project_vertex>', '#include <project_vertex>\ngl_Position.z -= layer * 2.5e-7 * gl_Position.w;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${varyings}\nuniform float windTime;\n${NOISE_GLSL}\n${junction}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${shaders[kind]}`);
  };
  material.customProgramCacheKey = () => `linear-${kind}-v3`;
  return material;
}

export function createLinearMaterials(): Record<LinearKind, THREE.Material> {
  return { road: create('road'), path: create('path'), water: create('water') };
}
