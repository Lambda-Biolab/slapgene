/** Circular-map base mapping shared by `sequence-overlay.ts` and its tests. */

function normalizeAngle(angle: number): number {
  return ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
}

/** The 1-based circular base for a screen angle and view rotation. */
export function circularBaseNumber(angle: number, rotation: number, length: number): number | null {
  if (!Number.isFinite(length) || length <= 0) return null;
  const normalized = normalizeAngle(angle - rotation);
  if (!Number.isFinite(normalized)) return null;
  return (Math.floor((normalized / (Math.PI * 2)) * length) % length) + 1;
}
