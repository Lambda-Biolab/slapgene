/**
 * Masked pixel comparison for the Electron evidence harness.
 *
 * The comparison runs on raw BGRA bitmaps (`nativeImage.toBitmap()` order),
 * because the main process can decode a screenshot PNG without an extra
 * dependency and the pure function below stays unit-testable without Electron.
 *
 * The rule is explicit: every volatile region is masked by coordinate, and
 * outside those regions no pixel may differ by more than `channelTolerance`
 * (a small allowance for LCD subpixel antialiasing, never a whole-image
 * loosening). A non-zero differing-pixel count fails the capture run and the
 * count is written to the manifest.
 */

export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MaskedPixelDiff {
  readonly width: number;
  readonly height: number;
  readonly channelTolerance: number;
  readonly maskedPixels: number;
  readonly differingPixels: number;
}

/** Documented per-channel tolerance; see docs/rewrite/evidence-harness.md. */
export const CHANNEL_TOLERANCE = 2;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function assertBitmapSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`invalid bitmap size ${String(width)}x${String(height)}`);
  }
}

function assertChannelTolerance(channelTolerance: number): void {
  if (!Number.isInteger(channelTolerance) || channelTolerance < 0 || channelTolerance > 255) {
    throw new Error(`invalid channel tolerance ${String(channelTolerance)}`);
  }
}

function assertBitmapLengths(
  first: Uint8Array,
  second: Uint8Array,
  expected: number,
  width: number,
  height: number,
): void {
  if (first.length !== expected || second.length !== expected) {
    throw new Error(
      `bitmap length ${String(first.length)}/${String(second.length)} does not match ${String(width)}x${String(height)}x4`,
    );
  }
}

/** One bit per masked pixel; overlaps are counted once. */
function maskPixels(
  width: number,
  height: number,
  masks: readonly PixelRect[],
): { readonly masked: Uint8Array; readonly maskedPixels: number } {
  const masked = new Uint8Array(width * height);
  let maskedPixels = 0;
  for (const mask of masks) {
    const left = clamp(Math.round(mask.x), 0, width);
    const top = clamp(Math.round(mask.y), 0, height);
    const right = clamp(Math.round(mask.x + mask.width), 0, width);
    const bottom = clamp(Math.round(mask.y + mask.height), 0, height);
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        const index = y * width + x;
        if (masked[index] === 0) {
          masked[index] = 1;
          maskedPixels += 1;
        }
      }
    }
  }
  return { masked, maskedPixels };
}

/** A pixel differs when any BGRA channel is beyond the tolerance. */
function pixelDiffers(
  first: Uint8Array,
  second: Uint8Array,
  offset: number,
  channelTolerance: number,
): boolean {
  return (
    Math.abs(first[offset]! - second[offset]!) > channelTolerance ||
    Math.abs(first[offset + 1]! - second[offset + 1]!) > channelTolerance ||
    Math.abs(first[offset + 2]! - second[offset + 2]!) > channelTolerance ||
    Math.abs(first[offset + 3]! - second[offset + 3]!) > channelTolerance
  );
}

function countDifferences(
  first: Uint8Array,
  second: Uint8Array,
  width: number,
  height: number,
  masked: Uint8Array,
  channelTolerance: number,
): number {
  let differingPixels = 0;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    if (masked[pixel] === 1) continue;
    if (pixelDiffers(first, second, pixel * 4, channelTolerance)) differingPixels += 1;
  }
  return differingPixels;
}

/**
 * Counts pixels that differ outside the masks.
 *
 * A pixel differs when any BGRA channel differs by more than
 * `channelTolerance`. Masked pixels (any mask, overlaps counted once) are
 * excluded before the difference is measured. Both buffers must be the same
 * length, `width * height * 4`.
 */
export function countDifferingPixels(
  first: Uint8Array,
  second: Uint8Array,
  width: number,
  height: number,
  masks: readonly PixelRect[],
  channelTolerance: number = CHANNEL_TOLERANCE,
): MaskedPixelDiff {
  assertBitmapSize(width, height);
  assertChannelTolerance(channelTolerance);
  assertBitmapLengths(first, second, width * height * 4, width, height);

  const { masked, maskedPixels } = maskPixels(width, height, masks);
  const differingPixels = countDifferences(first, second, width, height, masked, channelTolerance);
  return { width, height, channelTolerance, maskedPixels, differingPixels };
}
