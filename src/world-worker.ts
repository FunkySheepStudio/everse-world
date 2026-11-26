import { decodeElevation } from './elevation';
import { parseNeighborhood, prepareNeighborhood, type GeometryData, type PreparationInput } from './world-generation';
import { generateTileVegetation, type VegetationInput } from './vegetation-generation';

type Request =
  | { id: number; kind: 'parse'; text: string }
  | { id: number; kind: 'prepare'; input: PreparationInput }
  | { id: number; kind: 'vegetation'; input: VegetationInput }
  | { id: number; kind: 'elevation'; bytes: Uint8Array };

self.addEventListener('message', async (event: MessageEvent<Request>) => {
  const request = event.data;
  try {
    if (request.kind === 'parse') {
      self.postMessage({ id: request.id, kind: request.kind, result: parseNeighborhood(request.text) });
    } else if (request.kind === 'elevation') {
      const result = await decodeElevation(request.bytes);
      self.postMessage({ id: request.id, kind: request.kind, result }, { transfer: result ? [result.heights.buffer] : [] });
    } else if (request.kind === 'vegetation') {
      self.postMessage({ id: request.id, kind: request.kind, result: generateTileVegetation(request.input) });
    } else {
      const result = prepareNeighborhood(request.input);
      const transfer: ArrayBuffer[] = result.heights.map(data => data.heights.buffer as ArrayBuffer);
      const add = (geometry: GeometryData) => {
        for (const attribute of Object.values(geometry)) transfer.push(attribute.array.buffer as ArrayBuffer);
      };
      if (result.buildingGeometry) add(result.buildingGeometry);
      for (const line of result.lines) add(line.geometry);
      self.postMessage({ id: request.id, kind: request.kind, result }, { transfer });
    }
  } catch (error) {
    self.postMessage({ id: request.id, kind: request.kind, error: error instanceof Error ? error.message : String(error) });
  }
});
