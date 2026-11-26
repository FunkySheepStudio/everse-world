// Minimal PNG decoder for 8-bit, non-interlaced RGB/RGBA images such as Terrarium elevation tiles.
// Reading pixels through a canvas is not reliable for data: browsers with fingerprinting protection add noise to
// canvas reads and may convert colors, and one unit of error in a Terrarium red channel is 256 m of elevation.
export type DecodedPng = { width: number; height: number; channels: number; data: Uint8Array };

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Returns undefined for formats it does not handle, so callers can fall back to another decoder.
export async function decodePng(bytes: Uint8Array): Promise<DecodedPng | undefined> {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 33 || signature.some((value, i) => bytes[i] !== value) || typeof DecompressionStream === 'undefined') return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0, height = 0, depth = 0, type = 0, interlace = 0;
  const parts: Uint8Array[] = [];
  for (let offset = 8; offset + 8 <= bytes.length;) {
    const length = view.getUint32(offset), name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (name === 'IHDR') {
      width = view.getUint32(offset + 8); height = view.getUint32(offset + 12);
      depth = body[8]; type = body[9]; interlace = body[12];
    } else if (name === 'IDAT') parts.push(body);
    else if (name === 'IEND') break;
    offset += 12 + length;
  }
  const channels = type === 2 ? 3 : type === 6 ? 4 : 0;
  if (!channels || depth !== 8 || interlace !== 0 || !width || !height || !parts.length) return undefined;

  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { joined.set(part, at); at += part.length; }
  const raw = await inflate(joined), stride = width * channels;
  if (raw.length < (stride + 1) * height) return undefined;

  const data = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const filter = raw[row * (stride + 1)], source = row * (stride + 1) + 1, target = row * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? data[target + i - channels] : 0;
      const up = row ? data[target - stride + i] : 0;
      const upLeft = row && i >= channels ? data[target - stride + i - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft, a = Math.abs(estimate - left), b = Math.abs(estimate - up), c = Math.abs(estimate - upLeft);
        predictor = a <= b && a <= c ? left : b <= c ? up : upLeft;
      } else if (filter !== 0) return undefined;
      data[target + i] = (raw[source + i] + predictor) & 255;
    }
  }
  return { width, height, channels, data };
}
