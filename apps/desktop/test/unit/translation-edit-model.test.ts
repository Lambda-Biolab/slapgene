import { describe, expect, it } from "vitest";
import {
  mutationOperationIssues,
  parseMoleculeDocument,
  rangeSpan,
  type MoleculeDocument,
  type Span,
  type Translation,
} from "@slapgene/core";
import { SUPPORTED_CODON_TABLES } from "@slapgene/science";
import {
  DEFAULT_TRANSLATION_CODON_TABLE,
  DEFAULT_TRANSLATION_FRAME,
  MAX_TRANSLATION_NOTES_LENGTH,
  TRANSLATION_FRAMES,
  buildAddTranslationOperation,
  buildRemoveTranslationOperation,
  checkTranslationDraft,
  formatTranslationCodonTable,
  formatTranslationFrame,
  formatTranslationSource,
  frameForStrand,
  frameMagnitude,
  planAddTranslation,
  planRemoveTranslation,
  planUpdateTranslation,
  strandForFrame,
  translationCodonTableChoices,
  translationDraftFromSelection,
  translationResidues,
  translationSourceLength,
  type TranslationDraft,
} from "../../src/renderer/src/translation-edit-model";

/** A 9-base coding sequence: ATG GCT TAA on the top strand. */
const CODING = "ATGGCTTAA";

function dnaDocument(
  residues = CODING,
  molecule: MoleculeDocument["molecule"] = "dna",
  topology: MoleculeDocument["topology"] = "linear",
): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-translation-edit",
    revision: 0,
    name: "pTranslation",
    molecule,
    topology,
    strandedness: molecule === "protein" ? "single" : "double",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function draft(overrides: Partial<TranslationDraft> = {}): TranslationDraft {
  return {
    source: { kind: "range", start: 0, end: CODING.length },
    frame: 1,
    codonTable: 1,
    notes: "",
    startCodonOverride: null,
    documentResidues: CODING,
    ...overrides,
  };
}

function plannedTranslation(
  document: MoleculeDocument,
  overrides: Partial<TranslationDraft> = {},
): Translation {
  const planned = planAddTranslation(document, draft(overrides), "translation-1");
  if (!planned.ok) throw new Error(`planAddTranslation refused: ${planned.code}`);
  if (!planned.changed) throw new Error("an add plan is always a change");
  return planned.translation;
}

function withTranslation(translation: Translation, residues = CODING): MoleculeDocument {
  return { ...dnaDocument(residues), translations: [translation] };
}

describe("genetic code choices", () => {
  it("offers every science table with the standard code first", () => {
    const choices = translationCodonTableChoices();
    expect(choices).toHaveLength(SUPPORTED_CODON_TABLES.length);
    expect(choices[0]).toEqual({ id: 1, name: "Standard" });
    expect(choices.map((choice) => choice.id)).toEqual([
      1,
      ...SUPPORTED_CODON_TABLES.filter((table) => table.id !== 1).map((table) => table.id),
    ]);
    expect(DEFAULT_TRANSLATION_CODON_TABLE).toBe(1);
  });

  it("labels a choice as `id (name)` and a frame with its strand sign", () => {
    expect(formatTranslationCodonTable({ id: 2, name: "Vertebrate Mitochondrial" })).toBe(
      "2 (Vertebrate Mitochondrial)",
    );
    expect(formatTranslationFrame(1)).toBe("+1");
    expect(formatTranslationFrame(-3)).toBe("−3");
    expect(TRANSLATION_FRAMES).toEqual([1, 2, 3, -1, -2, -3]);
  });
});

describe("draft from the selection", () => {
  it("takes the one selected range, forward frame 1 and the standard code", () => {
    const result = translationDraftFromSelection(dnaDocument(), [rangeSpan(0, 9)]);
    expect(result).toEqual({
      ok: true,
      draft: {
        source: { kind: "range", start: 0, end: 9 },
        frame: 1,
        codonTable: 1,
        notes: "",
        startCodonOverride: null,
        documentResidues: CODING,
      },
    });
    expect(DEFAULT_TRANSLATION_FRAME).toBe(1);
  });

  it("refuses no range, a caret and several ranges by name", () => {
    const document = dnaDocument();
    expect(translationDraftFromSelection(document, [])).toMatchObject({
      ok: false,
      code: "translation.source-not-a-range",
    });
    expect(
      translationDraftFromSelection(document, [{ kind: "caret", start: 3, end: 3 }]),
    ).toMatchObject({ ok: false, code: "translation.source-not-a-range" });
    expect(
      translationDraftFromSelection(document, [rangeSpan(0, 3), rangeSpan(6, 9)]),
    ).toMatchObject({
      ok: false,
      code: "translation.source-not-a-range",
      message: "The selection carries 2 ranges; Add Translation reads one contiguous range.",
    });
  });

  it("refuses a source that is not a whole number of codons", () => {
    expect(translationDraftFromSelection(dnaDocument(), [rangeSpan(0, 8)])).toMatchObject({
      ok: false,
      code: "translation.source-not-a-codon-multiple",
      message:
        "The source is 8 bases, which is not a multiple of three, so it does not hold a whole number of codons.",
    });
  });

  it("refuses a protein document", () => {
    expect(
      translationDraftFromSelection(dnaDocument("MKV", "protein", "linear"), [rangeSpan(0, 3)]),
    ).toMatchObject({
      ok: false,
      code: "translation.requires-nucleotide",
    });
  });
});

describe("residue computation", () => {
  it("translates forward frames from the science table", () => {
    expect(translationResidues(dnaDocument(), draft({ frame: 1 }))).toEqual({
      ok: true,
      residues: "MA*",
    });
    expect(translationResidues(dnaDocument(), draft({ frame: 2 }))).toEqual({
      ok: true,
      residues: "WL",
    });
    expect(translationResidues(dnaDocument(), draft({ frame: 3 }))).toEqual({
      ok: true,
      residues: "GL",
    });
  });

  it("translates a reverse range from the reverse complement", () => {
    const reverse = translationResidues(dnaDocument(), draft({ frame: -1 }));
    expect(reverse).toEqual({ ok: true, residues: "LSH" });
    const checked = checkTranslationDraft(dnaDocument(), draft({ frame: -1 }));
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.check.sourceStrand).toBe("reverse");
  });

  it("uses the selected genetic code, never a local table", () => {
    const sequence = "ATGTGATAA";
    expect(translationResidues(dnaDocument(sequence), draft({ source: rangeSpan(0, 9) }))).toEqual({
      ok: true,
      residues: "M**",
    });
    expect(
      translationResidues(dnaDocument(sequence), draft({ source: rangeSpan(0, 9), codonTable: 2 })),
    ).toEqual({ ok: true, residues: "MW*" });
  });

  it("reports residues for a frame with no complete codon as a refusal", () => {
    expect(
      translationResidues(dnaDocument("ATG"), draft({ source: rangeSpan(0, 3), frame: 3 })),
    ).toMatchObject({ ok: false, code: "translation.no-complete-codon" });
  });

  it("refuses an out-of-range source, an unknown table and an invalid frame", () => {
    expect(translationResidues(dnaDocument(), draft({ source: rangeSpan(0, 12) }))).toMatchObject({
      ok: false,
      code: "translation.source-out-of-range",
    });
    expect(translationResidues(dnaDocument(), draft({ codonTable: 7 }))).toMatchObject({
      ok: false,
      code: "translation.unknown-codon-table",
    });
    expect(
      translationResidues(dnaDocument(), draft({ frame: 4 as TranslationDraft["frame"] })),
    ).toMatchObject({ ok: false, code: "translation.invalid-frame" });
  });

  it("refuses more notes than core records", () => {
    expect(
      translationResidues(
        dnaDocument(),
        draft({ notes: "a".repeat(MAX_TRANSLATION_NOTES_LENGTH + 1) }),
      ),
    ).toMatchObject({ ok: false, code: "translation.notes-too-long" });
  });

  it("refuses a requested non-ATG start codon by name instead of inventing one", () => {
    // G13 "Designate a Non-ATG Start Codon" needs a core field the frozen
    // Translation shape does not have; the gap is visible here until it exists.
    expect(translationResidues(dnaDocument(), draft({ startCodonOverride: "GTG" }))).toMatchObject({
      ok: false,
      code: "translation.non-atg-start-unsupported",
    });
  });
});

describe("frame and strand", () => {
  it("maps a frame to its strand and back at the same magnitude", () => {
    expect(strandForFrame(2)).toBe("forward");
    expect(strandForFrame(-2)).toBe("reverse");
    expect(frameForStrand("forward", 3)).toBe(3);
    expect(frameForStrand("reverse", 3)).toBe(-3);
    expect(frameForStrand("reverse", 4)).toBeNull();
    expect(frameMagnitude(-1)).toBe(1);
  });

  it("formats the source on the 1-based inclusive axis", () => {
    expect(formatTranslationSource(rangeSpan(0, 30))).toBe("1–30");
    expect(formatTranslationSource(rangeSpan(29, 30))).toBe("30–30");
    expect(translationSourceLength(rangeSpan(0, 30))).toBe(30);
    expect(translationSourceLength({ kind: "caret", start: 4, end: 4 })).toBe(0);
  });
});

describe("add plan", () => {
  it("builds one add-translation command the core accepts", () => {
    const document = dnaDocument();
    const plan = planAddTranslation(document, draft(), "translation-1");
    expect(plan.ok).toBe(true);
    if (!plan.ok || !plan.changed) return;
    expect(plan.translation).toEqual({
      id: "translation-1",
      residues: "MA*",
      source: { kind: "range", start: 0, end: 9 },
      frame: 1,
      codonTable: 1,
      sourceStrand: "forward",
      notes: "",
      metadata: {},
    });
    expect(plan.operation).toEqual({
      kind: "add-translation",
      translation: plan.translation,
    });
    expect(mutationOperationIssues(plan.operation)).toEqual([]);
  });

  it("writes a reverse-frame record with the reverse strand", () => {
    const plan = planAddTranslation(dnaDocument(), draft({ frame: -2 }), "translation-2");
    expect(plan.ok).toBe(true);
    if (!plan.ok || !plan.changed) return;
    expect(plan.translation.frame).toBe(-2);
    expect(plan.translation.sourceStrand).toBe("reverse");
    expect(plan.translation.residues).toBe("*A");
    expect(mutationOperationIssues(plan.operation)).toEqual([]);
  });

  it("refuses an id the core cannot record", () => {
    expect(planAddTranslation(dnaDocument(), draft(), "has space")).toMatchObject({
      ok: false,
      code: "translation.invalid-id",
    });
  });

  it("round-trips the planned record through parseMoleculeDocument", () => {
    const translation = plannedTranslation(dnaDocument());
    const parsed = parseMoleculeDocument(withTranslation(translation));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.translations).toEqual([translation]);
  });
});

describe("update plan", () => {
  it("submits one update-translation when a field changes", () => {
    const translation = plannedTranslation(dnaDocument());
    const document = withTranslation(translation);
    const plan = planUpdateTranslation(document, translation.id, {
      ...draft(),
      notes: "  authored  ",
      codonTable: 2,
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok || !plan.changed) return;
    expect(plan.operation).toMatchObject({
      kind: "update-translation",
      translationId: translation.id,
      translation: {
        id: translation.id,
        notes: "authored",
        codonTable: 2,
      },
    });
    expect(mutationOperationIssues(plan.operation)).toEqual([]);
  });

  it("is a no-op when the notes differ only by whitespace", () => {
    const translation = plannedTranslation(dnaDocument(), { notes: "authored" });
    const document = withTranslation(translation);
    const plan = planUpdateTranslation(document, translation.id, {
      ...draft(),
      notes: "  authored  ",
    });
    expect(plan).toEqual({
      ok: true,
      changed: false,
      translation,
      residues: "MA*",
    });
  });

  it("is a no-op for an unchanged save", () => {
    const translation = plannedTranslation(dnaDocument());
    const plan = planUpdateTranslation(withTranslation(translation), translation.id, draft());
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(plan.changed).toBe(false);
  });

  it("refuses a translation the document no longer holds", () => {
    expect(planUpdateTranslation(dnaDocument(), "missing", draft())).toMatchObject({
      ok: false,
      code: "translation.not-found",
    });
  });

  it("keeps recorded metadata on an edit", () => {
    const existing: Translation = {
      ...plannedTranslation(dnaDocument()),
      metadata: { snapgene: { recentId: "7" } },
    };
    const plan = planUpdateTranslation(withTranslation(existing), existing.id, {
      ...draft(),
      notes: "edited",
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok || !plan.changed) return;
    expect(plan.translation.metadata).toEqual({ snapgene: { recentId: "7" } });
  });
});

describe("remove plan", () => {
  it("builds one remove-translation with the id", () => {
    const translation = plannedTranslation(dnaDocument());
    const plan = planRemoveTranslation(withTranslation(translation), translation.id);
    expect(plan).toEqual({
      ok: true,
      translationId: translation.id,
      operation: { kind: "remove-translation", translationId: translation.id },
    });
    expect(mutationOperationIssues(buildRemoveTranslationOperation(translation.id))).toEqual([]);
  });

  it("refuses an id the document does not hold", () => {
    expect(planRemoveTranslation(dnaDocument(), "missing")).toMatchObject({
      ok: false,
      code: "translation.not-found",
    });
  });

  it("builds the same command from the operation builder", () => {
    const translation = plannedTranslation(dnaDocument());
    expect(buildAddTranslationOperation(translation)).toEqual({
      kind: "add-translation",
      translation,
    });
  });
});

describe("selection source that starts mid-molecule", () => {
  it("keeps document coordinates and translates only the selected range", () => {
    const document = dnaDocument("CCCCATGGCTTAA");
    const source: Span = rangeSpan(4, 13);
    expect(
      translationResidues(document, draft({ source, documentResidues: document.residues })),
    ).toEqual({ ok: true, residues: "MA*" });
    const plan = planAddTranslation(
      document,
      draft({ source, documentResidues: document.residues }),
      "translation-mid",
    );
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.changed) expect(plan.translation.source).toEqual(source);
  });
});
