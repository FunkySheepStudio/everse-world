import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshLambertNodeMaterial } from 'three/webgpu';
import type Node from 'three/src/nodes/core/Node.js';
import {
  attribute, cameraPosition, cameraProjectionMatrix, cross, dFdx, dFdy, float, materialColor, mix, modelViewMatrix, modelWorldMatrix,
  normalWorld, positionGeometry, positionLocal, positionWorld, referenceAttribute, smoothstep, step, texture,
  uniform, vec2, vec3, vec4
} from 'three/tsl';
import { noiseTexture } from './surface-noise';
import { windTime } from './foliage-material';
import type { LinearKind } from './linear-features';
import { surfaceSettings, type SurfaceKind } from './surface-material';

const clock = uniform(0).onRenderUpdate(() => windTime.value);
const noise = (channel: 'r' | 'g' | 'b' | 'a', position: typeof positionWorld.xz, scale: number) =>
  texture(noiseTexture(), position.mul(scale))[channel];

export function createGpuSurfaceMaterial(options: THREE.MeshLambertMaterialParameters, kind: SurfaceKind): THREE.Material {
  const material = new MeshLambertNodeMaterial(options);
  material.colorNode = surfaceColor(kind);
  return material;
}

function surfaceColor(kind: SurfaceKind) {
  const [scale, strength] = surfaceSettings(kind);
  const axes = cross(dFdx(positionWorld), dFdy(positionWorld)).normalize().abs().pow(4).toVar();
  const weights = axes.div(axes.x.add(axes.y).add(axes.z).add(1e-5));
  const value = noise('b', positionWorld.zy, scale).mul(weights.x)
    .add(noise('b', positionWorld.xz, scale).mul(weights.y))
    .add(noise('b', positionWorld.xy, scale).mul(weights.z));
  return materialColor.rgb.mul(value.sub(0.5).mul(strength).add(1));
}

export function createGpuCloudMaterial(): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({ vertexColors: true, fog: true, colorNode: surfaceColor('cloud') });
}

export function createGpuTerrainMaterial(): MeshLambertNodeMaterial {
  const xz = positionWorld.xz;
  const base = attribute('color', 'vec3');
  const grass = attribute('grass', 'float');
  const cliff = float(1).sub(smoothstep(0.62, 0.9, normalWorld.y.abs()));
  const warped = xz.add(vec2(noise('r', xz, 0.0016), noise('r', xz.add(37), 0.0016)).sub(0.5).mul(60));
  const broad = noise('r', xz, 0.0017);
  const blotch = noise('b', warped, 0.0105);
  const flecks = noise('a', xz, 0.039).mul(noise('a', xz.yx.add(91), 0.0277));
  let lawn = base.mul(mix(vec3(0.8, 0.88, 0.82), vec3(1.2, 1.14, 0.86), smoothstep(0.3, 0.7, blotch)));
  lawn = lawn.mul(broad.mul(0.24).add(0.88)).mul(smoothstep(0.32, 0.5, flecks).mul(0.35).add(1));
  const patch = noise('g', warped, 0.0104).mul(0.65).add(noise('b', warped, 0.0156).mul(0.35));
  const dirt = smoothstep(0.585, 0.6, patch).mul(grass).mul(float(1).sub(cliff));
  const rim = smoothstep(0.58, 0.592, patch).sub(smoothstep(0.6, 0.64, patch)).mul(grass);
  const soil = mix(vec3(0.3, 0.15, 0.065), base.mul(0.55), 0.25)
    .mul(noise('a', xz, 0.0315).mul(0.3).add(0.85))
    .add(smoothstep(0.9, 0.97, noise('a', xz, 0.125)).mul(0.12));
  const ground = mix(lawn, soil, dirt).mul(float(1).sub(rim.mul(0.28).mul(float(1).sub(dirt))));
  const surface = mix(base, ground, float(1).sub(cliff).mul(grass.mul(0.65).add(0.35)));
  const thickness = mix(float(1.6), float(5.5), noise('r', xz.add(2800), 0.0015));
  const h = positionWorld.y.add(noise('g', xz, 0.0057).sub(0.5).mul(7))
    .add(noise('b', xz, 0.014).sub(0.5).mul(1.4));
  const band = h.div(thickness).floor();
  const random = band.mul(12.9898).add(noise('r', xz, 0.0005).mul(5).floor().mul(78.233))
    .sin().mul(43758.5453).fract();
  const tone = mix(vec3(0.72, 0.68, 0.7), vec3(1.2, 1.12, 1.05), random);
  const strata = surface.mul(tone).mul(smoothstep(0, 0.08, h.div(thickness).fract()).mul(0.2).add(0.8));
  const cloud = smoothstep(0.5, 0.72, noise('r', xz.add(vec2(clock.mul(4), clock.mul(1.3))), 0.00125));
  return new MeshLambertNodeMaterial({
    flatShading: true,
    colorNode: mix(surface, strata, cliff).mul(float(1).sub(cloud.mul(0.22)))
  });
}

export function createGpuFoliageMaterial(options: {
  fadeStart: number; fadeEnd: number; wind: number; side?: THREE.Side;
}): MeshLambertNodeMaterial {
  // Three's declaration currently omits the type parameter of referenceAttribute.
  const matrixRef = referenceAttribute('instanceMatrix', 'mat4');
  const matrix = matrixRef as typeof matrixRef & Node<'mat4'>;
  const anchor = matrix.mul(vec4(0, 0, 0, 1));
  const worldAnchor = modelWorldMatrix.mul(anchor).xyz;
  const fade = float(1).sub(smoothstep(options.fadeStart, options.fadeEnd, worldAnchor.xz.distance(cameraPosition.xz)));
  const p = positionGeometry.mul(fade);
  const gust = clock.mul(1.6).add(worldAnchor.x.mul(0.35)).add(worldAnchor.z.mul(0.27)).sin()
    .add(clock.mul(2.9).add(worldAnchor.x.mul(0.9)).add(worldAnchor.z.mul(0.4)).sin().mul(0.4));
  const local = vec3(
    p.x.add(gust.mul(p.y).mul(options.wind)),
    p.y,
    p.z.add(clock.mul(1.3).add(worldAnchor.z.mul(0.3)).cos().mul(p.y).mul(options.wind * 0.4))
  );
  return new MeshLambertNodeMaterial({
    vertexColors: true, flatShading: true, side: options.side ?? THREE.FrontSide,
    positionNode: matrix.mul(vec4(local, 1)).xyz, colorNode: surfaceColor('vegetation')
  });
}

const linearColors: Record<LinearKind, number> = { road: 0x6f6a66, path: 0xb78a55, water: 0x2d86b5 };

export function createGpuLinearMaterial(kind: LinearKind): MeshLambertNodeMaterial {
  const lane = attribute('lane', 'vec4'), ends = attribute('ends', 'vec4');
  const node = attribute('node', 'vec2'), layer = attribute('layer', 'float');
  const xz = positionWorld.xz;
  const lat = mix(lane.x.abs(), xz.sub(node).length(), step(0.25, lane.w.mul(0.5).fract()));
  const hw = lane.z.max(kind === 'water' ? 1 : kind === 'path' ? 0.4 : 0.5);
  const f = lane.z.mul(2).add(2);
  const junction = ends.z.mul(float(1).sub(smoothstep(f.mul(0.3), f, lane.y.sub(ends.x))))
    .max(ends.w.mul(float(1).sub(smoothstep(f.mul(0.3), f, ends.y.sub(lane.y)))));
  const straight = step(lane.w, 0.5), casing = step(1.5, lane.w);
  const base = materialColor.rgb;
  let color;
  let mask;
  if (kind === 'road') {
    const reach = lat.sub(hw).add(noise('a', xz, 0.21).sub(0.5).mul(0.55));
    const gravel = vec3(0.36, 0.28, 0.19).mul(noise('a', xz, 0.09).mul(0.4).add(0.8));
    const verge = mix(gravel, vec3(0.17, 0.27, 0.08), smoothstep(0.25, 0.7, reach));
    const grain = noise('a', xz, 0.09), patchy = noise('b', xz, 0.03);
    const crack = float(1).sub(smoothstep(0, 0.012, noise('b', xz, 0.045).sub(0.5).abs()));
    let asphalt = base.mul(patchy.mul(0.28).add(0.86)).mul(grain.mul(0.16).add(0.92))
      .mul(float(1).sub(crack.mul(0.35).mul(smoothstep(0.25, 0.55, patchy))));
    const edge = smoothstep(0.8, 1, lat.div(hw)).mul(float(1).sub(junction)).mul(straight);
    asphalt = mix(asphalt, vec3(0.3, 0.25, 0.19), edge.mul(0.4));
    const dash = step(2.9, hw).mul(float(1).sub(step(0.13, lat)))
      .mul(step(lane.y.div(9).fract(), 0.5)).mul(straight)
      .mul(smoothstep(0.2, 0.5, noise('a', xz, 0.18))).mul(float(1).sub(junction));
    color = mix(mix(asphalt, vec3(0.62, 0.58, 0.42), dash.mul(0.85)), verge, casing);
    mask = casing.lessThan(0.5).or(reach.lessThanEqual(0.7));
  } else if (kind === 'path') {
    const edge = lat.div(hw);
    const ragged = noise('a', xz, 0.09).mul(0.6).add(noise('b', xz, 0.05).mul(0.4));
    const reach = edge.mul(float(1).sub(junction.mul(0.8))).add(ragged.sub(0.5).mul(0.7).mul(float(1).sub(junction)));
    const rut = float(1).sub(smoothstep(0, 0.2, edge.sub(0.45).abs()))
      .mul(step(1.4, hw)).mul(float(1).sub(junction)).mul(straight);
    const dirt = base.mul(noise('b', xz, 0.04).mul(0.3).add(0.82)).mul(float(1).sub(rut.mul(0.2)))
      .add(smoothstep(0.9, 0.97, noise('a', xz, 0.125)).mul(0.1));
    color = mix(dirt, vec3(0.14, 0.26, 0.06), smoothstep(0.55, 0.92, reach).mul(0.55));
    mask = reach.lessThanEqual(0.92);
  } else {
    const outside = lat.sub(hw);
    const reach = outside.add(noise('a', xz, 0.19).sub(0.5).mul(0.7));
    const mud = vec3(0.34, 0.27, 0.18).mul(noise('b', xz, 0.05).mul(0.4).add(0.8));
    const bank = mix(mud, vec3(0.2, 0.3, 0.1), smoothstep(0.3, 1, reach))
      .mul(float(1).sub(float(1).sub(smoothstep(0, 0.5, outside)).mul(0.35)));
    const edge = lat.div(hw).clamp(0, 1).mul(float(1).sub(junction));
    const flowA = vec2(lane.x, lane.y.sub(clock.mul(1.3)));
    const flowB = vec2(lane.x.mul(1.7).add(11), lane.y.mul(1.3).sub(clock.mul(2.1)));
    const wave = noise('b', flowA, 0.05).mul(0.6).add(noise('a', flowB, 0.07).mul(0.4));
    const band = mix(wave.mul(5).floor().div(5), float(0.5), junction.mul(0.6));
    const surface = mix(base.mul(0.8), vec3(0.12, 0.42, 0.4), smoothstep(0.3, 0.97, edge))
      .mul(band.mul(0.3).add(0.86));
    const glint = smoothstep(0.88, 0.94, noise('a', flowB.add(vec2(5, 0)), 0.25))
      .mul(float(1).sub(edge.mul(0.5)));
    const foam = smoothstep(0.84, 0.95, edge.add(noise('a', vec2(lane.x, lane.y.sub(clock.mul(0.5))), 0.15).sub(0.5).mul(0.3)));
    color = mix(mix(surface, vec3(0.85, 0.92, 0.9), foam.mul(0.8).add(glint.mul(0.55)).clamp(0, 1)), bank, casing);
    mask = casing.lessThan(0.5).or(reach.lessThanEqual(1));
  }
  const clip = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(positionLocal, 1)));
  return new MeshLambertNodeMaterial({
    color: linearColors[kind], side: THREE.DoubleSide, colorNode: color, maskNode: mask,
    vertexNode: vec4(clip.xy, clip.z.sub(layer.mul(2.5e-7).mul(clip.w)), clip.w)
  });
}
