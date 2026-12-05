import { describe, expect, it } from 'vitest';
import { parseLandmarks, renderViewpoints } from '../src/landmarks';

describe('mapped landmarks', () => {
  it('deduplicates points, validates coordinates and accepts only plausible heights', () => {
    const node = { type: 'node', id: 4, lat: 44.6191, lon: 4.3903, tags: { natural: 'tree', height: '12 m' } };
    const points = parseLandmarks({ elements: [node, node, { ...node, id: 5, tags: { natural: 'tree', height: '500' } }] });
    expect(points).toHaveLength(2);
    expect(points[0].height).toBe(12);
    expect(points[1].height).toBeUndefined();
    expect(() => parseLandmarks({ elements: [{ ...node, lat: undefined }] })).toThrow('Incomplete landmark');
  });

  it('renders each viewpoint as a reusable instanced marker', () => {
    expect(renderViewpoints([])).toBeUndefined();
    const mesh = renderViewpoints([{ x: 1, y: 2, z: 3, rotation: 0 }, { x: 4, y: 5, z: 6, rotation: 1 }])!;
    expect(mesh.count).toBe(2);
    expect(mesh.name).toBe('osm-viewpoints');
    mesh.dispose();
  });
});
