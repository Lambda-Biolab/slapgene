/**
 * GX2 — a typed source interval is a design region, not a prepared molecule.
 *
 * Independent fixture: a 600 bp synthetic template and a hand counted 39 bp
 * interval [100, 139). A 40 bp forward tail and a 40 bp reverse tail make the
 * physical amplicon 39 + 40 + 40 = 119 bp. No planner is used to derive these
 * numbers; the test computes them from the interval length.
 */
import { describe, expect, it } from "vitest";

import { generatedResidues } from "../fixtures/gibson-next-wave/experiment";
import { transferSourceRangeToPcrPlan } from "../../src/renderer/src/assembly-source-range";
import {
  planFragment,
  type WizardSourceDocument,
} from "../../src/renderer/src/assembly-wizard-model";

// Independent frozen fixture generator, not the planner under test.
const TEMPLATE = generatedResidues(600, 2);
const SOURCE: WizardSourceDocument = {
  documentId: "doc-600",
  name: "600 bp template",
  residues: TEMPLATE,
  topology: "linear",
};
const CIRCULAR: WizardSourceDocument = {
  ...SOURCE,
  documentId: "doc-circle",
  topology: "circular",
};
const REGION = TEMPLATE.slice(100, 139);
// A separate 600 bp circular vector supplies the two homology ends. Its
// sequence is independent of the insert template, so each primer binds once.
const VECTOR = generatedResidues(600, 0xc0ffee);
const TAIL_F = VECTOR.slice(VECTOR.length - 40);
const TAIL_R = VECTOR.slice(0, 40);
/** Independent 4-base complement, written here rather than calling science. */
function complement(bases: string): string {
  return [...bases]
    .reverse()
    .map((base) => ({ A: "T", C: "G", G: "C", T: "A" })[base] ?? base)
    .join("");
}

describe("GX2 source-range provenance", () => {
  it("leaves a typed range pending until a PCR plan is transferred", () => {
    const planned = planFragment({
      rowKey: "row-range",
      name: "39 bp insert",
      source: SOURCE,
      pasted: null,
      region: "selection",
      selection: { kind: "range", start: 100, end: 139 },
      orientation: "+",
      sourceMode: "direct",
      amplicon: null,
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.part.residues).toBe(REGION);
    expect(planned.part.physicalEnds).toBe("design-region");
    expect(planned.part.preparationDeclaration).toBeUndefined();
  });

  it("accepts an explicit declared-prepared-linear provenance only for a supplied linear molecule", () => {
    const declared = planFragment({
      rowKey: "row-supplied",
      name: "supplied linear",
      source: SOURCE,
      pasted: null,
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "direct",
      amplicon: null,
      preparationDeclaration: "declared-prepared-linear",
    });
    expect(declared.ok).toBe(true);
    if (declared.ok) {
      expect(declared.part.physicalEnds).toBe("declared-prepared-linear");
      expect(declared.part.preparationDeclaration).toBe("declared-prepared-linear");
    }

    const fake = planFragment({
      rowKey: "row-range",
      name: "design region",
      source: SOURCE,
      pasted: null,
      region: "selection",
      selection: { kind: "range", start: 100, end: 139 },
      orientation: "+",
      sourceMode: "direct",
      amplicon: null,
      preparationDeclaration: "declared-prepared-linear",
    });
    expect(fake.ok).toBe(false);
    if (!fake.ok) expect(fake.code).toBe("assembly.wizard.range-not-prepared-declared");

    const synthetic = planFragment({
      rowKey: "row-synthetic",
      name: "synthetic insert",
      source: SOURCE,
      pasted: null,
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "direct",
      amplicon: null,
      preparationDeclaration: "synthetic",
    });
    expect(synthetic.ok).toBe(true);
    if (synthetic.ok) expect(synthetic.part.physicalEnds).toBe("declared-prepared-linear");
  });

  it("transfers an applied interval atomically into the PCR plan with the exact 119 bp amplicon", () => {
    // The wizard's 1-based inclusive fields 101..139 are the core 0-based
    // half-open interval [100, 139), 39 bases; the transfer must report it.
    const outcome = transferSourceRangeToPcrPlan({
      source: SOURCE,
      fromText: "101",
      toText: "139",
      orientation: "+",
      forwardTail: TAIL_F,
      reverseTail: TAIL_R,
    });
    expect(outcome.ok, outcome.ok ? "planned" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.span).toEqual({ kind: "range", start: 100, end: 139 });
    expect(outcome.expected).toBe(REGION);
    expect(outcome.expected.length).toBe(39);
    expect(outcome.plan.amplicon.residues).toBe(`${TAIL_F}${REGION}${complement(TAIL_R)}`);
    expect(outcome.plan.amplicon.residues).toHaveLength(39 + 40 + 40);
  });

  it("refuses malformed, reversed and out-of-document drafts without creating a partial plan", () => {
    const cases: readonly { readonly from: string; readonly to: string; readonly code: string }[] =
      [
        { from: "abc", to: "139", code: "assembly.source-range.invalid-text" },
        { from: "139", to: "101", code: "assembly.source-range.invalid-text" },
        { from: "1", to: "601", code: "assembly.source-range.invalid-text" },
      ];
    for (const entry of cases) {
      const outcome = transferSourceRangeToPcrPlan({
        source: SOURCE,
        fromText: entry.from,
        toText: entry.to,
        orientation: "+",
        forwardTail: TAIL_F,
        reverseTail: TAIL_R,
      });
      expect(outcome.ok, entry.from).toBe(false);
      if (!outcome.ok) expect(outcome.code).toBe(entry.code);
    }
    // A circular wrap typed as a range is a design region, never a linear
    // molecule with ends at the serialized origin.
    const wrapped = transferSourceRangeToPcrPlan({
      source: CIRCULAR,
      fromText: "580",
      toText: "20",
      orientation: "+",
      forwardTail: TAIL_F,
      reverseTail: TAIL_R,
    });
    expect(wrapped.ok).toBe(false);
    if (!wrapped.ok) expect(wrapped.code).toBe("assembly.source-range.invalid-text");
  });
});
