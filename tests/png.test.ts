import { describe, expect, it, vi } from 'vitest';
import { decodePng } from '../src/png';
import { removeSpikes, ElevationSource } from '../src/elevation';

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function chunk(name: string, body: Uint8Array): Uint8Array {
  const result = new Uint8Array(12 + body.length), view = new DataView(result.buffer);
  view.setUint32(0, body.length);
  result.set([...name].map(letter => letter.charCodeAt(0)), 4);
  result.set(body, 8);
  return result;
}

// Encodes an image with a different filter type on every row, so all five unfilter paths are exercised.
async function encode(width: number, height: number, channels: 3 | 4, pixel: (x: number, y: number, c: number) => number): Promise<Uint8Array> {
  const stride = width * channels, rows: number[] = [];
  const at = (x: number, y: number, c: number) => (x < 0 || y < 0 ? 0 : pixel(x, y, c));
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    rows.push(filter);
    for (let i = 0; i < stride; i++) {
      const x = Math.floor(i / channels), c = i % channels, value = at(x, y, c);
      const left = i >= channels ? at(x - 1, y, c) : 0, up = at(x, y - 1, c), upLeft = i >= channels ? at(x - 1, y - 1, c) : 0;
      const estimate = left + up - upLeft, a = Math.abs(estimate - left), b = Math.abs(estimate - up), d = Math.abs(estimate - upLeft);
      const paeth = a <= b && a <= d ? left : b <= d ? up : upLeft;
      const predictor = [0, left, up, (left + up) >> 1, paeth][filter];
      rows.push((value - predictor) & 255);
    }
  }
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  header.set([8, channels === 3 ? 2 : 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', await deflate(Uint8Array.from(rows))), chunk('IEND', new Uint8Array())];
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}

describe('PNG decoding', () => {
  it('decodes RGB and RGBA images exactly through every filter type', async () => {
    const pixel = (x: number, y: number, c: number) => (x * 37 + y * 91 + c * 53 + (x * y) % 17) & 255;
    for (const channels of [3, 4] as const) {
      const png = await decodePng(await encode(21, 13, channels, pixel));
      expect(png).toMatchObject({ width: 21, height: 13, channels });
      for (let y = 0; y < 13; y++) for (let x = 0; x < 21; x++) for (let c = 0; c < channels; c++) {
        expect(png!.data[(y * 21 + x) * channels + c]).toBe(pixel(x, y, c));
      }
    }
  });

  it('declines files it cannot decode so a fallback can be used', async () => {
    expect(await decodePng(new Uint8Array([1, 2, 3]))).toBeUndefined();
    const palette = await encode(4, 4, 3, () => 0);
    palette[8 + 8 + 9] = 3;
    expect(await decodePng(palette)).toBeUndefined();
  });
});

describe('elevation artefacts', () => {
  it('replaces isolated 256 m spikes by their surroundings and keeps genuine relief', () => {
    const width = 16, heights = new Float32Array(width * width);
    for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) heights[y * width + x] = 300 + x * 3 + y * 2 + (x > 11 ? 40 : 0);
    const clean = heights.slice();
    heights[5 * width + 5] += 256;
    heights[9 * width + 3] -= 256;
    heights[0] += 256;
    const result = removeSpikes({ width, height: width, heights });
    expect(Math.max(...Array.from(result.heights).map((value, i) => Math.abs(value - clean[i])))).toBeLessThan(9);
    // The 40 m step between columns 11 and 12 is real and must survive.
    expect(result.heights[8 * width + 12] - result.heights[8 * width + 11]).toBeGreaterThan(35);
  });

  it('decodes real PNG bytes from the network without a canvas', async () => {
    // Terrarium: height = R * 256 + G + B / 256 - 32768. A +1 red step on the diagonal is a +256 m artefact.
    const png = await encode(8, 8, 3, (x, y, c) => c === 0 ? 128 + (x === y ? 1 : 0) : c === 1 ? 10 + x : 0);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => ({ arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) }) })));
    vi.stubGlobal('createImageBitmap', () => { throw new Error('canvas must not be used'); });
    const heights = await new ElevationSource().load({ x: 100, y: 100 }, 2);
    vi.unstubAllGlobals();
    expect(heights).toHaveLength(9);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(60);
  });
});
