import { readFileSync } from "node:fs";
import path from "node:path";
import {
  editDelete,
  editInsert,
  type Feature,
  type MoleculeDocument,
  type MutationOperation,
  type Primer,
  type Translation,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  buildDnaEndsOperation,
  dnaEndsChanged,
  dnaEndsGuard,
  normaliseDnaEndsAddition,
  parseTrimCount,
  planDnaEnds,
  resultingLength,
  validateDnaEnds,
  type DnaEndsDraft,
} from "../../src/renderer/src/dna-ends-model";
import { resolvePrimerRowBinding } from "../../src/renderer/src/tables";

/**
 * The committed linear fixture, read without modifying it. The same file backs
 * the Electron spec, so the unit expectations below are the spans the dialog
 * must show there.
 */
function fixtureResidues(): string {
  const file = readFileSync(
    path.resolve(__dirname, "../../../../tests/ove/fixtures/annotated_linear.gb"),
    "utf8",
  );
  const origin = file.slice(file.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
}

const RESIDUES = fixtureResidues();
const LENGTH = RESIDUES.length;

function feature(
  id: string,
  start: number,
  end: number,
  strand: Feature["strand"] = "forward",
): Feature {
  return {
    id,
    name: id,
    type: "misc_feature",
    strand,
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function translation(id: string, start: number, end: number): Translation {
  return {
    id,
    residues: "",
    source: { kind: "range", start, end },
    frame: 1,
    codonTable: 1,
    sourceStrand: "forward",
    notes: "",
    metadata: {},
  };
}

function primer(id: string, sequence: string, location: string): Primer {
  return {
    id,
    name: id,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: "2026-11-12T08:00:00.000Z",
    // Reason: the table reads the same stored-record resolver the projection
    // does, so a primer without metadata is reported as unrecorded instead of
    // matched by sequence. These two carry the span the file would store.
    metadata: { snapgene: { bindingSite: { location, boundStrand: "0" } } },
  };
}

/**
 * The fixture's three features plus one fully trimmed and one partly trimmed
 * annotation, one translation inside the body and one on the trimmed end, and
 * two primers: one whose sequence survives the trim and one whose sequence does
 * not.
 */
function linearDocument(overrides: Partial<MoleculeDocument> = {}): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-ends",
    revision: 0,
    name: "annotated_linear",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: RESIDUES,
    features: [
      feature("test CDS", 0, 90),
      feature("rev promoter", 120, 180, "reverse"),
      feature("misc marker", 200, 240),
      feature("trimmed away", 236, 240),
    ],
    primers: [
      primer("body primer", RESIDUES.slice(10, 30), "10-29"),
      primer("trimmed primer", RESIDUES.slice(0, 8), "0-7"),
    ],
    translations: [
      translation("body translation", 5, 25),
      translation("trimmed translation", 236, 240),
    ],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
    ...overrides,
  };
}

const COMBINED: DnaEndsDraft = {
  trim5: 5,
  trim3: 5,
  add5: "ggtacc",
  add3: "aatt",
};

/** Apply the built command's own edits through core, edit by edit. */
function applyOperation(
  document: MoleculeDocument,
  operation: MutationOperation,
): MoleculeDocument {
  const edits = operation.kind === "compound" ? operation.edits : [operation];
  let draft = document;
  for (const edit of edits) {
    const outcome =
      edit.kind === "delete"
        ? editDelete(draft, edit.span)
        : edit.kind === "insert"
          ? editInsert(draft, edit.at, edit.residues)
          : null;
    if (outcome === null) throw new Error(`unexpected edit ${edit.kind}`);
    draft = {
      ...draft,
      residues: outcome.residues,
      features: outcome.features,
      translations: outcome.translations,
      editMarkers: outcome.editMarkers,
    };
  }
  return draft;
}

function spans(document: MoleculeDocument): readonly string[] {
  return document.features.map((entry) => {
    const segment = entry.location.segments[0];
    return `${entry.id} ${String(segment?.start)}-${String(segment?.end)}`;
  });
}

function translationsOf(document: MoleculeDocument): readonly string[] {
  return document.translations.map((entry) => {
    if (entry.source.kind !== "range") return `${entry.id} not-a-range`;
    return `${entry.id} ${String(entry.source.start)}-${String(entry.source.end)}`;
  });
}

describe("Edit DNA Ends field parsing", () => {
  it("normalises whitespace and lower case in an addition", () => {
    expect(normaliseDnaEndsAddition("acgt n")).toBe("ACGTN");
    expect(normaliseDnaEndsAddition(" RYsw\tkm ")).toBe("RYSWKM");
    expect(normaliseDnaEndsAddition("")).toBe("");
  });

  it("reads a trim field as a whole number and nothing else", () => {
    expect(parseTrimCount("")).toBe(0);
    expect(parseTrimCount("0")).toBe(0);
    expect(parseTrimCount(" 12 ")).toBe(12);
    expect(parseTrimCount("-1")).toBeNaN();
    expect(parseTrimCount("1.5")).toBeNaN();
    expect(parseTrimCount("two")).toBeNaN();
  });

  it("reports the resulting length without touching the document", () => {
    const document = linearDocument();
    expect(resultingLength(document, COMBINED)).toBe(LENGTH);
    expect(resultingLength(document, { trim5: 2, trim3: 0, add5: "", add3: "" })).toBe(LENGTH - 2);
    expect(resultingLength(document, { trim5: 0, trim3: 0, add5: "ACG", add3: "T" })).toBe(
      LENGTH + 4,
    );
  });
});

describe("Edit DNA Ends guard", () => {
  it("refuses a missing document", () => {
    expect(dnaEndsGuard(null)).toEqual({
      ok: false,
      code: "dna-ends.no-document",
      message: "Open a DNA document before editing its ends",
    });
  });

  it("refuses a non-DNA document by name", () => {
    const refusal = dnaEndsGuard(linearDocument({ molecule: "protein", strandedness: "single" }));
    expect(refusal?.code).toBe("dna-ends.unsupported-molecule");
    expect(refusal?.message).toContain("PROTEIN");
  });

  it("refuses a circular document by name and says why", () => {
    const refusal = dnaEndsGuard(linearDocument({ topology: "circular" }));
    expect(refusal?.code).toBe("dna-ends.circular-document");
    expect(refusal?.message).toContain("linear DNA document");
    expect(refusal?.message).toContain("circular");
    expect(refusal?.message).toContain("rotates the origin");
    expect(refusal?.message).toContain("nothing is submitted");
  });

  it("accepts a linear DNA document", () => {
    expect(dnaEndsGuard(linearDocument())).toBeNull();
  });
});

describe("Edit DNA Ends validation", () => {
  it("refuses a negative or fractional trim by field", () => {
    expect(validateDnaEnds(linearDocument(), { ...COMBINED, trim5: -1 })?.code).toBe(
      "dna-ends.invalid-trim",
    );
    expect(validateDnaEnds(linearDocument(), { ...COMBINED, trim5: -1 })?.message).toContain(
      "5' trim",
    );
    expect(validateDnaEnds(linearDocument(), { ...COMBINED, trim3: 1.5 })?.message).toContain(
      "3' trim",
    );
    expect(validateDnaEnds(linearDocument(), { ...COMBINED, trim5: Number.NaN })?.message).toBe(
      "Enter a whole number of bases to trim from the 5' end",
    );
  });

  it("refuses trims past the molecule by name", () => {
    const refusal = validateDnaEnds(linearDocument(), {
      trim5: LENGTH - 1,
      trim3: 2,
      add5: "",
      add3: "",
    });
    expect(refusal?.code).toBe("dna-ends.trim-exceeds-sequence");
    expect(refusal?.message).toBe(
      `Trimming ${String(LENGTH - 1)} base(s) from the 5' end and 2 from the 3' end removes ${
        LENGTH + 1
      } bases, but the document has ${String(LENGTH)}`,
    );
  });

  it("refuses an edit that would leave an empty molecule", () => {
    const refusal = validateDnaEnds(linearDocument(), {
      trim5: LENGTH,
      trim3: 0,
      add5: "",
      add3: "",
    });
    expect(refusal?.code).toBe("dna-ends.empty-molecule");
    expect(refusal?.message).toContain("empty molecule");
    expect(refusal?.message).toContain(String(LENGTH));
  });

  it("allows trimming every base when something is added", () => {
    expect(
      validateDnaEnds(linearDocument(), { trim5: LENGTH, trim3: 0, add5: "ACG", add3: "" }),
    ).toBeNull();
  });

  it("names the field and index of an invalid addition residue", () => {
    const five = validateDnaEnds(linearDocument(), { ...COMBINED, add5: "ACZGT" });
    expect(five?.code).toBe("dna-ends.invalid-addition");
    expect(five?.message).toContain("5' addition");
    expect(five?.message).toContain('"Z" at index 2');
    expect(five?.message).toContain("ACGTRYSWKMBDHVN");

    const three = validateDnaEnds(linearDocument(), { ...COMBINED, add3: "acgu" });
    expect(three?.code).toBe("dna-ends.invalid-addition");
    expect(three?.message).toContain("3' addition");
    expect(three?.message).toContain('"U" at index 3');
  });

  it("accepts every IUPAC ambiguity code in an addition", () => {
    expect(
      validateDnaEnds(linearDocument(), { trim5: 0, trim3: 0, add5: "ACGTRYSWKMBDHVN", add3: "N" }),
    ).toBeNull();
  });

  it("refuses a result above the document residue limit", () => {
    const huge = linearDocument({ residues: "A".repeat(1_000_000) });
    const refusal = validateDnaEnds(huge, { trim5: 0, trim3: 0, add5: "A", add3: "" });
    expect(refusal?.code).toBe("dna-ends.too-long");
    expect(refusal?.message).toContain("1000001");
    expect(refusal?.message).toContain("1000000");
  });
});

describe("Edit DNA Ends no-op detection", () => {
  it("treats an empty and a whitespace-only draft as no change", () => {
    expect(dnaEndsChanged({ trim5: 0, trim3: 0, add5: "", add3: "" })).toBe(false);
    expect(dnaEndsChanged({ trim5: 0, trim3: 0, add5: " \t\n", add3: "  " })).toBe(false);
    expect(dnaEndsChanged({ trim5: 1, trim3: 0, add5: "", add3: "" })).toBe(true);
    expect(dnaEndsChanged({ trim5: 0, trim3: 0, add5: "a", add3: "" })).toBe(true);
  });

  it("returns no operation for a no-op draft", () => {
    const plan = planDnaEnds(linearDocument(), { trim5: 0, trim3: 0, add5: " ", add3: "" });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.changed).toBe(false);
    expect(plan.operation).toBeNull();
    expect(plan.preview.length).toBe(LENGTH);
    expect(plan.preview.firstBases).toBe(RESIDUES.slice(0, 10));
    expect(plan.preview.lastBases).toBe(RESIDUES.slice(-10));
  });
});

describe("Edit DNA Ends command shape", () => {
  it("submits deletes then inserts as one compound command", () => {
    const operation = buildDnaEndsOperation(linearDocument(), COMBINED);
    expect(operation).toEqual({
      kind: "compound",
      edits: [
        { kind: "delete", span: { kind: "range", start: 235, end: 240 } },
        { kind: "delete", span: { kind: "range", start: 0, end: 5 } },
        { kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "GGTACC" },
        { kind: "insert", at: { kind: "caret", start: 236, end: 236 }, residues: "AATT" },
      ],
    });
    // The command is flat: no nested compound and no feature edit anywhere.
    const edits = operation.kind === "compound" ? operation.edits : [];
    expect(edits.map((edit) => edit.kind)).toEqual(["delete", "delete", "insert", "insert"]);
    expect(edits.every((edit) => edit.kind === "delete" || edit.kind === "insert")).toBe(true);
  });

  it("keeps the compound for a single trim and for adds alone", () => {
    expect(
      buildDnaEndsOperation(linearDocument(), {
        trim5: 0,
        trim3: 7,
        add5: "",
        add3: "",
      }),
    ).toEqual({
      kind: "compound",
      edits: [{ kind: "delete", span: { kind: "range", start: LENGTH - 7, end: LENGTH } }],
    });
    expect(
      buildDnaEndsOperation(linearDocument(), { trim5: 0, trim3: 0, add5: "ac g", add3: "" }),
    ).toEqual({
      kind: "compound",
      edits: [{ kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "ACG" }],
    });
    expect(
      buildDnaEndsOperation(linearDocument(), { trim5: 0, trim3: 0, add5: "", add3: "T" }),
    ).toEqual({
      kind: "compound",
      edits: [{ kind: "insert", at: { kind: "caret", start: LENGTH, end: LENGTH }, residues: "T" }],
    });
  });
});

describe("Edit DNA Ends scientific correctness", () => {
  it("leaves exactly the expected residues after a combined trim and add", () => {
    const document = linearDocument();
    const operation = buildDnaEndsOperation(document, COMBINED);
    const applied = applyOperation(document, operation);
    expect(applied.residues).toBe(`GGTACC${RESIDUES.slice(5, 235)}AATT`);
    expect(applied.residues).toHaveLength(LENGTH);
    expect(applied.residues.startsWith("GGTACC")).toBe(true);
    expect(applied.residues.endsWith("AATT")).toBe(true);
  });

  it("trims from each end and shifts the retained body", () => {
    const document = linearDocument();
    const operation = buildDnaEndsOperation(document, {
      trim5: 5,
      trim3: 5,
      add5: "",
      add3: "",
    });
    const applied = applyOperation(document, operation);
    expect(applied.residues).toBe(RESIDUES.slice(5, 235));
    expect(spans(applied)).toEqual([
      "test CDS 0-85",
      "rev promoter 115-175",
      "misc marker 195-230",
    ]);
    // The body translation starts at the new 5' end; the trimmed one is dropped.
    expect(translationsOf(applied)).toEqual(["body translation 0-20"]);
  });

  it("extends without moving an existing annotation", () => {
    const document = linearDocument();
    const applied = applyOperation(
      document,
      buildDnaEndsOperation(document, { trim5: 0, trim3: 0, add5: "ACG", add3: "TT" }),
    );
    expect(applied.residues).toBe(`ACG${RESIDUES}TT`);
    expect(spans(applied)).toEqual([
      "test CDS 3-93",
      "rev promoter 123-183",
      "misc marker 203-243",
      "trimmed away 239-243",
    ]);
  });

  it("keeps core's clip rule for a feature crossing a trimmed boundary", () => {
    const document = linearDocument();
    const applied = applyOperation(document, buildDnaEndsOperation(document, COMBINED));
    // The CDS starts at the 5' boundary and the marker ends at the 3' boundary:
    // core clips both to the surviving residues instead of dropping them. The
    // marker ends at 236 because the 3' addition is appended at 236 and does not
    // extend it.
    expect(spans(applied)).toEqual([
      "test CDS 6-91",
      "rev promoter 121-181",
      "misc marker 201-236",
    ]);
    expect(translationsOf(applied)).toEqual(["body translation 6-26"]);
  });

  it("reports the clip and drop counts from core in the preview", () => {
    const plan = planDnaEnds(linearDocument(), COMBINED);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.preview.length).toBe(LENGTH);
    expect(plan.preview.trimmed).toBe(10);
    expect(plan.preview.added).toBe(10);
    expect(plan.preview.clippedFeatures).toBe(2);
    expect(plan.preview.droppedFeatures).toBe(1);
    expect(plan.preview.droppedTranslations).toBe(1);
    expect(plan.preview.firstBases).toBe("GGTACCTATA");
    expect(plan.preview.lastBases).toBe("CGCGGAAATT");
  });

  it("matches the preview to the command's own core output", () => {
    const document = linearDocument();
    const plan = planDnaEnds(document, COMBINED);
    expect(plan.ok).toBe(true);
    if (!plan.ok || plan.operation === null) return;
    const applied = applyOperation(document, plan.operation);
    expect(plan.preview.length).toBe(applied.residues.length);
    expect(applied.residues.startsWith(plan.preview.firstBases)).toBe(true);
    expect(applied.residues.endsWith(plan.preview.lastBases)).toBe(true);
    expect(plan.preview.clippedFeatures).toBe(2);
    expect(plan.preview.droppedFeatures).toBe(1);
    expect(plan.preview.droppedTranslations).toBe(1);
  });

  it("re-derives a surviving primer on the shifted site and unbinds a trimmed one", () => {
    const document = linearDocument();
    const applied = applyOperation(document, buildDnaEndsOperation(document, COMBINED));
    const bodyPrimer = applied.primers[0];
    const trimmedPrimer = applied.primers[1];
    expect(bodyPrimer).toBeDefined();
    expect(trimmedPrimer).toBeDefined();
    if (bodyPrimer === undefined || trimmedPrimer === undefined) return;
    const binding = resolvePrimerRowBinding(bodyPrimer, applied).binding;
    expect(binding?.span).toEqual({ kind: "range", start: 11, end: 31 });
    expect(binding?.matchCount).toBe(1);
    expect(resolvePrimerRowBinding(trimmedPrimer, applied).binding).toBeNull();
  });
});
