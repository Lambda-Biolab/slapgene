import { describe, expect, it } from "vitest";

import {
  classifyLocation,
  diskOrderForStrand,
  fromInclusiveRange,
  fromPrimerBindingRange,
  reverseComplement,
} from "../src/coordinates.js";

function codes(diagnostics: readonly { readonly code: string }[]): string[] {
  return diagnostics.map((entry) => entry.code);
}

describe("reverseComplement guards", () => {
  it("refuses a base that is not uppercase IUPAC DNA", () => {
    expect(() => reverseComplement("ACGTX")).toThrow(RangeError);
    expect(() => reverseComplement("acgt")).toThrow('Cannot complement non-IUPAC base "t"');
    expect(() => reverseComplement("ACGT ")).toThrow(RangeError);
  });

  it("complements every IUPAC ambiguity code and RNA uracil", () => {
    expect(reverseComplement("ACGTRYSWKMBDHVN")).toBe("NBDHVKMWSRYACGT");
    expect(reverseComplement("ACGU")).toBe("ACGT");
    expect(reverseComplement("")).toBe("");
  });
});

describe("fromInclusiveRange guards", () => {
  it("rejects a range that is not positive 1-based inclusive", () => {
    for (const [start, end] of [
      [0, 10],
      [-5, 10],
      [1.5, 10],
      [10, Number.NaN],
    ] as const) {
      const result = fromInclusiveRange(start, end, 240, "linear", "$.feature");
      expect(result.segments).toEqual([]);
      expect(codes(result.diagnostics)).toEqual(["codec.coordinates.range-invalid"]);
    }
  });

  it("rejects a range whose end is past the molecule", () => {
    const result = fromInclusiveRange(1, 241, 240, "circular", "$.feature");
    expect(result.segments).toEqual([]);
    expect(codes(result.diagnostics)).toEqual(["codec.coordinates.range-out-of-bounds"]);
    expect(result.diagnostics[0]?.message).toContain("exceeds molecule length 240");
  });

  it("reports a one-base circular range the core cannot split", () => {
    const result = fromInclusiveRange(11, 10, 240, "circular", "$.feature");
    expect(result.segments).toEqual([]);
    expect(codes(result.diagnostics)).toEqual(["codec.coordinates.range-invalid"]);
    expect(result.diagnostics[0]?.message).toContain("Invalid circular half-open range");
  });

  it("prefixes diagnostics with the caller's code namespace", () => {
    const result = fromInclusiveRange(0, 10, 240, "linear", "$.feature", "codec.gb");
    expect(codes(result.diagnostics)).toEqual(["codec.gb.range-invalid"]);
  });
});

describe("fromPrimerBindingRange guards", () => {
  it("rejects a binding range that is not non-negative and integral", () => {
    for (const [start, end] of [
      [-1, 5],
      [0, -1],
      [0.5, 5],
      [Number.POSITIVE_INFINITY, 5],
    ] as const) {
      const result = fromPrimerBindingRange(start, end, 240, "linear", "$.primer");
      expect(result.segments).toEqual([]);
      expect(codes(result.diagnostics)).toEqual(["codec.dna.primer-range-invalid"]);
    }
  });

  it("rejects a binding range at or past the molecule length", () => {
    for (const [start, end] of [
      [240, 245],
      [10, 240],
    ] as const) {
      const result = fromPrimerBindingRange(start, end, 240, "circular", "$.primer");
      expect(result.segments).toEqual([]);
      expect(codes(result.diagnostics)).toEqual(["codec.dna.primer-range-out-of-bounds"]);
    }
  });

  it("reports a one-base circular binding range the core cannot split", () => {
    const result = fromPrimerBindingRange(10, 9, 240, "circular", "$.primer");
    expect(result.segments).toEqual([]);
    expect(codes(result.diagnostics)).toEqual(["codec.dna.primer-range-invalid"]);
    expect(result.diagnostics[0]?.message).toContain("Invalid circular half-open range");
  });
});

describe("classifyLocation guards", () => {
  it("refuses a feature with no usable segments", () => {
    const result = classifyLocation([], "linear", 240, "$.feature");
    expect(result.location).toBeNull();
    expect(codes(result.diagnostics)).toEqual(["codec.coordinates.no-segments"]);
  });

  it("reports every unusable segment shape at once", () => {
    const result = classifyLocation(
      [
        { start: -2, end: 10 },
        { start: 30, end: 30 },
        { start: 100, end: 241 },
      ],
      "circular",
      240,
      "$.feature",
    );
    expect(result.location).toBeNull();
    expect(codes(result.diagnostics)).toEqual([
      "codec.coordinates.negative-start",
      "codec.coordinates.empty-segment",
      "codec.coordinates.segment-out-of-bounds",
    ]);
    expect(result.diagnostics.map((entry) => entry.path)).toEqual([
      "$.feature.segments[0]",
      "$.feature.segments[1]",
      "$.feature.segments[2]",
    ]);
  });

  it("refuses a two-segment origin wrap on a linear molecule", () => {
    const result = classifyLocation(
      [
        { start: 200, end: 240 },
        { start: 0, end: 10 },
      ],
      "linear",
      240,
      "$.feature",
    );
    expect(result.location).toBeNull();
    expect(codes(result.diagnostics)).toEqual(["codec.coordinates.wrap-on-linear"]);
  });

  it("keeps a two-segment wrap in place on a circular molecule", () => {
    const result = classifyLocation(
      [
        { start: 200, end: 240 },
        { start: 0, end: 10 },
      ],
      "circular",
      240,
      "$.feature",
    );
    expect(result.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 200, end: 240 },
        { start: 0, end: 10 },
      ],
    });
  });
});

describe("diskOrderForStrand", () => {
  it("rewrites reverse-strand segments into descending source order", () => {
    expect(
      diskOrderForStrand(
        [
          { start: 60, end: 70 },
          { start: 40, end: 50 },
        ],
        "reverse",
      ),
    ).toEqual([
      { start: 40, end: 50 },
      { start: 60, end: 70 },
    ]);
  });

  it("leaves forward-strand and single-segment features untouched", () => {
    const segments = [
      { start: 40, end: 50 },
      { start: 60, end: 70 },
    ];
    expect(diskOrderForStrand(segments, "forward")).toEqual(segments);
    expect(diskOrderForStrand([{ start: 40, end: 50 }], "reverse")).toEqual([
      { start: 40, end: 50 },
    ]);
  });
});
