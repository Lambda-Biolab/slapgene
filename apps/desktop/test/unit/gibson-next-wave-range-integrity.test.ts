/**
 * GP3 — an invalid range draft cannot become a plan; a corrected draft can.
 *
 * Independent derivation
 * ----------------------
 * The clean linear template is 600 deterministic residues. The selected region
 * `[100, 300)` is exactly `template.slice(100, 300)`, 200 bp. Its two primer
 * annealing sites are unique in the synthetic molecule, so a corrected draft
 * must produce that exact amplicon.
 *
 * Typed 1-based inclusive drafts are converted with `rangeSpanFromText`:
 *   "101".."300"  -> { start: 100, end: 300 }      valid
 *   ""/"abc"      -> no span                       malformed
 *   "1".."601"    -> no span                       out of range
 *   "300".."100"  -> no span                       reversed
 *   "10.5".."20"  -> no span                       not a whole base
 *
 * A wrap on a linear source has no expressible span (start >= end); the planner
 * must name that refusal, not fall back to a previously applied region. The
 * current seam pre-empts the science with `assembly.pcr.region-required`; the
 * red assertion pins the science's own code.
 */
import { describe, expect, it } from "vitest";

import type { Span } from "@slapgene/core";

import { planInsertPcrForRow } from "../../src/renderer/src/assembly-pcr-planning";
import { rangeSpanFromText } from "../../src/renderer/src/components/assembly/assembly-derivations";
import { generatedResidues } from "../fixtures/gibson-next-wave/experiment";

const CLEAN_TEMPLATE = generatedResidues(600, 0x5a17e);
const CLEAN_REGION: Span = { kind: "range", start: 100, end: 300 };
const CLEAN_RESIDUES = CLEAN_TEMPLATE.slice(CLEAN_REGION.start, CLEAN_REGION.end);
const SOURCE = {
  documentId: "doc-range",
  name: "range source",
  residues: CLEAN_TEMPLATE,
  topology: "linear" as const,
};

function plan(span: Span, expected = CLEAN_RESIDUES) {
  return planInsertPcrForRow({
    source: SOURCE,
    span,
    orientation: "+",
    forwardTail: "",
    reverseTail: "",
    expected,
  });
}

describe("GP3 typed range drafts", () => {
  it.each([
    { label: "malformed text", from: "abc", to: "300" },
    { label: "blank end", from: "1", to: "" },
    { label: "past the last base", from: "1", to: "601" },
    { label: "reversed", from: "300", to: "100" },
    { label: "fractional", from: "10.5", to: "20" },
    { label: "zero-based position", from: "0", to: "20" },
  ])("does not turn $label into a span", ({ from, to }) => {
    expect(rangeSpanFromText(from, to, CLEAN_TEMPLATE.length)).toBeNull();
  });

  it("turns a corrected draft into the hand-built region and exact amplicon", () => {
    const span = rangeSpanFromText("101", "300", CLEAN_TEMPLATE.length);
    expect(span).toEqual(CLEAN_REGION);
    if (span === null) return;
    const outcome = plan(span);
    expect(outcome.ok, outcome.ok ? "planned" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.amplicon.residues).toBe(CLEAN_RESIDUES);
    expect(outcome.plan.amplicon.length).toBe(200);
    expect(outcome.plan.amplicon.start).toBe(100);
    expect(outcome.plan.amplicon.end).toBe(300);
  });

  it("refuses an out-of-range applied span instead of clamping it", () => {
    const outcome = plan({ kind: "range", start: 0, end: 9999 }, CLEAN_TEMPLATE.slice(0, 200));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.invalid-region");
  });

  it("names a wrap on a linear source instead of reusing an old region", () => {
    const outcome = plan({ kind: "range", start: 500, end: 100 }, "");
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.region-wraps-linear-source");
    expect(outcome.message).toContain("linear source cannot amplify");
  });

  it("still refuses a caret, which is not a region", () => {
    const outcome = plan({ kind: "caret", start: 100, end: 100 }, "");
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.pcr.region-required");
  });
});

describe("GP3 invalid drafts never reach a committed plan", () => {
  it("keeps the previously applied region distinct from an invalid draft", () => {
    // The invalid draft produces no span, so the corrected value is the only
    // one that can be applied; the two are not interchangeable.
    const invalid = rangeSpanFromText("300", "100", CLEAN_TEMPLATE.length);
    const corrected = rangeSpanFromText("401", "500", CLEAN_TEMPLATE.length);
    expect(invalid).toBeNull();
    expect(corrected).toEqual({ kind: "range", start: 400, end: 500 });
    if (corrected === null) return;
    const outcome = plan(corrected, CLEAN_TEMPLATE.slice(400, 500));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.amplicon.residues).toBe(CLEAN_TEMPLATE.slice(400, 500));
    expect(outcome.plan.amplicon.residues).not.toBe(CLEAN_RESIDUES);
  });
});
