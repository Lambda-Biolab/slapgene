import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { fromInclusiveRange, fromPrimerBindingRange, toInclusiveRange } from "../src/index.js";

interface InclusiveRange {
  readonly moleculeLength: number;
  readonly start: number;
  readonly end: number;
}

/** One 1-based inclusive range on a linear molecule, with `start <= end`. */
function linearRange(minLength: number, maxLength: number): fc.Arbitrary<InclusiveRange> {
  return fc
    .integer({ min: minLength, max: maxLength })
    .chain((moleculeLength) =>
      fc
        .integer({ min: 1, max: moleculeLength })
        .chain((start) =>
          fc
            .integer({ min: start, max: moleculeLength })
            .map((end) => ({ moleculeLength, start, end })),
        ),
    );
}

describe("format coordinates: property invariants", () => {
  it("round-trips every linear 1-based inclusive range", () => {
    fc.assert(
      fc.property(linearRange(1, 120), ({ moleculeLength, start, end }) => {
        const result = fromInclusiveRange(start, end, moleculeLength, "linear", "$");

        expect(result.diagnostics).toEqual([]);
        expect(result.segments).toHaveLength(1);
        const segment = result.segments[0];
        if (segment === undefined) {
          throw new Error("Expected one segment");
        }
        expect(toInclusiveRange(segment)).toEqual({ start, end });
      }),
    );
  });

  it("round-trips every half-open range through the inclusive convention", () => {
    fc.assert(
      fc.property(
        fc
          .integer({ min: 1, max: 120 })
          .chain((moleculeLength) =>
            fc
              .integer({ min: 0, max: moleculeLength - 1 })
              .chain((start) =>
                fc
                  .integer({ min: start + 1, max: moleculeLength })
                  .map((end) => ({ moleculeLength, start, end })),
              ),
          ),
        ({ moleculeLength, start, end }) => {
          const inclusive = toInclusiveRange({ start, end });
          const result = fromInclusiveRange(
            inclusive.start,
            inclusive.end,
            moleculeLength,
            "linear",
            "$",
          );

          expect(result.diagnostics).toEqual([]);
          expect(result.segments).toEqual([{ start, end }]);
        },
      ),
    );
  });

  it("sums the physical segments to the inclusive circular count", () => {
    fc.assert(
      fc.property(
        fc
          .integer({ min: 1, max: 120 })
          .chain((moleculeLength) =>
            fc.tuple(
              fc.constant(moleculeLength),
              fc.integer({ min: 1, max: moleculeLength }),
              fc.integer({ min: 1, max: moleculeLength }),
            ),
          )
          // `e = s - 1` is the whole-circle wrap encoding `s..s-1`, which the
          // codec refuses as an ambiguous half-open span; the dedicated
          // property below pins that refusal.
          .filter(([, start, end]) => end !== start - 1),
        ([moleculeLength, start, end]) => {
          const result = fromInclusiveRange(start, end, moleculeLength, "circular", "$");
          const physicalLength = result.segments.reduce(
            (total, segment) => total + (segment.end - segment.start),
            0,
          );

          expect(result.diagnostics).toEqual([]);
          expect(physicalLength).toBe(((end - start + moleculeLength) % moleculeLength) + 1);
        },
      ),
    );
  });

  it("refuses the whole-circle wrap encoding `s..s-1` on a circular molecule", () => {
    // `s = 1` would encode the whole circle as `1..n`, which is the accepted
    // encoding and is covered by the property above; start at `s = 2` so every
    // generated range stays in the refused `s..s-1` branch.
    fc.assert(
      fc.property(
        fc
          .integer({ min: 2, max: 120 })
          .chain((moleculeLength) =>
            fc
              .integer({ min: 2, max: moleculeLength })
              .map((start) => ({ moleculeLength, start, end: start - 1 })),
          ),
        ({ moleculeLength, start, end }) => {
          const result = fromInclusiveRange(start, end, moleculeLength, "circular", "$");

          expect(result.segments).toEqual([]);
          expect(result.diagnostics).toHaveLength(1);
          expect(result.diagnostics[0]?.code).toBe("codec.coordinates.range-invalid");
        },
      ),
    );
  });

  it("rejects a wrapping linear range with a diagnostic and no segments", () => {
    fc.assert(
      fc.property(
        fc
          .integer({ min: 2, max: 120 })
          .chain((moleculeLength) =>
            fc
              .integer({ min: 2, max: moleculeLength })
              .chain((start) =>
                fc
                  .integer({ min: 1, max: start - 1 })
                  .map((end) => ({ moleculeLength, start, end })),
              ),
          ),
        ({ moleculeLength, start, end }) => {
          const result = fromInclusiveRange(start, end, moleculeLength, "linear", "$");

          expect(result.segments).toEqual([]);
          expect(result.diagnostics.length).toBeGreaterThan(0);
        },
      ),
    );
  });

  it("shifts a primer binding range by exactly one base", () => {
    fc.assert(
      fc.property(
        fc
          .integer({ min: 1, max: 120 })
          .chain((moleculeLength) =>
            fc
              .integer({ min: 0, max: moleculeLength - 1 })
              .chain((start) =>
                fc
                  .integer({ min: start, max: moleculeLength - 1 })
                  .map((end) => ({ moleculeLength, start, end })),
              ),
          ),
        ({ moleculeLength, start, end }) => {
          const primer = fromPrimerBindingRange(start, end, moleculeLength, "linear", "$");
          const feature = fromInclusiveRange(start + 1, end + 1, moleculeLength, "linear", "$");

          expect(primer.diagnostics).toEqual([]);
          expect(primer.segments).toEqual(feature.segments);
        },
      ),
    );
  });
});
