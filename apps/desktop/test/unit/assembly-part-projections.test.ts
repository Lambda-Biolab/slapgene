/**
 * Characterization: the per-part projections' shared row view.
 *
 * `productPartInputs`, `provenancePartsOf`, and `contributionPartInputs` all
 * read one row view. The product and provenance vector entries are pinned by
 * the GP6 suite, and the vector-free offset by GP11, but no suite drove an
 * all-direct run with a vector through the contribution-window builder, so the
 * contribution vector entry had no test reaching it.
 *
 * The fixture is a two-part circular assembly: the vector `V` (circular,
 * 80 bp) and one direct insert `D` whose 25 bp arms close the circle
 * (`V`'s HA suffix joins `D`'s HA prefix; `D`'s HC suffix closes onto `V`'s
 * HC prefix). Every row is direct, so the contribution-window builder runs.
 *
 * The vector plan claims a rotated origin (30) that its residues do not carry.
 * That is deliberate: the contribution vector entry must report origin 0, not
 * the plan's origin. Reporting 30 would make the part look like it runs past
 * its 80 bp source (`30 + 80 > 80`), which `gibsonContributionWindows`
 * refuses, so this test fails if the special case is lost.
 */
import type { Feature, MoleculeDocument } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { runAssembly, assemblyScienceEngine } from "../../src/renderer/src/assembly-model";
import type { PartPlanOutcome } from "../../src/renderer/src/assembly-wizard-model";
import { buildHomologyAnnotations } from "../../src/renderer/src/components/assembly/assembly-creation";
import {
  rowPlan,
  type FragmentRow,
  type PlannedRow,
} from "../../src/renderer/src/components/assembly/assembly-helpers";

const HA = "ACGTTGCAAGTCCTAGGCATTGCAG";
const HC = "GGCATCCGGATCCGCGGATCCTTAA";
const VMID = "GTGCAATCGGATCACTTGACCAGTTCAGGT";
const DMID = "CATGGCATTGACCTAGGCTA";

const VECTOR_RESIDUES = `${HC}${VMID}${HA}`;
const INSERT_RESIDUES = `${HA}${DMID}${HC}`;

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
const INSERT = document("doc-insert", "D", INSERT_RESIDUES, "linear", [
  feature("dfeat", "DFEAT", HA.length, HA.length + DMID.length),
]);
const DOCUMENTS = [VECTOR, INSERT];

const ROW_KEY = "row-direct";

const ROW: FragmentRow = {
  rowKey: ROW_KEY,
  kind: "document",
  documentId: INSERT.documentId,
  name: "D",
  pastedResidues: "",
  region: "whole",
  selection: null,
  orientation: "+",
  sourceMode: "direct",
  design: null,
};

/** A rotated vector plan: origin 30, whole circle kept, residues unrotated. */
const ROTATED_VECTOR_PLAN: PartPlanOutcome = {
  ok: true,
  part: {
    rowKey: "vector",
    name: VECTOR.name,
    residues: VECTOR.residues,
    topology: "circular",
    orientation: "+",
    origin: 30,
    length: VECTOR_RESIDUES.length,
  },
};

function noSelection(): null {
  return null;
}

describe("the per-part projections: an all-direct run with a vector", () => {
  it("builds the contribution vector entry at origin 0 and places the insert feature", async () => {
    const planned: readonly PlannedRow[] = [
      { row: ROW, plan: rowPlan(ROW, DOCUMENTS, noSelection) },
    ];
    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "gibson",
      [
        { key: "vector", name: VECTOR.name, residues: VECTOR.residues, topology: VECTOR.topology },
        { key: ROW_KEY, name: ROW.name, residues: INSERT.residues, topology: INSERT.topology },
      ],
      { overlap: 20, circular: true },
    );
    if (!outcome.ok) throw new Error(outcome.message);
    const product = outcome.products[0];
    if (product === undefined) throw new Error("no product");

    const annotations = buildHomologyAnnotations({
      rows: [ROW],
      planned,
      documents: DOCUMENTS,
      vector: VECTOR,
      vectorPlan: ROTATED_VECTOR_PLAN,
      vectorName: VECTOR.name,
      vectorLength: VECTOR_RESIDUES.length,
      vectorOrientation: "+",
      productLength: product.length,
      productTopology: product.topology,
      composition: product.composition,
      contributions: product.contributions,
      dateAdded: "2026-12-09T00:00:00.000Z",
    });
    // A contribution vector entry reporting the plan's rotated origin would be
    // refused here ("does not fit its source"); the special case keeps it at 0.
    if (!annotations.ok) throw new Error(`${annotations.message}`);

    // The product projection keeps the vector first with its own source facts.
    expect(annotations.inputs.sources?.map((source) => source.role)).toEqual(["vector", "insert"]);
    expect(annotations.inputs.sources?.[0]?.documentId).toBe(VECTOR.documentId);
    expect(annotations.inputs.sources?.map((source) => source.length)).toEqual([
      VECTOR_RESIDUES.length,
      INSERT_RESIDUES.length,
    ]);

    // The direct row's feature is placed from its own occurrence.
    const names = (annotations.inputs.features ?? []).map((entry) => entry.name);
    expect(names).toContain("DFEAT");
  });
});
