import { afterEach, describe, expect, it, vi } from 'vitest';
import { ElevationSource } from '../src/elevation';
import { tileOrigin, TILE_SIZE } from '../src/geo';
import { ProtectedLandscape, shapeTerrain } from '../src/landscape';

afterEach(() => vi.unstubAllGlobals());

function mockImages() {
  const fetchMock = vi.fn(async (url: string) => {
    const match = url.match(/\/15\/(\d+)\/(\d+)\.png$/);
    if (!match) throw new Error(`Unexpected elevation URL: ${url}`);
    return { ok: true, blob: async () => ({ x: Number(match[1]), y: Number(match[2]) }) };
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('createImageBitmap', async (tile: { x: number; y: number }) => ({ ...tile, width: 32, height: 32, close: () => {} }));
  vi.stubGlobal('document', { createElement: () => {
    let tile: { x: number; y: number };
    return { width: 0, height: 0, getContext: () => ({
      drawImage: (bitmap: { x: number; y: number }) => { tile = bitmap; },
      getImageData: () => {
        const pixels = new Uint8ClampedArray(32 * 32 * 4);
        for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
          const i = (y * 32 + x) * 4;
          pixels[i] = 128;
          pixels[i + 1] = 20 + (tile.x - 50) * 30 + (tile.y - 50) * 50 + x * 2 + y;
          pixels[i + 3] = 255;
        }
        return { data: pixels };
      }
    }) };
  } });
  return fetchMock;
}

describe('elevation tile boundaries', () => {
  it('shares all edge and corner heights across source image boundaries', async () => {
    const fetchMock = mockImages();
    const source = new ElevationSource();
    const coordinates = Array.from({ length: 9 }, (_, i) => ({ x: 100 + i % 3, y: 100 + Math.floor(i / 3) }));
    const tiles = await Promise.all(coordinates.map(tile => source.load(tile, 32)));
    const origin = tileOrigin(coordinates[4]);
    const area = new ProtectedLandscape([], [{ kind: 'road', width: 5, points: [
      { x: origin.x, z: origin.z + TILE_SIZE / 2 }, { x: origin.x + 2 * TILE_SIZE, z: origin.z + TILE_SIZE / 2 }
    ] }]);
    const shaped = tiles.map((heights, i) => shapeTerrain(coordinates[i], 32, heights, area));
    for (const grids of [tiles, shaped]) {
      for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
        const current = grids[y * 3 + x];
        for (let i = 0; i <= 32; i++) {
          if (x < 2) expect(current[i * 33 + 32]).toBe(grids[y * 3 + x + 1][i * 33]);
          if (y < 2) expect(current[32 * 33 + i]).toBe(grids[(y + 1) * 3 + x][i]);
        }
      }
    }
    expect(tiles[4][32 * 33 + 32]).toBe(tiles[8][0]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('reports a missing boundary source image and permits retry', async () => {
    const fetchMock = mockImages();
    const original = fetchMock.getMockImplementation()!;
    let failed = false;
    fetchMock.mockImplementation(async (url: string) => {
      if (!failed && url.endsWith('/51/50.png')) {
        failed = true;
        return { ok: false, status: 503, blob: async () => ({ x: 51, y: 50 }) };
      }
      return original(url);
    });
    const source = new ElevationSource();
    await expect(source.load({ x: 101, y: 100 }, 32)).rejects.toThrow('Elevation HTTP 503');
    await expect(source.load({ x: 101, y: 100 }, 32)).resolves.toHaveLength(33 * 33);
  });
});
