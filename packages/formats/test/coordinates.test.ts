import { describe, expect, it } from "vitest";

import {
  classifyLocation,
  fromInclusiveRange,
  fromPrimerBindingRange,
  orderSegmentsForStrand,
  reverseComplement,
  toInclusiveRange,
} from "../src/coordinates.js";

describe("format coordinates", () => {
  it("converts 1-based inclusive ranges to half-open spans", () => {
    const result = fromInclusiveRange(1, 90, 240, "linear", "$");
    expect(result.diagnostics).toEqual([]);
    expect(result.segments).toEqual([{ start: 0, end: 90 }]);
  });

  it("splits an origin-wrapping inclusive range into ordered segments", () => {
    const result = fromInclusiveRange(201, 10, 240, "circular", "$");
    expect(result.diagnostics).toEqual([]);
    expect(result.segments).toEqual([
      { start: 200, end: 240 },
      { start: 0, end: 10 },
    ]);
  });

  it("converts 0-based inclusive primer binding sites", () => {
    expect(fromPrimerBindingRange(0, 0, 240, "linear", "$").segments).toEqual([
      { start: 0, end: 1 },
    ]);
    expect(fromPrimerBindingRange(10, 29, 240, "linear", "$").segments).toEqual([
      { start: 10, end: 30 },
    ]);
    expect(fromPrimerBindingRange(230, 5, 240, "circular", "$").segments).toEqual([
      { start: 230, end: 240 },
      { start: 0, end: 6 },
    ]);
  });

  it("rejects a primer origin wrap on a linear molecule", () => {
    const result = fromPrimerBindingRange(230, 5, 240, "linear", "$");
    expect(result.segments).toEqual([]);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.primer-wrap-on-linear",
    );
  });

  it("rejects an origin wrap on a linear molecule", () => {
    const result = fromInclusiveRange(201, 10, 240, "linear", "$");
    expect(result.segments).toEqual([]);
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "codec.coordinates.wrap-on-linear",
    );
  });

  it("classifies single, joined and circular-wrap locations", () => {
    expect(classifyLocation([{ start: 0, end: 10 }], "linear", 240, "$").location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 10 }],
    });
    expect(
      classifyLocation(
        [
          { start: 60, end: 70 },
          { start: 40, end: 50 },
        ],
        "linear",
        240,
        "$",
      ).location,
    ).toEqual({
      kind: "joined",
      segments: [
        { start: 60, end: 70 },
        { start: 40, end: 50 },
      ],
    });
    expect(
      classifyLocation(
        [
          { start: 200, end: 240 },
          { start: 0, end: 10 },
        ],
        "circular",
        240,
        "$",
      ).location,
    ).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 200, end: 240 },
        { start: 0, end: 10 },
      ],
    });
  });

  it("classifies either arm order as a circular wrap and keeps the stored order", () => {
    expect(
      classifyLocation(
        [
          { start: 0, end: 10 },
          { start: 200, end: 240 },
        ],
        "circular",
        240,
        "$",
      ).location,
    ).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 0, end: 10 },
        { start: 200, end: 240 },
      ],
    });

    // Symmetry is a circular-molecule rule. On a linear molecule the same
    // origin-first pair is a legitimate two-range join, not a wrap.
    expect(
      classifyLocation(
        [
          { start: 0, end: 10 },
          { start: 200, end: 240 },
        ],
        "linear",
        240,
        "$",
      ).location?.kind,
    ).toBe("joined");

    // Symmetry is only about arm order: a two-segment pair whose arms do not
    // meet at the origin is still a joined location.
    expect(
      classifyLocation(
        [
          { start: 0, end: 10 },
          { start: 200, end: 230 },
        ],
        "circular",
        240,
        "$",
      ).location?.kind,
    ).toBe("joined");
  });

  it("converts back to a 1-based inclusive range without mixing conventions", () => {
    expect(toInclusiveRange({ start: 200, end: 240 })).toEqual({ start: 201, end: 240 });
  });

  it("orders reverse-strand segments in transcription order", () => {
    expect(
      orderSegmentsForStrand(
        [
          { start: 40, end: 50 },
          { start: 60, end: 70 },
        ],
        "reverse",
      ),
    ).toEqual([
      { start: 60, end: 70 },
      { start: 40, end: 50 },
    ]);
  });

  it("reverse-complements IUPAC DNA", () => {
    expect(reverseComplement("ACGTRYN")).toBe("NRYACGT");
  });
});
