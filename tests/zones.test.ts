import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadZone(search: string) {
  vi.resetModules();
  vi.stubGlobal('document', {});
  vi.stubGlobal('location', { search });
  const zones = await import('../src/zones');
  return { zones, geo: await import('../src/geo') };
}

afterEach(() => vi.unstubAllGlobals());

describe('zones', () => {
  it('requires a choice but falls back to Aubenas for modules', async () => {
    const { zones } = await loadZone('');
    expect(zones.selectedZone).toBeUndefined();
    expect(zones.activeZone.id).toBe('aubenas');
    expect(zones.zoneStorageKey('everse.constructions.v1')).toBe('everse.constructions.v1');
  });

  it('centers the world and the saved constructions on the chosen zone', async () => {
    const { zones, geo } = await loadZone('?renderer=webgl&zone=port-camargue');
    expect(zones.selectedZone?.maritime).toBe(true);
    expect(geo.ORIGIN.lat).toBeCloseTo(43.5209);
    expect(geo.toWorld(43.5209, 4.1279)).toEqual({ x: 0, z: 0 });
    expect(zones.zoneStorageKey('everse.constructions.v1')).toBe('everse.constructions.v1.port-camargue');
  });

  it('ignores unknown zones', async () => {
    expect((await loadZone('?zone=atlantis')).zones.selectedZone).toBeUndefined();
  });
});

describe('maritime terrain', () => {
  it('keeps real land elevation and puts the sea south of an eastward coastline', async () => {
    const { geo } = await loadZone('?zone=port-camargue');
    const { parseNeighborhood, prepareNeighborhood } = await import('../src/world-generation');
    const coast = { type: 'way', id: 1, tags: { natural: 'coastline' }, geometry: [{ lat: 43.5209, lon: 4.11 }, { lat: 43.5209, lon: 4.15 }] };
    const neighborhood = parseNeighborhood(JSON.stringify({ elements: [coast] }));
    expect(neighborhood.coastlines).toHaveLength(1);
    const resolution = 8, center = geo.worldToTile(0, 0);
    const tiles = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      tiles.push({ tile: { x: center.x + dx, y: center.y + dy }, heights: new Float32Array((resolution + 1) ** 2).fill(3) });
    }
    const prepared = prepareNeighborhood({ center, resolution, neighborhood, tiles });
    const heights = prepared.heights.find(item => item.tile.x === center.x && item.tile.y === center.y)!.heights;
    const origin = geo.tileOrigin(center), step = geo.TILE_SIZE / resolution;
    for (let row = 0; row <= resolution; row++) {
      const z = origin.z + row * step;
      for (let column = 0; column <= resolution; column++) {
        if (z > 1) expect(heights[row * (resolution + 1) + column]).toBeLessThan(-0.3);
        else if (z < -45) expect(heights[row * (resolution + 1) + column]).toBe(3);
      }
    }
  });
});
