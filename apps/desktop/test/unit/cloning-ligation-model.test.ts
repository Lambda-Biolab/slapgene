import { readFileSync } from "node:fs";
import path from "node:path";
import {
  moleculeDocumentFromDraft,
  parseMoleculeDocument,
  type Feature,
  type MoleculeDocument,
} from "@slapgene/core";
import {
  ScienceHandlerRejection,
  fullEnzymeDefinitions,
  runCloningDigest,
  runCloningLigation,
  type DigestFragment,
  type EnzymeDefinition,
  type LigationFragment,
} from "@slapgene/science";
import { describe, expect, it } from "vitest";

import {
  analyseCloningLigation,
  insertSourceOptions,
  orientedVectorDocument,
  projectCloningLigationJunctionEvidence,
  type CloningInsertRow,
} from "../../src/renderer/src/cloning-ligation-model";
import { assertDefined } from "./helpers/assertions";

/**
 * Every expected product below is the science's own answer: the test digests
 * the fixture, builds the same fragment list the wizard builds and calls
 * `cloning-ligation`. No sequence, junction or end is typed.
 */
function puc19Residues(): string {
  const file = readFileSync(path.resolve(__dirname, "../../../../tests/data/pUC19.gb"), "utf8");
  const origin = file.slice(file.indexOf("ORIGIN"));
  const residues: string[] = [];
  for (const line of origin.split("\n").slice(1)) {
    if (line.startsWith("//")) break;
    residues.push(line.replace(/[^A-Za-z]/gu, ""));
  }
  return residues.join("").toUpperCase();
}

const PUC19 = puc19Residues();

function annotatedResidues(): string {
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

const ANNOTATED = annotatedResidues();

function annotatedFeature(
  id: string,
  name: string,
  type: string,
  strand: Feature["strand"],
  start: number,
  end: number,
): Feature {
  return {
    id,
    name,
    type,
    strand,
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

const WHOLE_MOLECULE: Feature = {
  id: "feature-source",
  name: "source",
  type: "source",
  strand: "forward",
  location: { kind: "single", segments: [{ start: 0, end: PUC19.length }] },
  color: null,
  qualifiers: [],
  originNodeId: null,
  metadata: {},
};

function vector(
  options: {
    readonly residues?: string;
    readonly topology?: "linear" | "circular";
    readonly features?: readonly Feature[];
    readonly provenance?: MoleculeDocument["provenance"];
    readonly documentId?: string;
  } = {},
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: options.documentId ?? "doc-vector",
    name: "pUC19",
    molecule: "dna",
    topology: options.topology ?? "circular",
    residues: options.residues ?? PUC19,
    features: options.features ?? [WHOLE_MOLECULE],
    provenance: options.provenance ?? [],
  });
}

function enzyme(name: string): EnzymeDefinition {
  const found = fullEnzymeDefinitions().find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`the catalog has no ${name}`);
  return found;
}

function digestResidues(
  residues: string,
  names: readonly string[],
): ReturnType<typeof runCloningDigest> {
  return runCloningDigest({ enzymes: names.map(enzyme) }, [
    {
      kind: "sequence",
      molecule: "dna",
      topology: "circular",
      strandedness: "double",
      residues,
    },
  ]);
}

function digest(names: readonly string[]): ReturnType<typeof runCloningDigest> {
  return digestResidues(PUC19, names);
}

function fragmentAt(start: number, end: number, names: readonly string[]): DigestFragment {
  const found = digest(names).fragments.find(
    (candidate) => candidate.start === start && candidate.end === end,
  );
  if (found === undefined) throw new Error(`no fragment ${String(start)}-${String(end)}`);
  return found;
}

function circularRest(
  fragments: readonly DigestFragment[],
  removed: DigestFragment,
): readonly DigestFragment[] {
  const index = fragments.findIndex(
    (candidate) => candidate.start === removed.start && candidate.end === removed.end,
  );
  if (index < 0) throw new Error("the removed fragment is not in the digest");
  return [...fragments.slice(index + 1), ...fragments.slice(0, index)];
}

/** A fragment document exactly as Digest into Fragments… creates it. */
function fragmentDocument(
  source: MoleculeDocument,
  fragment: DigestFragment,
  names: readonly string[],
  documentId: string,
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId,
    name: `${source.name} ${names.join("+")} fragment ${String(fragment.start + 1)}-${String(fragment.end)}`,
    molecule: "dna",
    topology: "linear",
    residues: fragment.residues,
    provenance: [
      {
        id: `digest:${documentId}`,
        source: "cloning-digest",
        timestamp: null,
        detail: {
          sourceDocumentId: source.documentId,
          sourceDocumentName: source.name,
          operation: "cloning-digest",
          enzymes: [...names],
          start: fragment.start,
          end: fragment.end,
          length: fragment.length,
          wrap: false,
        },
      },
    ],
  });
}

function cutId(names: readonly string[], cut: number): string {
  const site = digest(names).cuts.find((candidate) => candidate.cut === cut);
  if (site === undefined) throw new Error(`no cut at ${String(cut)}`);
  return `${site.enzyme}:${String(site.cut)}`;
}

function row(
  documentId: string | null,
  orientation: "forward" | "reverse" = "forward",
  sourceCutIds?: readonly string[],
): CloningInsertRow {
  const base = { id: `row:${documentId ?? "empty"}:${orientation}`, documentId, orientation };
  return sourceCutIds === undefined ? base : { ...base, sourceCutIds };
}

function refusalOf(
  fragments: readonly LigationFragment[],
  circular: boolean,
): {
  readonly code: string;
  readonly message: string;
} {
  try {
    runCloningLigation({ fragments, circular });
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("the science joined ends the test expects to be refused");
}

const ECO = ["EcoRI", "BamHI"];
const MBO = ["MboI"];

describe("insert one fragment", () => {
  const source = vector();
  const large = fragmentAt(417, 396, ECO);
  const small = fragmentAt(396, 417, ECO);
  const insert = fragmentDocument(source, small, ECO, "doc-insert");
  const expected = runCloningLigation({ fragments: [large, small], circular: true });
  const analysis = analyseCloningLigation(
    "insert-fragment",
    source,
    [source, insert],
    ECO.map(enzyme),
    [cutId(ECO, 396), cutId(ECO, 417)],
    [row(insert.documentId)],
  );

  it("returns the science product, topology and junction", () => {
    expect(analysis.refusal).toBeNull();
    expect(analysis.product?.residues).toBe(expected.product);
    expect(analysis.product?.length).toBe(2686);
    expect(analysis.product?.topology).toBe("circular");
    expect(analysis.junctions).toEqual(expected.junctions);
    expect(analysis.junctions).toEqual([2665]);
  });

  it("projects the validated ends with the declared vector/insert order and closing wrap", () => {
    const projected = projectCloningLigationJunctionEvidence({
      candidateKey: "candidate-restriction",
      analysis,
    });
    expect(projected).toHaveLength(2);
    const internal = assertDefined(projected[0], "internal projected join");
    const closing = assertDefined(projected[1], "closing projected join");
    expect(internal.compatible).toBe(true);
    expect(closing.compatible).toBe(true);
    expect(internal.closure).toBe(false);
    expect(closing.closure).toBe(true);
    expect(internal.sides).toEqual([]);
    expect(
      internal.terminalSides.map((side) => [side.partName, side.occurrenceId, side.partEnd]),
    ).toEqual([
      ["pUC19", "vector", "right"],
      [insert.name, `row:${insert.documentId}:forward`, "left"],
    ]);
    expect(closing.terminalSides.map((side) => side.partName)).toEqual([insert.name, "pUC19"]);
    expect(internal.terminalSides.map((side) => side.orientation)).toEqual([null, "+"]);
    for (const projection of projected) {
      for (const side of projection.terminalSides) {
        expect(side.physicalEnd).not.toBeNull();
        expect(side.sequence).toBe(side.physicalEnd?.sequence ?? "");
        expect(side.preparedStart).toBeNull();
        expect(side.preparedEnd).toBeNull();
        expect(side.wraps).toBeNull();
      }
    }
  });

  it("publishes the kept vector's already-resolved prepared end labels", () => {
    const endLabel = (end: DigestFragment["leftEnd"]): string =>
      end.kind === "blunt" ? "blunt" : `${end.kind} ${end.sequence}`;
    expect(analysis.vector?.leftEndLabel).toBe(endLabel(large.leftEnd));
    expect(analysis.vector?.rightEndLabel).toBe(endLabel(large.rightEnd));
  });

  it("keeps the source feature's name and location exactly", () => {
    expect(analysis.payload?.features).toEqual([WHOLE_MOLECULE]);
  });

  it("emits a product the core authority accepts", () => {
    expect(analysis.payload).not.toBeNull();
    const candidate = moleculeDocumentFromDraft({
      documentId: "doc-product",
      name: analysis.name ?? "product",
      molecule: "dna",
      topology: analysis.product?.topology ?? "circular",
      residues: analysis.payload?.residues ?? "",
      features: analysis.payload?.features ?? [],
    });
    const parsed = parseMoleculeDocument(candidate);
    expect(parsed.ok).toBe(true);
  });

  it("names the operation, enzymes, cuts, insert and junction in History", () => {
    expect(analysis.history?.label).toContain(insert.name);
    expect(analysis.history?.label).toMatch(/insert/iu);
    const parameters = analysis.history?.parameters;
    expect(parameters?.["enzymes"]).toEqual(ECO);
    expect(parameters?.["cuts"]).toEqual([396, 417]);
    expect(parameters?.["junctions"]).toEqual([2665]);
    expect(parameters?.["inserts"]).toEqual([
      expect.objectContaining({
        documentId: insert.documentId,
        orientation: "forward",
        leftEnd: "5' AATT",
        rightEnd: "5' GATC",
      }),
    ]);
  });

  it("records reverse vector orientation in the payload provenance and History", () => {
    const reversedSource = orientedVectorDocument(source, "-");
    const reversedDigest = digestResidues(reversedSource.residues, ECO);
    const smallFragment = assertDefined(
      reversedDigest.fragments.find((fragment) => fragment.length < 100),
      "the reversed vector keeps a small cut fragment",
    );
    const startCut = assertDefined(
      reversedDigest.cuts.find((cut) => cut.cut === smallFragment.start),
      "the reversed digest keeps the first cut",
    );
    const endCut = assertDefined(
      reversedDigest.cuts.find((cut) => cut.cut === smallFragment.end),
      "the reversed digest keeps the second cut",
    );
    const selectedIds = [
      `${startCut.enzyme}:${String(startCut.cut)}`,
      `${endCut.enzyme}:${String(endCut.cut)}`,
    ] as const;
    const candidate = (orientation: "forward" | "reverse") =>
      analyseCloningLigation(
        "insert-fragment",
        source,
        [source, insert],
        ECO.map(enzyme),
        selectedIds,
        [row(insert.documentId, orientation)],
        "-",
      );
    const reversed = [candidate("forward"), candidate("reverse")].find(
      (outcome) => outcome.refusal === null,
    );
    expect(
      reversed,
      "the reversed vector ligates with a compatible insert orientation",
    ).toBeDefined();
    if (reversed === undefined) return;
    const reversedProduct = assertDefined(reversed.product, "reversed product");
    const forwardProduct = assertDefined(analysis.product, "forward product");
    expect(reversedProduct.residues).not.toBe(forwardProduct.residues);
    const history = assertDefined(reversed.history, "reverse history");
    const payload = assertDefined(reversed.payload, "reverse payload");
    const record = assertDefined(assertDefined(payload.provenance, "provenance")[0], "record");
    expect(history.label).toContain("pUC19 (reverse)");
    const expected = {
      sourceDocumentId: source.documentId,
      sourceDocumentName: source.name,
      sourceOrientation: "-",
    };
    expect(history.parameters).toMatchObject(expected);
    expect(record.detail).toMatchObject(expected);
    const forwardHistory = assertDefined(analysis.history, "forward history");
    const forwardPayload = assertDefined(analysis.payload, "forward payload");
    const forwardRecord = assertDefined(
      assertDefined(forwardPayload.provenance, "forward provenance")[0],
      "forward record",
    );
    expect(forwardHistory.parameters).toMatchObject({ sourceOrientation: "+" });
    expect(forwardRecord.detail).toMatchObject({ sourceOrientation: "+" });
  });
});

describe("insert two fragments in declared order", () => {
  const source = vector();
  const mboi = digest(MBO);
  const removed = fragmentAt(1372, 1447, MBO);
  const keep = circularRest(mboi.fragments, removed);
  const backboneLigation = runCloningLigation({ fragments: keep, circular: true });
  const first = fragmentAt(1447, 1458, MBO);
  const second = fragmentAt(1458, 1466, MBO);
  const small = fragmentAt(396, 417, ECO);
  const firstDocument = fragmentDocument(source, first, MBO, "doc-first");
  const secondDocument = fragmentDocument(source, second, MBO, "doc-second");
  const smallDocument = fragmentDocument(source, small, ECO, "doc-small");

  it("joins the declared order onto the opened backbone", () => {
    const analysis = analyseCloningLigation(
      "insert-fragment",
      source,
      [source, firstDocument, secondDocument, smallDocument],
      MBO.map(enzyme),
      [cutId(MBO, 1372), cutId(MBO, 1447)],
      [row(firstDocument.documentId), row(secondDocument.documentId)],
    );
    expect(analysis.refusal).toBeNull();
    expect(analysis.product?.length).toBe(2611 + 11 + 8);
    expect(analysis.product?.topology).toBe("circular");
    expect(analysis.junctions).toEqual([2611, 2622]);
    expect(backboneLigation.length).toBe(2611);
    // The declared order is the parameter order, not a sort.
    const inserts = analysis.history?.parameters["inserts"] as
      | readonly { readonly documentId: string }[]
      | undefined;
    expect(inserts?.map((entry) => entry.documentId)).toEqual(["doc-first", "doc-second"]);
  });

  it("refuses junction 1 by name with both ends", () => {
    const backbone = {
      residues: keep.map((fragment) => fragment.residues).join(""),
      leftEnd: assertDefined(keep[0], "first kept fragment").leftEnd,
      rightEnd: assertDefined(keep[keep.length - 1], "last kept fragment").rightEnd,
    };
    const refusal = refusalOf([backbone, first, small], true);
    const analysis = analyseCloningLigation(
      "insert-fragment",
      source,
      [source, firstDocument, smallDocument],
      MBO.map(enzyme),
      [cutId(MBO, 1372), cutId(MBO, 1447)],
      [row(firstDocument.documentId), row(smallDocument.documentId)],
    );
    expect(analysis.product).toBeNull();
    expect(analysis.payload).toBeNull();
    expect(analysis.refusal).toEqual({
      code: "science.ligation.incompatible-ends",
      message: refusal.message,
    });
    expect(analysis.refusal?.message).toContain("Junction 1");
    expect(analysis.refusal?.message).toContain('"GATC"');
    expect(analysis.refusal?.message).toContain('"AATT"');
    // The science refused the incompatible end; the producer projects no join
    // and never invents a false-compatible terminal side.
    expect(projectCloningLigationJunctionEvidence({ candidateKey: "refused", analysis })).toEqual(
      [],
    );
  });
});

describe("linear ligation", () => {
  const source = vector();
  const first = fragmentAt(1447, 1458, MBO);
  const second = fragmentAt(2002, 2020, MBO);
  const small = fragmentAt(396, 417, ECO);
  const firstDocument = fragmentDocument(source, first, MBO, "doc-first");
  const secondDocument = fragmentDocument(source, second, MBO, "doc-second");
  const smallDocument = fragmentDocument(source, small, ECO, "doc-small");
  const expected = runCloningLigation({ fragments: [first, second], circular: false });

  it("joins two linear fragments end to end", () => {
    const analysis = analyseCloningLigation(
      "linear-ligation",
      source,
      [source, firstDocument, secondDocument, smallDocument],
      [],
      [],
      [row(firstDocument.documentId), row(secondDocument.documentId)],
    );
    expect(analysis.refusal).toBeNull();
    expect(analysis.product?.residues).toBe(expected.product);
    expect(analysis.product?.length).toBe(29);
    expect(analysis.product?.topology).toBe("linear");
    expect(analysis.junctions).toEqual([11]);
    expect(analysis.history?.label).toMatch(/ligat/iu);
  });

  it("refuses junction 0 by name with no product", () => {
    const refusal = refusalOf([first, small], false);
    const analysis = analyseCloningLigation(
      "linear-ligation",
      source,
      [source, firstDocument, smallDocument],
      [],
      [],
      [row(firstDocument.documentId), row(smallDocument.documentId)],
    );
    expect(analysis.product).toBeNull();
    expect(analysis.refusal).toEqual({
      code: "science.ligation.incompatible-ends",
      message: refusal.message,
    });
    expect(analysis.refusal?.message).toContain("Junction 0");
    expect(projectCloningLigationJunctionEvidence({ candidateKey: "refused", analysis })).toEqual(
      [],
    );
  });

  it("does not let the active document's vector state block a linear ligation", () => {
    // Linear ligation consumes only the declared inserts; the active document
    // is workspace context, not a vector, so its methylation and length must
    // not refuse a reaction that never digests it.
    const context: MoleculeDocument = {
      ...moleculeDocumentFromDraft({
        documentId: "doc-context",
        name: "unrelated context",
        molecule: "dna",
        topology: "circular",
        residues: "",
      }),
      methylation: { dam: true, dcm: true, ecoki: true },
    };
    const analysis = analyseCloningLigation(
      "linear-ligation",
      context,
      [context, source, firstDocument, secondDocument],
      [],
      [],
      [row(firstDocument.documentId), row(secondDocument.documentId)],
    );
    expect(analysis.refusal).toBeNull();
    expect(analysis.product?.residues).toBe(expected.product);
    expect(analysis.product?.topology).toBe("linear");
  });
});

describe("orientation and feature refusal", () => {
  const source = vector();
  const small = fragmentAt(396, 417, ECO);
  const insert = fragmentDocument(source, small, ECO, "doc-insert");

  it("reverses the insert as a molecule, overhangs included, before the science sees it", () => {
    const mboi = digest(MBO);
    const removed = fragmentAt(1372, 1447, MBO);
    const keep = circularRest(mboi.fragments, removed);
    const backbone = {
      residues: keep.map((fragment) => fragment.residues).join(""),
      leftEnd: keep[0]?.leftEnd ?? { kind: "blunt", sequence: "" },
      rightEnd: keep[keep.length - 1]?.rightEnd ?? { kind: "blunt", sequence: "" },
    };
    const first = fragmentAt(1447, 1458, MBO);
    const marked: Feature = {
      id: "feature-first",
      name: "insert marker",
      type: "misc_feature",
      strand: "forward",
      location: { kind: "single", segments: [{ start: 2, end: 6 }] },
      color: null,
      qualifiers: [],
      originNodeId: null,
      metadata: {},
    };
    const firstDocument = fragmentDocument(source, first, MBO, "doc-first-marked");
    const markedDocument: MoleculeDocument = {
      ...firstDocument,
      features: [marked],
    };
    // Oracle: pydna's `Dseqrecord.rc()` of this MboI 1447..1458 fragment is
    // ``GATCTTCTTGA``. A reverse row reverses the molecule, so the new top
    // strand is the old bottom strand and still opens with the declared 5'
    // GATC overhang. The old expectation used `reverseComplement` of the flat
    // top-strand span (``TTCTTGAGATC``), which is the defect's own formula, so
    // it agreed with the implementation by construction and could not fail;
    // `tests/rewrite/science/test_cloning_ligation.py` decides this case.
    const reversedInsert: LigationFragment = {
      residues: "GATCTTCTTGA",
      leftEnd: first.rightEnd,
      rightEnd: first.leftEnd,
    };
    const expected = runCloningLigation({
      fragments: [backbone, reversedInsert],
      circular: true,
    });
    const analysis = analyseCloningLigation(
      "insert-fragment",
      source,
      [source, markedDocument],
      MBO.map(enzyme),
      [cutId(MBO, 1372), cutId(MBO, 1447)],
      [row(markedDocument.documentId, "reverse")],
    );
    expect(analysis.refusal).toBeNull();
    const product = assertDefined(analysis.product, "ligation product");
    expect(product.residues).toBe(expected.product);
    expect(product.residues).not.toBe(
      runCloningLigation({
        fragments: [backbone, first],
        circular: true,
      }).product,
    );
    // The marker mirrors inside the insert and its strand flips.
    const marker = assertDefined(
      assertDefined(
        assertDefined(analysis.payload, "analysis payload").features,
        "payload features",
      ).find((feature) => feature.id === "feature-first"),
      "feature-first marker",
    );
    expect(marker.strand).toBe("reverse");
    expect(marker.location).toEqual({
      kind: "single",
      segments: [{ start: 2611 + (11 - 6), end: 2611 + (11 - 2) }],
    });
  });

  it("refuses a vector feature that straddles the removed arc by name", () => {
    const straddling: Feature = {
      ...WHOLE_MOLECULE,
      id: "feature-straddle",
      name: "lacZ alpha",
      location: { kind: "single", segments: [{ start: 390, end: 430 }] },
    };
    const analysis = analyseCloningLigation(
      "insert-fragment",
      vector({ features: [straddling] }),
      [vector({ features: [straddling] }), insert],
      ECO.map(enzyme),
      [cutId(ECO, 396), cutId(ECO, 417)],
      [row(insert.documentId)],
    );
    expect(analysis.product).toBeNull();
    expect(analysis.refusal?.code).toBe("cloning.ligation.feature-unrepresentable");
    expect(analysis.refusal?.message).toContain("lacZ alpha");
  });

  it("keeps a feature that wraps the origin when both pieces map inside the kept arc", () => {
    // The source annotation spans the pUC19 origin (2,601..2,686 + 1..50). The
    // kept arc starts at the second EcoRI/BamHI cut (417), so the old seam
    // lands inside the product as one contiguous interval, not on its origin.
    const wrapping: Feature = {
      ...WHOLE_MOLECULE,
      id: "feature-wrap",
      name: "origin wrapper",
      location: {
        kind: "circular-wrap",
        segments: [
          { start: 2600, end: PUC19.length },
          { start: 0, end: 50 },
        ],
      },
    };
    const wrapped = vector({ features: [wrapping] });
    const analysis = analyseCloningLigation(
      "insert-fragment",
      wrapped,
      [wrapped, insert],
      ECO.map(enzyme),
      [cutId(ECO, 396), cutId(ECO, 417)],
      [row(insert.documentId)],
    );
    expect(analysis.refusal).toBeNull();
    const payload = assertDefined(analysis.payload, "analysis payload");
    const features = assertDefined(payload.features, "payload features");
    const feature = assertDefined(
      features.find((entry) => entry.id === "feature-wrap"),
      "feature-wrap",
    );
    expect(feature.location).toEqual({
      kind: "single",
      segments: [{ start: 2183, end: 2319 }],
    });
    const candidate = moleculeDocumentFromDraft({
      documentId: "doc-product",
      name: analysis.name ?? "product",
      molecule: "dna",
      topology: assertDefined(analysis.product, "ligation product").topology,
      residues: assertDefined(payload.residues, "payload residues"),
      features,
    });
    expect(parseMoleculeDocument(candidate).ok).toBe(true);
  });

  it("refuses an insert whose source is no longer open by name", () => {
    const analysis = analyseCloningLigation(
      "insert-fragment",
      source,
      [insert],
      ECO.map(enzyme),
      [cutId(ECO, 396), cutId(ECO, 417)],
      [row(insert.documentId)],
    );
    expect(analysis.product).toBeNull();
    expect(analysis.refusal?.code).toBe("cloning.ligation.insert-source");
    expect(analysis.refusal?.message).toContain(insert.name);
  });

  it("treats a plain document's termini as blunt", () => {
    const plain = moleculeDocumentFromDraft({
      documentId: "doc-plain",
      name: "plain insert",
      molecule: "dna",
      topology: "linear",
      residues: small.residues,
    });
    const analysis = analyseCloningLigation(
      "insert-fragment",
      source,
      [source, plain],
      ECO.map(enzyme),
      [cutId(ECO, 396), cutId(ECO, 417)],
      [row(plain.documentId)],
    );
    expect(analysis.inserts[0]?.leftEndLabel).toBe("blunt");
    expect(analysis.inserts[0]?.rightEndLabel).toBe("blunt");
    // Blunt ends are incompatible with the vector's cohesive AATT/GATC ends.
    expect(analysis.refusal?.code).toBe("science.ligation.incompatible-ends");
  });
});

describe("insert a selected cut fragment from an annotated source", () => {
  const hpy = [enzyme("HpyCH4V")];
  const vectorSource = moleculeDocumentFromDraft({
    documentId: "doc-annotated-vector",
    name: "annotated_preservation",
    molecule: "dna",
    topology: "circular",
    residues: ANNOTATED,
  });
  const insertSource = moleculeDocumentFromDraft({
    documentId: "doc-annotated-insert",
    name: "annotated_linear",
    molecule: "dna",
    topology: "linear",
    residues: ANNOTATED,
    features: [
      annotatedFeature("feature-outside", "test CDS", "CDS", "forward", 0, 90),
      annotatedFeature("feature-rev-promoter", "rev promoter", "promoter", "reverse", 120, 180),
      annotatedFeature("feature-marker", "misc marker", "misc_feature", "forward", 200, 240),
    ],
  });

  const vectorDigest = runCloningDigest({ enzymes: hpy }, [
    {
      kind: "sequence",
      molecule: "dna",
      topology: "circular",
      strandedness: "double",
      residues: ANNOTATED,
    },
  ]);
  const insertDigest = runCloningDigest({ enzymes: hpy }, [
    {
      kind: "sequence",
      molecule: "dna",
      topology: "linear",
      strandedness: "double",
      residues: ANNOTATED,
    },
  ]);
  const cutIdAt = (pieces: typeof vectorDigest, cut: number): string => {
    const site = pieces.cuts.find((candidate) => candidate.cut === cut);
    if (site === undefined) throw new Error(`the digest has no cut at ${String(cut)}`);
    return `${site.enzyme}:${String(site.cut)}`;
  };
  const firstId = cutIdAt(vectorDigest, 96);
  const secondId = cutIdAt(vectorDigest, 147);
  const removed = vectorDigest.fragments.find(
    (fragment) => fragment.start === 96 && fragment.end === 147,
  );
  if (removed === undefined) throw new Error("the vector digest has no 96-147 fragment");
  const kept = circularRest(vectorDigest.fragments, removed);
  const keptFirst = kept[0];
  const keptLast = kept[kept.length - 1];
  if (keptFirst === undefined || keptLast === undefined) {
    throw new Error("the vector digest kept no backbone");
  }
  const vectorFragment: LigationFragment = {
    residues: kept.map((fragment) => fragment.residues).join(""),
    leftEnd: keptFirst.leftEnd,
    rightEnd: keptLast.rightEnd,
  };
  const insertFragment = insertDigest.fragments.find(
    (fragment) => fragment.start === 96 && fragment.end === 147,
  );
  if (insertFragment === undefined) throw new Error("the insert digest has no 96-147 fragment");
  const expected = runCloningLigation({
    fragments: [vectorFragment, insertFragment],
    circular: true,
  });
  const selected = analyseCloningLigation(
    "insert-fragment",
    vectorSource,
    [vectorSource, insertSource],
    hpy,
    [firstId, secondId],
    [row(insertSource.documentId, "forward", [firstId, secondId])],
  );

  it("offers the same digest cuts and the one two-cut fragment of the linear source", () => {
    const options = insertSourceOptions(insertSource, hpy);
    expect(options.refusal).toBeNull();
    expect(options.wholeLength).toBe(240);
    expect(options.cuts.map((cut) => [cut.enzyme, cut.position])).toEqual([
      ["HpyCH4V", 97],
      ["HpyCH4V", 148],
    ]);
    expect(options.fragments).toEqual([
      expect.objectContaining({
        firstCutId: firstId,
        secondCutId: secondId,
        start: 96,
        end: 147,
        length: 51,
        leftEndLabel: "blunt",
        rightEndLabel: "blunt",
        cutsLabel: "HpyCH4V (97) → HpyCH4V (148)",
      }),
    ]);
  });

  it("uses the digest fragment's exact residues and prepared ends", () => {
    expect(selected.refusal).toBeNull();
    expect(selected.inserts[0]?.sourceFragment).toEqual({
      start: 96,
      end: 147,
      length: 51,
      cutsLabel: "HpyCH4V (97) → HpyCH4V (148)",
    });
    expect(selected.inserts[0]?.length).toBe(51);
    expect(selected.inserts[0]?.leftEndLabel).toBe("blunt");
    expect(selected.inserts[0]?.rightEndLabel).toBe("blunt");
    expect(selected.product?.residues).toBe(expected.product);
    expect(selected.product?.length).toBe(240);
    expect(selected.product?.topology).toBe("circular");
    expect(selected.payload?.residues).toBe(expected.product);
  });

  it("keeps only the source annotations that survive the selected fragment", () => {
    // The CDS (0..90) and misc marker (201..240) are outside 96..147. The
    // reverse promoter (120..180) crosses the right cut, so core's clip policy
    // keeps its 120..147 bases and they land after the 189 bp vector arc.
    expect(selected.payload?.features).toEqual([
      {
        ...annotatedFeature(
          "feature-rev-promoter",
          "rev promoter",
          "promoter",
          "reverse",
          213,
          240,
        ),
      },
    ]);
  });

  it("records the selected source fragment in the create payload history facts", () => {
    const insertFact = selected.history?.parameters["inserts"];
    expect(Array.isArray(insertFact)).toBe(true);
    const [first] = insertFact as readonly Record<string, unknown>[];
    expect(first).toMatchObject({
      documentId: insertSource.documentId,
      orientation: "forward",
      length: 51,
      leftEnd: "blunt",
      rightEnd: "blunt",
      fragment: {
        start: 96,
        end: 147,
        length: 51,
        cuts: [96, 147],
        label: "HpyCH4V (97) → HpyCH4V (148)",
      },
    });
    expect(selected.history?.label).toContain("HpyCH4V (97) → HpyCH4V (148)");
  });

  it("keeps the whole source and the original insert facts when no cut is selected", () => {
    const whole = analyseCloningLigation(
      "insert-fragment",
      vectorSource,
      [vectorSource, insertSource],
      hpy,
      [firstId, secondId],
      [row(insertSource.documentId)],
    );
    expect(whole.refusal).toBeNull();
    expect(whole.inserts[0]?.sourceFragment).toBeNull();
    expect(whole.inserts[0]?.length).toBe(240);
    const [first] = whole.history?.parameters["inserts"] as readonly Record<string, unknown>[];
    expect(first).not.toHaveProperty("fragment");
  });

  it("refuses a cut pair that does not bound one digest fragment", () => {
    const reversedPair = analyseCloningLigation(
      "insert-fragment",
      vectorSource,
      [vectorSource, insertSource],
      hpy,
      [firstId, secondId],
      [row(insertSource.documentId, "forward", [secondId, firstId])],
    );
    expect(reversedPair.product).toBeNull();
    expect(reversedPair.refusal?.code).toBe("cloning.ligation.insert-cut-fragment");
    expect(reversedPair.refusal?.message).toContain("do not bound one digest fragment");
  });
});

describe("insert a selected cut fragment from a circular Type IIS source", () => {
  const bsaI = [enzyme("BsaI")];
  // GAGACC at 0 is the reverse BsaI site: cut = 0 + 6 - 11 = -5.
  // GGTCTC at 18 is a forward BsaI site: cut = 18 + 7 = 25.
  const residues = "GAGACC" + "AAAA".repeat(3) + "GGTCTC" + "TTTT".repeat(11) + "CCCC";
  const wrapFeature: Feature = {
    id: "feature-wrap",
    name: "wrap feature",
    type: "misc_feature",
    strand: "reverse",
    location: {
      kind: "circular-wrap",
      segments: [
        { start: 60, end: 72 },
        { start: 0, end: 10 },
      ],
    },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
  const vectorSource = moleculeDocumentFromDraft({
    documentId: "doc-bsa-vector",
    name: "bsaI circular vector",
    molecule: "dna",
    topology: "circular",
    residues,
  });
  const insertSource = moleculeDocumentFromDraft({
    documentId: "doc-bsa-insert",
    name: "bsaI circular insert",
    molecule: "dna",
    topology: "circular",
    residues,
    features: [wrapFeature],
  });
  const digest = runCloningDigest({ enzymes: bsaI }, [
    {
      kind: "sequence",
      molecule: "dna",
      topology: "circular",
      strandedness: "double",
      residues,
    },
  ]);
  const kept = digest.fragments.find((fragment) => fragment.start === 25 && fragment.end === -5);
  const inserted = digest.fragments.find(
    (fragment) => fragment.start === -5 && fragment.end === 25,
  );
  if (kept === undefined || inserted === undefined) {
    throw new Error("the circular BsaI digest must publish both 25>--5 and -5>25 fragments");
  }
  const expected = runCloningLigation({ fragments: [kept, inserted], circular: true });

  it("folds cut positions and wrapped fragment spans into the circle", () => {
    const options = insertSourceOptions(insertSource, bsaI);
    expect(options.refusal).toBeNull();
    expect(options.cuts.map((cut) => [cut.id, cut.position])).toEqual([
      ["BsaI:-5", 68],
      ["BsaI:25", 26],
    ]);
    expect(options.fragments).toEqual([
      expect.objectContaining({
        firstCutId: "BsaI:25",
        secondCutId: "BsaI:-5",
        length: 42,
        cutsLabel: "BsaI (26) → BsaI (68)",
        spanLabel: "26–67",
      }),
      expect.objectContaining({
        firstCutId: "BsaI:-5",
        secondCutId: "BsaI:25",
        length: 30,
        cutsLabel: "BsaI (68) → BsaI (26)",
        spanLabel: "68–25, wraps origin",
      }),
    ]);
  });

  it("inserts the wrapped fragment with its clipped annotation and exact product", () => {
    const analysis = analyseCloningLigation(
      "insert-fragment",
      vectorSource,
      [vectorSource, insertSource],
      bsaI,
      ["BsaI:-5", "BsaI:25"],
      [row(insertSource.documentId, "forward", ["BsaI:-5", "BsaI:25"])],
    );
    expect(analysis.refusal).toBeNull();
    expect(analysis.product?.residues).toBe(expected.product);
    expect(analysis.inserts[0]?.sourceFragment).toEqual({
      start: -5,
      end: 25,
      length: 30,
      cutsLabel: "BsaI (68) → BsaI (26)",
    });
    expect(analysis.payload?.features).toEqual([
      { ...wrapFeature, location: { kind: "single", segments: [{ start: 42, end: 57 }] } },
    ]);
    expect(analysis.history?.label).toContain("BsaI (68) → BsaI (26)");
  });
});
