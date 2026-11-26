import { describe, expect, it } from 'vitest';
import { flightDelta } from '../src/flight';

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
});
