/**
 * R5: the optional PCR intermediate documents use the verified R2 mapper.
 *
 * Every expected value below is derived by hand from a deterministic ACGT
 * ladder, never by calling `mapPcrIntermediate`. The row pair is written in the
 * wizard's frames: `sequence` is the physical oligo, `tail`/`siteExtension` are
 * assembly-frame bases and `bindingStart`/`bindingEnd` are source coordinates.
 *
 *   S[0..60), region S[10..30), forward tail F, reverse tail R
 *   forward insert = F + S[10..30) + rc(R)
 *   reversed insert = F + rc(S[10..30)) + rc(R)
 *   origin wrap    = F + S[50..60) + S[0..10) + rc(R)
 *   inverse vector = S[30..60) + S[0..20)
 */
import {
  createRootHistory,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  parseMoleculeDocumentJson,
  type Feature,
  type MoleculeDocument,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { AssemblyPrimerPairView } from "../../src/renderer/src/assembly-model";
import type { VectorPrimerDesign } from "../../src/renderer/src/assembly-model";
import {
  buildPcrIntermediateDocuments,
  createDocumentSteps,
} from "../../src/renderer/src/components/assembly/assembly-creation";
import type {
  FragmentRow,
  RowDesign,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import type { CreateDocumentPayload } from "../../src/shared/ipc";

const DATE = "2026-11-26T00:00:00.000Z";
const LADDER = "ACGT";
const COMPLEMENT: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
// Unequal tails make an assembly-side mix-up observable in overlap length.
const F = "AACCGG";
const R = "TTGGCCAAGG";
const FORWARD_ANNEAL_TM = 63.25;
const REVERSE_ANNEAL_TM = 66.5;
const FORWARD_OVERLAP_TM = 52.5;
const REVERSE_OVERLAP_TM = 60.25;
const FORWARD_GC = 41.5;
const REVERSE_GC = 58.25;
const FORWARD_PHOSPHO = true;
const REVERSE_PHOSPHO = false;
const FORWARD_EXTENSION_FACTS = {
  tail: F,
  overlapLength: F.length,
  overlapTmCelsius: FORWARD_OVERLAP_TM,
  gcPercent: FORWARD_GC,
} as const;
const REVERSE_EXTENSION_FACTS = {
  tail: R,
  overlapLength: R.length,
  overlapTmCelsius: REVERSE_OVERLAP_TM,
  gcPercent: REVERSE_GC,
} as const;

function seq(length: number): string {
  let out = "";
  for (let index = 0; index < length; index += 1) out += LADDER[index % LADDER.length];
  return out;
}

function rc(bases: string): string {
  return [...bases]
    .reverse()
    .map((base) => COMPLEMENT[base] ?? base)
    .join("");
}

const S = seq(60);
const FORWARD_BIND = S.slice(10, 18);
const REVERSE_BIND = rc(S.slice(22, 30));
const FORWARD_INSERT = `${F}${S.slice(10, 30)}${rc(R)}`;
const REVERSED_INSERT = `${F}${rc(S.slice(10, 30))}${rc(R)}`;
const WRAPPED_REGION = `${S.slice(50, 60)}${S.slice(0, 10)}`;
const WRAPPED_INSERT = `${F}${WRAPPED_REGION}${rc(R)}`;
const REVERSED_WRAPPED_INSERT = `${F}${rc(WRAPPED_REGION)}${rc(R)}`;
const VECTOR_BACKBONE = `${S.slice(30, 60)}${S.slice(0, 20)}`;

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

function source(features: readonly Feature[]): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-r5",
    name: "R5 source",
    molecule: "dna",
    topology: "circular",
    residues: S,
    features: [...features],
  });
}

const SOURCE = source([feature("inside", "INSIDE", 12, 16), feature("outside", "OUTSIDE", 0, 5)]);
const WRAP_SOURCE = source([feature("arm-a", "ARM-A", 52, 56), feature("arm-b", "ARM-B", 3, 7)]);
const VECTOR_SOURCE = source([feature("kept", "KEPT", 32, 36)]);

function primer(
  side: "forward" | "reverse",
  assemblyTail: string,
  physicalTail: string,
  bindingRegion: string,
  bindingStart: number,
  bindingEnd: number,
): AssemblyPrimerPairView["forward"] {
  const forwardSide = side === "forward";
  return {
    name: `insert_${side}`,
    // `sequence` is the physical oligo: the tail swaps sides on a `-` row.
    sequence: `${physicalTail}${bindingRegion}`,
    bindingRegion,
    tail: assemblyTail,
    siteExtension: "",
    overlapLength: assemblyTail.length,
    tmCelsius: forwardSide ? FORWARD_ANNEAL_TM : REVERSE_ANNEAL_TM,
    overlapTmCelsius: forwardSide ? FORWARD_OVERLAP_TM : REVERSE_OVERLAP_TM,
    gcPercent: forwardSide ? FORWARD_GC : REVERSE_GC,
    phosphorylated5Prime: forwardSide ? FORWARD_PHOSPHO : REVERSE_PHOSPHO,
    bindingStart,
    bindingEnd,
  };
}

function rowDesign(
  orientation: "+" | "-",
  residues: string,
  overrides: Partial<RowDesign> = {},
): RowDesign {
  return {
    pair: {
      forward: primer("forward", F, orientation === "+" ? F : R, FORWARD_BIND, 10, 18),
      reverse: primer("reverse", R, orientation === "+" ? R : F, REVERSE_BIND, 22, 30),
    },
    amplicon: {
      residues,
      length: residues.length,
      start: 10,
      end: 30,
      sourceLength: 20,
    },
    origin: "designed",
    refusal: null,
    circularAssembly: false,
    ...overrides,
  };
}

function row(
  rowKey: string,
  name: string,
  design: RowDesign,
  orientation: "+" | "-" = "+",
): FragmentRow {
  return {
    rowKey,
    kind: "document",
    documentId: SOURCE.documentId,
    name,
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation,
    sourceMode: "template",
    design,
  };
}

const vectorDesign: VectorPrimerDesign = {
  forward: {
    name: "vector_forward",
    sequence: S.slice(30, 38),
    bindingStart: 30,
    bindingEnd: 38,
    tmCelsius: 60,
    gcPercent: 50,
  },
  reverse: {
    name: "vector_reverse",
    sequence: rc(S.slice(12, 20)),
    bindingStart: 12,
    bindingEnd: 20,
    tmCelsius: 60,
    gcPercent: 50,
  },
  amplicon: { residues: VECTOR_BACKBONE, length: VECTOR_BACKBONE.length },
};

const PRODUCT: { readonly payload: CreateDocumentPayload; readonly summary: string } = {
  payload: {
    name: "Assembled product",
    molecule: "dna",
    topology: "circular",
    residues: S.slice(0, 30),
  },
  summary: "product summary",
};

function bindingOf(primerRecord: { readonly metadata: Readonly<Record<string, unknown>> }) {
  const binding = primerRecord.metadata["binding"];
  if (typeof binding !== "object" || binding === null) throw new Error("no binding metadata");
  return binding as { readonly start: number; readonly end: number; readonly strand: string };
}

function gibsonOf(primerRecord: { readonly metadata: Readonly<Record<string, unknown>> }) {
  const gibson = primerRecord.metadata["gibson"];
  if (typeof gibson !== "object" || gibson === null) throw new Error("no gibson metadata");
  return gibson as {
    readonly role: string;
    readonly tail: string;
    readonly siteExtension: string;
    readonly annealer: string;
    readonly overlapLength: number;
    readonly annealingTmCelsius?: number;
    readonly overlapTmCelsius?: number;
    readonly gcPercent: number;
  };
}

function featureMap(document: { readonly payload: CreateDocumentPayload }) {
  return new Map(
    (document.payload.features ?? []).map((entry) => [entry.id, entry.location] as const),
  );
}

describe("R5 PCR intermediate documents", () => {
  it("maps a forward insert to the hand-derived residues, features and primer spans", () => {
    const outcome = buildPcrIntermediateDocuments({
      rows: [row("row-fwd", "Insert Fwd", rowDesign("+", FORWARD_INSERT))],
      documents: [SOURCE],
      dateAdded: DATE,
    });
    expect(outcome.refused).toEqual([]);
    expect(outcome.documents).toHaveLength(1);
    const document = outcome.documents[0];
    expect(document).toBeDefined();
    if (document === undefined) return;

    expect(document.name).toBe("Insert Fwd PCR product");
    expect(document.payload.residues).toBe(FORWARD_INSERT);
    expect(document.payload.topology).toBe("linear");
    // S[12..16) sits 2 bases into the 10-base template, after the 6-base tail.
    expect(featureMap(document).get("pcr:insert:row-fwd:inside")).toEqual({
      kind: "single",
      segments: [{ start: 8, end: 12 }],
    });
    expect(featureMap(document).has("pcr:insert:row-fwd:outside")).toBe(false);

    const [forward, reverse] = document.payload.primers ?? [];
    expect(forward).toBeDefined();
    expect(reverse).toBeDefined();
    if (forward === undefined || reverse === undefined) return;
    expect(bindingOf(forward)).toEqual({ start: 6, end: 14, strand: "forward" });
    expect(bindingOf(reverse)).toEqual({ start: 18, end: 26, strand: "reverse" });
    expect(forward.sequence).toBe(`${F}${FORWARD_BIND}`);
    expect(forward.phosphorylated5Prime).toBe(FORWARD_PHOSPHO);
    expect(gibsonOf(forward)).toEqual({
      role: "forward",
      ...FORWARD_EXTENSION_FACTS,
      siteExtension: "",
      annealer: FORWARD_BIND,
      annealingTmCelsius: FORWARD_ANNEAL_TM,
    });
    expect(reverse.sequence).toBe(`${R}${REVERSE_BIND}`);
    expect(reverse.phosphorylated5Prime).toBe(REVERSE_PHOSPHO);
    expect(gibsonOf(reverse)).toEqual({
      role: "reverse",
      ...REVERSE_EXTENSION_FACTS,
      siteExtension: "",
      annealer: REVERSE_BIND,
      annealingTmCelsius: REVERSE_ANNEAL_TM,
    });
  });

  it("maps a reversed insert without refusing it, mirroring spans and strand", () => {
    const outcome = buildPcrIntermediateDocuments({
      rows: [row("row-rev", "Insert Rev", rowDesign("-", REVERSED_INSERT), "-")],
      documents: [SOURCE],
      dateAdded: DATE,
    });
    expect(outcome.refused).toEqual([]);
    expect(outcome.documents).toHaveLength(1);
    const document = outcome.documents[0];
    expect(document).toBeDefined();
    if (document === undefined) return;

    expect(document.payload.residues).toBe(REVERSED_INSERT);
    // S[12..16) lands 30-16 .. 30-12 after the 6-base leading tail.
    expect(featureMap(document).get("pcr:insert:row-rev:inside")).toEqual({
      kind: "single",
      segments: [{ start: 20, end: 24 }],
    });
    const inside = (document.payload.features ?? []).find(
      (entry) => entry.id === "pcr:insert:row-rev:inside",
    );
    expect(inside?.strand).toBe("reverse");

    // The physical reverse primer leads the reversed product; the physical
    // forward primer closes it.
    const [leading, trailing] = document.payload.primers ?? [];
    expect(leading).toBeDefined();
    expect(trailing).toBeDefined();
    if (leading === undefined || trailing === undefined) return;
    expect(leading.sequence).toBe(`${F}${REVERSE_BIND}`);
    expect(bindingOf(leading)).toEqual({ start: 6, end: 14, strand: "forward" });
    expect(gibsonOf(leading)).toEqual({
      role: "reverse",
      ...FORWARD_EXTENSION_FACTS,
      siteExtension: "",
      annealer: REVERSE_BIND,
      annealingTmCelsius: REVERSE_ANNEAL_TM,
    });
    expect(leading.phosphorylated5Prime).toBe(FORWARD_PHOSPHO);
    expect(trailing.sequence).toBe(`${R}${FORWARD_BIND}`);
    expect(bindingOf(trailing)).toEqual({ start: 18, end: 26, strand: "reverse" });
    expect(gibsonOf(trailing)).toEqual({
      role: "forward",
      ...REVERSE_EXTENSION_FACTS,
      siteExtension: "",
      annealer: FORWARD_BIND,
      annealingTmCelsius: FORWARD_ANNEAL_TM,
    });
    expect(trailing.phosphorylated5Prime).toBe(REVERSE_PHOSPHO);
  });

  it("maps an origin-spanning insert with both arcs' features", () => {
    const wrapDesign = rowDesign("+", WRAPPED_INSERT, {
      pair: {
        forward: primer("forward", F, F, S.slice(50, 58), 50, 58),
        reverse: primer("reverse", R, R, rc(S.slice(2, 10)), 2, 10),
      },
      amplicon: {
        residues: WRAPPED_INSERT,
        length: WRAPPED_INSERT.length,
        start: 50,
        end: 10,
        sourceLength: 20,
        wraps: true,
      },
    });
    const outcome = buildPcrIntermediateDocuments({
      rows: [row("row-wrap", "Insert Wrap", wrapDesign)],
      documents: [WRAP_SOURCE],
      dateAdded: DATE,
    });
    expect(outcome.refused).toEqual([]);
    expect(outcome.documents).toHaveLength(1);
    const document = outcome.documents[0];
    expect(document).toBeDefined();
    if (document === undefined) return;

    expect(document.payload.residues).toBe(WRAPPED_INSERT);
    // First arc contributes 10 bases after the tail; the second starts at 16.
    expect(featureMap(document).get("pcr:insert:row-wrap:arm-a")).toEqual({
      kind: "single",
      segments: [{ start: 8, end: 12 }],
    });
    expect(featureMap(document).get("pcr:insert:row-wrap:arm-b")).toEqual({
      kind: "single",
      segments: [{ start: 19, end: 23 }],
    });
    const [forward, reverse] = document.payload.primers ?? [];
    expect(forward).toBeDefined();
    expect(reverse).toBeDefined();
    if (forward === undefined || reverse === undefined) return;
    expect(forward.sequence).toBe(`${F}${FORWARD_BIND}`);
    expect(gibsonOf(forward)).toEqual({
      role: "forward",
      ...FORWARD_EXTENSION_FACTS,
      siteExtension: "",
      annealer: FORWARD_BIND,
      annealingTmCelsius: FORWARD_ANNEAL_TM,
    });
    expect(reverse.sequence).toBe(`${R}${REVERSE_BIND}`);
    expect(gibsonOf(reverse)).toEqual({
      role: "reverse",
      ...REVERSE_EXTENSION_FACTS,
      siteExtension: "",
      annealer: REVERSE_BIND,
      annealingTmCelsius: REVERSE_ANNEAL_TM,
    });
  });

  it("maps a reversed origin-spanning insert with physical primer metadata", () => {
    const reversedWrapDesign = rowDesign("-", REVERSED_WRAPPED_INSERT, {
      pair: {
        forward: primer("forward", F, R, S.slice(50, 58), 50, 58),
        reverse: primer("reverse", R, F, rc(S.slice(2, 10)), 2, 10),
      },
      amplicon: {
        residues: REVERSED_WRAPPED_INSERT,
        length: REVERSED_WRAPPED_INSERT.length,
        start: 50,
        end: 10,
        sourceLength: 20,
        wraps: true,
      },
    });
    const outcome = buildPcrIntermediateDocuments({
      rows: [row("row-rev-wrap", "Insert Rev Wrap", reversedWrapDesign, "-")],
      documents: [WRAP_SOURCE],
      dateAdded: DATE,
    });
    expect(outcome.refused).toEqual([]);
    expect(outcome.documents).toHaveLength(1);
    const document = outcome.documents[0];
    expect(document).toBeDefined();
    if (document === undefined) return;

    expect(document.payload.residues).toBe(REVERSED_WRAPPED_INSERT);
    expect(featureMap(document).get("pcr:insert:row-rev-wrap:arm-a")).toEqual({
      kind: "single",
      segments: [{ start: 20, end: 24 }],
    });
    expect(featureMap(document).get("pcr:insert:row-rev-wrap:arm-b")).toEqual({
      kind: "single",
      segments: [{ start: 9, end: 13 }],
    });
    const features = document.payload.features ?? [];
    expect(features.find((entry) => entry.name === "ARM-A")?.strand).toBe("reverse");
    expect(features.find((entry) => entry.name === "ARM-B")?.strand).toBe("reverse");

    const [leading, trailing] = document.payload.primers ?? [];
    expect(leading).toBeDefined();
    expect(trailing).toBeDefined();
    if (leading === undefined || trailing === undefined) return;
    expect(leading.sequence).toBe(`${F}${REVERSE_BIND}`);
    expect(bindingOf(leading)).toEqual({ start: 6, end: 14, strand: "forward" });
    expect(gibsonOf(leading)).toEqual({
      role: "reverse",
      ...FORWARD_EXTENSION_FACTS,
      siteExtension: "",
      annealer: REVERSE_BIND,
      annealingTmCelsius: REVERSE_ANNEAL_TM,
    });
    expect(leading.phosphorylated5Prime).toBe(FORWARD_PHOSPHO);
    expect(trailing.sequence).toBe(`${R}${FORWARD_BIND}`);
    expect(bindingOf(trailing)).toEqual({ start: 18, end: 26, strand: "reverse" });
    expect(gibsonOf(trailing)).toEqual({
      role: "forward",
      ...REVERSE_EXTENSION_FACTS,
      siteExtension: "",
      annealer: FORWARD_BIND,
      annealingTmCelsius: FORWARD_ANNEAL_TM,
    });
    expect(trailing.phosphorylated5Prime).toBe(REVERSE_PHOSPHO);
  });

  it("maps a vector PCR from the vector pair's source coordinates", () => {
    const outcome = buildPcrIntermediateDocuments({
      rows: [],
      documents: [VECTOR_SOURCE],
      dateAdded: DATE,
      vectorPcr: {
        source: VECTOR_SOURCE,
        design: vectorDesign,
        amplicon: { residues: VECTOR_BACKBONE, length: VECTOR_BACKBONE.length },
        occurrenceId: "vector-pcr",
        name: "Vector PCR product",
      },
    });
    expect(outcome.refused).toEqual([]);
    expect(outcome.documents).toHaveLength(1);
    const document = outcome.documents[0];
    expect(document).toBeDefined();
    if (document === undefined) return;

    expect(document.rowKey).toBe("vector-pcr");
    expect(document.name).toBe("Vector PCR product");
    expect(document.payload.residues).toBe(VECTOR_BACKBONE);
    // S[32..36) is 2 bases into the retained S[30..60) arm.
    expect(featureMap(document).get("pcr:vector:vector-pcr:kept")).toEqual({
      kind: "single",
      segments: [{ start: 2, end: 6 }],
    });
    const [forward, reverse] = document.payload.primers ?? [];
    expect(bindingOf(forward!)).toEqual({ start: 0, end: 8, strand: "forward" });
    expect(bindingOf(reverse!)).toEqual({ start: 42, end: 50, strand: "reverse" });
  });

  it("names an unmappable row without blocking the assembled product", () => {
    const broken = rowDesign("+", `${F}${S.slice(11, 31)}${rc(R)}`);
    const outcome = buildPcrIntermediateDocuments({
      rows: [row("row-bad", "Broken", broken)],
      documents: [SOURCE],
      dateAdded: DATE,
    });
    expect(outcome.documents).toEqual([]);
    expect(outcome.refused).toHaveLength(1);
    expect(outcome.refused[0]).toMatchObject({
      rowKey: "row-bad",
      name: "Broken PCR product",
    });
    expect(outcome.refused[0]?.code).toMatch(/^pcr-mapping\./u);

    const steps = createDocumentSteps({
      savePcrDocuments: true,
      pcrDocuments: outcome.documents,
      refusals: outcome.refused,
      product: PRODUCT,
    });
    expect(steps.ok).toBe(true);
    if (!steps.ok) return;
    expect(steps.steps).toHaveLength(1);
    expect(steps.steps[0]?.payload).toStrictEqual(PRODUCT.payload);
    expect(steps.steps[0]?.summary).toContain("Broken PCR product");
  });

  it("round-trips a saved document's residues, features and PCR History", () => {
    const outcome = buildPcrIntermediateDocuments({
      rows: [row("row-fwd", "Insert Fwd", rowDesign("+", FORWARD_INSERT))],
      documents: [SOURCE],
      dateAdded: DATE,
    });
    const document = outcome.documents[0];
    expect(document).toBeDefined();
    if (document === undefined) return;
    const payload = document.payload;
    expect(payload.creation).toBeDefined();

    const molecule = moleculeDocumentFromDraft({
      documentId: `created-${document.rowKey}`,
      name: payload.name,
      molecule: payload.molecule,
      topology: payload.topology,
      residues: payload.residues,
      features: payload.features ?? [],
      primers: payload.primers ?? [],
    });
    const parsedDocument = parseMoleculeDocumentJson(JSON.stringify(molecule));
    expect(parsedDocument.ok).toBe(true);
    if (!parsedDocument.ok) return;
    expect(parsedDocument.value.residues).toBe(FORWARD_INSERT);
    expect(parsedDocument.value.features.map((entry) => entry.id)).toEqual([
      "pcr:insert:row-fwd:inside",
    ]);
    expect(parsedDocument.value.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 8, end: 12 }],
    });
    expect(parsedDocument.value.primers.map((entry) => entry.sequence)).toEqual([
      `${F}${FORWARD_BIND}`,
      `${R}${REVERSE_BIND}`,
    ]);

    const root = createRootHistory(molecule, {
      now: () => DATE,
      nextId: (prefix) => `${prefix}-r5`,
      author: "SlapGene",
    });
    const history = {
      ...root,
      events: root.events.map((event) =>
        event.parents.length === 0 && payload.creation !== undefined
          ? {
              ...event,
              operation: {
                ...event.operation,
                label: payload.creation.label,
                parameters: payload.creation.parameters,
              },
            }
          : event,
      ),
    };
    const parsedHistory = parseHistoryGraph(JSON.parse(JSON.stringify(history)) as unknown);
    expect(parsedHistory.ok).toBe(true);
    if (!parsedHistory.ok) return;
    expect(parsedHistory.value.events).toHaveLength(1);
    expect(parsedHistory.value.events[0]?.operation.label).toContain("PCR amplification");
  });
});
