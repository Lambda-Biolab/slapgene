/**
 * GU0-R2 / UX-02 independent fixed-length shortfall oracle (lane D).
 *
 * Independent derivation: the upstream neighbour is 25 bp long. A requested
 * 40 bp arm cannot be copied from it in full; the most that exists is 25 bp.
 * The arm is either achieved at 40 bp or the request is refused by name. It is
 * never published as "40" while carrying 25 bases.
 *
 * The linear free ends are the non-trigger case: with circularAssembly=false,
 * the first forward primer and the last reverse primer have no neighbour and
 * therefore request no tail at all, so a 40 bp request cannot shortfall there.
 */
import { describe, expect, it } from "vitest";

import {
  LONG_TEMPLATE_1,
  LONG_TEMPLATE_2,
  SHORT_NEIGHBOUR,
  fixtureConflicts,
} from "../fixtures/gibson-ux/wave1";
import {
  assemblyScienceEngine,
  designOverlappingPrimers,
} from "../../src/renderer/src/assembly-model";

const engine = assemblyScienceEngine();

function draft(key: string, residues: string) {
  return { key, name: key, residues, topology: "linear" as const };
}

describe("GU0-R2 fixed 40 bp arm against a 25 bp neighbour", () => {
  it("uses a fixture whose neighbour physically holds only 25 bases", () => {
    expect(fixtureConflicts()).toEqual([]);
    expect(SHORT_NEIGHBOUR).toHaveLength(25);
    expect(LONG_TEMPLATE_1).toHaveLength(200);
    expect(LONG_TEMPLATE_2).toHaveLength(200);
  });

  it("RED at 51dc6c39: refuses the unachievable request instead of publishing 25 as 40", async () => {
    const designed = await designOverlappingPrimers(
      engine,
      [draft("short-neighbour", SHORT_NEIGHBOUR), draft("template", LONG_TEMPLATE_1)],
      { targetTmCelsius: 60, overlapMode: "fixed40", circularAssembly: true },
    );

    expect(designed.ok).toBe(false);
    if (designed.ok) return;
    expect(designed.code).toBe("science.overlapping-primer-design.overlap-length-shortfall");
    expect(designed.message).toContain("40");
    expect(designed.message).toContain("25");
  });

  it("linear ends request no tail and do not refuse a fixed 40 design", async () => {
    const designed = await designOverlappingPrimers(
      engine,
      [draft("first", LONG_TEMPLATE_1), draft("last", LONG_TEMPLATE_2)],
      { targetTmCelsius: 60, overlapMode: "fixed40", circularAssembly: false },
    );
    expect(designed.ok).toBe(true);
    if (!designed.ok) return;
    expect(designed.pairs).toHaveLength(2);
    expect(designed.pairs[0]?.forward.tail).toBe("");
    expect(designed.pairs[1]?.reverse.tail).toBe("");
    expect(designed.pairs[0]?.forward.overlapLength).toBe(0);
    expect(designed.pairs[1]?.reverse.overlapLength).toBe(0);
    // The two internal arms are copied from full 200 bp neighbours.
    expect(designed.pairs[0]?.reverse.tail).toHaveLength(40);
    expect(designed.pairs[1]?.forward.tail).toHaveLength(40);
  });
});
