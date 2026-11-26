import { MeshBasicNodeMaterial } from 'three/webgpu';
import { float, mix, positionLocal, smoothstep, step, uniform, vec3 } from 'three/tsl';
import * as THREE from 'three';
import type { SkyUniforms } from './atmosphere';

export function createGpuSky(uniforms: SkyUniforms): MeshBasicNodeMaterial {
  const top = uniform(uniforms.topColor.value), horizon = uniform(uniforms.horizonColor.value);
  const sunColor = uniform(uniforms.sunColor.value), sunDirection = uniform(uniforms.sunDirection.value);
  const moonDirection = uniform(uniforms.moonDirection.value);
  const night = uniform(0).onRenderUpdate(() => uniforms.night.value);
  const glow = uniform(0).onRenderUpdate(() => uniforms.glow.value);
  const direction = positionLocal.normalize();
  const height = direction.y.max(0);
  const sun = direction.dot(sunDirection).max(0);
  const moon = direction.dot(moonDirection).max(0);
  const sunGlow = sun.pow(5).mul(0.28).mul(height.mul(-7).exp())
    .add(sun.pow(24).mul(0.3)).add(sun.pow(400).mul(0.55)).mul(glow);
  const moonGlow = smoothstep(0.9993, 0.9996, moon).add(moon.pow(60).mul(0.12)).mul(night).mul(step(0, direction.y));
  const cells = direction.mul(70);
  const p = cells.floor().mul(0.3183099).add(0.1).fract().mul(17);
  const random = p.x.mul(p.y).mul(p.z).mul(p.x.add(p.y).add(p.z)).fract();
  const stars = step(0.975, random).mul(float(1).sub(smoothstep(0, 0.4, cells.fract().sub(0.5).length())))
    .mul(night).mul(smoothstep(0.04, 0.3, direction.y));
  const color = mix(horizon, top, height.sqrt())
    .add(sunColor.mul(sunGlow.add(smoothstep(0.9988, 0.9993, sun).mul(glow))))
    .add(vec3(0.72, 0.8, 1).mul(moonGlow))
    .add(vec3(0.9, 0.93, 1).mul(stars));
  return new MeshBasicNodeMaterial({
    colorNode: color, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, toneMapped: false
  });
}
