import * as THREE from 'three';
import { hash } from './geo';

const SIZE = 256;

// Tileable value noise: the lattice wraps every `period` cells so the texture repeats without seams.
function tileable(x: number, y: number, period: number, seed: number): number {
  const fx = x * period, fy = y * period, ix = Math.floor(fx), iy = Math.floor(fy);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const u = smooth(fx - ix), v = smooth(fy - iy);
  const at = (cx: number, cy: number) => hash(((cx % period) + period) % period, ((cy % period) + period) % period, seed);
  return (at(ix, iy) * (1 - u) + at(ix + 1, iy) * u) * (1 - v) + (at(ix, iy + 1) * (1 - u) + at(ix + 1, iy + 1) * u) * v;
}

function fbm(x: number, y: number, period: number, octaves: number, seed: number): number {
  let total = 0, amplitude = 0.5, norm = 0;
  for (let octave = 0; octave < octaves; octave++) {
    total += tileable(x, y, period << octave, seed + octave * 17) * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
  }
  return total / norm;
}

let texture: THREE.DataTexture | undefined;

// Four independent smooth noise fields in one 256² RGBA texture (R: broad, G: medium, B: fine, A: very fine).
// Shaders sample it with world-space coordinates at different scales: one texture fetch replaces several
// procedural hash evaluations per pixel, and no image files need to be shipped or loaded.
export function noiseTexture(): THREE.DataTexture {
  if (texture) return texture;
  const data = new Uint8Array(SIZE * SIZE * 4);
  const settings = [[4, 4], [8, 4], [16, 3], [32, 2]] as const;
  for (let channel = 0; channel < 4; channel++) {
    const [period, octaves] = settings[channel];
    const values = new Float32Array(SIZE * SIZE);
    let low = Infinity, high = -Infinity;
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const value = fbm(x / SIZE, y / SIZE, period, octaves, 8100 + channel * 101);
      values[y * SIZE + x] = value;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    // Averaged octaves cluster around the middle; stretch to the full range so shader thresholds behave predictably.
    for (let i = 0; i < values.length; i++) data[i * 4 + channel] = Math.round((values[i] - low) / (high - low) * 255);
  }
  texture = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

// Shared GLSL: tn(channel, world position, scale). The noise texture repeats every 1 / scale metres.
export const NOISE_GLSL = /* glsl */`
uniform sampler2D noiseMap;
float tn(int channel, vec2 position, float scale) {
  vec4 value = texture2D(noiseMap, position * scale);
  return channel == 0 ? value.r : channel == 1 ? value.g : channel == 2 ? value.b : value.a;
}`;
