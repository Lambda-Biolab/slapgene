/**
 * GP11b: the vector-free assembly entry.
 *
 * The two "Assemble Multiple Fragments…" entries open the existing wizard with
 * no open document standing in as a dummy vector. One row is GP11's
 * single-fragment homology closure (the science closes the fragment through its
 * own terminal repeat); two or more rows form a multi-piece circle. Both feed
 * the same published-run, selection and creation pipeline as a vector assembly,
 * so the product, its annotations and its History are asserted here rather than
 * through a second seam.
 */
import type { Feature, MoleculeDocument } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AssemblyMode, AssemblyOutcome } from "../../src/renderer/src/assembly-model";
import {
  assemblyScienceEngine,
  gibsonCreation,
  runAssembly,
  runSingleFragmentClosure,
} from "../../src/renderer/src/assembly-model";
import type { PreparationReadiness } from "../../src/renderer/src/assembly-readiness";
import type {
  PartPlanOutcome,
  VectorPlanRequest,
  WizardSourceDocument,
} from "../../src/renderer/src/assembly-wizard-model";
import {
  planVectorFreeAssembly,
  wizardDrafts,
  type FragmentPlanRequest,
} from "../../src/renderer/src/assembly-wizard-model";
import { assemblyReadinessOf } from "../../src/renderer/src/components/assembly/assembly-derivations";
import {
  buildHomologyAnnotations,
  gibsonCreationInput,
} from "../../src/renderer/src/components/assembly/assembly-creation";
import {
  designTemplateRow,
  requestOverlappingDesign,
} from "../../src/renderer/src/components/assembly/assembly-wizard-actions";
import { GibsonProductSummary } from "../../src/renderer/src/components/assembly/product-previews";
import {
  rowPlan,
  type CreatePlan,
  type FragmentRow,
  type PlannedRow,
  type PrimerChoice,
} from "../../src/renderer/src/components/assembly/assembly-helpers";

/**
 * The two-fragment 44/46 fixture from `assembly-model.test.ts`: A's suffix is
 * B's prefix (20 bp) and B's suffix is A's prefix (20 bp). The circle is
 * 44 + 46 - 20 - 20 = 50 bp and starts at A's origin.
 */
const OV1 = "ACGTACGTACGTACGTACGT";
const OV2 = "GGGGAAAACCCCTTTTGGGG";
const UNIQUE_A = "CTAG";
const UNIQUE_B = "TCAAGG";
const FRAGMENT_A = `${OV2}${UNIQUE_A}${OV1}`;
const FRAGMENT_B = `${OV1}${UNIQUE_B}${OV2}`;
const EXPECTED_CIRCLE = FRAGMENT_A + UNIQUE_B.slice(0, 50 - FRAGMENT_A.length);

/** A 46 bp fragment whose only closing repeat is the 20 bp P at each end. */
const P = "TTGGCCAATTGGCCGTAACC";
const M = "CCGCGG";
const PMP = `${P}${M}${P}`;

/** Two repeats (20 bp and 10 bp) close this fragment, so the science refuses. */
const AMBIGUOUS_REPEAT = "GCTTAGCGATGCTTAGCGATCCGCGGGCTTAGCGATGCTTAGCGAT";

function pastedRequest(rowKey: string, name: string, pasted: string): FragmentPlanRequest {
  return {
    rowKey,
    name,
    source: null,
    pasted,
    region: "whole",
    selection: null,
    orientation: "+",
  };
}

function planTrace(requests: readonly FragmentPlanRequest[]) {
  const plan = planVectorFreeAssembly(requests);
  if (!plan.ok) throw new Error(`${plan.code}: ${plan.message}`);
  return plan.plan;
}

function preparation(): PreparationReadiness {
  return {
    sourceDocumentId: null,
    sourceRevision: null,
    topology: null,
    removed: null,
    retainedLength: null,
    requiresPcr: false,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "not-required",
    overlaps: [],
  };
}

function noVectorPlan(): PartPlanOutcome {
  return {
    ok: false,
    code: "assembly.wizard.empty-vector",
    message: "The vector-free entry plans no vector",
  };
}

describe("vector-free planning", () => {
  it("plans the rows alone, with no vector part", () => {
    const first = pastedRequest("row-a", "A", FRAGMENT_A);
    const second = pastedRequest("row-b", "B", FRAGMENT_B);
    const plan = planTrace([first, second]);

    expect(plan.vector).toBeNull();
    expect(plan.fragments.map((part) => part.name)).toEqual(["A", "B"]);
    expect(plan.parts).toBe(plan.fragments);
  });

  it("refuses no rows by name instead of closing nothing", () => {
    const plan = planVectorFreeAssembly([]);
    expect(plan.ok).toBe(false);
    if (plan.ok) throw new Error("expected a refusal");
    expect(plan.code).toBe("assembly.wizard.too-few-parts");
  });
});

describe("vector-free run seam", () => {
  it("assembles two fragments into the exact circle", async () => {
    const plan = planTrace([
      pastedRequest("row-a", "A", FRAGMENT_A),
      pastedRequest("row-b", "B", FRAGMENT_B),
    ]);
    const outcome = await runAssembly(assemblyScienceEngine(), "gibson", wizardDrafts(plan), {
      overlap: 20,
      circular: true,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.message);
    const product = outcome.products[0];
    expect(product?.residues).toBe(EXPECTED_CIRCLE);
    expect(product?.length).toBe(50);
    expect(product?.topology).toBe("circular");
  });

  it("closes one fragment through its own repeat", () => {
    const outcome = runSingleFragmentClosure(
      "gibson",
      { key: "row-p", name: "PMP", residues: PMP, topology: "linear" },
      { overlap: 20 },
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.message);
    const product = outcome.products[0];
    expect(product?.length).toBe(PMP.length - 20);
    expect(product?.residues).toBe(`${P}${M}`);
    expect(product?.topology).toBe("circular");
    expect(product?.terminalJunctions).toHaveLength(1);
    expect(product?.terminalJunctions?.[0]?.closure).toBe(true);
  });

  it("surfaces an ambiguous closure as the plan error", () => {
    const outcome = runSingleFragmentClosure(
      "gibson",
      {
        key: "row-a",
        name: "Ambiguous",
        residues: AMBIGUOUS_REPEAT,
        topology: "linear",
      },
      { overlap: 10 },
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected a refusal");
    expect(outcome.code).toBe("science.fragment-closure.ambiguous-closure");

    const readiness = assemblyReadinessOf({
      preparation: preparation(),
      vectorFree: true,
      hasVectorSource: true,
      plan: noVectorPlan(),
      templateRows: 0,
      designedTemplateRows: 0,
      overlapValid: true,
      hasProduct: false,
      productChoice: { count: 0, selectedLength: null },
      calculating: false,
      planError: null,
      outcome,
      createPlan: null,
    });
    expect(readiness.phase).toBe("error");
    if (readiness.phase === "ready") throw new Error("expected a reason");
    expect(readiness.reason.code).toBe("science.fragment-closure.ambiguous-closure");
  });
});

describe("vector-free readiness", () => {
  function readinessFor(vectorFree: boolean) {
    return assemblyReadinessOf({
      preparation: preparation(),
      vectorFree,
      hasVectorSource: false,
      plan: noVectorPlan(),
      templateRows: 0,
      designedTemplateRows: 0,
      overlapValid: true,
      hasProduct: false,
      productChoice: { count: 0, selectedLength: null },
      calculating: false,
      planError: null,
      outcome: null,
      createPlan: null,
    });
  }

  it("does not report a missing vector source for the vector-free entry", () => {
    const readiness = readinessFor(true);
    expect(readiness.phase).toBe("blocked");
    if (readiness.phase === "ready") throw new Error("expected a reason");
    expect(readiness.reason.code).toBe("assembly.wizard.product-missing");
    expect(readiness.reason.code).not.toBe("assembly.wizard.vector-source-missing");
  });

  it("keeps the vector prerequisite for the vector entries", () => {
    const readiness = readinessFor(false);
    expect(readiness.phase).toBe("blocked");
    if (readiness.phase === "ready") throw new Error("expected a reason");
    expect(readiness.reason.code).toBe("assembly.wizard.vector-source-missing");
  });
});

describe("vector-free creation", () => {
  const FEATURE_A = "CTAG";
  const FEATURE_B = "TCAAGG";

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
    features: readonly Feature[],
  ): MoleculeDocument {
    return moleculeDocumentFromDraft({
      documentId,
      name,
      molecule: "dna",
      topology: "linear",
      residues,
      features,
    });
  }

  const A = document("doc-a", "A", FRAGMENT_A, [
    feature("feat-a", "AFEAT", OV2.length, OV2.length + FEATURE_A.length),
  ]);
  const B = document("doc-b", "B", FRAGMENT_B, [
    feature("feat-b", "BFEAT", OV1.length, OV1.length + FEATURE_B.length),
  ]);
  const DOCUMENTS = [A, B];

  function rowOf(doc: MoleculeDocument, rowKey: string, name: string): FragmentRow {
    return {
      rowKey,
      kind: "document",
      documentId: doc.documentId,
      name,
      pastedResidues: "",
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "direct",
      design: null,
    };
  }

  function requestOf(doc: MoleculeDocument, rowKey: string, name: string): FragmentPlanRequest {
    return {
      rowKey,
      name,
      source: {
        documentId: doc.documentId,
        name: doc.name,
        residues: doc.residues,
        topology: doc.topology,
      },
      pasted: null,
      region: "whole",
      selection: null,
      orientation: "+",
    };
  }

  it("keeps the fragment annotations and the History node", async () => {
    const rows = [rowOf(A, "row-a", "A"), rowOf(B, "row-b", "B")];
    const plan = planTrace([requestOf(A, "row-a", "A"), requestOf(B, "row-b", "B")]);
    const planned: readonly PlannedRow[] = rows.map((row) => ({
      row,
      plan: rowPlan(row, DOCUMENTS, () => null),
    }));
    const outcome = await runAssembly(assemblyScienceEngine(), "gibson", wizardDrafts(plan), {
      overlap: 20,
      circular: true,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const product = outcome.products[0];
    if (product === undefined) throw new Error("no product");
    expect(product.residues).toBe(EXPECTED_CIRCLE);

    const annotations = buildHomologyAnnotations({
      rows,
      planned,
      documents: DOCUMENTS,
      vector: undefined,
      vectorPlan: noVectorPlan(),
      vectorName: "",
      vectorLength: 0,
      vectorOrientation: "+",
      vectorFree: true,
      productLength: product.length,
      productTopology: product.topology,
      composition: product.composition,
      contributions: product.contributions,
      dateAdded: "2026-11-24T00:00:00.000Z",
    });
    if (!annotations.ok) throw new Error(annotations.message);

    const names = (annotations.inputs.features ?? []).map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining(["AFEAT", "BFEAT"]));
    // Both sources are fragments, none is a vector.
    expect(annotations.inputs.sources?.map((source) => source.role)).toEqual(["insert", "insert"]);
    const placedB = (annotations.inputs.features ?? []).find((entry) => entry.name === "BFEAT");
    expect(placedB?.location.segments).toEqual([{ start: FRAGMENT_A.length, end: 50 }]);

    // An all-direct run designs no oligos, so the created document carries none
    // rather than a fictional pair.
    const created = moleculeDocumentFromDraft({
      documentId: "doc-vector-free",
      name: "Vector-free product",
      molecule: "dna",
      topology: product.topology,
      residues: product.residues,
      ...(annotations.inputs.primers === undefined ? {} : { primers: annotations.inputs.primers }),
    });
    expect(created.primers).toHaveLength(0);

    const mode: AssemblyMode = "gibson";
    const node = gibsonCreation(
      gibsonCreationInput({
        mode,
        vectorName: "",
        vectorFree: true,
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
        sources: annotations.inputs.sources,
        excluded: annotations.inputs.excluded,
        partial: annotations.inputs.partial,
        identities: annotations.inputs.identities,
        clipped: annotations.inputs.clipped,
        cdsFlags: annotations.inputs.cdsFlags,
      }),
    );
    expect(node.label).toContain("GIBSON ASSEMBLY:");
    expect(node.label).toContain("50 bp");
    expect(node.label).not.toContain("vector");
    expect(node.parameters.vector).toBeNull();
  });
});

/* ------------------------------------------------------------------------- *
 * Vector-free Product copy and source-template PCR design
 *
 * The `assemble` entry has no vector, so its Product summary must not print an
 * unavailable vector and its Choose-Primers action must design template rows
 * from the fragments alone. No dummy vector is introduced and the science's
 * multi-piece overlap design stays the only primer authority.
 * ------------------------------------------------------------------------- */

/** An absent vector request: the vector-free entry plans no vector part. */
const NO_VECTOR_REQUEST: VectorPlanRequest = {
  source: null,
  region: "whole",
  selection: null,
  position: null,
  linearise: false,
  orientation: "+",
};

function renderVectorBlock(vectorFree: boolean): string {
  return renderToStaticMarkup(
    createElement(GibsonProductSummary, {
      vectorFree,
      primerNotice: null,
      onChoosePrimers: () => undefined,
      vectorPlan: noVectorPlan(),
      rows: [],
      planned: [],
      callouts: [],
    }),
  );
}

describe("vector-free product summary", () => {
  it("states no vector instead of an unavailable vector", () => {
    const html = renderVectorBlock(true);
    expect(html).not.toContain("Linearized Vector");
    expect(html).not.toContain("unavailable");
    expect(html).toContain("No vector");
  });

  it("keeps the vector line for vector-backed entries", () => {
    const html = renderVectorBlock(false);
    expect(html).toContain("Linearized Vector: unavailable");
  });
});

describe("vector-free source-template PCR design", () => {
  const sourceA: WizardSourceDocument = {
    documentId: "doc-a",
    name: "A",
    residues: FRAGMENT_A,
    topology: "linear",
  };
  const sourceB: WizardSourceDocument = {
    documentId: "doc-b",
    name: "B",
    residues: FRAGMENT_B,
    topology: "linear",
  };
  const documents: readonly MoleculeDocument[] = [sourceA, sourceB].map((source) =>
    moleculeDocumentFromDraft({
      documentId: source.documentId,
      name: source.name,
      molecule: "dna",
      topology: "linear",
      residues: source.residues,
      features: [],
    }),
  );
  const templateRow: FragmentRow = {
    rowKey: "row-a",
    kind: "document",
    documentId: sourceA.documentId,
    name: "A",
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "template",
    design: null,
  };
  const directRow: FragmentRow = {
    ...templateRow,
    rowKey: "row-b",
    documentId: sourceB.documentId,
    name: "B",
    sourceMode: "direct",
  };
  const choice: PrimerChoice = {
    overlapMode: "tm",
    targetTmCelsius: 60,
    circularAssembly: true,
    amplifyVector: false,
    phosphorylate5Prime: false,
  };

  function readiness(designedRows: number) {
    const outcome: AssemblyOutcome = {
      ok: true,
      mode: "gibson",
      products: [
        { residues: "ACGT", length: 4, topology: "circular", composition: [], junctions: [] },
      ],
      warnings: [],
    };
    const createPlan: CreatePlan = {
      ok: true,
      payload: {
        name: "Vector-free product",
        molecule: "dna",
        topology: "circular",
        residues: "ACGT",
        features: [],
        primers: [],
      },
      pcrCreations: [],
      features: [],
      primers: [],
      excluded: [],
      partial: [],
      clipped: [],
      identities: [],
      pcrDocuments: [],
      pcrDocumentRefusals: [],
    };
    return assemblyReadinessOf({
      preparation: preparation(),
      vectorFree: true,
      hasVectorSource: true,
      plan: noVectorPlan(),
      templateRows: 1,
      designedTemplateRows: designedRows,
      overlapValid: true,
      hasProduct: true,
      productChoice: { count: 1, selectedLength: 4 },
      calculating: false,
      planError: null,
      outcome,
      createPlan,
    });
  }

  it("designs a template row with no vector and maps draft 0 / pair 0 to row 0", async () => {
    const outcome = await requestOverlappingDesign({
      vectorFree: true,
      vectorRequest: NO_VECTOR_REQUEST,
      rows: [templateRow, directRow],
      documents,
      selectionFor: () => null,
      choice,
      overlapWindow: null,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.message);

    // The vector-free planner drops the vector: draft 0 is the first row, not
    // a stand-in for an absent vector. GX3 emits a pair only for the PCR row;
    // the direct row keeps its neighbour's homology but has no designed pair.
    expect(outcome.plan.vector).toBeNull();
    expect(outcome.drafts.map((draft) => draft.key)).toEqual(["row-a", "row-b"]);
    expect(outcome.pairs).toHaveLength(1);
    expect(outcome.targetIndexes).toEqual([0]);

    const firstPair = outcome.pairs[0];
    expect(firstPair).toBeDefined();
    if (firstPair === undefined) throw new Error("no pair for row 0");
    const designed = designTemplateRow({
      row: templateRow,
      index: 0,
      draft: outcome.drafts[0],
      pair: firstPair,
      source: sourceA,
      region: { kind: "range", start: 0, end: FRAGMENT_A.length },
      circularAssembly: true,
      targetTmCelsius: 60,
    });
    expect(designed.ok).toBe(true);
    if (!designed.ok) throw new Error(designed.message);
    // The row keeps the pair the science designed for draft 0; the source
    // replanning only re-measures its annealing on the template.
    expect(designed.design.pair.forward.name).toBe(firstPair.forward.name);
    expect(designed.design.amplicon?.length).toBeGreaterThan(FRAGMENT_A.length);

    // A designed template row clears the last block on a vector-free create.
    expect(readiness(1).phase).toBe("ready");
    const blocked = readiness(0);
    expect(blocked.phase).toBe("blocked");
    if (blocked.phase === "ready") throw new Error("expected a blocked reason");
    expect(blocked.reason.code).toBe("assembly.wizard.primers-required");
  });
});
