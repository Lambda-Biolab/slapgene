/**
 * R6 / R2 independent PCR intermediate mapping oracles.
 *
 * Expected residues, footprint windows, primer spans and CDS phase are derived
 * by `apps/desktop/test/fixtures/gibson-r/oracles.ts` (and recomputed by
 * `docs/qa/gibson-r/derive-oracles.mjs`), never by the mapper. The module is
 * loaded dynamically so this file still type-checks at the R0 base where R2 has
 * not landed; at that base the first assertion records a missing-module RED.
 * Once R2 lands, the same assertions exercise the real `mapPcrIntermediate`
 * export with real source/design inputs.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  INSERT_FORWARD_TAIL_20,
  INSERT_REVERSE_TAIL_20,
  INSERT_TEMPLATE_300,
  R2_EXPECTED,
  REVERSED_CDS_PHASE,
  REVERSED_CDS_SPAN,
  REVERSED_WRAPPED_90,
  REVERSED_CDS_MAPPED_STRAND,
  VECTOR_BACKBONE_300,
  VECTOR_OPEN_AT,
  VECTOR_TEMPLATE_300,
  WRAPPED_CDS_SPAN,
  WRAPPED_REGION_SPAN,
  reverseComplement,
  fixtureConflicts,
} from "../fixtures/gibson-r/oracles";

const MODULE_PATH = fileURLToPath(
  new URL("../../src/renderer/src/pcr-intermediate-mapping.ts", import.meta.url),
);
const MODULE_SPECIFIER = "../../src/renderer/src/pcr-intermediate-mapping";

interface LocalFeature {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly strand: "forward" | "reverse";
  readonly location: { readonly kind: string; readonly segments: readonly Span[] };
  readonly color: null;
  readonly qualifiers: readonly { readonly key: string; readonly value: string }[];
  readonly originNodeId: null;
  readonly metadata: Record<string, unknown>;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

interface MappingOutcome {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
  readonly mapping?: {
    readonly occurrenceId: string;
    readonly residues: string;
    readonly length: number;
    readonly orientation: "+" | "-";
    readonly footprint: {
      readonly start: number;
      readonly end: number;
      readonly wraps: boolean;
      readonly length: number;
      readonly arcs: readonly {
        readonly sourceStart: number;
        readonly sourceEnd: number;
        readonly productStart: number;
        readonly reversed: boolean;
      }[];
    };
    readonly primers: readonly {
      readonly side: "forward" | "reverse";
      readonly tail: string;
      readonly tailSpan: Span;
      readonly footprintSpan: Span;
      readonly sourceBinding: Span & { readonly wraps: boolean; readonly strand: "+" | "-" };
    }[];
    readonly annotations: {
      readonly features: readonly LocalFeature[];
      readonly cdsFlags: readonly {
        readonly featureId: string;
        readonly survivingCodonStart: number;
        readonly phaseAligned: boolean;
      }[];
    };
    readonly removed: { readonly start: number; readonly end: number } | null;
    readonly junction: number | null;
  };
}

type Mapper = (request: {
  readonly source: {
    readonly documentId: string;
    readonly name: string;
    readonly residues: string;
    readonly topology: "linear" | "circular";
    readonly features: readonly LocalFeature[];
  };
  readonly design: {
    readonly kind: "insert-pcr" | "inverse-pcr" | "whole-vector-pcr";
    readonly orientation: "+" | "-";
    readonly pair: {
      readonly forward: {
        readonly name: string;
        readonly sequence: string;
        readonly bindingRegion: string;
        readonly tail: string;
        readonly bindingStart: number;
        readonly bindingEnd: number;
        readonly strand: "+" | "-";
      };
      readonly reverse: {
        readonly name: string;
        readonly sequence: string;
        readonly bindingRegion: string;
        readonly tail: string;
        readonly bindingStart: number;
        readonly bindingEnd: number;
        readonly strand: "+" | "-";
      };
    };
    readonly amplicon: {
      readonly residues: string;
      readonly length: number;
      readonly start: number;
      readonly end: number;
      readonly sourceLength: number;
      readonly wraps: boolean;
    };
    readonly removed?: { readonly start: number; readonly end: number } | null;
    readonly junction?: number | null;
  };
  readonly occurrenceId: string;
  readonly name: string;
}) => MappingOutcome;

async function loadMapper(): Promise<Mapper> {
  expect(
    existsSync(MODULE_PATH),
    "R2 mapping module is absent; this is the recorded base RED, not a green run",
  ).toBe(true);
  const loaded = (await import(MODULE_SPECIFIER)) as { readonly mapPcrIntermediate?: unknown };
  expect(typeof loaded.mapPcrIntermediate, "the R2 module must export mapPcrIntermediate").toBe(
    "function",
  );
  return loaded.mapPcrIntermediate as Mapper;
}

function feature(id: string, start: number, end: number): LocalFeature {
  return {
    id,
    name: "R6_CDS",
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [{ key: "codon_start", value: "1" }],
    originNodeId: null,
    metadata: {},
  };
}

function reversedWrapRequest(): Parameters<Mapper>[0] {
  // The mapper proves footprints against the arcs of a wrapped source; the
  // forward annealer stays inside the high-coordinate arm (290..298).
  const forwardBinding = INSERT_TEMPLATE_300.slice(WRAPPED_REGION_SPAN.start, 298);
  const reverseBinding = reverseComplement(
    INSERT_TEMPLATE_300.slice(WRAPPED_REGION_SPAN.end - 20, WRAPPED_REGION_SPAN.end),
  );
  return {
    source: {
      documentId: "doc-r6-insert",
      name: "R6_INS",
      residues: INSERT_TEMPLATE_300,
      topology: "circular",
      features: [feature("cds-r6", WRAPPED_CDS_SPAN.start, WRAPPED_CDS_SPAN.end)],
    },
    design: {
      kind: "insert-pcr",
      orientation: "-",
      pair: {
        forward: {
          name: "insert_forward",
          // A reverse row swaps the physical tails but keeps source footprints.
          sequence: `${INSERT_REVERSE_TAIL_20}${forwardBinding}`,
          bindingRegion: forwardBinding,
          tail: INSERT_FORWARD_TAIL_20,
          bindingStart: WRAPPED_REGION_SPAN.start,
          bindingEnd: 298,
          strand: "+",
        },
        reverse: {
          name: "insert_reverse",
          sequence: `${INSERT_FORWARD_TAIL_20}${reverseBinding}`,
          bindingRegion: reverseBinding,
          tail: INSERT_REVERSE_TAIL_20,
          bindingStart: WRAPPED_REGION_SPAN.end - 20,
          bindingEnd: WRAPPED_REGION_SPAN.end,
          strand: "-",
        },
      },
      amplicon: {
        residues: REVERSED_WRAPPED_90,
        length: REVERSED_WRAPPED_90.length,
        start: WRAPPED_REGION_SPAN.start,
        end: WRAPPED_REGION_SPAN.end,
        sourceLength: R2_EXPECTED.wrappedRegionLength,
        wraps: true,
      },
    },
    occurrenceId: "insert-pcr:reversed-wrap:1",
    name: "R6 reversed wrapped insert",
  };
}

function vectorRequest(): Parameters<Mapper>[0] {
  const forwardBinding = VECTOR_TEMPLATE_300.slice(VECTOR_OPEN_AT, VECTOR_OPEN_AT + 20);
  const reverseBinding = reverseComplement(
    VECTOR_TEMPLATE_300.slice(VECTOR_OPEN_AT - 20, VECTOR_OPEN_AT),
  );
  return {
    source: {
      documentId: "doc-r6-vector",
      name: "R6_VEC",
      residues: VECTOR_TEMPLATE_300,
      topology: "circular",
      features: [],
    },
    design: {
      kind: "whole-vector-pcr",
      orientation: "+",
      pair: {
        forward: {
          name: "vector_forward",
          sequence: forwardBinding,
          bindingRegion: forwardBinding,
          tail: "",
          bindingStart: VECTOR_OPEN_AT,
          bindingEnd: VECTOR_OPEN_AT + 20,
          strand: "+",
        },
        reverse: {
          name: "vector_reverse",
          sequence: reverseBinding,
          bindingRegion: reverseBinding,
          tail: "",
          bindingStart: VECTOR_OPEN_AT - 20,
          bindingEnd: VECTOR_OPEN_AT,
          strand: "-",
        },
      },
      amplicon: {
        residues: VECTOR_BACKBONE_300,
        length: VECTOR_BACKBONE_300.length,
        start: VECTOR_OPEN_AT,
        end: VECTOR_OPEN_AT,
        sourceLength: VECTOR_TEMPLATE_300.length,
        wraps: true,
      },
      junction: VECTOR_OPEN_AT,
    },
    occurrenceId: "vector-pcr:1",
    name: "R6 vector PCR",
  };
}

describe("R6 / R2 mapping oracle fixture", () => {
  it("has no self-contradictory derived value", () => {
    expect(fixtureConflicts()).toEqual([]);
  });
});

describe("R6 / R2 exact PCR intermediate mappings", () => {
  it("maps a reversed wrap to exact residues, spans, primers and CDS phase", async () => {
    const mapper = await loadMapper();
    const outcome = mapper(reversedWrapRequest());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok || outcome.mapping === undefined) return;
    const mapping = outcome.mapping;
    expect(mapping.occurrenceId).toBe(R2_EXPECTED.occurrenceIds[1]);
    expect(mapping.orientation).toBe("-");
    expect(mapping.residues).toBe(REVERSED_WRAPPED_90);
    expect(mapping.length).toBe(R2_EXPECTED.reversedInsertLength);
    expect(mapping.footprint).toMatchObject({
      start: WRAPPED_REGION_SPAN.start,
      end: WRAPPED_REGION_SPAN.end,
      wraps: true,
      length: R2_EXPECTED.wrappedRegionLength,
    });
    expect(mapping.footprint.arcs).toHaveLength(2);
    expect(mapping.footprint.arcs[0]?.sourceStart).toBe(0);
    expect(mapping.footprint.arcs[1]?.sourceStart).toBe(WRAPPED_REGION_SPAN.start);
    expect(mapping.footprint.arcs.every((arc) => arc.reversed)).toBe(true);

    // Forward tail leads at [0,20), the reversed 50-base template follows.
    expect(mapping.primers[0]?.tailSpan).toEqual({ start: 0, end: 20 });
    expect(mapping.primers[0]?.footprintSpan.start).toBe(20);
    expect(mapping.primers[1]?.tailSpan).toEqual({
      start: REVERSED_WRAPPED_90.length - 20,
      end: REVERSED_WRAPPED_90.length,
    });

    const cds = mapping.annotations.features.find((entry) => entry.id.includes("cds-r6"));
    expect(cds?.location.segments).toEqual([
      { start: REVERSED_CDS_SPAN.start, end: REVERSED_CDS_SPAN.end },
    ]);
    expect(cds?.strand).toBe(REVERSED_CDS_MAPPED_STRAND);
    expect(mapping.residues.slice(REVERSED_CDS_SPAN.start, REVERSED_CDS_SPAN.end)).toBe(
      reverseComplement(INSERT_TEMPLATE_300.slice(WRAPPED_CDS_SPAN.start, WRAPPED_CDS_SPAN.end)),
    );
    // An intact CDS needs no rewritten codon_start: the derived phase
    // `(8 - 1) % 3 = 1` is preserved, so no clip flag may be invented.
    expect(mapping.annotations.cdsFlags.some((entry) => entry.featureId === "cds-r6")).toBe(false);
    expect(REVERSED_CDS_PHASE).toBe(1);
  });

  it("maps whole-vector PCR to the 300 bp retained backbone with one identity", async () => {
    const mapper = await loadMapper();
    const outcome = mapper(vectorRequest());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok || outcome.mapping === undefined) return;
    const mapping = outcome.mapping;
    expect(mapping.occurrenceId).toBe(R2_EXPECTED.occurrenceIds[0]);
    expect(mapping.residues).toBe(VECTOR_BACKBONE_300);
    expect(mapping.footprint.wraps).toBe(true);
    expect(mapping.junction).toBe(VECTOR_OPEN_AT);
    expect(mapping.footprint.arcs.map((arc) => arc.sourceStart)).toEqual([VECTOR_OPEN_AT, 0]);
    expect(mapping.primers[0]?.footprintSpan).toEqual({ start: 0, end: 20 });
  });

  it("refuses an amplicon whose leading bases are not the declared tail", async () => {
    const mapper = await loadMapper();
    const request = reversedWrapRequest();
    const broken = {
      ...request,
      design: {
        ...request.design,
        amplicon: { ...request.design.amplicon, residues: `A${REVERSED_WRAPPED_90.slice(1)}` },
      },
    };
    const outcome = mapper(broken);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    // A broken design is refused by name; no source span or annotation is
    // guessed around it. The exact code may name the first failing proof.
    expect(outcome.code).toMatch(/^pcr-mapping\./u);
    expect(outcome.message).toMatch(/extension|tail/i);
  });
});
