/**
 * The typed source-range fields and their core-span conversion.
 *
 * SnapGene shows a fragment selection as 1-based inclusive (`76..610`); the
 * plan works in 0-based half-open core spans. A linear map cannot always be
 * dragged across a large interval, so the typed fields are the exact path.
 */
import { describe, expect, it } from "vitest";

import { rangeSpanFromText } from "../../src/renderer/src/components/assembly/assembly-derivations";

describe("typed source range", () => {
  it("converts a 1-based inclusive range to the core half-open span", () => {
    expect(rangeSpanFromText("76", "610", 720)).toEqual({ kind: "range", start: 75, end: 610 });
    expect(rangeSpanFromText("1", "720", 720)).toEqual({ kind: "range", start: 0, end: 720 });
  });

  it("rejects anything that is not a whole, ordered range inside the molecule", () => {
    for (const [from, to] of [
      ["0", "10"],
      ["610", "76"],
      ["76", "721"],
      ["7.5", "610"],
      ["", "610"],
    ]) {
      expect(rangeSpanFromText(from!, to!, 720)).toBeNull();
    }
  });
});
