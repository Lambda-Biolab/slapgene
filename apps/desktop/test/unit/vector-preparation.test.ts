import { describe, expect, it } from "vitest";
import type {
  ResolvedCut,
  VectorPreparationRequest,
  VectorSource,
} from "../../src/renderer/src/vector-preparation";
import {
  describeVectorPreparation,
  resolveVectorPreparation,
} from "../../src/renderer/src/vector-preparation";

/**
 * The frozen vector-preparation contract.
 *
 * Every expected value here is a coordinate the wizard must show and the
 * science must consume. The fixture is the reported 7,235 bp circular plasmid
 * and the reported range 2,759-3,347 inclusive (589 bp), whose complement is
 * 6,646 bp. Sequence content is generated so no long DNA literal is committed.
 */
const LENGTH = 7235;
const RESIDUES = "ACGTTGCAAG".repeat(Math.ceil(LENGTH / 10)).slice(0, LENGTH);

const CIRCULAR: VectorSource = {
  documentId: "doc-vector",
  name: "pIB2-SEC13-mEGFP",
  residues: RESIDUES,
  topology: "circular",
};

const LINEAR: VectorSource = { ...CIRCULAR, topology: "linear" };

// The user-facing "2,759-3,347 (589 bp)" is 1-based inclusive; spans are
// half-open, so the same selection is 2,758..3,347.
const RANGE = { kind: "range", start: 2758, end: 3347 } as const;
const CARET = { kind: "caret", start: 2846, end: 2846 } as const;

function cut(enzyme: string, at: number, strand: "+" | "-" = "+"): ResolvedCut {
  return { enzyme, cut: at, recognition: at, strand, label: `${enzyme} (${String(at)})` };
}

function resolve(request: Partial<VectorPreparationRequest>) {
  return resolveVectorPreparation({ source: CIRCULAR, selection: null, ...request });
}

describe("vector preparation", () => {
  it("keeps a circular vector whole with no mechanism", () => {
    const outcome = resolve({ declared: "whole" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.preparation.kind).toBe("whole");
    expect(outcome.facts.mechanism).toBe("none");
    expect(outcome.facts.removed).toBeNull();
    expect(outcome.facts.kept).toEqual([{ kind: "range", start: 0, end: LENGTH }]);
    expect(outcome.facts.retainedLength).toBe(LENGTH);
    expect(outcome.facts.requiresPcr).toBe(false);
    expect(outcome.facts.junction).toBeNull();
  });

  it("treats a caret as an insertion point, never as a replacement", () => {
    const outcome = resolve({ selection: CARET, declared: "infer" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.preparation).toEqual({ kind: "insertion-point", position: 2846 });
    expect(outcome.facts.junction).toEqual({ position: 2846, kind: "caret" });
    expect(outcome.facts.removed).toBeNull();
    expect(outcome.facts.retainedLength).toBe(LENGTH);
  });

  it("replaces exactly the selected range and keeps its complement", () => {
    const outcome = resolve({ selection: RANGE, declared: "replace-region" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.preparation).toEqual({ kind: "replace-region", removed: RANGE });
    expect(outcome.facts.removed).toEqual(RANGE);
    expect(outcome.facts.kept).toEqual([
      { kind: "range", start: 3347, end: LENGTH },
      { kind: "range", start: 0, end: 2758 },
    ]);
    expect(outcome.facts.retainedLength).toBe(6646);
    expect(outcome.facts.mechanism).toBe("pcr");
    expect(outcome.facts.requiresPcr).toBe(true);
    // A range's opening is its kept boundary, not a restriction nick: the
    // frozen invariant never lets a range resolve to a cut.
    expect(outcome.facts.junction).toEqual({ position: 3347, kind: "region" });
  });

  it("wraps a replacement whose range crosses position zero", () => {
    const removed = { kind: "range", start: 7100, end: 300 } as const;
    const outcome = resolve({ selection: removed, declared: "replace-region" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.removed).toEqual(removed);
    expect(outcome.facts.kept).toEqual([{ kind: "range", start: 300, end: 7100 }]);
    expect(outcome.facts.retainedLength).toBe(6800);
  });

  it("infers a replacement for a range and a PCR insertion for a caret, never a cut", () => {
    const range = resolve({ selection: RANGE, declared: "infer" });
    expect(range.ok).toBe(true);
    if (!range.ok) return;
    expect(range.facts.preparation.kind).toBe("replace-region");
    expect(range.facts.requiresPcr).toBe(true);
    expect(range.facts.removed).toEqual(RANGE);

    const caret = resolve({ selection: CARET, declared: "infer" });
    expect(caret.ok).toBe(true);
    if (!caret.ok) return;
    expect(caret.facts.preparation.kind).toBe("insertion-point");
    expect(caret.facts.removed).toBeNull();
    expect(caret.facts.junction).toEqual({ position: 2846, kind: "caret" });
  });

  it("refuses a replacement declared on a caret", () => {
    const outcome = resolve({ selection: CARET, declared: "replace-region" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.region-required");
  });

  it("refuses a replacement that removes every base", () => {
    const outcome = resolve({
      selection: { kind: "range", start: 0, end: LENGTH },
      declared: "replace-region",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.empty-replaced-region");
    expect(outcome.message).toContain("every base");
  });

  it("refuses a restriction intent on a range with no explicit cut pair", () => {
    const outcome = resolve({ selection: RANGE, declared: "restriction" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.cut-pair-required");
  });

  it("refuses to pick the first site inside an ambiguous range", () => {
    // Two EcoRI sites inside the selection, so the drawer must not choose one
    // and must refuse under the ambiguity's own name.
    const outcome = resolveVectorPreparation({
      source: {
        documentId: "doc-two-sites",
        name: "two EcoRI sites",
        residues: "GAATTCAAGAATTCAAAA",
        topology: "circular",
      },
      selection: { kind: "range", start: 0, end: 18 },
      declared: "restriction",
      cuts: null,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.ambiguous-cut");
    expect(outcome.message).toMatch(/contains [2-9]\d* catalogue restriction sites/u);
  });

  it("resolves a named cut pair and removes exactly the arc between the nicks", () => {
    const outcome = resolve({
      selection: RANGE,
      declared: "restriction",
      cuts: { first: cut("EcoRI", 2758), second: cut("BamHI", 3347) },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.preparation.kind).toBe("replace-between-cuts");
    expect(outcome.facts.mechanism).toBe("restriction");
    expect(outcome.facts.removed).toEqual({ kind: "range", start: 2758, end: 3347 });
    expect(outcome.facts.kept).toEqual([
      { kind: "range", start: 3347, end: LENGTH },
      { kind: "range", start: 0, end: 2758 },
    ]);
    expect(outcome.facts.retainedLength).toBe(6646);
    expect(outcome.facts.requiresPcr).toBe(false);
    expect(outcome.facts.cuts.map((entry) => entry.enzyme)).toEqual(["EcoRI", "BamHI"]);
    const sentence = describeVectorPreparation(outcome.facts);
    expect(sentence).toContain("3,348-7,235");
    expect(sentence).toContain("1-2,758");
  });

  it("removes the clockwise arc across the origin for a wrap pair", () => {
    const outcome = resolve({
      declared: "restriction",
      cuts: { first: cut("EcoRI", 7000), second: cut("BamHI", 500) },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.removed).toEqual({ kind: "range", start: 7000, end: 500 });
    expect(outcome.facts.kept).toEqual([{ kind: "range", start: 500, end: 7000 }]);
    expect(outcome.facts.retainedLength).toBe(6500);
    expect(outcome.facts.junction).toEqual({ position: 500, kind: "cut" });
  });

  it("accepts the same enzyme twice when the nicks differ", () => {
    const outcome = resolve({
      selection: RANGE,
      declared: "restriction",
      cuts: { first: cut("EcoRI", 2759), second: cut("EcoRI", 3348) },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.cuts).toHaveLength(2);
    expect(outcome.facts.retainedLength).toBe(6646);
  });

  it("refuses two nicks at the same position", () => {
    const outcome = resolve({
      selection: RANGE,
      declared: "restriction",
      cuts: { first: cut("EcoRI", 2759), second: cut("EcoRI", 2759) },
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.empty-replaced-region");
  });

  it("refuses a cut that is not a base of the molecule", () => {
    const outcome = resolve({
      selection: { kind: "caret", start: 2846, end: 2846 },
      declared: "restriction",
      cuts: { first: cut("EcoRI", LENGTH), second: null },
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.invalid-cut-site");
  });

  it("resolves a single cut to one junction and keeps every base", () => {
    const outcome = resolve({
      selection: { kind: "caret", start: 2846, end: 2846 },
      declared: "restriction",
      cuts: { first: cut("EcoRI", 2846), second: null },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.preparation.kind).toBe("single-cut");
    expect(outcome.facts.mechanism).toBe("restriction");
    expect(outcome.facts.removed).toBeNull();
    expect(outcome.facts.retainedLength).toBe(LENGTH);
    expect(outcome.facts.junction).toEqual({ position: 2846, kind: "cut" });
    expect(outcome.facts.cuts).toHaveLength(1);
  });

  it("amplifies the whole circle from one junction", () => {
    const outcome = resolve({
      selection: { kind: "caret", start: 2846, end: 2846 },
      declared: "pcr",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.preparation.kind).toBe("pcr-whole");
    expect(outcome.facts.mechanism).toBe("pcr");
    expect(outcome.facts.requiresPcr).toBe(true);
    expect(outcome.facts.junction).toEqual({ position: 2846, kind: "caret" });
    expect(outcome.facts.retainedLength).toBe(LENGTH);
  });

  it("requires a junction for whole-vector PCR", () => {
    const outcome = resolve({ declared: "pcr" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.junction-required");
  });

  it("names a cut-derived PCR junction as a restriction cut", () => {
    const outcome = resolve({
      declared: "pcr",
      cuts: { first: cut("EcoRI", 2846), second: null },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.facts.junction).toEqual({ position: 2846, kind: "cut" });
    expect(describeVectorPreparation(outcome.facts)).toContain("the restriction cut at 2,847");
  });

  it("refuses a range in the whole-vector PCR intent", () => {
    // A range is a replacement or an exclusion, never a junction; the old
    // implementation borrowed a previously matched cut here.
    const outcome = resolve({ selection: RANGE, declared: "pcr" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.junction-required");
    expect(outcome.message).toContain("range");
  });

  it("refuses restriction and whole-vector PCR on a linear source", () => {
    const restriction = resolveVectorPreparation({
      source: LINEAR,
      selection: CARET,
      declared: "restriction",
      cuts: { first: cut("EcoRI", 10), second: null },
    });
    expect(restriction.ok).toBe(false);
    if (!restriction.ok) {
      expect(restriction.code).toBe("assembly.vector.restriction-requires-circular");
    }
    const pcr = resolveVectorPreparation({
      source: LINEAR,
      selection: CARET,
      declared: "pcr",
    });
    expect(pcr.ok).toBe(false);
    if (!pcr.ok) expect(pcr.code).toBe("assembly.vector.pcr-requires-circular");
  });

  it("uses a linear source directly and refuses direct use of a circle", () => {
    const direct = resolveVectorPreparation({
      source: LINEAR,
      selection: null,
      declared: "direct",
    });
    expect(direct.ok).toBe(true);
    if (!direct.ok) return;
    expect(direct.facts.preparation.kind).toBe("direct-linear");
    expect(direct.facts.retainedLength).toBe(LENGTH);
    const refused = resolve({ declared: "direct" });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe("assembly.vector.direct-requires-linear");
  });

  it("refuses a replacement on a linear source", () => {
    const outcome = resolveVectorPreparation({
      source: LINEAR,
      selection: { kind: "range", start: 10, end: 20 },
      declared: "replace-region",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.vector.replacement-requires-circular");
  });

  it("refuses when there is no source", () => {
    const outcome = resolveVectorPreparation({ source: null, selection: RANGE });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("assembly.vector.empty-vector");
  });

  it("describes the replacement with the numbers it resolved", () => {
    const outcome = resolve({ selection: RANGE, declared: "replace-region" });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const sentence = describeVectorPreparation(outcome.facts);
    expect(sentence).toContain("2,759-3,347");
    expect(sentence).toContain("589 bp");
    expect(sentence).toContain("6,646 bp");
    // Both kept arcs, 1-based inclusive like the rest of the sentence.
    expect(sentence).toContain("3,348-7,235");
    expect(sentence).toContain("1-2,758");
  });
});
