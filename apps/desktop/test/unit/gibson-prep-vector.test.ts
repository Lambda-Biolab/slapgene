/**
 * The wizard's vector PCR seam against the original circular template.
 *
 * The fixture is a labelled synthetic stand-in of the user's vector:
 * 2,445 bp circular, replace 89-796 (0-based half-open [88, 796)), retain
 * 1,737 bp. The real `.dna` file is not in this checkout.
 *
 * The expectations are plain slices of the fixture. `requiresPcr` is asserted
 * as the only gate: a `replace-region` preparation is planned even though the
 * Vector tab's mode is not `pcr`, and a restriction or direct preparation is
 * refused even when a caller asks for a pair.
 */
import { describe, expect, it } from "vitest";

import { reverseComplement } from "@slapgene/science";

import { planVectorPcr } from "../../src/renderer/src/assembly-pcr-planning";
import {
  planAssembly,
  planVector,
  type FragmentPlanRequest,
  type PlannedPart,
  type WizardSourceDocument,
} from "../../src/renderer/src/assembly-wizard-model";
import {
  resolveVectorPreparation,
  type VectorPreparationFacts,
} from "../../src/renderer/src/vector-preparation";

function syntheticDna(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}

const VECTOR = syntheticDna(2445, 0x5eed_0001);
const REMOVED = { kind: "range", start: 88, end: 796 } as const;
const BACKBONE = `${VECTOR.slice(796)}${VECTOR.slice(0, 88)}`;

const SOURCE: WizardSourceDocument = {
  documentId: "doc-vector",
  name: "pIDMv5K-J23100-aeBlue-B1006 (synthetic stand-in)",
  residues: VECTOR,
  topology: "circular",
};

const INSERT = syntheticDna(2151, 0xbeef_0002);
const INSERT_SOURCE: WizardSourceDocument = {
  documentId: "doc-insert",
  name: "CAGA12-Luc2 (synthetic stand-in)",
  residues: INSERT,
  topology: "linear",
};

function factsFor(
  declared: Parameters<typeof resolveVectorPreparation>[0],
): VectorPreparationFacts {
  const outcome = resolveVectorPreparation(declared);
  if (!outcome.ok)
    throw new Error(`Expected resolved facts, got ${outcome.code}: ${outcome.message}`);
  return outcome.facts;
}

function plannedVector(linearization: "replace-region" | "pcr" | "direct"): PlannedPart {
  const outcome = planVector({
    source: SOURCE,
    region: "whole",
    selection: linearization === "pcr" ? { kind: "caret", start: 500, end: 500 } : REMOVED,
    position: linearization === "pcr" ? 500 : null,
    linearise: true,
    orientation: "+",
    linearization,
  });
  if (!outcome.ok)
    throw new Error(`Expected a vector plan, got ${outcome.code}: ${outcome.message}`);
  return outcome.part;
}

describe("VectorPreparationFacts.requiresPcr is the only authority", () => {
  it("marks replace-region and whole-vector PCR as PCR, restriction and direct as not", () => {
    const replacement = factsFor({
      source: SOURCE,
      selection: REMOVED,
      declared: "replace-region",
      cuts: null,
      position: null,
    });
    expect(replacement.requiresPcr).toBe(true);
    expect(replacement.mechanism).toBe("pcr");
    expect(replacement.retainedLength).toBe(1737);
    expect(replacement.kept).toEqual([
      { kind: "range", start: 796, end: 2445 },
      { kind: "range", start: 0, end: 88 },
    ]);

    const wholePcr = factsFor({
      source: SOURCE,
      selection: { kind: "caret", start: 500, end: 500 },
      declared: "pcr",
      cuts: null,
      position: 500,
    });
    expect(wholePcr.requiresPcr).toBe(true);

    const direct = factsFor({
      source: INSERT_SOURCE,
      selection: null,
      declared: "direct",
      cuts: null,
      position: null,
    });
    expect(direct.requiresPcr).toBe(false);

    const singleCut = factsFor({
      source: SOURCE,
      selection: null,
      declared: "restriction",
      cuts: {
        first: { enzyme: "TestI", cut: 100, recognition: 100, strand: "+", label: "TestI (101)" },
        second: null,
      },
      position: null,
    });
    expect(singleCut.requiresPcr).toBe(false);
    expect(singleCut.mechanism).toBe("restriction");
  });
});

describe("planVectorPcr: replace-region inverse PCR on the original template", () => {
  it("plans the pair from the source and reproduces the planned backbone exactly", () => {
    const preparation = factsFor({
      source: SOURCE,
      selection: REMOVED,
      declared: "replace-region",
      cuts: null,
      position: null,
    });
    const outcome = planVectorPcr({
      source: SOURCE,
      preparation,
      planned: plannedVector("replace-region"),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const plan = outcome.plan;
    expect(plan.preparation).toBe("inverse-pcr");
    expect(plan.amplicon.residues).toBe(BACKBONE);
    expect(plan.amplicon.length).toBe(1737);
    expect(plan.amplicon.start).toBe(796);
    expect(plan.amplicon.end).toBe(88);
    expect(plan.amplicon.sourceLength).toBe(1737);
    expect(plan.removed).toEqual(REMOVED);
    expect(plan.binding.forward).toEqual({
      start: 796,
      end: 796 + plan.pair.forward.bindingRegion.length,
      strand: "+",
    });
    expect(plan.binding.reverse.strand).toBe("-");
    expect(plan.binding.reverse.end).toBe(88);
    expect(plan.pair.reverse.bindingRegion).toBe(
      reverseComplement(VECTOR.slice(88 - plan.pair.reverse.bindingRegion.length, 88)),
    );
    expect(plan.pair.forward.sequence).toBe(plan.pair.forward.bindingRegion);
    expect(plan.pair.reverse.sequence).toBe(plan.pair.reverse.bindingRegion);
  });

  it("plans whole-vector PCR from the named junction", () => {
    const preparation = factsFor({
      source: SOURCE,
      selection: { kind: "caret", start: 500, end: 500 },
      declared: "pcr",
      cuts: null,
      position: 500,
    });
    const outcome = planVectorPcr({
      source: SOURCE,
      preparation,
      planned: plannedVector("pcr"),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.preparation).toBe("whole-vector-pcr");
    expect(outcome.plan.amplicon.residues).toBe(`${VECTOR.slice(500)}${VECTOR.slice(0, 500)}`);
    expect(outcome.plan.binding.forward.start).toBe(500);
    expect(outcome.plan.binding.reverse.end).toBe(500);
  });

  it("refuses a preparation that does not require PCR instead of designing anyway", () => {
    const direct = factsFor({
      source: INSERT_SOURCE,
      selection: null,
      declared: "direct",
      cuts: null,
      position: null,
    });
    const outcome = planVectorPcr({
      source: INSERT_SOURCE,
      preparation: direct,
      planned: {
        rowKey: "doc-insert",
        name: "insert",
        residues: INSERT,
        topology: "linear",
        orientation: "+",
        origin: 0,
        length: INSERT.length,
      },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("assembly.pcr.not-required");
  });

  it("refuses an equal-length planned backbone that is not the source's kept arc", () => {
    const preparation = factsFor({
      source: SOURCE,
      selection: REMOVED,
      declared: "replace-region",
      cuts: null,
      position: null,
    });
    const planned = plannedVector("replace-region");
    const base = planned.residues.charAt(20);
    const mutated = `${planned.residues.slice(0, 20)}${base === "A" ? "C" : "A"}${planned.residues.slice(21)}`;
    const outcome = planVectorPcr({
      source: SOURCE,
      preparation,
      planned: { ...planned, residues: mutated },
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.code).toBe("science.gibson-pcr.backbone-mismatch");
  });

  it("feeds the assembly plan the same amplicon it designed", () => {
    const preparation = factsFor({
      source: SOURCE,
      selection: REMOVED,
      declared: "replace-region",
      cuts: null,
      position: null,
    });
    const vectorRequest = {
      source: SOURCE,
      region: "whole" as const,
      selection: REMOVED,
      position: null,
      linearise: true,
      orientation: "+" as const,
      linearization: "replace-region" as const,
    };
    const multiple = planVector(vectorRequest);
    if (!multiple.ok) throw new Error(multiple.code);
    const design = planVectorPcr({
      source: SOURCE,
      preparation,
      planned: multiple.part,
    });
    if (!design.ok) throw new Error(design.code);
    const insert: FragmentPlanRequest = {
      rowKey: "doc-insert",
      name: "luc2",
      source: INSERT_SOURCE,
      pasted: null,
      region: "selection",
      selection: { kind: "range", start: 300, end: 1950 },
      orientation: "+",
    };
    const assembly = planAssembly(vectorRequest, [insert], design.plan.amplicon);
    expect(assembly.ok).toBe(true);
    if (assembly.ok) expect(assembly.plan.vector?.amplicon).toEqual(design.plan.amplicon);
  });
});
