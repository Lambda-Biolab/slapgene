/**
 * The wizard's insert PCR seam against the source document.
 *
 * The fixture is a labelled synthetic stand-in of the user's insert:
 * `CAGA12-Luc2 reporter construct.dna`, linear, 2,151 bp, with a `luc2`-sized
 * region at [300, 1950). The real `.dna` file is not in this checkout.
 *
 * The binding coordinates are asserted in the source's own frame (300 and
 * 1950, not 0 and 1650), which is what proves the design is not built on a
 * pre-sliced fragment.
 */
import { describe, expect, it } from "vitest";

import { reverseComplement } from "@slapgene/science";

import { planInsertPcrForRow } from "../../src/renderer/src/assembly-pcr-planning";
import {
  planFragment,
  type Orientation,
  type WizardSourceDocument,
} from "../../src/renderer/src/assembly-wizard-model";

function syntheticDna(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}

const INSERT = syntheticDna(2151, 0xbeef_0002);
const REGION = { kind: "range", start: 300, end: 1950 } as const;
const REGION_RESIDUES = INSERT.slice(300, 1950);
const FORWARD_TAIL = "ACGTTGCAAGTCCTAGGCTA";
const REVERSE_TAIL = "TAGCCTAGGACTTGCAACGT";

const SOURCE: WizardSourceDocument = {
  documentId: "doc-insert",
  name: "CAGA12-Luc2 (synthetic stand-in)",
  residues: INSERT,
  topology: "linear",
};

function expectedInput(orientation: Orientation): string {
  const region = orientation === "+" ? REGION_RESIDUES : reverseComplement(REGION_RESIDUES);
  return `${FORWARD_TAIL}${region}${reverseComplement(REVERSE_TAIL)}`;
}

describe("planInsertPcrForRow: insert PCR on the source molecule", () => {
  it("binds the region at its source coordinates and returns the assembly input", () => {
    const expected = expectedInput("+");
    const outcome = planInsertPcrForRow({
      source: SOURCE,
      span: REGION,
      orientation: "+",
      forwardTail: FORWARD_TAIL,
      reverseTail: REVERSE_TAIL,
      expected,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const plan = outcome.plan;
    expect(plan.amplicon.residues).toBe(expected);
    expect(plan.amplicon.start).toBe(300);
    expect(plan.amplicon.end).toBe(1950);
    expect(plan.amplicon.sourceLength).toBe(1650);
    expect(plan.product).toBe(expected);
    expect(plan.binding.forward.start).toBe(300);
    expect(plan.binding.forward.strand).toBe("+");
    expect(plan.binding.reverse.strand).toBe("-");
    expect(plan.binding.reverse.end).toBe(1950);
    expect(plan.pair.forward.tail).toBe(FORWARD_TAIL);
    expect(plan.pair.reverse.tail).toBe(REVERSE_TAIL);
    expect(plan.pair.forward.sequence.startsWith(FORWARD_TAIL)).toBe(true);
    expect(plan.pair.forward.bindingRegion).toBe(
      INSERT.slice(300, 300 + plan.pair.forward.bindingRegion.length),
    );
  });

  it("keeps the physical pair identical and publishes the oriented input for a reversed row", () => {
    const expected = expectedInput("-");
    const outcome = planInsertPcrForRow({
      source: SOURCE,
      span: REGION,
      orientation: "-",
      forwardTail: FORWARD_TAIL,
      reverseTail: REVERSE_TAIL,
      expected,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const plan = outcome.plan;
    expect(plan.amplicon.residues).toBe(expected);
    expect(plan.product).toBe(reverseComplement(expected));
    expect(plan.binding.forward.start).toBe(300);
    expect(plan.binding.reverse.end).toBe(1950);
  });

  it("refuses an equal-length input that is not the region plus its tails", () => {
    const expected = expectedInput("+");
    const base = expected.charAt(10);
    const altered = `${expected.slice(0, 10)}${base === "A" ? "C" : "A"}${expected.slice(11)}`;
    const outcome = planInsertPcrForRow({
      source: SOURCE,
      span: REGION,
      orientation: "+",
      forwardTail: FORWARD_TAIL,
      reverseTail: REVERSE_TAIL,
      expected: altered,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("science.gibson-pcr.input-mismatch");
  });

  it("refuses a caret instead of treating it as a region", () => {
    const outcome = planInsertPcrForRow({
      source: SOURCE,
      span: { kind: "caret", start: 300, end: 300 },
      orientation: "+",
      forwardTail: FORWARD_TAIL,
      reverseTail: REVERSE_TAIL,
      expected: "",
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("assembly.pcr.region-required");
  });

  it("plans the same amplicon the template row plan will consume", () => {
    const expected = expectedInput("+");
    const outcome = planInsertPcrForRow({
      source: SOURCE,
      span: REGION,
      orientation: "+",
      forwardTail: FORWARD_TAIL,
      reverseTail: REVERSE_TAIL,
      expected,
    });
    if (!outcome.ok) throw new Error(outcome.code);
    const fragment = planFragment({
      rowKey: "doc-insert",
      name: "luc2",
      source: SOURCE,
      pasted: null,
      region: "selection",
      selection: REGION,
      orientation: "+",
      sourceMode: "template",
      amplicon: outcome.plan.amplicon,
    });
    expect(fragment.ok).toBe(true);
    if (fragment.ok) {
      expect(fragment.part.residues).toBe(expected);
      expect(fragment.part.origin).toBe(300);
    }
  });
});
