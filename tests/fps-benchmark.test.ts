import { describe, expect, it } from 'vitest';
import { FpsBenchmark } from '../src/fps-benchmark';

describe('FPS benchmark', () => {
  it('associates a slow interval with the preceding frame and reports percentiles and phases', () => {
    const benchmark = new FpsBenchmark();
    benchmark.start();
    benchmark.frame(0, { x: 1, y: 2, z: 3, world: 'loading' });
    benchmark.mark('world', 8);
    benchmark.frame(100, { x: 4, y: 5, z: 6, world: 'ready' });
    benchmark.mark('world', 102);
    const report = benchmark.frame(15000, { x: 7, y: 8, z: 9, world: 'ready' });
    expect(report).toContain('p50 100.0 ms');
    expect(report).toContain('p95 14900.0 ms');
    expect(report).toContain('world: 5.00 / 8.00');
    expect(report).toContain('100.0 ms at x=1.0, y=2.0, z=3.0: world 8.0; loading');
    expect(benchmark.running).toBe(false);
  });

  it('discards interrupted samples on restart', () => {
    const benchmark = new FpsBenchmark();
    const context = { x: 0, y: 0, z: 0, world: 'ready' };
    benchmark.start();
    benchmark.frame(0, context);
    benchmark.cancel();
    benchmark.start();
    benchmark.frame(100, context);
    const report = benchmark.frame(15100, context);
    expect(report).toContain('1 frames / 15.0 s');
  });
});
