import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorldWorker } from '../src/world-worker-client';

class FakeWorker {
  static instance: FakeWorker;
  readonly messages: { id: number; kind: string }[] = [];
  readonly listeners = new Map<string, (event: never) => void>();
  terminated = false;

  constructor() { FakeWorker.instance = this; }
  addEventListener(type: string, listener: (event: never) => void): void { this.listeners.set(type, listener); }
  postMessage(message: { id: number; kind: string }): void { this.messages.push(message); }
  terminate(): void { this.terminated = true; }
  emit(type: string, event: object): void { this.listeners.get(type)?.(event as never); }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('background world generation', () => {
  it('matches out-of-order results to their requests', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const worker = new WorldWorker();
    const first = worker.parse('{}'), second = worker.parse('{}');
    const [a, b] = FakeWorker.instance.messages;
    const resultA = { buildings: [], lines: [], protectedLines: [] };
    const resultB = { buildings: [], lines: [], protectedLines: [{ kind: 'road', width: 3, points: [] }] };
    FakeWorker.instance.emit('message', { data: { id: b.id, kind: 'parse', result: resultB } });
    FakeWorker.instance.emit('message', { data: { id: a.id, kind: 'parse', result: resultA } });
    await expect(first).resolves.toEqual(resultA);
    await expect(second).resolves.toEqual(resultB);
  });

  it('rejects pending jobs on worker failure and reports the main-thread fallback', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const worker = new WorldWorker();
    const pending = worker.parse('{}');
    FakeWorker.instance.emit('error', { message: 'worker crashed' });
    await expect(pending).rejects.toThrow('worker crashed');
    expect(FakeWorker.instance.terminated).toBe(true);
    expect(worker.warning).toContain('main thread');
    await expect(worker.parse('{"elements":[]}')).resolves.toEqual({ buildings: [], lines: [], protectedLines: [], coastlines: [] });
  });
});
