import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";

import {
  declareSourceEnds,
  modeEndPreset,
  type DeclaredSource,
  type PhysicalCloningRole,
} from "../../src/renderer/src/prepared-end-declaration";
import {
  PHYSICAL_CLONING_MODES,
  defaultPhysicalCloningProductName,
  type PhysicalCloningCandidate,
  type PhysicalCloningMode,
} from "../../src/renderer/src/physical-cloning-model";
import {
  physicalCloningCreateGuard,
  physicalCloningCreateSignature,
  physicalCloningCreation,
} from "../../src/renderer/src/physical-cloning-creation";

function feature(
  id: string,
  name: string,
  strand: "forward" | "reverse",
  location: Feature["location"],
  type = "CDS",
): Feature {
  return {
    id,
    name,
    type,
    strand,
    location,
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function single(start: number, end: number): Feature["location"] {
  return { kind: "single", segments: [{ start, end }] };
}

function joined(
  segments: readonly { readonly start: number; readonly end: number }[],
): Feature["location"] {
  return { kind: "joined", segments };
}

function doc(
  id: string,
  name: string,
  residues: string,
  features: readonly Feature[] = [],
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: id,
    name,
    molecule: "dna",
    topology: "linear",
    residues,
    features,
  });
}

function declared(
  role: PhysicalCloningRole,
  document: MoleculeDocument,
  mode: PhysicalCloningMode,
): DeclaredSource {
  const outcome = declareSourceEnds({ role, document, ...modeEndPreset(mode, role) });
  if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
  return outcome.declaration;
}

function candidate(
  _mode: PhysicalCloningMode,
  orientation: 1 | -1,
  residues: string,
): PhysicalCloningCandidate {
  return {
    index: orientation === 1 ? 0 : 1,
    orientation,
    orientationLabel: orientation === 1 ? "forward" : "reverse",
    residues,
    length: residues.length,
    topology: "circular",
    circular: true,
    composition: [
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation },
    ],
    junctions: [],
  };
}

function mappedFeatures(args: {
  readonly vectorDocument: MoleculeDocument;
  readonly insertDocument: MoleculeDocument;
  readonly insertOrientation: 1 | -1;
  readonly productLength: number;
}) {
  const mode: PhysicalCloningMode = "ta";
  const residues = "ACGT".repeat(Math.ceil(args.productLength / 4)).slice(0, args.productLength);
  const result = physicalCloningCreation({
    mode,
    vectorDocument: args.vectorDocument,
    insertDocument: args.insertDocument,
    vectorDeclaration: declared("vector", args.vectorDocument, mode),
    insertDeclaration: declared("insert", args.insertDocument, mode),
    candidate: candidate(mode, args.insertOrientation, residues),
    productName: "Mapped feature test",
  });
  if (!result.ok) {
    return { ok: false as const, code: result.code, message: result.message };
  }
  return result;
}

describe("linear two-substrate feature remap", () => {
  const vector = doc("vec-doc", "pVector", "AACCGGTTAGCT", [
    feature("V1", "Vector marker", "forward", single(0, 4), "misc_feature"),
    feature(
      "V2",
      "Vector CDS",
      "reverse",
      joined([
        { start: 2, end: 3 },
        { start: 7, end: 9 },
      ]),
    ),
  ]);
  const insert = doc("ins-doc", "Insert", "GATTACAGTA", [
    feature("I1", "Insert promoter", "forward", single(0, 3), "promoter"),
    feature("I2", "Insert CDS", "reverse", single(5, 8)),
  ]);
  it("maps vector features at 0 and forward insert features after the vector", () => {
    const mapped = mappedFeatures({
      vectorDocument: vector,
      insertDocument: insert,
      insertOrientation: 1,
      productLength: 22,
    });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.excluded).toEqual([]);
    expect(mapped.partial).toEqual([]);
    expect(mapped.features.map((entry) => entry.id)).toEqual([
      "physical:vector:vec-doc:V1",
      "physical:vector:vec-doc:V2",
      "physical:insert:ins-doc:I1",
      "physical:insert:ins-doc:I2",
    ]);
    expect(mapped.features[0]).toMatchObject({
      id: "physical:vector:vec-doc:V1",
      strand: "forward",
      location: { kind: "single", segments: [{ start: 0, end: 4 }] },
    });
    expect(mapped.features[1]).toMatchObject({
      strand: "reverse",
      location: {
        kind: "joined",
        segments: [
          { start: 2, end: 3 },
          { start: 7, end: 9 },
        ],
      },
    });
    expect(mapped.features[2]).toMatchObject({
      strand: "forward",
      location: { kind: "single", segments: [{ start: 12, end: 15 }] },
    });
    expect(mapped.features[3]).toMatchObject({
      strand: "reverse",
      location: { kind: "single", segments: [{ start: 17, end: 20 }] },
    });
    expect(mapped.identities).toEqual([
      {
        occurrenceId: "vector:vec-doc",
        role: "vector",
        documentId: "vec-doc",
        sourceFeatureId: "V1",
        name: "Vector marker",
        productFeatureId: "physical:vector:vec-doc:V1",
      },
      {
        occurrenceId: "vector:vec-doc",
        role: "vector",
        documentId: "vec-doc",
        sourceFeatureId: "V2",
        name: "Vector CDS",
        productFeatureId: "physical:vector:vec-doc:V2",
      },
      {
        occurrenceId: "insert:ins-doc",
        role: "insert",
        documentId: "ins-doc",
        sourceFeatureId: "I1",
        name: "Insert promoter",
        productFeatureId: "physical:insert:ins-doc:I1",
      },
      {
        occurrenceId: "insert:ins-doc",
        role: "insert",
        documentId: "ins-doc",
        sourceFeatureId: "I2",
        name: "Insert CDS",
        productFeatureId: "physical:insert:ins-doc:I2",
      },
    ]);
  });

  it("flips reverse insert feature strands and offsets while keeping the vector linear at 0", () => {
    const mapped = mappedFeatures({
      vectorDocument: vector,
      insertDocument: insert,
      insertOrientation: -1,
      productLength: 22,
    });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    const insertFeatures = mapped.features.slice(2);
    expect(insertFeatures.map((entry) => entry.id)).toEqual([
      "physical:insert:ins-doc:I1",
      "physical:insert:ins-doc:I2",
    ]);
    expect(insertFeatures[0]).toMatchObject({
      strand: "reverse",
      location: { kind: "single", segments: [{ start: 19, end: 22 }] },
    });
    expect(insertFeatures[1]).toMatchObject({
      strand: "forward",
      location: { kind: "single", segments: [{ start: 14, end: 17 }] },
    });
    expect(mapped.features[0]).toMatchObject({
      strand: "forward",
      location: { kind: "single", segments: [{ start: 0, end: 4 }] },
    });
  });

  it("keeps one document distinct when it is both vector and insert", () => {
    const shared = doc("shared-doc", "Shared", "AACCGGTTAGCT", [
      feature("F1", "Shared feature", "forward", single(0, 3)),
    ]);
    const mapped = mappedFeatures({
      vectorDocument: shared,
      insertDocument: shared,
      insertOrientation: 1,
      productLength: 24,
    });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.features.map((entry) => entry.id)).toEqual([
      "physical:vector:shared-doc:F1",
      "physical:insert:shared-doc:F1",
    ]);
    expect(mapped.features[0]?.location).toEqual(single(0, 3));
    expect(mapped.features[1]?.location).toEqual(single(12, 15));
    expect(mapped.identities.map((entry) => entry.occurrenceId)).toEqual([
      "vector:shared-doc",
      "insert:shared-doc",
    ]);
  });

  it("refuses duplicate source feature ids on one occurrence by name", () => {
    const duplicate = doc("dup-doc", "Duplicate", "AACCGGTTAGCT", [
      feature("dup", "First duplicate", "forward", single(0, 2)),
      feature("dup", "Second duplicate", "forward", single(3, 5)),
    ]);
    const mapped = mappedFeatures({
      vectorDocument: duplicate,
      insertDocument: insert,
      insertOrientation: 1,
      productLength: 22,
    });
    expect(mapped.ok).toBe(false);
    if (mapped.ok) return;
    expect(mapped.code).toBe("physical-cloning.feature.duplicate-id");
    expect(mapped.message).toContain("dup");
    expect(mapped.message).toContain("Second duplicate");
  });

  it("refuses an unrepresentable location by name instead of dropping it", () => {
    const wrapped = doc("wrap-doc", "Wrapped", "AACCGGTTAGCT", [
      feature("W1", "Wrapped feature", "forward", {
        kind: "circular-wrap",
        segments: [
          { start: 10, end: 12 },
          { start: 0, end: 2 },
        ],
      }),
    ]);
    const mapped = mappedFeatures({
      vectorDocument: wrapped,
      insertDocument: insert,
      insertOrientation: 1,
      productLength: 22,
    });
    expect(mapped.ok).toBe(false);
    if (mapped.ok) return;
    expect(mapped.code).toBe("physical-cloning.feature.unrepresentable");
    expect(mapped.message).toContain("Wrapped feature");
  });

  it("reports partial and excluded source features without silently dropping them", () => {
    const clipped = doc("clip-doc", "Clipped", "AACCGGTTAGCT", [
      feature("P1", "Partial marker", "forward", single(10, 14), "misc_feature"),
      feature("E1", "Outside marker", "forward", single(15, 18), "misc_feature"),
    ]);
    const mapped = mappedFeatures({
      vectorDocument: clipped,
      insertDocument: insert,
      insertOrientation: 1,
      productLength: 22,
    });
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.partial).toEqual([
      {
        id: "P1",
        name: "Partial marker",
        role: "vector",
        occurrenceId: "vector:clip-doc",
        documentId: "clip-doc",
        reason: "segment-outside-window",
      },
    ]);
    expect(mapped.excluded).toEqual([
      {
        id: "E1",
        name: "Outside marker",
        role: "vector",
        occurrenceId: "vector:clip-doc",
        documentId: "clip-doc",
        reason: "outside-window",
      },
    ]);
    const partialFeature = mapped.features.find((entry) => entry.name === "Partial marker");
    expect(partialFeature?.location).toEqual(single(10, 12));
    expect(
      partialFeature?.qualifiers.some((qualifier) => qualifier.value.includes("Partial feature")),
    ).toBe(true);
    expect(mapped.clipped).toHaveLength(1);
    expect(mapped.clipped[0]?.windows).toEqual([{ start: 10, end: 12 }]);
    expect(mapped.features.some((entry) => entry.name === "Outside marker")).toBe(false);
  });

  it("leaves the source documents unchanged", () => {
    const before = JSON.stringify([vector, insert]);
    mappedFeatures({
      vectorDocument: vector,
      insertDocument: insert,
      insertOrientation: -1,
      productLength: 22,
    });
    expect(JSON.stringify([vector, insert])).toBe(before);
  });
});

describe("create payload, History, provenance and duplicate guard", () => {
  it("creates the exact payload, History label and compact provenance for each mode", () => {
    const modes: readonly PhysicalCloningMode[] = [
      "ta",
      "gc",
      "topo-ta",
      "topo-blunt",
      "topo-directional",
    ];
    for (const mode of modes) {
      const vector = doc(`vec-${mode}`, `Vector ${mode}`, "AACCGGTTAGCT", [
        feature("V1", "Vector feature", "forward", single(0, 4), "misc_feature"),
      ]);
      const insert = doc(`ins-${mode}`, `Insert ${mode}`, "GATTACAGTA", [
        feature("I1", "Insert feature", "forward", single(0, 3), "misc_feature"),
      ]);
      const orientation: 1 | -1 = mode === "topo-directional" ? 1 : -1;
      const residues = orientation === 1 ? "AACCGGTTAGCTGATTACAGTA" : "AACCGGTTAGCTACTGTAATCA";
      const vectorDeclaration = declared("vector", vector, mode);
      const insertDeclaration = declared("insert", insert, mode);
      const before = JSON.stringify([vector, insert]);
      const result = physicalCloningCreation({
        mode,
        vectorDocument: vector,
        insertDocument: insert,
        vectorDeclaration,
        insertDeclaration,
        candidate: candidate(mode, orientation, residues),
        productName: "My clone",
      });
      const spec = PHYSICAL_CLONING_MODES[mode];
      expect(result.ok, mode).toBe(true);
      if (!result.ok) continue;
      expect(result.payload.name).toBe("My clone");
      expect(result.payload.residues).toBe(residues);
      expect(result.payload.topology).toBe("circular");
      expect(result.payload.primers).toBeUndefined();
      expect(result.payload.features).toHaveLength(2);
      expect(result.history.label).toBe(spec.historyLabel);
      expect(result.history.parameters["operation"]).toBe(spec.operation);
      expect(result.history.parameters["mode"]).toBe(mode);
      expect(result.history.parameters["orientation"]).toBe(
        orientation === 1 ? "forward" : "reverse",
      );
      expect(result.history.parameters["insertOrientation"]).toBe(orientation);
      expect(result.history.parameters["vectorLength"]).toBe(12);
      expect(result.history.parameters["insertLength"]).toBe(10);
      expect(result.history.parameters["productLength"]).toBe(22);
      expect(result.history.parameters["vector"]).toMatchObject({
        documentId: vector.documentId,
        documentName: vector.name,
        revision: 0,
        length: 12,
        leftEnd: vectorDeclaration.leftEnd,
        rightEnd: vectorDeclaration.rightEnd,
      });
      expect(result.history.parameters["insert"]).toMatchObject({
        documentId: insert.documentId,
        documentName: insert.name,
        revision: 0,
        length: 10,
        leftEnd: insertDeclaration.leftEnd,
        rightEnd: insertDeclaration.rightEnd,
      });
      expect(JSON.stringify(result.history.parameters)).not.toContain("AACCGGTTAGCT");
      expect(JSON.stringify(result.history.parameters)).not.toContain("GATTACAGTA");
      expect(result.payload.creation).toEqual(result.history);
      expect(result.provenance).toHaveLength(1);
      expect(result.provenance[0]?.source).toBe("physical-cloning");
      expect(result.provenance[0]?.detail["operation"]).toBe(spec.operation);
      expect(JSON.stringify(result.provenance[0]?.detail)).not.toContain("AACCGGTTAGCT");
      expect(JSON.stringify([vector, insert])).toBe(before);
    }
  });

  it("falls back to orientation-distinct default names when the product name is blank", () => {
    const mode: PhysicalCloningMode = "ta";
    const vector = doc("vec-name", "pVector", "AACCGGTTAGCT");
    const insert = doc("ins-name", "Insert A", "GATTACAGTA");
    const vectorDeclaration = declared("vector", vector, mode);
    const insertDeclaration = declared("insert", insert, mode);
    const forward = physicalCloningCreation({
      mode,
      vectorDocument: vector,
      insertDocument: insert,
      vectorDeclaration,
      insertDeclaration,
      candidate: candidate(mode, 1, "AACCGGTTAGCTGATTACAGTA"),
      productName: "",
    });
    const reverse = physicalCloningCreation({
      mode,
      vectorDocument: vector,
      insertDocument: insert,
      vectorDeclaration,
      insertDeclaration,
      candidate: candidate(mode, -1, "AACCGGTTAGCTACTGTAATCA"),
      productName: "   ",
    });
    expect(forward.ok).toBe(true);
    expect(reverse.ok).toBe(true);
    if (!forward.ok || !reverse.ok) return;
    expect(forward.name).toBe(
      defaultPhysicalCloningProductName({
        mode,
        vectorName: "pVector",
        insertName: "Insert A",
        orientation: 1,
      }),
    );
    expect(forward.name).not.toBe(reverse.name);
    expect(forward.name).toContain("forward");
    expect(reverse.name).toContain("reverse");
  });

  it("refuses a stale declaration rather than creating against a changed source", () => {
    const mode: PhysicalCloningMode = "ta";
    const vector = doc("vec-stale", "pVector", "AACCGGTTAGCT");
    const insert = doc("ins-stale", "Insert", "GATTACAGTA");
    const declaredVector = declared("vector", vector, mode);
    const declaredInsert = declared("insert", insert, mode);
    const revised: MoleculeDocument = { ...vector, revision: 1 };
    const result = physicalCloningCreation({
      mode,
      vectorDocument: revised,
      insertDocument: insert,
      vectorDeclaration: declaredVector,
      insertDeclaration: declaredInsert,
      candidate: candidate(mode, 1, "AACCGGTTAGCTGATTACAGTA"),
      productName: "Stale clone",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("physical-cloning.declaration.stale-revision");
    }
  });

  it("guards busy, not-ready and duplicate create states", () => {
    const ready = {
      phase: "ready" as const,
      blocker: null,
      scienceRefusal: null,
      selectedCandidate: null,
      selectedIndex: 0,
    };
    expect(
      physicalCloningCreateGuard({
        readiness: ready,
        busy: false,
        submitting: false,
        createdSame: false,
      }),
    ).toEqual({ allowed: true, reason: null });
    expect(
      physicalCloningCreateGuard({
        readiness: ready,
        busy: true,
        submitting: false,
        createdSame: false,
      }),
    ).toMatchObject({ allowed: false, reason: { code: "physical-cloning.busy" } });
    expect(
      physicalCloningCreateGuard({
        readiness: ready,
        busy: false,
        submitting: true,
        createdSame: false,
      }),
    ).toMatchObject({ allowed: false, reason: { code: "physical-cloning.busy" } });
    expect(
      physicalCloningCreateGuard({
        readiness: ready,
        busy: false,
        submitting: false,
        createdSame: true,
      }),
    ).toMatchObject({ allowed: false, reason: { code: "physical-cloning.product-created" } });
    expect(
      physicalCloningCreateGuard({
        readiness: {
          phase: "pending",
          blocker: {
            code: "physical-cloning.candidate.choice-required",
            message: "Choose a candidate",
            remedy: "Choose one",
            origin: "pending",
          },
          scienceRefusal: null,
          selectedCandidate: null,
          selectedIndex: null,
        },
        busy: false,
        submitting: false,
        createdSame: false,
      }),
    ).toMatchObject({
      allowed: false,
      reason: { code: "physical-cloning.candidate.choice-required", message: "Choose a candidate" },
    });
  });

  it("produces a stable create signature for the duplicate guard", () => {
    const payload = {
      name: "Clone",
      molecule: "dna" as const,
      topology: "circular" as const,
      residues: "ACGT",
    };
    const history = { label: "TA CLONING", parameters: { operation: "ta-cloning" } };
    expect(physicalCloningCreateSignature(payload, history)).toBe(
      physicalCloningCreateSignature({ ...payload }, { ...history }),
    );
    expect(physicalCloningCreateSignature(payload, history)).not.toBe(
      physicalCloningCreateSignature({ ...payload, name: "Other" }, history),
    );
  });
});
