import { describe, expect, it } from 'vitest';
import { flightDelta, flightPathClear } from '../src/flight';

describe('flight controls', () => {
  it('moves sideways with left/right and vertically with up/down', () => {
    expect(flightDelta(new Set(['ArrowLeft', 'ArrowUp']), 0, 1)).toEqual({
      x: -40 / Math.sqrt(2), y: 40 / Math.sqrt(2), z: 0
    });
    expect(flightDelta(new Set(['ArrowDown']), 0, 1).y).toBe(-40);
    expect(flightDelta(new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']), 0, 1))
      .toEqual({ x: 0, y: 0, z: 0 });
  });

  it('uses the camera yaw for horizontal motion while preserving altitude', () => {
    const motion = flightDelta(new Set(['KeyW']), Math.PI / 2, 0.5);
    expect(motion.x).toBeCloseTo(-20);
    expect(motion.y).toBe(0);
    expect(motion.z).toBeCloseTo(0);
  });

  it('checks intermediate flight positions to prevent crossing a building in one frame', () => {
    const clear = (x: number, y: number) => !(x >= 0.8 && x <= 1.2 && y < 10);
    expect(flightPathClear({ x: 0, y: 5, z: 0 }, { x: 2, y: 5, z: 0 }, clear)).toBe(false);
    expect(flightPathClear({ x: 0, y: 12, z: 0 }, { x: 2, y: 12, z: 0 }, clear)).toBe(true);
    expect(flightPathClear({ x: 1, y: 12, z: 0 }, { x: 1, y: 8, z: 0 }, clear)).toBe(false);
  });
});
