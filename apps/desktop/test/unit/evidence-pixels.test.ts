import { describe, expect, it } from "vitest";
import { CHANNEL_TOLERANCE, countDifferingPixels } from "../evidence/lib/pixels";

function bgra(width: number, height: number, fill = 0): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  data.fill(fill);
  // Opaque by default; tests that care about alpha overwrite it.
  for (let pixel = 0; pixel < width * height; pixel += 1) data[pixel * 4 + 3] = 255;
  return data;
}

describe("masked pixel comparison", () => {
  it("reports zero for identical bitmaps", () => {
    const result = countDifferingPixels(bgra(4, 3, 10), bgra(4, 3, 10), 4, 3, []);
    expect(result.differingPixels).toBe(0);
    expect(result.maskedPixels).toBe(0);
    expect(result.channelTolerance).toBe(CHANNEL_TOLERANCE);
  });

  it("counts one pixel that exceeds the channel tolerance", () => {
    const first = bgra(2, 2, 10);
    const second = bgra(2, 2, 10);
    second[3 * 4] = 13; // pixel 3, blue channel, delta 3 > 2
    const result = countDifferingPixels(first, second, 2, 2, []);
    expect(result.differingPixels).toBe(1);
  });

  it("absorbs a two-step antialiasing delta but not three", () => {
    const first = bgra(1, 1, 10);
    const second = bgra(1, 1, 10);
    second[0] = 12;
    expect(countDifferingPixels(first, second, 1, 1, []).differingPixels).toBe(0);
    second[0] = 13;
    expect(countDifferingPixels(first, second, 1, 1, []).differingPixels).toBe(1);
  });

  it("counts an alpha-only difference", () => {
    const first = bgra(1, 1, 10);
    const second = bgra(1, 1, 10);
    second[3] = 250;
    expect(countDifferingPixels(first, second, 1, 1, []).differingPixels).toBe(1);
  });

  it("excludes a masked region instead of loosening the whole image", () => {
    const first = bgra(4, 2, 10);
    const second = bgra(4, 2, 10);
    // A bright 2x1 block at (1,0) differs entirely.
    for (let x = 1; x < 3; x += 1) second[x * 4] = 200;
    const masked = countDifferingPixels(first, second, 4, 2, [{ x: 1, y: 0, width: 2, height: 1 }]);
    expect(masked.maskedPixels).toBe(2);
    expect(masked.differingPixels).toBe(0);
    // Without the mask both pixels fail.
    expect(countDifferingPixels(first, second, 4, 2, []).differingPixels).toBe(2);
  });

  it("counts overlapping masks once and clamps them to the bitmap", () => {
    const result = countDifferingPixels(bgra(2, 2, 10), bgra(2, 2, 10), 2, 2, [
      { x: -5, y: -5, width: 3, height: 3 },
      { x: 0, y: 0, width: 2, height: 2 },
    ]);
    expect(result.maskedPixels).toBe(4);
  });

  it("rejects differently sized buffers and invalid parameters", () => {
    expect(() => countDifferingPixels(bgra(2, 2), bgra(2, 1), 2, 2, [])).toThrow(/does not match/);
    expect(() => countDifferingPixels(bgra(2, 2), bgra(2, 2), 2, 2, [], -1)).toThrow(
      /invalid channel tolerance/,
    );
    expect(() => countDifferingPixels(bgra(0, 0), bgra(0, 0), 0, 0, [])).toThrow(
      /invalid bitmap size/,
    );
  });
});
