/**
 * GP12-2: optional PCR intermediate documents.
 *
 * A Gibson/NEBuilder product may be built from fragments amplified by PCR. The
 * optional deliverable creates each PCR-sourced row's amplicon as its own
 * document beside the assembled product: the amplicon residues, the source
 * features remapped onto them, the row's pair in amplicon coordinates and the
 * PCR amplification as the document's History root. The assembled product's
 * payload is untouched and is created last, so it stays the active document.
 *
 * Independent derivation
 * ----------------------
 * The fixture is a real circular two-insert assembly with both inserts
 * amplified:
 *
 *   V (circular) = HC + VMID(30) + HA                          80 bp
 *   P (PCR)      = HA + PMID(80) + HB                         130 bp
 *   Q (PCR)      = HB + QMID(60) + HC                         110 bp
 *
 * V's suffix (HA) joins P's leading tail, P's suffix (HB) joins Q's leading
 * tail, and Q's suffix (HC) closes onto V's prefix. Each source document
 * carries one feature, so its amplicon document must show that feature at
 * `forwardTailLength + (featureStart - regionStart)`.
 */
import type { Feature, MoleculeDocument, Primer } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { expectedInsertPcrProduct, reverseComplement } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import type { AssemblyPrimerPairView } from "../../src/renderer/src/assembly-model";
import { assemblyScienceEngine, runAssembly } from "../../src/renderer/src/assembly-model";
import {
  planAssembly,
  sliceRegion,
  type FragmentPlanRequest,
  type PlannedAmplicon,
  type VectorPlanRequest,
} from "../../src/renderer/src/assembly-wizard-model";
import { planInsertPcrForRow } from "../../src/renderer/src/assembly-pcr-planning";
import {
  buildPcrIntermediateDocuments,
  createDocumentSteps,
  pcrSaveOptionOf,
} from "../../src/renderer/src/components/assembly/assembly-creation";
import type {
  CreatePlan,
  FragmentRow,
  PcrIntermediateDocument,
  RowDesign,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import { gibsonAmpliconPrimers } from "../../src/renderer/src/assembly-model";

const HA = "ACGTTGCAAGTCCTAGGCATTGCAG";
const HB = "TTGGCCAATTGGCCGTAACCGGTTA";
const HC = "GGCATCCGGATCCGCGGATCCTTAA";
const VMID = "GTGCAATCGGATCACTTGACCAGTTCAGGT";
const PMID = "TTGACCGTATGCCTAGGCATTCAGGTACCTGCATAGCTTGGTACCGATCAGTTGCAGCTAGGCTAACGTTCAGATCGATC";
const QMID = "CATGGCATTGACCTAGGCTACCGATCGATCAGTGCATTAGGCATCCGATCGAT";

const VECTOR_RESIDUES = `${HC}${VMID}${HA}`;

/** The feature inside P's amplified region, in source coordinates. */
const P_FEATURE = { start: 10, end: 40 } as const;
/** The feature inside Q's amplified region, in source coordinates. */
const Q_FEATURE = { start: 5, end: 25 } as const;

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
const PCR_SOURCE = document("doc-pcr", "P source", PMID, "linear", [
  feature("pfeat", "PFEAT", P_FEATURE.start, P_FEATURE.end),
]);
const PCR_SOURCE_Q = document("doc-pcr-q", "Q source", QMID, "linear", [
  feature("qfeat", "QFEAT", Q_FEATURE.start, Q_FEATURE.end),
]);
/**
 * A circular source with features on both arms of an origin-crossing window.
 * The window is `WRAP_START..30`; its two arcs are `WRAP_START..end` and
 * `0..30`, so the preview mapper cannot place the features as one span.
 */
const WRAP_RESIDUES = `${PMID}${QMID}${VMID}${HA}${HB}${HC}`;
const WRAP_START = WRAP_RESIDUES.length - 45;
const WRAP_SOURCE = document("doc-wrap", "Wrap source", WRAP_RESIDUES, "circular", [
  feature("wfeat-arm-a", "WFEAT-ARM-A", WRAP_START + 20, WRAP_START + 35),
  feature("wfeat-arm-b", "WFEAT-ARM-B", 5, 20),
  feature("wfeat-mid", "WFEAT-MID", 120, 140),
]);
const DOCUMENTS = [VECTOR, PCR_SOURCE, PCR_SOURCE_Q, WRAP_SOURCE];

const P_ROW_KEY = "row-pcr-p";
const Q_ROW_KEY = "row-pcr-q";

/** One view of a science-planned primer with the row's assembly-frame tail. */
function view(
  primer: {
    readonly name: string;
    readonly sequence: string;
    readonly bindingRegion: string;
    readonly tmCelsius: number | null;
    readonly overlapTmCelsius: number | null;
    readonly gcPercent: number;
    readonly bindingStart?: number | null;
    readonly bindingEnd?: number | null;
  },
  tail: string,
): AssemblyPrimerPairView["forward"] {
  return {
    name: primer.name,
    sequence: primer.sequence,
    bindingRegion: primer.bindingRegion,
    tail,
    siteExtension: "",
    overlapLength: tail.length,
    tmCelsius: primer.tmCelsius,
    overlapTmCelsius: primer.overlapTmCelsius,
    gcPercent: primer.gcPercent,
    bindingStart: primer.bindingStart ?? null,
    bindingEnd: primer.bindingEnd ?? null,
  };
}

/**
 * One PCR row's design, built by the shipped planner over its source.
 *
 * `span` defaults to the whole source; a wrapped span is passed through so the
 * circular-origin case uses the same planner the wizard uses.
 */
async function pcrDesign(args: {
  readonly source: MoleculeDocument;
  readonly forwardTail: string;
  readonly reverseTail: string;
  readonly orientation: "+" | "-";
  readonly span?: { readonly start: number; readonly end: number };
}): Promise<RowDesign> {
  const span = args.span ?? { start: 0, end: args.source.residues.length };
  const sliced = sliceRegion(
    args.source.residues,
    { kind: "range", start: span.start, end: span.end },
    args.source.topology,
  );
  if (!sliced.ok) throw new Error(`${sliced.code}: ${sliced.message}`);
  const planned = planInsertPcrForRow({
    source: {
      documentId: args.source.documentId,
      name: args.source.name,
      residues: args.source.residues,
      topology: args.source.topology,
    },
    span: { kind: "range", start: span.start, end: span.end },
    orientation: args.orientation,
    forwardTail: args.forwardTail,
    reverseTail: args.reverseTail,
    expected: expectedInsertPcrProduct(
      sliced.residues,
      args.orientation,
      args.forwardTail,
      args.reverseTail,
    ),
  });
  if (!planned.ok) throw new Error(`${planned.code}: ${planned.message}`);
  // The row's pair keeps the assembly-frame tails; the planner's physical pair
  // swaps them for a reversed row.
  return {
    pair: {
      forward: view(planned.plan.pair.forward, args.forwardTail),
      reverse: view(planned.plan.pair.reverse, args.reverseTail),
    },
    amplicon: planned.plan.amplicon,
    origin: "designed",
    refusal: null,
    circularAssembly: true,
  };
}

function pcrRow(args: {
  readonly rowKey: string;
  readonly name: string;
  readonly source: MoleculeDocument;
  readonly design: RowDesign;
  readonly orientation?: "+" | "-";
}): FragmentRow {
  return {
    rowKey: args.rowKey,
    kind: "document",
    documentId: args.source.documentId,
    name: args.name,
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: args.orientation ?? "+",
    sourceMode: "template",
    design: args.design,
  };
}

function directRow(row: FragmentRow): FragmentRow {
  return { ...row, sourceMode: "direct", design: null };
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

/** One row's plan request, carrying the designed amplicon for a template row. */
function fragmentRequestFor(row: FragmentRow): FragmentPlanRequest {
  const source =
    row.kind === "document"
      ? DOCUMENTS.find((entry) => entry.documentId === row.documentId)
      : undefined;
  const amplicon = row.sourceMode === "template" ? (row.design?.amplicon ?? null) : null;
  return {
    rowKey: row.rowKey,
    name: row.name,
    source:
      source === undefined
        ? null
        : {
            documentId: source.documentId,
            name: source.name,
            residues: source.residues,
            topology: source.topology,
          },
    pasted: null,
    region: row.region,
    selection: null,
    orientation: row.orientation,
    ...(row.sourceMode === "template" ? { sourceMode: "template" as const } : {}),
    ...(amplicon === null ? {} : { amplicon }),
  };
}

/** The two PCR rows of the fixture, designed against their own sources. */
async function pcrRows(): Promise<readonly FragmentRow[]> {
  const p = await pcrDesign({
    source: PCR_SOURCE,
    forwardTail: HA,
    reverseTail: reverseComplement(HB),
    orientation: "+",
  });
  const q = await pcrDesign({
    source: PCR_SOURCE_Q,
    forwardTail: HB,
    reverseTail: reverseComplement(HC),
    orientation: "+",
  });
  return [
    pcrRow({ rowKey: P_ROW_KEY, name: "P", source: PCR_SOURCE, design: p }),
    pcrRow({ rowKey: Q_ROW_KEY, name: "Q", source: PCR_SOURCE_Q, design: q }),
  ];
}

/** Prove the fixture really is one circular assembly of the three parts. */
async function assembledProduct(rows: readonly FragmentRow[]) {
  const plan = planAssembly(VECTOR_REQUEST, rows.map(fragmentRequestFor));
  if (!plan.ok) throw new Error(`${plan.code}: ${plan.message}`);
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
  return product;
}

/** The amplicon-frame offset the forward primer's synthetic 5' extension adds. */
function forwardTailLength(design: RowDesign): number {
  return design.pair.forward.sequence.length - design.pair.forward.bindingRegion.length;
}

function projectionFor(
  rows: readonly FragmentRow[],
): ReturnType<typeof buildPcrIntermediateDocuments> {
  return buildPcrIntermediateDocuments({ rows, documents: DOCUMENTS, dateAdded: DATE });
}

function designOf(row: FragmentRow | undefined): RowDesign {
  const design = row?.design ?? null;
  if (design === null) throw new Error("the fixture row has no design");
  return design;
}

function ampliconOf(row: FragmentRow | undefined): PlannedAmplicon {
  const amplicon = designOf(row).amplicon;
  if (amplicon === null) throw new Error("the fixture row designed no amplicon");
  return amplicon;
}

function documentOf(rows: readonly FragmentRow[], index: number): PcrIntermediateDocument {
  const document = projectionFor(rows).documents[index];
  if (document === undefined)
    throw new Error(`the projection wrote no PCR document ${String(index)}`);
  return document;
}

function primersOf(document: PcrIntermediateDocument): readonly [Primer, Primer] {
  const [forward, reverse] = document.payload.primers ?? [];
  if (forward === undefined || reverse === undefined) {
    throw new Error("the PCR document carries no pair");
  }
  return [forward, reverse];
}

const DATE = "2026-11-24T00:00:00.000Z";

/** A pair in its own amplicon's frame, with a restored forward half-site. */
const AMPLICON_PAIR: AssemblyPrimerPairView = {
  forward: {
    name: "fragment_2_forward",
    sequence: "TTTTGGGACGTACGTAC",
    bindingRegion: "ACGTACGTAC",
    tail: "TTTT",
    siteExtension: "GGG",
    overlapLength: 4,
    tmCelsius: 58,
    overlapTmCelsius: 55,
    gcPercent: 40,
    bindingStart: 0,
    bindingEnd: 10,
  },
  reverse: {
    name: "fragment_2_reverse",
    sequence: "CCCCTGCATGCATG",
    bindingRegion: "TGCATGCATG",
    tail: "CCCC",
    siteExtension: "",
    overlapLength: 4,
    tmCelsius: 58,
    overlapTmCelsius: 55,
    gcPercent: 50,
    bindingStart: 60,
    bindingEnd: 70,
  },
};
const AMPLICON_RESIDUES = `${AMPLICON_PAIR.forward.sequence}AAAAA${reverseComplement(AMPLICON_PAIR.reverse.sequence)}`;

describe("GP12-2 PCR intermediate documents", () => {
  it("writes one amplicon document per PCR row, in row order", async () => {
    const rows = await pcrRows();
    const projection = projectionFor(rows);

    expect(projection.refused).toEqual([]);
    expect(projection.documents.map((entry) => entry.rowKey)).toEqual([P_ROW_KEY, Q_ROW_KEY]);
    expect(projection.documents.map((entry) => entry.name)).toEqual([
      "P PCR product",
      "Q PCR product",
    ]);
    const pDocument = documentOf(rows, 0);
    expect(pDocument.payload.name).toBe("P PCR product");
    expect(pDocument.payload.residues).toBe(ampliconOf(rows[0]).residues);
    expect(pDocument.payload.topology).toBe("linear");
    expect(pDocument.payload.molecule).toBe("dna");
    expect(documentOf(rows, 1).payload.residues).toBe(ampliconOf(rows[1]).residues);
  });

  it("writes the pair at the amplicon's own two ends", async () => {
    const rows = await pcrRows();
    const design = designOf(rows[0]);
    const amplicon = ampliconOf(rows[0]);
    const [forward, reverse] = primersOf(documentOf(rows, 0));
    const extension = forwardTailLength(design);
    const reverseExtension =
      design.pair.reverse.sequence.length - design.pair.reverse.bindingRegion.length;
    const length = amplicon.residues.length;

    expect(extension).toBe(HA.length);
    expect(forward.id).toBe(`gibson:${P_ROW_KEY}:forward`);
    expect(reverse.id).toBe(`gibson:${P_ROW_KEY}:reverse`);
    expect(forward.sequence).toBe(design.pair.forward.sequence);
    expect(forward.metadata).toMatchObject({
      binding: {
        start: extension,
        end: extension + design.pair.forward.bindingRegion.length,
        strand: "forward",
      },
      snapgene: {
        parsedName: design.pair.forward.name,
        bindingSite: {
          location: `${String(extension)}-${String(
            extension + design.pair.forward.bindingRegion.length - 1,
          )}`,
          boundStrand: "0",
        },
      },
      gibson: {
        role: "forward",
        tail: HA,
        siteExtension: "",
        annealer: design.pair.forward.bindingRegion,
      },
      occurrenceId: P_ROW_KEY,
    });
    expect(reverse.metadata).toMatchObject({
      binding: {
        start: length - reverseExtension - design.pair.reverse.bindingRegion.length,
        end: length - reverseExtension,
        strand: "reverse",
      },
      snapgene: { bindingSite: { boundStrand: "1" } },
      gibson: { role: "reverse", tail: reverseComplement(HB) },
      occurrenceId: P_ROW_KEY,
    });
    // The footprint names residues that are really in the document.
    const forwardSpan = forward.metadata["binding"] as { start: number; end: number };
    expect(amplicon.residues.slice(forwardSpan.start, forwardSpan.end)).toBe(
      design.pair.forward.bindingRegion,
    );
    const reverseSpan = reverse.metadata["binding"] as { start: number; end: number };
    expect(amplicon.residues.slice(reverseSpan.start, reverseSpan.end)).toBe(
      reverseComplement(design.pair.reverse.bindingRegion),
    );
  });

  it("remaps the source feature onto the amplicon, not the source", async () => {
    const rows = await pcrRows();
    const offset = forwardTailLength(designOf(rows[0]));
    const features = documentOf(rows, 0).payload.features ?? [];

    const placed = features.find((entry) => entry.name === "PFEAT");
    expect(placed?.location.segments).toEqual([
      { start: offset + P_FEATURE.start, end: offset + P_FEATURE.end },
    ]);
    expect(placed?.strand).toBe("forward");

    const qFeatures = documentOf(rows, 1).payload.features ?? [];
    const qOffset = forwardTailLength(designOf(rows[1]));
    expect(qFeatures.find((entry) => entry.name === "QFEAT")?.location.segments).toEqual([
      { start: qOffset + Q_FEATURE.start, end: qOffset + Q_FEATURE.end },
    ]);
  });

  it("roots the amplicon document's History in the PCR amplification", async () => {
    const rows = await pcrRows();
    const payload = documentOf(rows, 0).payload;
    const creation = payload.creation;
    if (creation === undefined) throw new Error("the PCR document records no History node");

    expect(creation.parameters["operation"]).toBe("pcr-amplification");
    expect(creation.parameters["template"]).toBe("P");
    expect(creation.parameters["sources"]).toEqual([
      { name: "P", role: "template", documentId: PCR_SOURCE.documentId },
    ]);
    expect(creation.label.startsWith("PCR amplification: P · ")).toBe(true);
    // The created document's History root is the PCR step; nothing else is
    // appended, and the assembled product's own payload is not reused here.
    expect(payload.provenance).toBeUndefined();
  });

  it("offers no PCR documents for an all-direct assembly", async () => {
    const pcrRowEntry = (await pcrRows())[0] as FragmentRow;
    const rows = [directRow(pcrRowEntry)];
    const projection = buildPcrIntermediateDocuments({
      rows,
      documents: DOCUMENTS,
      dateAdded: DATE,
    });

    expect(projection).toEqual({ documents: [], refused: [] });
    const plan: CreatePlan = {
      ok: true,
      payload: { name: "Product", molecule: "dna", topology: "circular", residues: "ACGT" },
      pcrCreations: [],
      features: undefined,
      primers: undefined,
      excluded: [],
      partial: [],
      clipped: [],
      identities: [],
      pcrDocuments: projection.documents,
      pcrDocumentRefusals: projection.refused,
    };
    expect(pcrSaveOptionOf(plan)).toEqual({
      enabled: false,
      reason: "This assembly has no PCR-sourced row, so there is no separate PCR product to save.",
    });
  });

  it("maps a reversed row with its feature on the reverse strand", async () => {
    // R5: the R2 mapper proves the reversed amplicon against its source instead
    // of refusing every reversed row. The source feature P_FEATURE [10,40) in an
    // 80 bp region lands at [HA + (80-40), HA + (80-10)) on the prepared strand.
    const reversed = await pcrDesign({
      source: PCR_SOURCE,
      forwardTail: HA,
      reverseTail: reverseComplement(HB),
      orientation: "-",
    });
    const rows = [
      pcrRow({
        rowKey: P_ROW_KEY,
        name: "P",
        source: PCR_SOURCE,
        design: reversed,
        orientation: "-",
      }),
    ];
    const projection = buildPcrIntermediateDocuments({
      rows,
      documents: DOCUMENTS,
      dateAdded: DATE,
    });

    const reversedAmplicon = reversed.amplicon;
    if (reversedAmplicon === null) throw new Error("the fixture designed no amplicon");
    expect(projection.refused).toEqual([]);
    expect(projection.documents).toHaveLength(1);
    const document = projection.documents[0];
    expect(document?.payload.residues).toBe(reversedAmplicon.residues);
    const placed = document?.payload.features?.find((entry) => entry.name === "PFEAT");
    expect(placed?.location.segments).toEqual([
      {
        start: HA.length + (PCR_SOURCE.residues.length - P_FEATURE.end),
        end: HA.length + (PCR_SOURCE.residues.length - P_FEATURE.start),
      },
    ]);
    expect(placed?.strand).toBe("reverse");
  });

  it("still refuses a reversed row whose amplicon is not the reverse-complement of its source", () => {
    // An edited pair can be revalidated against the oriented template, so the
    // primer arithmetic alone would accept it. The reversed row is still
    // refused by orientation, which is what keeps a shifted feature or a span
    // from the other end out of the saved document.
    const amplicon: PlannedAmplicon = {
      residues: AMPLICON_RESIDUES,
      length: AMPLICON_RESIDUES.length,
      start: 0,
      end: 5,
      sourceLength: 5,
    };
    const design: RowDesign = {
      pair: AMPLICON_PAIR,
      amplicon,
      origin: "edited",
      refusal: null,
      circularAssembly: true,
    };
    const row = {
      ...pcrRow({ rowKey: P_ROW_KEY, name: "P", source: PCR_SOURCE, design }),
      orientation: "-" as const,
    };
    // The pair alone would be writable on this amplicon.
    expect(
      gibsonAmpliconPrimers({
        rowKey: P_ROW_KEY,
        ampliconResidues: amplicon.residues,
        pair: design.pair,
        dateAdded: DATE,
      }).ok,
    ).toBe(true);

    const projection = buildPcrIntermediateDocuments({
      rows: [row],
      documents: DOCUMENTS,
      dateAdded: DATE,
    });

    // The amplicon residues are not the reverse complement of the source
    // region, so the mapper cannot prove a footprint and refuses by name. The
    // code is the mapper's, not the old orientation-only guard's.
    expect(projection.documents).toEqual([]);
    expect(projection.refused).toHaveLength(1);
    expect(projection.refused[0]).toMatchObject({
      rowKey: P_ROW_KEY,
      name: "P PCR product",
      code: "pcr-mapping.template-not-found",
    });
  });

  // R5: one fixture proves both wrap encodings, both feature arcs and the
  // create option in a single independent derivation.
  // eslint-disable-next-line complexity
  it("maps a wrapping amplicon and places both arcs' features", async () => {
    const wrapDesign = await pcrDesign({
      source: WRAP_SOURCE,
      forwardTail: HA,
      reverseTail: reverseComplement(HB),
      orientation: "+",
      span: { start: WRAP_START, end: 30 },
    });
    const wrapAmplicon = wrapDesign.amplicon;
    if (wrapAmplicon === null) throw new Error("the fixture designed no wrap amplicon");
    expect(wrapAmplicon.wraps).toBe(true);

    const wrapProjection = projectionFor([
      pcrRow({
        rowKey: "row-wrap",
        name: "Wrap",
        source: WRAP_SOURCE,
        design: wrapDesign,
      }),
    ]);

    // R5: the R2 mapper proves the wrap across both source arcs. The first arc
    // is [WRAP_START, sourceLength) (45 bp) and the second is [0, 30); after the
    // 25 bp forward tail, WFEAT-ARM-A [WRAP_START+20, WRAP_START+35) lands at
    // [45, 60) and WFEAT-ARM-B [5, 20) lands at [75, 90). Both are placed, none
    // dropped. This is the structural proof the old conservative refusal lacked.
    expect(wrapProjection.refused).toEqual([]);
    expect(wrapProjection.documents).toHaveLength(1);
    const wrapDocument = wrapProjection.documents[0];
    expect(wrapDocument?.payload.residues).toBe(wrapAmplicon.residues);
    const armA = wrapDocument?.payload.features?.find((entry) => entry.name === "WFEAT-ARM-A");
    const armB = wrapDocument?.payload.features?.find((entry) => entry.name === "WFEAT-ARM-B");
    const firstArc = WRAP_SOURCE.residues.length - WRAP_START;
    expect(armA?.location.segments).toEqual([{ start: HA.length + 20, end: HA.length + 35 }]);
    expect(armB?.location.segments).toEqual([
      { start: HA.length + firstArc + 5, end: HA.length + firstArc + 20 },
    ]);
    const plan: CreatePlan = {
      ok: true,
      payload: { name: "Product", molecule: "dna", topology: "circular", residues: "ACGT" },
      pcrCreations: [],
      features: undefined,
      primers: undefined,
      excluded: [],
      partial: [],
      clipped: [],
      identities: [],
      pcrDocuments: wrapProjection.documents,
      pcrDocumentRefusals: wrapProjection.refused,
    };
    expect(pcrSaveOptionOf(plan).enabled).toBe(true);

    // The edited path stores the same wrap with its end past the source length
    // instead of below its start; both encodings map to the same features.
    const editedProjection = projectionFor([
      pcrRow({
        rowKey: "row-wrap-edited",
        name: "Edited wrap",
        source: WRAP_SOURCE,
        design: {
          ...wrapDesign,
          origin: "edited",
          amplicon: {
            ...wrapAmplicon,
            start: WRAP_START,
            end: WRAP_START + wrapAmplicon.sourceLength,
          },
        },
      }),
    ]);
    expect(editedProjection.refused).toEqual([]);
    expect(editedProjection.documents).toHaveLength(1);
    expect(editedProjection.documents[0]?.payload.features?.map((entry) => entry.name)).toEqual([
      "WFEAT-ARM-A",
      "WFEAT-ARM-B",
    ]);

    // The same source and tails on a contiguous window still produce one.
    const directDesign = await pcrDesign({
      source: WRAP_SOURCE,
      forwardTail: HA,
      reverseTail: reverseComplement(HB),
      orientation: "+",
      span: { start: 100, end: 180 },
    });
    const directProjection = projectionFor([
      pcrRow({
        rowKey: "row-direct",
        name: "Direct",
        source: WRAP_SOURCE,
        design: directDesign,
      }),
    ]);

    expect(directProjection.refused).toEqual([]);
    expect(directProjection.documents).toHaveLength(1);
    expect(
      directProjection.documents[0]?.payload.features?.some((entry) => entry.name === "WFEAT-MID"),
    ).toBe(true);
  });

  it("keeps the fixture a real assembly of three parts", async () => {
    const rows = await pcrRows();
    const product = await assembledProduct(rows);
    // The circle is the vector plus the two inserts, joined at the shared arms
    // once each; every unique region is present exactly once.
    expect(product.topology).toBe("circular");
    expect(product.composition.map((entry) => entry.name)).toEqual(["V", "P", "Q"]);
    expect(product.residues).toContain(PMID);
    expect(product.residues).toContain(QMID);
    expect(product.residues).toContain(VMID);
    expect(product.residues.length).toBeLessThan(
      VECTOR_RESIDUES.length +
        (rows[0]?.design?.amplicon?.residues.length ?? 0) +
        (rows[1]?.design?.amplicon?.residues.length ?? 0),
    );
  });

  it("keeps two shared-name PCR rows' documents, primers and History distinct", async () => {
    const sharedName = "Shared insert";
    const rows = (await pcrRows()).map((row) => ({ ...row, name: sharedName }));
    const product = await assembledProduct(rows);
    expect(product.composition.map((entry) => entry.name)).toEqual(["V", sharedName, sharedName]);

    const projection = projectionFor(rows);
    expect(projection.refused).toEqual([]);
    expect(projection.documents.map((entry) => entry.rowKey)).toEqual([P_ROW_KEY, Q_ROW_KEY]);
    expect(projection.documents.map((entry) => entry.name)).toEqual([
      `${sharedName} (#1) PCR product`,
      `${sharedName} (#2) PCR product`,
    ]);
    expect(projection.documents.map((entry) => entry.payload.name)).toEqual([
      `${sharedName} (#1) PCR product`,
      `${sharedName} (#2) PCR product`,
    ]);
    expect(projection.documents[0]?.payload.creation?.label).toContain(
      `PCR amplification: ${sharedName} (#1)`,
    );
    expect(projection.documents[1]?.payload.creation?.label).toContain(
      `PCR amplification: ${sharedName} (#2)`,
    );
    const primerOccurrences = projection.documents.map((entry) =>
      (entry.payload.primers ?? []).map((primer) => primer.metadata["occurrenceId"]),
    );
    expect(primerOccurrences).toEqual([
      [P_ROW_KEY, P_ROW_KEY],
      [Q_ROW_KEY, Q_ROW_KEY],
    ]);
  });
});

describe("GP12-2 create-step ordering", () => {
  const PRODUCT = {
    payload: {
      name: "Assembled",
      molecule: "dna",
      topology: "circular",
      residues: "ACGT",
    } as const,
    summary: "Created Assembled",
  };

  it("creates every PCR document first and the product last", async () => {
    const rows = await pcrRows();
    const projection = buildPcrIntermediateDocuments({
      rows,
      documents: DOCUMENTS,
      dateAdded: DATE,
    });
    const steps = createDocumentSteps({
      savePcrDocuments: true,
      pcrDocuments: projection.documents,
      refusals: projection.refused,
      product: PRODUCT,
    });

    expect(steps.ok).toBe(true);
    if (!steps.ok) return;
    expect(steps.steps.map((step) => step.payload.name)).toEqual([
      "P PCR product",
      "Q PCR product",
      "Assembled",
    ]);
    expect(steps.steps.at(-1)).toBe(PRODUCT);
    expect(steps.steps[0]?.summary).toContain("one PCR amplification History node");
  });

  it("creates exactly one document when the toggle is off", async () => {
    const rows = await pcrRows();
    const projection = buildPcrIntermediateDocuments({
      rows,
      documents: DOCUMENTS,
      dateAdded: DATE,
    });
    const steps = createDocumentSteps({
      savePcrDocuments: false,
      pcrDocuments: projection.documents,
      refusals: projection.refused,
      product: PRODUCT,
    });

    expect(steps).toEqual({ ok: true, steps: [PRODUCT] });
  });

  // GX10: an unsupported optional intermediate is reported in the product's
  // final status, not allowed to block an otherwise valid final product.
  it("still creates the product when an optional PCR row was refused", () => {
    const steps = createDocumentSteps({
      savePcrDocuments: true,
      pcrDocuments: [],
      refusals: [
        {
          rowKey: "row-pcr-p",
          name: "P PCR product",
          code: "assembly.gibson.primer-amplicon-frame",
          message: "The forward primer is not part of the amplicon's 5' end",
        },
      ],
      product: PRODUCT,
    });

    expect(steps.ok).toBe(true);
    if (!steps.ok) return;
    expect(steps.steps).toHaveLength(1);
    expect(steps.steps[0]?.payload).toBe(PRODUCT.payload);
    expect(steps.steps[0]?.summary).toContain("Unavailable PCR intermediates: P PCR product");
  });
});

describe("gibsonAmpliconPrimers", () => {
  it("shifts the forward footprint past a restored half-site", () => {
    const outcome = gibsonAmpliconPrimers({
      rowKey: "row-2",
      ampliconResidues: AMPLICON_RESIDUES,
      pair: AMPLICON_PAIR,
      dateAdded: DATE,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [forward, reverse] = outcome.primers;
    expect(forward?.metadata).toMatchObject({
      binding: { start: 7, end: 17, strand: "forward" },
      snapgene: { bindingSite: { location: "7-16", boundStrand: "0" } },
      gibson: { role: "forward", tail: "TTTT", siteExtension: "GGG" },
    });
    expect(reverse?.metadata).toMatchObject({
      binding: {
        start: AMPLICON_RESIDUES.length - 4 - AMPLICON_PAIR.reverse.bindingRegion.length,
        end: AMPLICON_RESIDUES.length - 4,
        strand: "reverse",
      },
      gibson: { role: "reverse", tail: "CCCC", siteExtension: "" },
    });
  });

  it("refuses a pair whose annealer is not inside the amplicon", () => {
    const outcome = gibsonAmpliconPrimers({
      rowKey: "row-2",
      ampliconResidues: AMPLICON_PAIR.forward.sequence.slice(0, 10),
      pair: AMPLICON_PAIR,
      dateAdded: DATE,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.gibson.primer-outside-amplicon");
  });
});
