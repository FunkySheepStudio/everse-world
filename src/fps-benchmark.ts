export type FrameContext = {
  x: number;
  y: number;
  z: number;
  world: string;
};

type Frame = { interval: number; context: FrameContext; phases: Record<string, number> };

export class FpsBenchmark {
  private frames: Frame[] = [];
  private started?: number;
  private previous?: { time: number; context: FrameContext; phases: Record<string, number> };
  private phaseStart = 0;
  private phases: Record<string, number> = {};
  running = false;

  start(): void {
    this.frames = [];
    this.started = undefined;
    this.previous = undefined;
    this.running = true;
  }

  cancel(): void {
    this.running = false;
    this.previous = undefined;
  }

  frame(now: number, context: FrameContext): string | undefined {
    if (!this.running) return;
    if (this.started === undefined) this.started = now;
    if (this.previous) {
      this.frames.push({ interval: now - this.previous.time, context: this.previous.context, phases: this.previous.phases });
    }
    if (now - this.started >= 15000 && this.frames.length) {
      this.running = false;
      return this.report(now - this.started);
    }
    this.previous = { time: now, context, phases: this.phases = {} };
    this.phaseStart = now;
  }

  mark(name: string, now: number): void {
    if (!this.running) return;
    this.phases[name] = now - this.phaseStart;
    this.phaseStart = now;
  }

  private report(elapsed: number): string {
    const intervals = this.frames.map(frame => frame.interval).sort((a, b) => a - b);
    const percentile = (p: number) => intervals[Math.ceil(intervals.length * p) - 1];
    const phaseNames = [...new Set(this.frames.flatMap(frame => Object.keys(frame.phases)))];
    const lines = [
      `${this.frames.length} frames / ${(elapsed / 1000).toFixed(1)} s: ${(this.frames.length * 1000 / elapsed).toFixed(1)} FPS`,
      `Frame interval: p50 ${percentile(0.5).toFixed(1)} ms, p95 ${percentile(0.95).toFixed(1)} ms, p99 ${percentile(0.99).toFixed(1)} ms; ${intervals.filter(value => value > 50).length} over 50 ms`,
      'CPU phases (mean / max ms):'
    ];
    for (const name of phaseNames) {
      const values = this.frames.map(frame => frame.phases[name] ?? 0);
      lines.push(`  ${name}: ${(values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2)} / ${Math.max(...values).toFixed(2)}`);
    }
    lines.push('Worst frame intervals (previous frame position and CPU phases):');
    for (const frame of [...this.frames].sort((a, b) => b.interval - a.interval).slice(0, 5)) {
      const { x, y, z, world } = frame.context;
      const phases = Object.entries(frame.phases).map(([name, value]) => `${name} ${value.toFixed(1)}`).join(', ');
      lines.push(`  ${frame.interval.toFixed(1)} ms at x=${x.toFixed(1)}, y=${y.toFixed(1)}, z=${z.toFixed(1)}: ${phases}; ${world.replace(/\s+/g, ' ')}`);
    }
    lines.push('Intervals include browser scheduling and GPU waits. CPU phases measure main-thread submission, not GPU execution; work between frames is not attributed.');
    return lines.join('\n');
  }
}
