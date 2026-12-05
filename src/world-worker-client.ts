import { decodeElevation, type ElevationImage } from './elevation';
import { activeZone } from './zones';
import { parseNeighborhood, prepareNeighborhood, type Neighborhood, type PreparationInput, type PreparedNeighborhood } from './world-generation';
import { generateTileVegetation, type VegetationData, type VegetationInput } from './vegetation-generation';

type Results = { parse: Neighborhood; prepare: PreparedNeighborhood; elevation: ElevationImage | undefined; vegetation: VegetationData };
type Request =
  | { kind: 'parse'; text: string }
  | { kind: 'prepare'; input: PreparationInput }
  | { kind: 'vegetation'; input: VegetationInput }
  | { kind: 'elevation'; bytes: Uint8Array };
type Response = { id: number; kind: keyof Results; result?: Results[keyof Results]; error?: string };

export class WorldWorker {
  private worker?: Worker;
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (response: Response) => void; reject: (error: Error) => void }>();
  warning = '';

  constructor() {
    if (typeof Worker === 'undefined') {
      this.warning = 'Background generation is unavailable; tile processing may pause rendering.';
      if (typeof window !== 'undefined') console.warn(this.warning);
      return;
    }
    try {
      this.worker = new Worker(new URL('./world-worker.ts', import.meta.url), { type: 'module', name: activeZone.id });
      this.worker.addEventListener('message', (event: MessageEvent<Response>) => {
        const job = this.pending.get(event.data.id);
        if (!job) return;
        this.pending.delete(event.data.id);
        if (event.data.error !== undefined) job.reject(new Error(event.data.error));
        else job.resolve(event.data);
      });
      const failed = (message: string, event: Event) => {
        this.warning = `Background generation failed: ${message}. Retrying uses the main thread.`;
        console.error(this.warning, event);
        this.worker?.terminate();
        this.worker = undefined;
        for (const job of this.pending.values()) job.reject(new Error(this.warning));
        this.pending.clear();
      };
      this.worker.addEventListener('error', event => failed(event.message, event));
      this.worker.addEventListener('messageerror', event => failed('Could not decode worker response', event));
    } catch (error) {
      this.warning = `Background generation unavailable: ${error instanceof Error ? error.message : String(error)}. Tile processing may pause rendering.`;
      console.warn(this.warning, error);
    }
  }

  private async run<K extends keyof Results>(request: Extract<Request, { kind: K }>, fallback: () => Results[K] | Promise<Results[K]>): Promise<Results[K]> {
    if (!this.worker) return fallback();
    const id = ++this.nextId;
    const response = await new Promise<Response>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.worker!.postMessage({ id, ...request });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
    if (response.kind !== request.kind) throw new Error('Unexpected background generation response');
    return response.result as Results[K];
  }

  parse(text: string): Promise<Neighborhood> {
    return this.run({ kind: 'parse', text }, () => parseNeighborhood(text));
  }

  prepare(input: PreparationInput): Promise<PreparedNeighborhood> {
    return this.run({ kind: 'prepare', input }, () => prepareNeighborhood(input));
  }

  elevation(bytes: Uint8Array): Promise<ElevationImage | undefined> {
    return this.run({ kind: 'elevation', bytes }, () => decodeElevation(bytes));
  }

  vegetation(input: VegetationInput): Promise<VegetationData> {
    return this.run({ kind: 'vegetation', input }, () => generateTileVegetation(input));
  }
}
