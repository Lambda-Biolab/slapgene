/**
 * R6 / R2 exact PCR residue oracles.
 *
 * These checks drive the science PCR planners with the independently derived
 * fixture from `apps/desktop/test/fixtures/gibson-r/oracles.ts`. They pin the
 * residue, tail and footprint facts that a PCR intermediate mapping must
 * reproduce for reversed, origin-spanning and vector PCR. No expected value is
 * taken from a planner result.
 */
import { describe, expect, it } from "vitest";

import {
  expectedInsertPcrProduct,
  planGibsonVectorPcr,
  planInsertPcr,
  reverseComplement,
} from "../src/index.js";

import {
  INSERT_FORWARD_TAIL_20,
  INSERT_REVERSE_TAIL_20,
  INSERT_TEMPLATE_300,
  R2_EXPECTED,
  REVERSED_WRAPPED_90,
  VECTOR_BACKBONE_300,
  VECTOR_OPEN_AT,
  VECTOR_TEMPLATE_300,
  WRAPPED_REGION_50,
  WRAPPED_REGION_SPAN,
  fixtureConflicts,
} from "../../../apps/desktop/test/fixtures/gibson-r/oracles";

describe("R6 / R2 PCR residue fixtures", () => {
  it("has no self-contradictory derived value", () => {
    expect(fixtureConflicts()).toEqual([]);
  });

  it("vector PCR reproduces the 300 bp retained backbone across the origin", () => {
    const outcome = planGibsonVectorPcr({
      template: { residues: VECTOR_TEMPLATE_300, topology: "circular" },
      retained: VECTOR_BACKBONE_300,
      removed: null,
      junction: VECTOR_OPEN_AT,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const plan = outcome.plan;
    expect(plan.product).toBe(VECTOR_BACKBONE_300);
    expect(plan.amplicon.residues).toBe(VECTOR_BACKBONE_300);
    expect(plan.amplicon.length).toBe(R2_EXPECTED.vectorBackboneLength);
    expect(plan.amplicon.sourceStart).toBe(VECTOR_OPEN_AT);
    expect(plan.amplicon.sourceEnd).toBe(VECTOR_OPEN_AT);
    expect(plan.amplicon.wraps).toBe(R2_EXPECTED.vectorAmpliconWraps);
    expect(plan.forward.bindingStart).toBe(VECTOR_OPEN_AT);
    expect(plan.reverse.tail).toBe("");
    expect(plan.forward.tail).toBe("");
    expect(plan.reverse.bindingEnd).toBe(VECTOR_OPEN_AT);
  });

  it("reverse-oriented wrapped insert uses tail + rc(source) + rc(reverse tail)", () => {
    const expected = expectedInsertPcrProduct(
      WRAPPED_REGION_50,
      "-",
      INSERT_FORWARD_TAIL_20,
      INSERT_REVERSE_TAIL_20,
    );
    expect(expected).toBe(REVERSED_WRAPPED_90);
    expect(expected).toHaveLength(R2_EXPECTED.reversedInsertLength);

    const outcome = planInsertPcr({
      template: { residues: INSERT_TEMPLATE_300, topology: "circular" },
      region: WRAPPED_REGION_SPAN,
      orientation: "-",
      forwardTail: INSERT_FORWARD_TAIL_20,
      reverseTail: INSERT_REVERSE_TAIL_20,
      expected,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const plan = outcome.plan;
    // The amplifier publishes the physical top strand; the row's assembled
    // insert is its reverse complement. Both are checked byte for byte.
    expect(reverseComplement(plan.product)).toBe(expected);
    // The published amplicon is already in the row's assembly orientation.
    expect(plan.amplicon.residues).toBe(REVERSED_WRAPPED_90);
    expect(plan.amplicon.sourceStart).toBe(WRAPPED_REGION_SPAN.start);
    expect(plan.amplicon.sourceEnd).toBe(WRAPPED_REGION_SPAN.end);
    expect(plan.amplicon.wraps).toBe(true);
    expect(plan.amplicon.length).toBe(R2_EXPECTED.wrappedRegionLength + 40);
    // On a reverse row the two physical primers swap assembly-frame tails;
    // neither tail is rewritten, the reverse complement is the strand itself.
    expect(plan.forward.tail).toBe(INSERT_REVERSE_TAIL_20);
    expect(plan.reverse.tail).toBe(INSERT_FORWARD_TAIL_20);
    expect(plan.forward.bindingStart).toBe(WRAPPED_REGION_SPAN.start);
    expect(plan.reverse.bindingEnd).toBe(WRAPPED_REGION_SPAN.end);
  });

  it("forward-oriented wrapped insert keeps the tail order", () => {
    const expected = expectedInsertPcrProduct(
      WRAPPED_REGION_50,
      "+",
      INSERT_FORWARD_TAIL_20,
      INSERT_REVERSE_TAIL_20,
    );
    expect(expected.slice(20, 70)).toBe(WRAPPED_REGION_50);
    expect(expected.slice(70)).toBe(reverseComplement(INSERT_REVERSE_TAIL_20));
    const outcome = planInsertPcr({
      template: { residues: INSERT_TEMPLATE_300, topology: "circular" },
      region: WRAPPED_REGION_SPAN,
      orientation: "+",
      forwardTail: INSERT_FORWARD_TAIL_20,
      reverseTail: INSERT_REVERSE_TAIL_20,
      expected,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.product).toBe(expected);
    expect(outcome.plan.amplicon.wraps).toBe(true);
  });

  it("keeps a circular donor from being used as a linear assembly input", () => {
    const outcome = planInsertPcr({
      template: { residues: INSERT_TEMPLATE_300, topology: "circular" },
      region: { start: 10, end: 20 },
      orientation: "+",
      forwardTail: "",
      reverseTail: "",
      expected: "",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.input-mismatch");
    // The named refusal names the length difference, never an invented tail.
    expect(outcome.message).toContain("10 bp");
  });
});
