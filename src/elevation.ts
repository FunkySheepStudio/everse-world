import { tileKey, ZOOM, type Tile } from './geo';
import { decodePng } from './png';

export type ElevationImage = { width: number; height: number; heights: Float32Array };

const ELEVATION_ZOOM = 15;
const SCALE = 2 ** (ZOOM - ELEVATION_ZOOM);
// Real terrain never changes by this much between two neighbouring ~3 m pixels, so a larger jump is a decoding
// artefact (for instance one wrong unit in the red channel, which is 256 m).
const SPIKE = 60;

function terrarium(pixels: ArrayLike<number>, count: number): Float32Array {
  const heights = new Float32Array(count);
  for (let i = 0; i < count; i++) heights[i] = pixels[i * 4] * 256 + pixels[i * 4 + 1] + pixels[i * 4 + 2] / 256 - 32768;
  return heights;
}

// Replaces isolated outliers by the median of their eight neighbours. It runs on the whole source image, so every world
// tile that samples the image sees the same values and shared tile edges stay identical.
export function removeSpikes(image: ElevationImage): ElevationImage {
  const { width, height, heights } = image, result = heights.slice(), around: number[] = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    around.length = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if ((dx || dy) && nx >= 0 && ny >= 0 && nx < width && ny < height) around.push(heights[ny * width + nx]);
    }
    around.sort((a, b) => a - b);
    const median = (around[(around.length - 1) >> 1] + around[around.length >> 1]) / 2;
    if (Math.abs(heights[y * width + x] - median) > SPIKE) result[y * width + x] = median;
  }
  return { width, height, heights: result };
}

export async function decodeElevation(bytes: Uint8Array): Promise<ElevationImage | undefined> {
  const png = await decodePng(bytes);
  if (!png) return;
  const heights = new Float32Array(png.width * png.height);
  for (let i = 0; i < heights.length; i++) {
    heights[i] = png.data[i * png.channels] * 256 + png.data[i * png.channels + 1] + png.data[i * png.channels + 2] / 256 - 32768;
  }
  return removeSpikes({ width: png.width, height: png.height, heights });
}

export class ElevationSource {
  private readonly images = new Map<string, Promise<ElevationImage>>();

  constructor(private readonly decode = decodeElevation) {}

  private image(tile: Tile): Promise<ElevationImage> {
    const key = tileKey(tile);
    const existing = this.images.get(key);
    if (existing) {
      this.images.delete(key);
      this.images.set(key, existing);
      return existing;
    }
    const promise = this.fetchImage(tile).catch(error => {
      if (this.images.get(key) === promise) this.images.delete(key);
      throw error;
    });
    this.images.set(key, promise);
    while (this.images.size > 24) this.images.delete(this.images.keys().next().value!);
    return promise;
  }

  private async fetchImage(tile: Tile): Promise<ElevationImage> {
    const response = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ELEVATION_ZOOM}/${tile.x}/${tile.y}.png`, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Elevation HTTP ${response.status}`);
    const blob = await response.blob();
    // Preferred: decode the PNG bytes ourselves. The canvas path below is only a fallback for unusual files.
    try {
      const image = typeof blob.arrayBuffer === 'function' ? await this.decode(new Uint8Array(await blob.arrayBuffer())) : undefined;
      if (image) return image;
    } catch (error) {
      console.warn('PNG elevation decoder failed; falling back to canvas.', error);
    }
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) { bitmap.close(); throw new Error('Cannot read elevation pixels'); }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return removeSpikes({ width: canvas.width, height: canvas.height, heights: terrarium(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width * canvas.height) });
  }

  async load(tile: Tile, resolution: number): Promise<Float32Array> {
    const minX = Math.floor(tile.x / SCALE), maxX = Math.floor((tile.x + 1) / SCALE);
    const minY = Math.floor(tile.y / SCALE), maxY = Math.floor((tile.y + 1) / SCALE);
    const images = new Map<string, ElevationImage>();
    const requests: Promise<void>[] = [];
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const source = { x, y };
      requests.push(this.image(source).then(image => { images.set(tileKey(source), image); }));
    }
    await Promise.all(requests);
    const heights = new Float32Array((resolution + 1) ** 2);
    for (let y = 0; y <= resolution; y++) for (let x = 0; x <= resolution; x++) {
      const sourceX = (tile.x + x / resolution) / SCALE, sourceY = (tile.y + y / resolution) / SCALE;
      const imageX = Math.floor(sourceX), imageY = Math.floor(sourceY);
      const image = images.get(tileKey({ x: imageX, y: imageY }));
      if (!image) throw new Error('Missing elevation source image');
      const px = Math.min(image.width - 1, Math.round((sourceX - imageX) * image.width));
      const py = Math.min(image.height - 1, Math.round((sourceY - imageY) * image.height));
      const i = py * image.width + px;
      heights[y * (resolution + 1) + x] = image.heights[i];
    }
    return heights;
  }
}
