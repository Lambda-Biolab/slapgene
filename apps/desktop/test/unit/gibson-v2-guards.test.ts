/**
 * VF06E coordinator guards: v2 shared overlap refuses unsupported policies by
 * name instead of silently falling back to per-primer arms or a hardcoded 40.
 */
import { describe, expect, it } from "vitest";

import { designOverlappingPrimers } from "../../src/renderer/src/assembly-model";

const LEFT = "ACGTTGCAAGTCCTAGGCATTGCAG".repeat(8);
const RIGHT = "GCATTAGCGGATCCTTAGCAAGGTTACC".repeat(8);

function draft(residues: string, name: string) {
  return { key: name, name, residues, topology: "linear" as const };
}

describe("VF06E v2 shared-overlap coordinator guards", () => {
  it("refuses v2 shared range/Tm policy with a named reason and no pairs", async () => {
    const outcome = await designOverlappingPrimers(
      { run: async () => Promise.reject(new Error("science must not run")) } as never,
      [draft(LEFT, "left"), draft(RIGHT, "right")],
      {
        overlapMode: "tm",
        overlapSemantics: "v2-shared",
        requiredTargets: [0, 1],
        overlapWindow: { min: 15, max: 25, target: 20 },
      },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("assembly.overlap.shared-range-unsupported");
      expect(outcome.message).toContain("fixed overlap length");
    }
  });

  it("refuses v2 shared without PCR targets instead of using the legacy path", async () => {
    const outcome = await designOverlappingPrimers(
      { run: async () => Promise.reject(new Error("science must not run")) } as never,
      [draft(LEFT, "left"), draft(RIGHT, "right")],
      { overlapMode: "fixed40", overlapSemantics: "v2-shared", fixedOverlapLength: 40 },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("assembly.overlap.shared-requires-pcr-targets");
    }
  });

  it("refuses v2 shared with an empty PCR target list by the same named code", async () => {
    const outcome = await designOverlappingPrimers(
      { run: async () => Promise.reject(new Error("science must not run")) } as never,
      [draft(LEFT, "left"), draft(RIGHT, "right")],
      {
        overlapMode: "fixed40",
        overlapSemantics: "v2-shared",
        fixedOverlapLength: 40,
        requiredTargets: [],
      },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("assembly.overlap.shared-requires-pcr-targets");
    }
  });
});
