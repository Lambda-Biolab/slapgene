/**
 * GP6 creation wiring: mixed direct + PCR provenance reaches the created
 * document's annotations and the History payload.
 *
 * Independent derivation
 * ----------------------
 * A circular three-part assembly, one part per preparation method:
 *
 *   V (circular, direct)  = HC + Vmid(30) + HA     80 bp
 *   D (linear, direct)    = HA + Dmid(20) + HB     70 bp
 *   P (linear, PCR)       amplicon = HB + Pmid(80) + HC   130 bp
 *
 * HA/HB/HC are 25 bp and distinct, so the vector suffix (HA) joins the direct
 * insert's prefix, the direct insert's suffix (HB) joins the PCR amplicon's
 * leading tail, and the amplicon's trailing tail (HC) closes onto the vector's
 * prefix. Each part carries one feature in its middle, so every feature must
 * appear on the product from its own occurrence.
 *
 * The defect this pins: a mixed run used to drop the direct row's span because
 * a sibling row was a PCR product. The window, the occurrence identity and the
 * History fields are all read from the science's own contributions.
 */
import type { Feature, MoleculeDocument } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { AssemblyPrimerPairView } from "../../src/renderer/src/assembly-model";
import { runAssembly, assemblyScienceEngine } from "../../src/renderer/src/assembly-model";
import {
  planAssembly,
  type FragmentPlanRequest,
  type VectorPlanRequest,
} from "../../src/renderer/src/assembly-wizard-model";
import { planInsertPcrForRow } from "../../src/renderer/src/assembly-pcr-planning";
import { expectedInsertPcrProduct, reverseComplement } from "@slapgene/science";
import type {
  FragmentRow,
  RowDesign,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  rowPlan,
  type PlannedRow,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import { buildHomologyAnnotations } from "../../src/renderer/src/components/assembly/assembly-creation";
import { gibsonCreation } from "../../src/renderer/src/assembly-model";
import { gibsonCreationInput } from "../../src/renderer/src/components/assembly/assembly-creation";

/** The vector's fixed occurrence id, as the creation seam assigns it. */
const VECTOR_OCCURRENCE_ID = "vector";

const HA = "ACGTTGCAAGTCCTAGGCATTGCAG";
const HB = "TTGGCCAATTGGCCGTAACCGGTTA";
const HC = "GGCATCCGGATCCGCGGATCCTTAA";
const VMID = "GTGCAATCGGATCACTTGACCAGTTCAGGT";
const DMID = "CATGGCATTGACCTAGGCTA";
const PMID = "TTGACCGTATGCCTAGGCATTCAGGTACCTGCATAGCTTGGTACCGATCAGTTGCAGCTAGGCTAACGTTCAGATCGATC";

const VECTOR_RESIDUES = `${HC}${VMID}${HA}`;
const DIRECT_RESIDUES = `${HA}${DMID}${HB}`;
const PCR_SOURCE_RESIDUES = PMID;

function feature(id: string, name: string, start: number, end: number): Feature {
  return {
    id,
    name,
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function document(
  documentId: string,
  name: string,
  residues: string,
  topology: "linear" | "circular",
  features: readonly Feature[],
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: "dna",
    topology,
    residues,
    features,
  });
}

const VECTOR = document("doc-vector", "V", VECTOR_RESIDUES, "circular", [
  feature("vfeat", "VFEAT", HC.length, HC.length + VMID.length),
]);
const DIRECT = document("doc-direct", "D", DIRECT_RESIDUES, "linear", [
  feature("dfeat", "DFEAT", HA.length, HA.length + DMID.length),
]);
const PCR_SOURCE = document("doc-pcr", "P", PCR_SOURCE_RESIDUES, "linear", [
  feature("pfeat", "PFEAT", 0, PMID.length),
]);

const DOCUMENTS = [VECTOR, DIRECT, PCR_SOURCE];

function noSelection(): null {
  return null;
}

const DIRECT_ROW_KEY = "row-direct";
const PCR_ROW_KEY = "row-pcr";

function directRow(): FragmentRow {
  return {
    rowKey: DIRECT_ROW_KEY,
    kind: "document",
    documentId: DIRECT.documentId,
    name: "D",
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "direct",
    design: null,
  };
}

/** The PCR row's designed pair, built by the shipped planner for this source. */
async function pcrDesign(orientation: "+" | "-" = "+"): Promise<RowDesign> {
  const forwardTail = HB;
  // The reverse primer carries the homology's reverse complement, so the
  // amplified product ends with HC itself.
  const reverseTail = reverseComplement(HC);
  const planned = planInsertPcrForRow({
    source: {
      documentId: PCR_SOURCE.documentId,
      name: PCR_SOURCE.name,
      residues: PCR_SOURCE.residues,
      topology: "linear",
    },
    span: { kind: "range", start: 0, end: PCR_SOURCE_RESIDUES.length },
    orientation,
    forwardTail,
    reverseTail,
    expected: expectedInsertPcrProduct(PCR_SOURCE_RESIDUES, orientation, forwardTail, reverseTail),
  });
  if (!planned.ok) throw new Error(`${planned.code}: ${planned.message}`);
  // The row's pair keeps the assembly-frame tails; the planner's physical pair
  // swaps them for a reversed row.
  const pair: AssemblyPrimerPairView = {
    forward: { ...view(planned.plan.pair.forward), tail: forwardTail },
    reverse: { ...view(planned.plan.pair.reverse), tail: reverseTail },
  };
  return {
    pair,
    amplicon: planned.plan.amplicon,
    origin: "designed",
    refusal: null,
    circularAssembly: true,
  };
}

function view(primer: {
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly tail: string;
  readonly tmCelsius: number | null;
  readonly overlapTmCelsius: number | null;
  readonly gcPercent: number;
  readonly bindingStart?: number | null;
  readonly bindingEnd?: number | null;
  readonly strand?: "+" | "-";
}): AssemblyPrimerPairView["forward"] {
  return {
    name: primer.name,
    sequence: primer.sequence,
    bindingRegion: primer.bindingRegion,
    tail: primer.tail,
    siteExtension: "",
    overlapLength: primer.tail.length,
    tmCelsius: primer.tmCelsius,
    overlapTmCelsius: primer.overlapTmCelsius,
    gcPercent: primer.gcPercent,
    bindingStart: primer.bindingStart ?? null,
    bindingEnd: primer.bindingEnd ?? null,
  };
}

function pcrRow(design: RowDesign, orientation: "+" | "-" = "+"): FragmentRow {
  return {
    rowKey: PCR_ROW_KEY,
    kind: "document",
    documentId: PCR_SOURCE.documentId,
    name: "P",
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation,
    sourceMode: "template",
    design,
  };
}

const VECTOR_REQUEST: VectorPlanRequest = {
  source: {
    documentId: VECTOR.documentId,
    name: VECTOR.name,
    residues: VECTOR.residues,
    topology: "circular",
  },
  region: "whole",
  selection: null,
  position: null,
  linearise: false,
  orientation: "+",
};

function plannedRows(rows: readonly FragmentRow[]): readonly PlannedRow[] {
  return rows.map((row) => ({ row, plan: rowPlan(row, DOCUMENTS, noSelection) }));
}

/** One row's source document, as the plan request needs it. */
function sourceOf(row: FragmentRow): NonNullable<FragmentPlanRequest["source"]> {
  const found = DOCUMENTS.find((entry) => entry.documentId === row.documentId);
  return {
    documentId: row.documentId,
    name: found?.name ?? row.name,
    residues: found?.residues ?? "",
    topology: found?.topology ?? "linear",
  };
}

/** One row's plan request, carrying the designed amplicon for a template row. */
function fragmentRequestFor(row: FragmentRow): FragmentPlanRequest {
  const amplicon = row.sourceMode === "template" ? (row.design?.amplicon ?? null) : null;
  return {
    rowKey: row.rowKey,
    name: row.name,
    source: sourceOf(row),
    pasted: null,
    region: row.region,
    selection: null,
    orientation: row.orientation,
    ...(row.sourceMode === "template" ? { sourceMode: "template" as const } : {}),
    ...(amplicon === null ? {} : { amplicon }),
  };
}

async function annotationsFor(rows: readonly FragmentRow[]) {
  const plan = planAssembly(VECTOR_REQUEST, rows.map(fragmentRequestFor));
  if (!plan.ok) throw new Error(`${plan.code}: ${plan.message}`);
  const planned = plannedRows(rows);
  const outcome = await runAssembly(
    assemblyScienceEngine(),
    "gibson",
    plan.plan.parts.map((part) => ({
      key: part.rowKey,
      name: part.name,
      residues: part.residues,
      topology: part.topology,
    })),
    { overlap: 20, circular: true },
  );
  if (!outcome.ok) throw new Error(outcome.message);
  const product = outcome.products[0];
  if (product === undefined) throw new Error("no product");
  const vectorFacts = plan.plan.vectorPreparation;
  const plannedVector = plan.plan.vector;
  if (plannedVector === null) throw new Error("the vector entry planned no vector");
  const annotations = buildHomologyAnnotations({
    rows,
    planned,
    documents: DOCUMENTS,
    vector: VECTOR,
    vectorPlan: {
      ok: true,
      part: plannedVector,
      ...(vectorFacts === undefined ? {} : { facts: vectorFacts }),
    },
    vectorName: "V",
    vectorLength: plannedVector.length,
    vectorOrientation: "+",
    productLength: product.length,
    productTopology: product.topology,
    composition: product.composition,
    contributions: product.contributions,
    dateAdded: "2026-11-24T00:00:00.000Z",
  });
  if (!annotations.ok) throw new Error(annotations.message);
  return { annotations: annotations.inputs, product, planned };
}

describe("GP6 mixed direct + PCR provenance", () => {
  it("places a feature from every part method on the product", async () => {
    const design = await pcrDesign();
    const rows = [directRow(), pcrRow(design)];
    const { annotations, product } = await annotationsFor(rows);

    const names = (annotations.features ?? []).map((entry) => entry.name);
    expect(names).toContain("VFEAT");
    // The direct row's feature used to disappear when a sibling was amplified.
    expect(names).toContain("DFEAT");
    expect(names).toContain("PFEAT");

    // The circular product keeps the whole vector, the direct part after its
    // 25 bp HA arm is trimmed into the vector junction, and the PCR part after
    // both 25 bp arms are trimmed. The PCR source feature therefore starts
    // after the vector and the direct remainder, not at a science-derived
    // offset.
    const vectorLength = VECTOR_RESIDUES.length;
    const directKept = DIRECT_RESIDUES.length - HA.length;
    const pcrKept = PCR_SOURCE_RESIDUES.length;
    expect(product.residues.length).toBe(vectorLength + directKept + pcrKept);
    const placed = (annotations.features ?? []).find((entry) => entry.name === "PFEAT");
    expect(placed?.location.segments).toEqual([
      {
        start: vectorLength + directKept,
        end: vectorLength + directKept + pcrKept,
      },
    ]);
  });

  it("keeps a reversed PCR row's feature on the product", async () => {
    const design = await pcrDesign("-");
    const rows = [directRow(), pcrRow(design, "-")];
    const { annotations, product } = await annotationsFor(rows);

    // The reversed amplicon still keeps the source region between its two
    // synthetic tails, so the same product geometry holds and the feature is
    // written on the reverse strand.
    const vectorLength = VECTOR_RESIDUES.length;
    const directKept = DIRECT_RESIDUES.length - HA.length;
    const pcrKept = PCR_SOURCE_RESIDUES.length;
    expect(product.residues.length).toBe(vectorLength + directKept + pcrKept);
    const placed = (annotations.features ?? []).find((entry) => entry.name === "PFEAT");
    expect(placed?.location.segments).toEqual([
      {
        start: vectorLength + directKept,
        end: vectorLength + directKept + pcrKept,
      },
    ]);
    expect(placed?.strand).toBe("reverse");
    expect(
      annotations.identities.find((entry) => entry.occurrenceId === PCR_ROW_KEY)?.productFeatureId,
    ).toBe(`gibson:insert:${PCR_ROW_KEY}:pfeat`);
  });

  it("gives every occurrence its own feature identity", async () => {
    const design = await pcrDesign();
    const rows = [directRow(), pcrRow(design)];
    const { annotations } = await annotationsFor(rows);

    const identities = annotations.identities;
    expect(identities).toHaveLength(3);
    const occurrences = identities.map((entry) => entry.occurrenceId);
    expect(new Set(occurrences).size).toBe(3);
    expect(occurrences).toContain(VECTOR_OCCURRENCE_ID);
    expect(occurrences).toContain(DIRECT_ROW_KEY);
    expect(occurrences).toContain(PCR_ROW_KEY);
    // The product id embeds the occurrence, not the display name.
    for (const identity of identities) {
      expect(identity.productFeatureId).toContain(identity.occurrenceId);
    }
  });

  it("records the identities and primer occurrences in History", async () => {
    const design = await pcrDesign();
    const rows = [directRow(), pcrRow(design)];
    const { annotations, planned } = await annotationsFor(rows);

    const creation = gibsonCreation(
      gibsonCreationInput({
        mode: "gibson",
        vectorName: "V",
        vectorRegion: null,
        vectorLinearization: "direct",
        cutEnzyme: "",
        site: null,
        vectorPrimers: null,
        pcrJunction: null,
        rows,
        planned,
        regenerate: () => [],
        productLength: 0,
        productSelection: { index: 0, count: 1 },
        sources: annotations.sources,
        excluded: annotations.excluded,
        partial: annotations.partial,
        identities: annotations.identities,
        clipped: annotations.clipped,
        cdsFlags: annotations.cdsFlags,
      }),
    );

    const recorded = creation.parameters["featureIdentities"] as
      | readonly { readonly occurrenceId: string }[]
      | undefined;
    expect(recorded).toHaveLength(3);
    expect(new Set(recorded?.map((entry) => entry.occurrenceId)).size).toBe(3);
    // Additive keys stay out of the node when the run has no clipped feature.
    expect(creation.parameters).not.toHaveProperty("clippedFeatures");
    expect(creation.parameters).not.toHaveProperty("cdsPhaseFlags");

    // Primers carry their row occurrence, so two rows sharing one document stay
    // distinct records.
    expect(annotations.primers?.[0]?.metadata["occurrenceId"]).toBe(PCR_ROW_KEY);
  });

  it("keeps occurrence identity and disambiguates labels when two rows share a display name", async () => {
    const design = await pcrDesign();
    // A row name is a display label the user can edit; two rows may carry the
    // same one. Occurrence identity must not fall back to it.
    const sharedName = "Same label";
    const rows = [
      { ...directRow(), name: sharedName },
      { ...pcrRow(design), name: sharedName },
    ];
    const { annotations, planned, product } = await annotationsFor(rows);

    const occurrences = annotations.identities.map((entry) => entry.occurrenceId);
    expect(new Set(occurrences).size).toBe(3);
    expect(occurrences).toEqual(
      expect.arrayContaining([VECTOR_OCCURRENCE_ID, DIRECT_ROW_KEY, PCR_ROW_KEY]),
    );
    expect(annotations.identities.map((entry) => entry.productFeatureId)).toEqual([
      `gibson:vector:${VECTOR_OCCURRENCE_ID}:vfeat`,
      `gibson:insert:${DIRECT_ROW_KEY}:dfeat`,
      `gibson:insert:${PCR_ROW_KEY}:pfeat`,
    ]);
    expect(annotations.features?.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["VFEAT", "DFEAT", "PFEAT"]),
    );
    expect(annotations.primers?.map((primer) => primer.id)).toEqual([
      `gibson:${PCR_ROW_KEY}:forward`,
      `gibson:${PCR_ROW_KEY}:reverse`,
    ]);
    expect(annotations.pcrCreations.map((entry) => entry.creation.label)).toEqual([
      expect.stringContaining(`PCR amplification: ${sharedName} (#2)`),
    ]);

    const creation = gibsonCreation(
      gibsonCreationInput({
        mode: "gibson",
        vectorName: "V",
        vectorRegion: null,
        vectorLinearization: "direct",
        cutEnzyme: "",
        site: null,
        vectorPrimers: null,
        pcrJunction: null,
        rows,
        planned,
        regenerate: () => [],
        productLength: product.length,
        productSelection: { index: 0, count: 1 },
        sources: annotations.sources,
        excluded: annotations.excluded,
        partial: annotations.partial,
        identities: annotations.identities,
        clipped: annotations.clipped,
        cdsFlags: annotations.cdsFlags,
      }),
    );
    expect(
      (creation.parameters["fragments"] as readonly { readonly name: string }[]).map(
        (fragment) => fragment.name,
      ),
    ).toEqual([`${sharedName} (#1)`, `${sharedName} (#2)`]);
    expect(
      (creation.parameters["sources"] as readonly { readonly name: string }[]).map(
        (source) => source.name,
      ),
    ).toEqual(["V", `${sharedName} (#1)`, `${sharedName} (#2)`]);
    expect(creation.parameters["pcr"]).toMatchObject({ template: `${sharedName} (#2)` });
  });
});
