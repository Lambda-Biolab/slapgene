/**
 * VF06F1: In-Fusion's multi-fragment route and the unchanged single route.
 *
 * The multi entry joins the shared terminal-homology workflow: shared gates,
 * shared annotation/feature/primer remap, shared PCR intermediates, and its own
 * `IN-FUSION CLONING` History node with operation `in-fusion-assembly`. The
 * single entry stays on the legacy path with no History or remap.
 *
 * Independent fixture
 * -------------------
 * A circular vector V, one direct insert D, and one PCR-amplified insert P:
 *
 *   V (circular)  = HC + VMID(30+) + HA       (asymmetric annotated vector)
 *   D (linear)    = HA + DMID(20) + HB
 *   P amplicon    = HB + PMID(80) + HC
 *
 * HA/HB/HC are distinct 25 bp terminal overlaps, so the only circular product
 * is V -> D -> P and its exact residues are:
 *
 *   HC + VMID + HA + DMID + HB + PMID
 *
 * D's kept window starts after the vector's HA, so D_CROSS (15..32 in D)
 * survives only 25..32 and is partial at D's product start; D_EXCLUDED (0..15)
 * has no surviving base. V_KEEP, D_KEEP and P_KEEP stay intact.
 */
import type { Feature, MoleculeDocument } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { expectedInsertPcrProduct, reverseComplement } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import {
  ASSEMBLY_MODES,
  assemblyHistoryNameOf,
  assemblyScienceEngine,
  gibsonCreation,
  runAssembly,
  type AssemblyPrimerPairView,
  type GoldenGateCreationInput,
} from "../../src/renderer/src/assembly-model";
import {
  buildHomologyAnnotations,
  buildPcrIntermediateDocuments,
  createPayload,
  creationRecord,
  gibsonCreationInput,
  gibsonHistoryProvenance,
} from "../../src/renderer/src/components/assembly/assembly-creation";
import {
  rowPlan,
  type FragmentRow,
  type PlannedRow,
  type RowDesign,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  planAssembly,
  type FragmentPlanRequest,
  type VectorPlanRequest,
} from "../../src/renderer/src/assembly-wizard-model";
import { planInsertPcrForRow } from "../../src/renderer/src/assembly-pcr-planning";
import {
  NO_DOCUMENT_CAPABILITIES,
  buildMenus,
  isAvailableMenuItem,
  type MenuDefinition,
  type MenuItemDefinition,
} from "../../src/renderer/src/menu-model";
import { DEFAULT_ASSEMBLY_SETTINGS } from "../../src/shared/ipc";

const HA = "ACGTTGCAAGTCCTAGGCATTGCAG";
const HB = "TTGGCCAATTGGCCGTAACCGGTTA";
const HC = "GGCATCCGGATCCGCGGATCCTTAA";
const VMID = "GTGCAATCGGATCACTTGACCAGTTCAGGT";
const DMID = "CATGGCATTGACCTAGGCTA";
const PMID = "TTGACCGTATGCCTAGGCATTCAGGTACCTGCATAGCTTGGTACCGATCAGTTGCAGCTAGGCTAACGTTCAGATCGATC";

const VECTOR_RESIDUES = `${HC}${VMID}${HA}`;
const DIRECT_RESIDUES = `${HA}${DMID}${HB}`;
const EXPECTED_PRODUCT = `${VECTOR_RESIDUES}${DMID}${HB}${PMID}`;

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
  feature("vkeep", "V_KEEP", HC.length + 5, HC.length + 15),
]);
const DIRECT = document("doc-direct", "D", DIRECT_RESIDUES, "linear", [
  feature("doutside", "D_EXCLUDED", 0, 15),
  feature("dcross", "D_CROSS", 15, 32),
  feature("dkeep", "D_KEEP", 35, 55),
]);
const PCR_SOURCE = document("doc-pcr", "P source", PMID, "linear", [
  feature("pkeep", "P_KEEP", 10, 40),
]);
const DOCUMENTS = [VECTOR, DIRECT, PCR_SOURCE];

const DIRECT_ROW_KEY = "row-direct";
const PCR_ROW_KEY = "row-pcr";

function noSelection(): null {
  return null;
}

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

function primerView(primer: {
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly tail: string;
  readonly tmCelsius: number | null;
  readonly overlapTmCelsius: number | null;
  readonly gcPercent: number;
  readonly bindingStart?: number | null;
  readonly bindingEnd?: number | null;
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

async function pcrDesign(): Promise<RowDesign> {
  const forwardTail = HB;
  const reverseTail = reverseComplement(HC);
  const planned = planInsertPcrForRow({
    source: {
      documentId: PCR_SOURCE.documentId,
      name: PCR_SOURCE.name,
      residues: PCR_SOURCE.residues,
      topology: "linear",
    },
    span: { kind: "range", start: 0, end: PMID.length },
    orientation: "+",
    forwardTail,
    reverseTail,
    expected: expectedInsertPcrProduct(PMID, "+", forwardTail, reverseTail),
  });
  if (!planned.ok) throw new Error(`${planned.code}: ${planned.message}`);
  const pair: AssemblyPrimerPairView = {
    forward: { ...primerView(planned.plan.pair.forward), tail: forwardTail },
    reverse: { ...primerView(planned.plan.pair.reverse), tail: reverseTail },
  };
  return {
    pair,
    amplicon: planned.plan.amplicon,
    origin: "designed",
    refusal: null,
    circularAssembly: true,
  };
}

function pcrRow(design: RowDesign): FragmentRow {
  return {
    rowKey: PCR_ROW_KEY,
    kind: "document",
    documentId: PCR_SOURCE.documentId,
    name: "P",
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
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

function fragmentRequestFor(row: FragmentRow): FragmentPlanRequest {
  const found = DOCUMENTS.find((entry) => entry.documentId === row.documentId);
  const amplicon = row.sourceMode === "template" ? (row.design?.amplicon ?? null) : null;
  return {
    rowKey: row.rowKey,
    name: row.name,
    source:
      found === undefined
        ? null
        : {
            documentId: found.documentId,
            name: found.name,
            residues: found.residues,
            topology: found.topology,
          },
    pasted: null,
    region: row.region,
    selection: null,
    orientation: row.orientation,
    ...(row.sourceMode === "template" ? { sourceMode: "template" as const } : {}),
    ...(amplicon === null ? {} : { amplicon }),
  };
}

function findItem(items: readonly MenuItemDefinition[], id: string): MenuItemDefinition {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) throw new Error(`missing menu item ${id}`);
  return item;
}

/**
 * The derivations module reaches the DOM-typed wizard graph through its
 * workspace model. A computed specifier keeps the node test typecheck from
 * pulling that graph in, while Vitest still executes the real function.
 */
interface EntryGating {
  readonly isTerminalHomologyMode: (mode: string, entry?: string) => boolean;
  readonly historyNodeNameOf: (mode: string, entry?: string) => string;
}

async function entryGating(): Promise<EntryGating> {
  const path = "../../src/renderer/src/components/assembly/assembly-derivations";
  return (await import(path)) as EntryGating;
}

type SeedFn = (
  settings: typeof DEFAULT_ASSEMBLY_SETTINGS,
  mode: "in-fusion",
  entry?: "single" | "multi",
) => { readonly overlapMode: string };

async function assemblyWizardSeedOf(): Promise<SeedFn> {
  const path = "../../src/renderer/src/components/assembly/assembly-settings";
  const loaded = (await import(path)) as { readonly assemblyWizardSeedOf: SeedFn };
  return loaded.assemblyWizardSeedOf;
}

describe("In-Fusion mode/entry gating", () => {
  it("keeps single In-Fusion on the legacy path and enables only multi", async () => {
    const { isTerminalHomologyMode, historyNodeNameOf } = await entryGating();
    expect(ASSEMBLY_MODES["in-fusion"].historyName).toBeNull();
    expect(isTerminalHomologyMode("in-fusion")).toBe(false);
    expect(isTerminalHomologyMode("in-fusion", "single")).toBe(false);
    expect(isTerminalHomologyMode("in-fusion", "multi")).toBe(true);
    expect(isTerminalHomologyMode("in-fusion", "assemble")).toBe(false);
    expect(assemblyHistoryNameOf("in-fusion", "single")).toBeNull();
    expect(assemblyHistoryNameOf("in-fusion", "multi")).toBe("IN-FUSION CLONING");
    expect(historyNodeNameOf("in-fusion", "single")).toBe("In-Fusion Cloning");
    expect(historyNodeNameOf("in-fusion", "multi")).toBe("IN-FUSION CLONING");
    expect(historyNodeNameOf("gibson", "multi")).toBe("GIBSON ASSEMBLY");
    expect(historyNodeNameOf("hifi", "multi")).toBe("HIFI DNA ASSEMBLY");
  });

  it("keeps the terminal-homology v2 seeding for multi In-Fusion only", async () => {
    const seed = await assemblyWizardSeedOf();
    const stored = {
      ...DEFAULT_ASSEMBLY_SETTINGS,
      overlapMode: "tm" as const,
      overlapSemantics: "v2-shared" as const,
    };
    expect(seed(stored, "in-fusion", "single").overlapMode).toBe("tm");
    expect(seed(stored, "in-fusion", "multi").overlapMode).toBe("fixed40");
  });

  it("shows In-Fusion as a single/multi submenu with no vector-free route", () => {
    const menus: readonly MenuDefinition[] = buildMenus({
      ...NO_DOCUMENT_CAPABILITIES,
      dnaDocumentOpen: true,
    });
    const actions = menus.find((menu) => menu.id === "actions");
    if (actions === undefined) throw new Error("Actions menu is missing");
    const submenu = findItem(actions.items, "in-fusion");
    if (!("items" in submenu)) throw new Error("In-Fusion is not a submenu");
    expect(submenu.label).toBe("In-Fusion Cloning");
    expect(submenu.items.map((item) => item.id)).toEqual([
      "in-fusion-insert-fragment",
      "in-fusion-insert-multi",
    ]);
    const single = findItem(submenu.items, "in-fusion-insert-fragment");
    const multi = findItem(submenu.items, "in-fusion-insert-multi");
    expect(isAvailableMenuItem(single) && single.action).toBe("actions:in-fusion");
    expect(isAvailableMenuItem(multi) && multi.action).toBe("actions:in-fusion-multi");
    expect(single.label).toBe("Insert Fragment…");
    expect(multi.label).toBe("Insert Multiple Fragments…");
    expect(submenu.items.some((item) => item.label === "Assemble Multiple Fragments…")).toBe(false);
  });

  it("writes no History for the legacy single route", () => {
    const emptyGoldenGate: GoldenGateCreationInput = {
      enzyme: "BsaI",
      vectorName: "V",
      vectorRegion: null,
      inserts: [],
      productLength: 0,
    };
    expect(
      creationRecord({
        isGoldenGate: false,
        goldenGate: emptyGoldenGate,
        isTerminalHomology: false,
        gibsonNode: null,
        pcrCreations: [],
      }),
    ).toBeNull();
  });
});

describe("In-Fusion multi creation projection", () => {
  // eslint-disable-next-line complexity -- one end-to-end creation projection over the fixture
  it("remaps features, primers and PCR intermediates and writes the IN-FUSION CLONING History", async () => {
    const design = await pcrDesign();
    const rows = [directRow(), pcrRow(design)];
    const planned: readonly PlannedRow[] = rows.map((row) => ({
      row,
      plan: rowPlan(row, DOCUMENTS, noSelection),
    }));
    const plan = planAssembly(VECTOR_REQUEST, rows.map(fragmentRequestFor));
    if (!plan.ok) throw new Error(`${plan.code}: ${plan.message}`);
    const plannedVector = plan.plan.vector;
    if (plannedVector === null) throw new Error("the vector entry planned no vector");

    const outcome = await runAssembly(
      assemblyScienceEngine(),
      "in-fusion",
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

    // The exact science product, not a renderer-recomputed sequence.
    expect(product.residues).toBe(EXPECTED_PRODUCT);
    expect(product.topology).toBe("circular");
    expect(product.length).toBe(EXPECTED_PRODUCT.length);

    const annotations = buildHomologyAnnotations({
      rows,
      planned,
      documents: DOCUMENTS,
      vector: VECTOR,
      vectorPlan: { ok: true, part: plannedVector },
      vectorName: "V",
      vectorLength: plannedVector.length,
      vectorOrientation: "+",
      productLength: product.length,
      productTopology: product.topology,
      composition: product.composition,
      contributions: product.contributions,
      dateAdded: "2026-12-20T00:00:00.000Z",
    });
    if (!annotations.ok) throw new Error(annotations.message);

    const featureNames = (annotations.inputs.features ?? []).map((entry) => entry.name);
    expect(featureNames).toEqual(expect.arrayContaining(["V_KEEP", "D_KEEP", "P_KEEP"]));
    expect(annotations.inputs.partial.map((entry) => entry.name)).toContain("D_CROSS");
    expect(annotations.inputs.excluded.map((entry) => entry.name)).toContain("D_EXCLUDED");
    expect(annotations.inputs.primers).toHaveLength(2);
    expect(annotations.inputs.primers?.map((primer) => primer.id)).toEqual([
      `gibson:${PCR_ROW_KEY}:forward`,
      `gibson:${PCR_ROW_KEY}:reverse`,
    ]);

    const creationInput = gibsonCreationInput({
      mode: "in-fusion",
      entry: "multi",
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
      sources: annotations.inputs.sources,
      excluded: annotations.inputs.excluded,
      partial: annotations.inputs.partial,
      identities: annotations.inputs.identities,
      clipped: annotations.inputs.clipped,
      cdsFlags: annotations.inputs.cdsFlags,
    });
    const node = gibsonCreation(creationInput);
    expect(node.label).toMatch(/^IN-FUSION CLONING: /u);
    expect(node.label).toContain("Overlap and insert");
    expect(node.label).toContain(`\u00b7 ${String(product.length)} bp`);
    expect(node.parameters["operation"]).toBe("in-fusion-assembly");
    expect(node.parameters["vector"]).toMatchObject({ name: "V" });
    expect(node.parameters["fragments"]).toHaveLength(2);
    expect(node.parameters["pcr"]).toMatchObject({ template: "P" });
    expect(node.parameters["partialFeatures"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "D_CROSS" })]),
    );
    expect(node.parameters["excludedFeatures"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "D_EXCLUDED" })]),
    );

    const goldenGate: GoldenGateCreationInput = {
      enzyme: "BsaI",
      vectorName: "V",
      vectorRegion: null,
      inserts: [],
      productLength: product.length,
    };
    const creation = creationRecord({
      isGoldenGate: false,
      goldenGate,
      isTerminalHomology: true,
      gibsonNode: node,
      pcrCreations: annotations.inputs.pcrCreations,
    });
    expect(creation?.label).toMatch(/^PCR amplification: P /u);

    const provenance = gibsonHistoryProvenance(node, annotations.inputs.pcrCreations, rows, VECTOR);
    expect(provenance).toHaveLength(1);
    expect(provenance?.[0]).toMatchObject({
      id: `in-fusion-assembly:${String(product.length)}`,
      source: "in-fusion-assembly",
      detail: {
        operation: "in-fusion-assembly",
        history: { label: node.label, parameters: { operation: "in-fusion-assembly" } },
      },
    });

    const payload = createPayload({
      product: product.residues,
      topology: product.topology,
      productName: "In-Fusion Cloning of V + D + P",
      mode: "in-fusion",
      runPartNames: ["V", "D", "P"],
      features: annotations.inputs.features,
      primers: annotations.inputs.primers,
      provenance,
      creation,
    });
    expect(payload.residues).toBe(EXPECTED_PRODUCT);
    expect(payload.topology).toBe("circular");
    expect(payload.features?.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["V_KEEP", "D_KEEP", "P_KEEP"]),
    );
    expect(payload.primers).toHaveLength(2);
    expect(payload.creation?.parameters["operation"]).toBe("pcr-amplification");
    expect(payload.provenance?.[0]?.detail["operation"]).toBe("in-fusion-assembly");

    const pcrDocuments = buildPcrIntermediateDocuments({
      rows,
      documents: DOCUMENTS,
      dateAdded: "2026-12-20T00:00:00.000Z",
    });
    expect(pcrDocuments.refused).toEqual([]);
    expect(pcrDocuments.documents).toHaveLength(1);
    expect(pcrDocuments.documents[0]?.name).toBe("P PCR product");
    expect(pcrDocuments.documents[0]?.payload.residues).toBe(design.amplicon?.residues);
    expect(pcrDocuments.documents[0]?.payload.creation?.label).toMatch(/^PCR amplification: P /u);
    expect(pcrDocuments.documents[0]?.payload.creation?.parameters["operation"]).toBe(
      "pcr-amplification",
    );
  });
});
