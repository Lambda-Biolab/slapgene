import { describe, expect, it } from "vitest";

import {
  checkJsonResourceBounds,
  moleculeDocumentFromDraft,
  parseMoleculeDocument,
  validateMoleculeDocument,
} from "../src/index.js";
import {
  array,
  at,
  cloneJson,
  expectIssue,
  expectValid,
  fixtureRecord,
  minimalDocument,
  record,
} from "./helpers.js";

describe("MoleculeDocument", () => {
  it("validates the public linear annotated fixture and preserves annotation content", () => {
    const document = expectValid(
      parseMoleculeDocument(cloneJson(fixtureRecord("annotated-linear.document.json"))),
    );

    expect(document.documentId).toBe("doc-annotated-linear");
    expect(document.revision).toBe(5);
    expect(document.residues).toHaveLength(240);
    expect(document.features.map((feature) => feature.name)).toEqual([
      "test CDS",
      "rev promoter",
      "misc marker",
    ]);
    expect(at(document.features, 0).qualifiers.map((entry) => entry.key)).toEqual([
      "label",
      "note",
      "note",
    ]);
    expect(at(document.features, 0).qualifiers.map((entry) => entry.value)).toEqual([
      "test CDS",
      "first note",
      "second note",
    ]);
    expect(at(document.features, 2).metadata["unknownKey"]).toEqual({
      nested: [1, true, null],
    });
    expect(at(document.translations, 0).residues).toBe("MLIHRKRFARRTLVPHDGPHSK*GAKLCFT");
    expect(document.methylation.dam).toBe(true);
    expect(at(document.provenance, 0).source).toBe("tests/ove/fixtures/annotated_linear.gb");
  });

  it("round-trips through JSON without losing IDs, order or unknown metadata", () => {
    const original = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-linear.document.json")),
    );
    const text = JSON.stringify(original);
    const reparsed = expectValid(parseMoleculeDocument(JSON.parse(text) as unknown));

    expect(reparsed).toEqual(original);
    expect(JSON.stringify(reparsed)).toBe(text);
  });

  it("returns a deeply frozen document that does not alias the input value", () => {
    const input = cloneJson(fixtureRecord("annotated-linear.document.json"));
    const document = expectValid(parseMoleculeDocument(input));

    expect(Object.isFrozen(document)).toBe(true);
    expect(Object.isFrozen(document.features)).toBe(true);
    expect(Object.isFrozen(document.features[0]?.metadata)).toBe(true);
    expect(Object.isFrozen(document.features[2]?.metadata["unknownKey"])).toBe(true);
    expect(() => {
      (document as unknown as { residues: string }).residues = "AAAA";
    }).toThrow(TypeError);

    record(input)["residues"] = "AAAA";
    expect(document.residues).toHaveLength(240);
  });

  it("allows same-named documents with distinct stable IDs", () => {
    const first = cloneJson(fixtureRecord("annotated-linear.document.json"));
    const second = cloneJson(first);
    second["documentId"] = "doc-annotated-linear-copy";
    second["name"] = first["name"];

    const firstDoc = expectValid(parseMoleculeDocument(first));
    const secondDoc = expectValid(parseMoleculeDocument(second));

    expect(firstDoc.name).toBe(secondDoc.name);
    expect(firstDoc.documentId).not.toBe(secondDoc.documentId);
  });

  it("rejects duplicate feature IDs instead of treating names as identity", () => {
    const fixture = cloneJson(fixtureRecord("annotated-linear.document.json"));
    const features = array(fixture["features"]);
    record(at(features, 1))["id"] = record(at(features, 0))["id"];

    const diagnostics = validateMoleculeDocument(fixture);
    expectIssue(diagnostics, "document.duplicate-id");
  });

  it("rejects empty feature segments and out-of-bounds segments", () => {
    const emptySegment = cloneJson(fixtureRecord("annotated-linear.document.json"));
    const emptyFeatures = array(emptySegment["features"]);
    const emptyLocation = record(record(at(emptyFeatures, 0))["location"]);
    array(emptyLocation["segments"])[0] = { start: 5, end: 5 };

    expectIssue(validateMoleculeDocument(emptySegment), "feature.segment-empty");

    const outOfBounds = cloneJson(fixtureRecord("annotated-linear.document.json"));
    const boundFeatures = array(outOfBounds["features"]);
    const boundLocation = record(record(at(boundFeatures, 0))["location"]);
    array(boundLocation["segments"])[0] = { start: 0, end: 241 };

    expectIssue(validateMoleculeDocument(outOfBounds), "feature.segment-out-of-bounds");
  });

  it("accepts an empty linear document and rejects an empty circular document", () => {
    expect(expectValid(parseMoleculeDocument(minimalDocument({ residues: "" }))).residues).toBe("");
    expectIssue(
      validateMoleculeDocument(minimalDocument({ residues: "", topology: "circular" })),
      "document.empty-circular",
    );
  });

  it("validates protein topology and strandedness explicitly", () => {
    const protein = {
      molecule: "protein",
      strandedness: "single",
      residues: "MKT*",
    };
    expect(expectValid(parseMoleculeDocument(minimalDocument(protein))).molecule).toBe("protein");
    expectIssue(
      validateMoleculeDocument(minimalDocument({ ...protein, strandedness: "double" })),
      "document.protein-strandedness",
    );
    expectIssue(
      validateMoleculeDocument(minimalDocument({ ...protein, topology: "circular" })),
      "document.protein-topology",
    );
  });

  it("applies the molecule-specific IUPAC policy", () => {
    expectIssue(
      validateMoleculeDocument(minimalDocument({ residues: "acgt" })),
      "document.invalid-residues",
    );
    expectIssue(
      validateMoleculeDocument(minimalDocument({ molecule: "rna", residues: "ACGT" })),
      "document.invalid-residues",
    );
    expect(
      expectValid(parseMoleculeDocument(minimalDocument({ molecule: "rna", residues: "ACGU" })))
        .residues,
    ).toBe("ACGU");
    expect(
      expectValid(
        parseMoleculeDocument(minimalDocument({ molecule: "rna", residues: "ACGURYSWKMBDHVN" })),
      ).molecule,
    ).toBe("rna");
    expect(
      expectValid(
        parseMoleculeDocument(
          minimalDocument({
            molecule: "protein",
            strandedness: "single",
            residues: "ACDEFGHIKLMNPQRSTVWYBZXJUO*",
          }),
        ),
      ).molecule,
    ).toBe("protein");
  });

  it("preserves joined reverse-strand segment order and circular wrap segments", () => {
    const document = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-circular.document.json")),
    );
    const reverseJoined = document.features.find((feature) => feature.id === "feat-reverse-joined");
    const wrap = document.features.find((feature) => feature.id === "feat-origin-spanner");

    expect(reverseJoined?.strand).toBe("reverse");
    expect(reverseJoined?.location).toEqual({
      kind: "joined",
      segments: [
        { start: 201, end: 240 },
        { start: 121, end: 180 },
      ],
    });
    expect(wrap?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 200, end: 240 },
        { start: 0, end: 40 },
      ],
    });
  });

  it("rejects a circular wrap on a linear document and malformed wrap segments", () => {
    const linearWithWrap = cloneJson(fixtureRecord("annotated-linear.document.json"));
    const circularFeature = at(
      array(fixtureRecord("annotated-circular.document.json")["features"]),
      1,
    );
    array(linearWithWrap["features"]).push(cloneJson(circularFeature));
    expectIssue(validateMoleculeDocument(linearWithWrap), "feature.wrap-on-linear");

    const badFirst = cloneJson(fixtureRecord("annotated-circular.document.json"));
    const badFirstFeatures = array(badFirst["features"]);
    const badFirstSegments = array(record(record(at(badFirstFeatures, 1))["location"])["segments"]);
    record(at(badFirstSegments, 0))["end"] = 239;
    expectIssue(validateMoleculeDocument(badFirst), "feature.wrap-length-arm");

    const badLast = cloneJson(fixtureRecord("annotated-circular.document.json"));
    const badLastFeatures = array(badLast["features"]);
    const badLastSegments = array(record(record(at(badLastFeatures, 1))["location"])["segments"]);
    record(at(badLastSegments, 1))["start"] = 1;
    expectIssue(validateMoleculeDocument(badLast), "feature.wrap-origin-arm");
  });

  it("accepts either arm order for a circular wrap", () => {
    const lowFirst = cloneJson(fixtureRecord("annotated-circular.document.json"));
    const feature = record(at(array(lowFirst["features"]), 1));
    record(feature["location"])["segments"] = [
      { start: 0, end: 40 },
      { start: 200, end: 240 },
    ];
    expect(validateMoleculeDocument(lowFirst)).toEqual([]);

    // The symmetric order is not a licence to accept arms that miss the
    // origin: removing either arm is still refused.
    const noLengthArm = cloneJson(lowFirst);
    const noLengthSegments = array(
      record(record(at(array(noLengthArm["features"]), 1))["location"])["segments"],
    );
    record(at(noLengthSegments, 1))["end"] = 239;
    expectIssue(validateMoleculeDocument(noLengthArm), "feature.wrap-length-arm");

    const noOriginArm = cloneJson(lowFirst);
    const noOriginSegments = array(
      record(record(at(array(noOriginArm["features"]), 1))["location"])["segments"],
    );
    record(at(noOriginSegments, 0))["start"] = 1;
    expectIssue(validateMoleculeDocument(noOriginArm), "feature.wrap-origin-arm");
  });

  it("preserves primer phosphorylation, dates and binding metadata", () => {
    const document = expectValid(
      parseMoleculeDocument(fixtureRecord("annotated-circular.document.json")),
    );
    const forward = document.primers.find((primer) => primer.id === "primer-fwd");
    const reverse = document.primers.find((primer) => primer.id === "primer-rev");

    expect(forward?.phosphorylated5Prime).toBe(true);
    expect(forward?.dateAdded).toBe("2026-01-01T00:00:00Z");
    expect(forward?.metadata["binding"]).toEqual({
      start: 10,
      end: 30,
      strand: "forward",
    });
    expect(reverse?.phosphorylated5Prime).toBe(false);
    expect(reverse?.dateAdded).toBeNull();
  });

  it("rejects invalid primer alphabets", () => {
    const fixture = cloneJson(fixtureRecord("annotated-circular.document.json"));
    record(at(array(fixture["primers"]), 0))["sequence"] = "ACGTX";
    expectIssue(validateMoleculeDocument(fixture), "document.invalid-residues");
  });

  it("validates translation source, frame direction and protein alphabet", () => {
    const wrongStrand = cloneJson(fixtureRecord("annotated-linear.document.json"));
    record(at(array(wrongStrand["translations"]), 0))["sourceStrand"] = "reverse";
    expectIssue(validateMoleculeDocument(wrongStrand), "translation.strand-frame-mismatch");

    const caretSource = cloneJson(fixtureRecord("annotated-linear.document.json"));
    record(at(array(caretSource["translations"]), 0))["source"] = {
      kind: "caret",
      start: 0,
      end: 0,
    };
    expectIssue(validateMoleculeDocument(caretSource), "translation.source-not-range");

    const badProtein = cloneJson(fixtureRecord("annotated-linear.document.json"));
    record(at(array(badProtein["translations"]), 0))["residues"] = "MKT1";
    expect(
      validateMoleculeDocument(badProtein).some(
        (entry) => entry.path === "$.translations[0].residues",
      ),
    ).toBe(true);
  });

  it("distinguishes deletion carets from insertion and substitution ranges", () => {
    const valid = minimalDocument({
      editMarkers: [
        { kind: "deletion", span: { kind: "caret", start: 2, end: 2 } },
        { kind: "insertion", span: { kind: "range", start: 2, end: 4 } },
        { kind: "substitution", span: { kind: "range", start: 1, end: 2 } },
      ],
    });
    expect(expectValid(parseMoleculeDocument(valid)).editMarkers).toHaveLength(3);

    const deletionRange = minimalDocument({
      editMarkers: [{ kind: "deletion", span: { kind: "range", start: 2, end: 4 } }],
    });
    expectIssue(validateMoleculeDocument(deletionRange), "edit-marker.deletion-not-caret");

    const insertionCaret = minimalDocument({
      editMarkers: [{ kind: "insertion", span: { kind: "caret", start: 2, end: 2 } }],
    });
    expectIssue(validateMoleculeDocument(insertionCaret), "edit-marker.edit-not-range");

    const outOfBounds = minimalDocument({
      editMarkers: [{ kind: "substitution", span: { kind: "range", start: 3, end: 5 } }],
    });
    expectIssue(validateMoleculeDocument(outOfBounds), "span.range-out-of-bounds");
  });

  it("rejects values that cannot round-trip through JSON", () => {
    const withNaN = cloneJson(fixtureRecord("annotated-linear.document.json"));
    record(withNaN["metadata"])["count"] = Number.NaN;
    expectIssue(validateMoleculeDocument(withNaN), "json.non-finite-number");

    const withDate = cloneJson(fixtureRecord("annotated-linear.document.json"));
    record(withDate["metadata"])["when"] = new Date("2026-01-01T00:00:00Z");
    expectIssue(validateMoleculeDocument(withDate), "json.unsupported-type");

    const withUndefined = cloneJson(fixtureRecord("annotated-linear.document.json"));
    record(withUndefined["metadata"])["missing"] = undefined;
    expectIssue(validateMoleculeDocument(withUndefined), "json.unsupported-type");

    const withCycle = cloneJson(minimalDocument());
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    record(withCycle["metadata"])["self"] = cyclic;
    expectIssue(validateMoleculeDocument(withCycle), "json.cycle");

    const withProto = minimalDocument({
      metadata: JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>,
    });
    expectIssue(validateMoleculeDocument(withProto), "json.unsupported-key");
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("enforces JSON depth and node resource bounds", () => {
    const deepMetadata: Record<string, unknown> = {};
    let cursor = deepMetadata;
    for (let index = 0; index < 70; index += 1) {
      const next: Record<string, unknown> = {};
      cursor["next"] = next;
      cursor = next;
    }
    const deepDocument = cloneJson(minimalDocument({ metadata: deepMetadata }));
    expectIssue(validateMoleculeDocument(deepDocument), "json.too-deep");

    const limited = checkJsonResourceBounds(
      { a: { b: { c: {} } } },
      { maxDepth: 2, maxNodes: 100, maxStringLength: 100 },
    );
    expect(limited.map((issue) => issue.code)).toContain("json.too-deep");

    const tooMany = checkJsonResourceBounds([1, 2, 3, 4], {
      maxDepth: 10,
      maxNodes: 3,
      maxStringLength: 100,
    });
    expect(tooMany.map((issue) => issue.code)).toContain("json.too-many-nodes");

    const tooLong = checkJsonResourceBounds("abcdef", {
      maxDepth: 10,
      maxNodes: 10,
      maxStringLength: 5,
    });
    expect(tooLong.map((issue) => issue.code)).toContain("json.string-too-long");
  });

  it("rejects unknown schema versions and unknown fields", () => {
    const future = minimalDocument({ schemaVersion: 2 });
    expectIssue(validateMoleculeDocument(future), "schema.unsupported-version");

    const extra = minimalDocument({ unexpected: true });
    expectIssue(validateMoleculeDocument(extra), "schema.unrecognized_keys");
  });

  it("rejects non-integer revisions and negative revisions", () => {
    expect(validateMoleculeDocument(minimalDocument({ revision: -1 }))).not.toHaveLength(0);
    expect(validateMoleculeDocument(minimalDocument({ revision: 1.5 }))).not.toHaveLength(0);
  });
});

describe("moleculeDocumentFromDraft", () => {
  it("fills the fields a new document derives from its molecule", () => {
    const dna = moleculeDocumentFromDraft({
      documentId: "doc-draft-dna",
      name: "Draft DNA",
      molecule: "dna",
      topology: "circular",
      residues: "ACGT",
    });
    expect(dna).toMatchObject({
      schemaVersion: 1,
      documentId: "doc-draft-dna",
      revision: 0,
      strandedness: "double",
      editMarkers: [],
      methylation: { dam: false, dcm: false, ecoki: false },
      metadata: {},
      provenance: [],
    });
    expectValid(parseMoleculeDocument(dna));

    const rna = moleculeDocumentFromDraft({
      documentId: "doc-draft-rna",
      name: "Draft RNA",
      molecule: "rna",
      topology: "linear",
      residues: "ACGU",
    });
    expect(rna.strandedness).toBe("single");
    expectValid(parseMoleculeDocument(rna));
  });

  it("leaves residue, topology and size refusals to the canonical parser", () => {
    const invalidResidue = moleculeDocumentFromDraft({
      documentId: "doc-draft-bad",
      name: "Bad",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTX",
    });
    expectIssue(validateMoleculeDocument(invalidResidue), "document.invalid-residues");

    const emptyCircular = moleculeDocumentFromDraft({
      documentId: "doc-draft-empty",
      name: "Empty",
      molecule: "dna",
      topology: "circular",
      residues: "",
    });
    expectIssue(validateMoleculeDocument(emptyCircular), "document.empty-circular");
  });
});
