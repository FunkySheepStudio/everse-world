import { hash, type Point } from './geo';

export type NaturalWaterway = { points: Point[]; widths: number[] };

const smoothstep = (t: number): number => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };

// One-dimensional value noise in 0..1, smooth, deterministic per way.
function noise(x: number, seed: number, salt: number): number {
  const i = Math.floor(x), f = smoothstep(x - i);
  return hash(i, seed, salt) * (1 - f) + hash(i + 1, seed, salt) * f;
}

// OSM draws waterways as straight vertex-to-vertex polylines of constant width. This turns one into something that
// looks like water has shaped it, without moving its ends so connected ways still meet:
//  - corners are rounded with a Hermite curve through the original vertices;
//  - two sine waves of different length (scaled by the width) add meanders, fading out toward both ends;
//  - the width swells and narrows slowly along the way.
// The result depends only on the way's id and pins, so the visual mesh and the terrain protection always agree.
// `pins` are the indices of vertices where other ways join: the curve passes exactly through them and the meanders die
// out around them, so a tributary always meets the river on its banks instead of beside it.
export function naturalizeWaterway(points: Point[], id: number, width: number, pins: number[] = []): NaturalWaterway {
  const plain = { points, widths: points.map(() => width) };
  if (points.length < 2) return plain;
  const lengths = points.slice(1).map((point, i) => Math.hypot(point.x - points[i].x, point.z - points[i].z));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total < width * 3) return plain;

  const tangents = points.map((point, i) => {
    const before = points[Math.max(0, i - 1)], after = points[Math.min(points.length - 1, i + 1)];
    const length = Math.hypot(after.x - before.x, after.z - before.z) || 1;
    return { x: (after.x - before.x) / length, z: (after.z - before.z) / length };
  });
  const step = Math.max(3, Math.min(9, width * 0.7));
  const curve: Point[] = [points[0]];
  const vertexAt: number[] = [0];
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i];
    if (length < 1e-6) { vertexAt.push(curve.length - 1); continue; }
    const from = points[i], to = points[i + 1], m0 = tangents[i], m1 = tangents[i + 1];
    const count = Math.max(1, Math.ceil(length / step));
    for (let k = 1; k <= count; k++) {
      const t = k / count, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      curve.push({
        x: h00 * from.x + h10 * length * m0.x + h01 * to.x + h11 * length * m1.x,
        z: h00 * from.z + h10 * length * m0.z + h01 * to.z + h11 * length * m1.z
      });
    }
    vertexAt.push(curve.length - 1);
  }

  const arc = [0];
  for (let i = 1; i < curve.length; i++) arc.push(arc[i - 1] + Math.hypot(curve[i].x - curve[i - 1].x, curve[i].z - curve[i - 1].z));
  const length = arc[arc.length - 1];
  const amplitude = width * (width >= 8 ? 0.5 : 0.9);
  const wavelength = width * (9 + hash(id, 1, 7101) * 5);
  const phaseA = hash(id, 2, 7101) * Math.PI * 2, phaseB = hash(id, 3, 7101) * Math.PI * 2;
  const fade = Math.min(40, length / 3), pinFade = Math.min(25, Math.max(8, width * 2.5));
  const pinArcs = pins.filter(index => index > 0 && index < points.length - 1).map(index => arc[vertexAt[index]]);
  const result: Point[] = [], widths: number[] = [];
  for (let i = 0; i < curve.length; i++) {
    const before = curve[Math.max(0, i - 1)], after = curve[Math.min(curve.length - 1, i + 1)];
    const tangent = Math.hypot(after.x - before.x, after.z - before.z) || 1;
    const nx = -(after.z - before.z) / tangent, nz = (after.x - before.x) / tangent;
    const s = arc[i];
    let taper = smoothstep(s / fade) * smoothstep((length - s) / fade);
    for (const pin of pinArcs) taper = Math.min(taper, smoothstep(Math.abs(s - pin) / pinFade));
    const offset = taper * amplitude * (0.62 * Math.sin(s / wavelength * Math.PI * 2 + phaseA) + 0.38 * Math.sin(s / (wavelength * 0.6) * Math.PI * 2 + phaseB));
    result.push({ x: curve[i].x + nx * offset, z: curve[i].z + nz * offset });
    widths.push(width * (1 + 0.18 * taper * (noise(s / (width * 6), id, 7102) - 0.5) * 2));
  }
  return { points: result, widths };
}
