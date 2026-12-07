import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { atmosphereAt, formatTime, Sky } from '../src/atmosphere';
import { createGpuSky } from '../src/gpu-sky';

describe('day-night cycle', () => {
  it('lights the world by sun at noon and by moon at midnight', () => {
    const noon = atmosphereAt(0.5), midnight = atmosphereAt(0);
    expect(noon.sunDirection.y).toBeCloseTo(1, 0);
    expect(noon.sunIntensity).toBeGreaterThan(2);
    expect(noon.moonIntensity).toBe(0);
    expect(midnight.sunIntensity).toBe(0);
    expect(midnight.moonIntensity).toBeGreaterThan(0.4);
    expect(midnight.moonDirection.y).toBeGreaterThan(0.9);
    expect(midnight.horizon.getHSL({ h: 0, s: 0, l: 0 }).l).toBeLessThan(noon.horizon.getHSL({ h: 0, s: 0, l: 0 }).l / 2);
  });

  it('is periodic and continuous so lighting never pops', () => {
    const a = atmosphereAt(0), b = atmosphereAt(1), c = atmosphereAt(2.25), d = atmosphereAt(0.25);
    expect(a.horizon.getHex()).toBe(b.horizon.getHex());
    expect(c.sunDirection.distanceTo(d.sunDirection)).toBeLessThan(1e-6);
    let previous = atmosphereAt(0);
    const state = atmosphereAt(0);
    for (let t = 0.001; t <= 1; t += 0.001) {
      atmosphereAt(t, state);
      expect(Math.abs(state.sunIntensity - previous.sunIntensity)).toBeLessThan(0.15);
      expect(Math.abs(state.moonIntensity - previous.moonIntensity)).toBeLessThan(0.05);
      expect(Math.abs(state.hemiIntensity - previous.hemiIntensity)).toBeLessThan(0.05);
      const step = Math.abs(state.horizon.r - previous.horizon.r) + Math.abs(state.horizon.g - previous.horizon.g) + Math.abs(state.horizon.b - previous.horizon.b);
      expect(step).toBeLessThan(0.05);
      previous = atmosphereAt(t);
    }
  });

  it('formats the time of day', () => {
    expect(formatTime(0.5)).toBe('12:00');
    expect(formatTime(0.75)).toBe('18:00');
    expect(formatTime(1.25)).toBe('06:00');
  });

  it('drives sky, fog, lights and wrapping clouds from the same state', () => {
    const scene = new THREE.Scene();
    const sky = new Sky(scene);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(5000, 300, -7000);
    sky.update(0.5, camera, 100);
    const day = (scene.fog as THREE.Fog).color.clone();
    sky.update(0, camera, 100);
    expect((scene.fog as THREE.Fog).color.getHex()).not.toBe(day.getHex());
    const clouds = scene.children.filter(child => child instanceof THREE.InstancedMesh) as THREE.InstancedMesh[];
    expect(clouds.reduce((sum, mesh) => sum + mesh.count, 0)).toBeGreaterThan(20);
    const matrix = new THREE.Matrix4(), position = new THREE.Vector3();
    for (const mesh of clouds) for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix);
      expect(Math.abs(position.x - camera.position.x)).toBeLessThanOrEqual(1200);
      expect(Math.abs(position.z - camera.position.z)).toBeLessThanOrEqual(1200);
      expect(position.y).toBeGreaterThan(camera.position.y);
    }
  });

  it('blends mapped forest and sand haze smoothly and returns to the default outside them', () => {
    const scene = new THREE.Scene(), sky = new Sky(scene), camera = new THREE.PerspectiveCamera();
    const fog = scene.fog as THREE.Fog;
    sky.update(0.5, camera, 0);
    const original = fog.color.clone();
    sky.update(0.5, camera, 1, 'forest');
    expect(fog.near).toBeLessThan(160);
    expect(fog.near).toBeGreaterThan(125);
    for (let t = 2; t <= 25; t++) sky.update(0.5, camera, t, 'forest');
    expect(fog.far).toBeLessThan(825);
    for (let t = 26; t <= 60; t++) sky.update(0.5, camera, t, 'sand');
    expect(fog.near).toBeCloseTo(145, 0);
    expect(Math.abs(fog.color.r - original.r) + Math.abs(fog.color.g - original.g) + Math.abs(fog.color.b - original.b)).toBeGreaterThan(0.001);
    for (let t = 61; t <= 100; t++) sky.update(0.5, camera, t);
    expect(fog.near).toBeCloseTo(160, 1);
    expect(fog.far).toBeCloseTo(1000, 0);
  });

  it('tracks a bounded sun shadow around the camera and disables it at night or on request', () => {
    const scene = new THREE.Scene(), sky = new Sky(scene), camera = new THREE.PerspectiveCamera();
    camera.position.set(1500, 200, -800);
    sky.update(0.5, camera, 1);
    const sun = scene.children.find(child => child instanceof THREE.DirectionalLight && child.castShadow) as THREE.DirectionalLight;
    expect(sun).toBeDefined();
    expect(sun.target.position.distanceTo(camera.position)).toBeLessThan(1e-6);
    expect(sun.position.clone().sub(sun.target.position).normalize().distanceTo(sky.state.sunDirection)).toBeLessThan(1e-6);
    const shadowCamera = sun.shadow.camera as THREE.OrthographicCamera;
    expect(shadowCamera.right - shadowCamera.left).toBeLessThan(200);
    expect(shadowCamera.projectionMatrix.elements[0]).toBeCloseTo(2 / (shadowCamera.right - shadowCamera.left));
    sky.shadowsEnabled = false;
    sky.update(0.5, camera, 2);
    expect(sun.castShadow).toBe(false);
    sky.shadowsEnabled = true;
    sky.update(0, camera, 3);
    expect(sun.castShadow).toBe(false);
    sky.update(0.5, camera, 4);
    expect(sun.castShadow).toBe(true);
  });

  it('updates the node-based sky and retains cloud normals for WebGPU', () => {
    const scene = new THREE.Scene(), sky = new Sky(scene, createGpuSky), camera = new THREE.PerspectiveCamera();
    const dome = scene.getObjectByName('sky-dome') as THREE.Mesh;
    expect(dome.material).toMatchObject({ isNodeMaterial: true });
    const clouds = scene.children.filter(child => child instanceof THREE.InstancedMesh) as THREE.InstancedMesh[];
    expect(clouds.every(cloud => cloud.geometry.hasAttribute('normal'))).toBe(true);
    sky.update(0.5, camera, 1);
    const material = dome.material as THREE.Material;
    expect(sky.state.sunIntensity).toBeGreaterThan(0);
    sky.update(0, camera, 2);
    expect(sky.state.sunIntensity).toBe(0);
    expect(dome.material).toBe(material);
  });

  it('gradually changes the sky in the mirror world and restores it after leaving', () => {
    const scene = new THREE.Scene(), sky = new Sky(scene), camera = new THREE.PerspectiveCamera();
    sky.update(0.5, camera, 0);
    const original = (scene.fog as THREE.Fog).color.clone();
    for (let t = 1; t <= 25; t++) sky.update(0.5, camera, t, undefined, true);
    const altered = (scene.fog as THREE.Fog).color.clone();
    expect(altered.equals(original)).toBe(false);
    for (let t = 26; t <= 70; t++) sky.update(0.5, camera, t);
    expect((scene.fog as THREE.Fog).color.r).toBeCloseTo(original.r, 4);
    expect((scene.fog as THREE.Fog).color.b).toBeCloseTo(original.b, 4);
  });
});
