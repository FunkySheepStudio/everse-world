import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { foliageShader } from '../src/foliage-material';
import { createGpuCloudMaterial, createGpuFoliageMaterial, createGpuSurfaceMaterial } from '../src/gpu-materials';
import { addSurfaceShader, createSurfaceMaterial, setGpuSurfaceFactory, sharedSurfaceMaterial } from '../src/surface-material';

describe('procedural surface materials', () => {
  it('keeps the existing foliage wind shader when adding WebGL surface detail', () => {
    const material = new THREE.MeshLambertMaterial({ vertexColors: true });
    foliageShader(material, { fadeStart: 32, fadeEnd: 46, wind: 0.35 });
    addSurfaceShader(material, 'vegetation');
    const shader = {
      uniforms: {},
      vertexShader: THREE.ShaderLib.lambert.vertexShader,
      fragmentShader: THREE.ShaderLib.lambert.fragmentShader
    } as Parameters<THREE.Material['onBeforeCompile']>[0];
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    expect(shader.vertexShader).toContain('windTime');
    expect(shader.vertexShader).toContain('instanceMatrix * surfacePosition');
    expect(shader.fragmentShader).toContain('tn(2, vSurfaceWorld.zy');
    expect(shader.fragmentShader).toContain('tn(2, vSurfaceWorld.xy');
    expect(shader.uniforms).toHaveProperty('windTime');
    expect(shader.uniforms).toHaveProperty('noiseMap');
    expect(material.customProgramCacheKey()).toContain('foliage-32-46-0.35');
  });

  it('switches pre-existing shared materials and later constructions to the GPU factory', () => {
    let shared: THREE.Material | undefined;
    sharedSurfaceMaterial({ transparent: true, opacity: 0.55 }, 'glass', material => { shared = material; });
    const original = shared!;
    const disposed = vi.fn();
    original.addEventListener('dispose', disposed);
    setGpuSurfaceFactory(createGpuSurfaceMaterial);
    expect(disposed).toHaveBeenCalledOnce();
    expect(shared).not.toBe(original);
    expect(shared!.transparent).toBe(true);
    expect(shared!.opacity).toBe(0.55);
    expect(createSurfaceMaterial({ color: 0xabcdef }, 'stone')).toHaveProperty('isNodeMaterial', true);
  });

  it('creates animated, instanced foliage and unlit cloud node materials', () => {
    const foliage = createGpuFoliageMaterial({ fadeStart: 38, fadeEnd: 56, wind: 0.2, side: THREE.DoubleSide });
    expect(foliage.positionNode).not.toBeNull();
    expect(foliage.colorNode).not.toBeNull();
    expect(foliage.vertexColors).toBe(true);
    expect(foliage.side).toBe(THREE.DoubleSide);
    const cloud = createGpuCloudMaterial();
    expect(cloud.colorNode).not.toBeNull();
    expect(cloud.vertexColors).toBe(true);
    expect(cloud.fog).toBe(true);
  });
});
