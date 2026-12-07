export function flightDelta(keys: ReadonlySet<string>, yaw: number, dt: number): { x: number; y: number; z: number } {
  const forward = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
  const sideways = Number(keys.has('ArrowRight') || keys.has('KeyD')) - Number(keys.has('ArrowLeft') || keys.has('KeyA'));
  const vertical = Number(keys.has('ArrowUp')) - Number(keys.has('ArrowDown'));
  const length = Math.hypot(forward, sideways, vertical);
  if (!length) return { x: 0, y: 0, z: 0 };
  const speed = 40 * dt / length;
  return {
    x: (sideways * Math.cos(yaw) - forward * Math.sin(yaw)) * speed,
    y: vertical * speed,
    z: (-forward * Math.cos(yaw) - sideways * Math.sin(yaw)) * speed
  };
}

export function flightPathClear(
  from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number },
  canOccupy: (x: number, y: number, z: number) => boolean
): boolean {
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) / 0.4));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    if (!canOccupy(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t,
      from.z + (to.z - from.z) * t)) return false;
  }
  return true;
}
