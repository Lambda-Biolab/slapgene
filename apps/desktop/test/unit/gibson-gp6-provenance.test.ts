/**
 * GP6: mixed-preparation provenance with stable part occurrences.
 *
 * These tests drive the pure mapping only: the science's contribution spans are
 * given exactly, and every expected product coordinate is written out. They
 * pin the three defects GP6 closes:
 *
 *  - a direct part keeps its published span beside a PCR sibling;
 *  - a source used twice yields two occurrence identities, not one name-keyed
 *    feature;
 *  - a clipped CDS carries its surviving windows and is flagged so it can
 *    never read as a full valid translation.
 */
import type { Feature } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  remapGibsonFeatures,
  type GibsonMappedFeatureWindow,
} from "../../src/renderer/src/annotation-remap";
import {
  composeGibsonProvenance,
  directPartRuns,
  gibsonPrimerIdentities,
  pcrPartRuns,
  withOccurrenceIdentity,
  type PrimerOccurrencePart,
  type ProvenancePartInput,
  type ProvenancePreparedRun,
} from "../../src/renderer/src/assembly-provenance";
import {
  resolveGibsonContributions,
  type GibsonPartContribution,
  type ResolvedGibsonContributions,
} from "../../src/renderer/src/assembly-contribution";

function feature(
  id: string,
  name: string,
  segments: readonly { readonly start: number; readonly end: number }[],
  overrides: Partial<Omit<Feature, "location">> & {
    readonly kind?: Feature["location"]["kind"];
  } = {},
): Feature {
  const { kind, ...rest } = overrides;
  return {
    id,
    name,
    type: "CDS",
    strand: "forward",
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
    location: {
      kind: kind ?? (segments.length === 1 ? "single" : "joined"),
      segments,
    },
    ...rest,
  };
}

function runsOf(outcome: ReturnType<typeof directPartRuns>): readonly ProvenancePreparedRun[] {
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.runs;
}

/** The create path resolves the science spans once; these tests do the same. */
function resolvedOf(
  contributions: readonly GibsonPartContribution[],
  partCount: number,
  productLength: number,
): ResolvedGibsonContributions {
  const resolved = resolveGibsonContributions({ contributions, partCount, productLength });
  if (!resolved.ok) throw new Error(resolved.message);
  return resolved;
}

function directPart(args: {
  readonly part: number;
  readonly occurrenceId: string;
  readonly name?: string;
  readonly sourceLength: number;
  readonly origin: number;
  readonly length: number;
  readonly orientation: "+" | "-";
  readonly topology?: "linear" | "circular";
  readonly features?: readonly Feature[];
}): ProvenancePartInput {
  return {
    part: args.part,
    occurrenceId: args.occurrenceId,
    name: args.name ?? `Insert ${String(args.part)}`,
    role: "insert",
    documentId: `doc-${args.occurrenceId}`,
    sourceLength: args.sourceLength,
    topology: args.topology ?? "linear",
    orientation: args.orientation,
    preparedLength: args.length,
    runs: runsOf(
      directPartRuns({
        origin: args.origin,
        length: args.length,
        sourceLength: args.sourceLength,
        topology: args.topology ?? "linear",
        orientation: args.orientation,
      }),
    ),
    features: args.features ?? [],
  };
}

const MIXED_CONTRIBUTIONS: readonly GibsonPartContribution[] = [
  { part: 0, orientation: "+", sourceStart: 0, sourceEnd: 100, productStart: 0, productEnd: 100 },
  { part: 1, orientation: "+", sourceStart: 10, sourceEnd: 70, productStart: 100, productEnd: 160 },
  {
    part: 2,
    orientation: "+",
    sourceStart: 20,
    sourceEnd: 120,
    productStart: 160,
    productEnd: 260,
  },
];

function mixedParts(): readonly ProvenancePartInput[] {
  return [
    {
      part: 0,
      occurrenceId: "vector",
      name: "Backbone",
      role: "vector",
      documentId: "doc-vector",
      sourceLength: 1000,
      topology: "linear",
      orientation: "+",
      preparedLength: 100,
      runs: runsOf(
        directPartRuns({
          origin: 0,
          length: 100,
          sourceLength: 1000,
          topology: "linear",
          orientation: "+",
        }),
      ),
      features: [feature("vec-mark", "VEC_MARK", [{ start: 10, end: 20 }])],
    },
    directPart({
      part: 1,
      occurrenceId: "row-a",
      name: "Direct insert",
      sourceLength: 1000,
      origin: 0,
      length: 80,
      orientation: "+",
      features: [
        feature("a-core", "A_CORE", [{ start: 20, end: 30 }]),
        // The whole feature sits in the trimmed 5' overlap arm.
        feature("a-arm", "A_ARM", [{ start: 0, end: 10 }]),
      ],
    }),
    {
      part: 2,
      occurrenceId: "row-b",
      name: "PCR insert",
      role: "insert",
      documentId: "doc-row-b",
      sourceLength: 1200,
      topology: "linear",
      orientation: "+",
      preparedLength: 140,
      runs: runsOf(
        pcrPartRuns({
          sourceStart: 500,
          sourceEnd: 600,
          sourceLength: 1200,
          topology: "linear",
          orientation: "+",
          forwardFlank: 20,
          reverseFlank: 20,
          preparedLength: 140,
        }),
      ),
      features: [feature("b-core", "B_CORE", [{ start: 550, end: 560 }])],
    },
  ];
}

describe("mixed direct + PCR provenance", () => {
  it("keeps the direct part's published span beside a PCR sibling", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(MIXED_CONTRIBUTIONS, 3, 260),
      parts: mixedParts(),
      productLength: 260,
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.parts.map((part) => part.source)).toEqual([
      [{ sourceStart: 0, sourceEnd: 100, productStart: 0, reversed: false }],
      [{ sourceStart: 10, sourceEnd: 70, productStart: 100, reversed: false }],
      [{ sourceStart: 500, sourceEnd: 600, productStart: 160, reversed: false }],
    ]);
    // The PCR part's synthetic tails are not source arcs; the kept region is.
    expect(outcome.parts[2]?.prepared).toEqual({ start: 20, end: 120 });
    expect(outcome.parts[2]?.product).toEqual({ start: 160, end: 260 });
  });

  it("remaps every part's features and excludes the fully trimmed arm", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(MIXED_CONTRIBUTIONS, 3, 260),
      parts: mixedParts(),
      productLength: 260,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const windows = outcome.parts.flatMap((part) =>
      part.featureWindow === null ? [] : [part.featureWindow],
    );
    const remap = remapGibsonFeatures(windows, 260, "linear");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.features.map((entry) => entry.name)).toEqual(["VEC_MARK", "A_CORE", "B_CORE"]);
    expect(remap.features.map((entry) => entry.location)).toEqual([
      { kind: "single", segments: [{ start: 10, end: 20 }] },
      { kind: "single", segments: [{ start: 110, end: 120 }] },
      { kind: "single", segments: [{ start: 210, end: 220 }] },
    ]);
    expect(remap.features.map((entry) => entry.id)).toEqual([
      "gibson:vector:vector:vec-mark",
      "gibson:insert:row-a:a-core",
      "gibson:insert:row-b:b-core",
    ]);
    expect(remap.excluded).toEqual([
      {
        id: "a-arm",
        name: "A_ARM",
        role: "insert",
        partName: "Direct insert",
        occurrenceId: "row-a",
        reason: "outside-window",
      },
    ]);
    expect(remap.identities.map((entry) => entry.occurrenceId)).toEqual([
      "vector",
      "row-a",
      "row-b",
    ]);
  });

  it("carries occurrence-scoped primer identities", () => {
    const pair = { forward: { name: "insert_forward" }, reverse: { name: "insert_reverse" } };
    const parts: readonly PrimerOccurrencePart[] = [
      { part: 1, occurrenceId: "row-1", role: "insert", documentId: "doc-rep", pair },
      { part: 2, occurrenceId: "row-2", role: "insert", documentId: "doc-rep", pair },
    ];
    expect(gibsonPrimerIdentities(parts)).toEqual([
      {
        occurrenceId: "row-1",
        part: 1,
        role: "insert",
        documentId: "doc-rep",
        side: "forward",
        productPrimerId: "gibson:row-1:forward",
        name: "insert_forward",
      },
      {
        occurrenceId: "row-1",
        part: 1,
        role: "insert",
        documentId: "doc-rep",
        side: "reverse",
        productPrimerId: "gibson:row-1:reverse",
        name: "insert_reverse",
      },
      {
        occurrenceId: "row-2",
        part: 2,
        role: "insert",
        documentId: "doc-rep",
        side: "forward",
        productPrimerId: "gibson:row-2:forward",
        name: "insert_forward",
      },
      {
        occurrenceId: "row-2",
        part: 2,
        role: "insert",
        documentId: "doc-rep",
        side: "reverse",
        productPrimerId: "gibson:row-2:reverse",
        name: "insert_reverse",
      },
    ]);
    const primer = {
      id: "gibson:row-1:forward",
      name: "insert_forward",
      sequence: "ACGT",
      notes: "",
      color: null,
      phosphorylated5Prime: false,
      dateAdded: "2026-11-24T00:00:00.000Z",
      metadata: {},
    };
    expect(withOccurrenceIdentity(primer, "row-1")).toEqual({
      ...primer,
      metadata: { occurrenceId: "row-1" },
    });
  });
});

describe("repeated source identity", () => {
  it("gives the same source document used twice two distinct feature identities", () => {
    const shared = [feature("cds", "SHARED_CDS", [{ start: 10, end: 30 }])];
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(
        [
          {
            part: 0,
            orientation: "+",
            sourceStart: 0,
            sourceEnd: 50,
            productStart: 0,
            productEnd: 50,
          },
          {
            part: 1,
            orientation: "+",
            sourceStart: 0,
            sourceEnd: 50,
            productStart: 50,
            productEnd: 100,
          },
        ],
        2,
        100,
      ),
      parts: [
        {
          ...directPart({
            part: 0,
            occurrenceId: "row-1",
            sourceLength: 500,
            origin: 0,
            length: 50,
            orientation: "+",
            features: shared,
          }),
          documentId: "doc-rep",
        },
        {
          ...directPart({
            part: 1,
            occurrenceId: "row-2",
            sourceLength: 500,
            origin: 0,
            length: 50,
            orientation: "+",
            features: shared,
          }),
          documentId: "doc-rep",
        },
      ],
      productLength: 100,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const windows = outcome.parts.flatMap((part) =>
      part.featureWindow === null ? [] : [part.featureWindow],
    );
    const remap = remapGibsonFeatures(windows, 100, "linear");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.features.map((entry) => entry.id)).toEqual([
      "gibson:insert:row-1:cds",
      "gibson:insert:row-2:cds",
    ]);
    expect(remap.features.map((entry) => entry.location)).toEqual([
      { kind: "single", segments: [{ start: 10, end: 30 }] },
      { kind: "single", segments: [{ start: 60, end: 80 }] },
    ]);
    expect(remap.identities).toEqual([
      {
        occurrenceId: "row-1",
        role: "insert",
        documentId: "doc-rep",
        sourceFeatureId: "cds",
        name: "SHARED_CDS",
        productFeatureId: "gibson:insert:row-1:cds",
      },
      {
        occurrenceId: "row-2",
        role: "insert",
        documentId: "doc-rep",
        sourceFeatureId: "cds",
        name: "SHARED_CDS",
        productFeatureId: "gibson:insert:row-2:cds",
      },
    ]);
  });
});

describe("clipped features", () => {
  it("reports a partially clipped feature's surviving window", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(
        [
          {
            part: 0,
            orientation: "+",
            sourceStart: 20,
            sourceEnd: 80,
            productStart: 0,
            productEnd: 60,
          },
        ],
        1,
        60,
      ),
      parts: [
        directPart({
          part: 0,
          occurrenceId: "row-a",
          sourceLength: 200,
          origin: 0,
          length: 80,
          orientation: "+",
          features: [
            feature("partial", "PARTIAL", [{ start: 10, end: 30 }], { type: "misc_feature" }),
          ],
        }),
      ],
      productLength: 60,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const window = outcome.parts[0]?.featureWindow;
    if (window === null || window === undefined) throw new Error("no window");
    const remap = remapGibsonFeatures([window], 60, "linear");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 0, end: 10 }],
    });
    expect(remap.partial).toEqual([
      {
        id: "partial",
        name: "PARTIAL",
        role: "insert",
        partName: "Insert 0",
        occurrenceId: "row-a",
        reason: "crosses-junction",
      },
    ]);
    expect(remap.clipped).toEqual([
      {
        occurrenceId: "row-a",
        role: "insert",
        documentId: "doc-row-a",
        featureId: "partial",
        productFeatureId: "gibson:insert:row-a:partial",
        name: "PARTIAL",
        reason: "crosses-junction",
        windows: [{ start: 0, end: 10 }],
      },
    ]);
  });
});

describe("reverse orientation and wrap", () => {
  it("maps a reversed direct part's kept window back through the reverse complement", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(
        [
          {
            part: 0,
            orientation: "+",
            sourceStart: 10,
            sourceEnd: 70,
            productStart: 0,
            productEnd: 60,
          },
        ],
        1,
        60,
      ),
      parts: [
        directPart({
          part: 0,
          occurrenceId: "row-rev",
          sourceLength: 200,
          origin: 50,
          length: 100,
          orientation: "-",
          features: [feature("rev", "REV", [{ start: 90, end: 100 }])],
        }),
      ],
      productLength: 60,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    // Prepared [10,70) on a reversed run whose source starts at 50:
    // source 50 + 100 - 70 = 80 .. 50 + 100 - 10 = 140.
    expect(outcome.parts[0]?.source).toEqual([
      { sourceStart: 80, sourceEnd: 140, productStart: 0, reversed: true },
    ]);
    const window = outcome.parts[0]?.featureWindow;
    if (window === null || window === undefined) throw new Error("no window");
    const remap = remapGibsonFeatures([window], 60, "linear");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 40, end: 50 }],
    });
    expect(remap.features[0]?.strand).toBe("reverse");
  });

  it("splits a circular-origin selection into two runs and joins a wrap feature", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(
        [
          {
            part: 0,
            orientation: "+",
            sourceStart: 0,
            sourceEnd: 20,
            productStart: 0,
            productEnd: 20,
          },
        ],
        1,
        20,
      ),
      parts: [
        directPart({
          part: 0,
          occurrenceId: "row-wrap",
          name: "Wrap insert",
          sourceLength: 100,
          origin: 90,
          length: 20,
          orientation: "+",
          topology: "circular",
          features: [
            feature("high", "HIGH", [{ start: 95, end: 100 }]),
            feature("low", "LOW", [{ start: 0, end: 5 }]),
            feature(
              "wrap",
              "WRAP",
              [
                { start: 98, end: 100 },
                { start: 0, end: 3 },
              ],
              { kind: "circular-wrap", type: "misc_feature" },
            ),
          ],
        }),
      ],
      productLength: 20,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.parts[0]?.source).toEqual([
      { sourceStart: 90, sourceEnd: 100, productStart: 0, reversed: false },
      { sourceStart: 0, sourceEnd: 10, productStart: 10, reversed: false },
    ]);
    const window = outcome.parts[0]?.featureWindow;
    if (window === null || window === undefined) throw new Error("no window");
    const remap = remapGibsonFeatures([window], 20, "circular");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.features.map((entry) => entry.name)).toEqual(["HIGH", "LOW", "WRAP"]);
    expect(remap.features.map((entry) => entry.location)).toEqual([
      { kind: "single", segments: [{ start: 5, end: 10 }] },
      { kind: "single", segments: [{ start: 10, end: 15 }] },
      { kind: "single", segments: [{ start: 8, end: 13 }] },
    ]);
  });

  it("keeps a reversed wrap's source order and flips the strands", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(
        [
          {
            part: 0,
            orientation: "+",
            sourceStart: 0,
            sourceEnd: 20,
            productStart: 0,
            productEnd: 20,
          },
        ],
        1,
        20,
      ),
      parts: [
        directPart({
          part: 0,
          occurrenceId: "row-rwrap",
          sourceLength: 100,
          origin: 90,
          length: 20,
          orientation: "-",
          topology: "circular",
          features: [
            feature("high", "HIGH", [{ start: 95, end: 100 }]),
            feature("low", "LOW", [{ start: 0, end: 5 }]),
          ],
        }),
      ],
      productLength: 20,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    expect(outcome.parts[0]?.source).toEqual([
      { sourceStart: 0, sourceEnd: 10, productStart: 0, reversed: true },
      { sourceStart: 90, sourceEnd: 100, productStart: 10, reversed: true },
    ]);
    const window = outcome.parts[0]?.featureWindow;
    if (window === null || window === undefined) throw new Error("no window");
    const remap = remapGibsonFeatures([window], 20, "circular");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.features.map((entry) => entry.location)).toEqual([
      { kind: "single", segments: [{ start: 10, end: 15 }] },
      { kind: "single", segments: [{ start: 5, end: 10 }] },
    ]);
    expect(remap.features.map((entry) => entry.strand)).toEqual(["reverse", "reverse"]);
  });

  it("writes a product-origin wrap when a mapped window crosses the product end", () => {
    const window: GibsonMappedFeatureWindow = {
      kind: "mapped",
      role: "insert",
      occurrenceId: "row-last",
      documentId: "doc-last",
      features: [feature("wrap", "ORIGIN", [{ start: 2, end: 8 }])],
      productStart: 95,
      windowLength: 10,
      productLength: 100,
      sourceLength: 10,
      reversed: false,
      arcs: [{ sourceStart: 0, sourceEnd: 10, productStart: 95, reversed: false }],
    };
    const remap = remapGibsonFeatures([window], 100, "circular");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.features[0]?.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 97, end: 100 },
        { start: 0, end: 3 },
      ],
    });
  });
});

describe("clipped CDS translation frame", () => {
  it("rewrites codon_start and flags a phase mismatch", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(
        [
          {
            part: 0,
            orientation: "+",
            sourceStart: 25,
            sourceEnd: 100,
            productStart: 0,
            productEnd: 75,
          },
        ],
        1,
        75,
      ),
      parts: [
        directPart({
          part: 0,
          occurrenceId: "row-cds",
          sourceLength: 200,
          origin: 0,
          length: 100,
          orientation: "+",
          features: [
            feature("cds", "CLIPPED_CDS", [{ start: 20, end: 50 }], {
              qualifiers: [{ key: "codon_start", value: "1" }],
            }),
          ],
        }),
      ],
      productLength: 75,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const window = outcome.parts[0]?.featureWindow;
    if (window === null || window === undefined) throw new Error("no window");
    const remap = remapGibsonFeatures([window], 75, "linear");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    // Five 5' bases were clipped, so the first surviving base is codon position 3.
    expect(remap.cdsFlags).toEqual([
      {
        occurrenceId: "row-cds",
        role: "insert",
        documentId: "doc-row-cds",
        featureId: "cds",
        productFeatureId: "gibson:insert:row-cds:cds",
        name: "CLIPPED_CDS",
        codonStart: 1,
        lostLeadingBases: 5,
        survivingCodonStart: 3,
        phaseAligned: false,
        fullTranslationValid: false,
      },
    ]);
    expect(remap.features[0]?.qualifiers.filter((entry) => entry.key === "codon_start")).toEqual([
      { key: "codon_start", value: "3" },
    ]);
    expect(remap.features[0]?.qualifiers.at(-1)?.value).toContain("not a full-length translation");
    expect(remap.clipped[0]?.cdsPhase).toEqual(remap.cdsFlags[0]);
  });

  it("keeps an in-frame codon_start but still marks the CDS partial", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(
        [
          {
            part: 0,
            orientation: "+",
            sourceStart: 28,
            sourceEnd: 100,
            productStart: 0,
            productEnd: 72,
          },
        ],
        1,
        72,
      ),
      parts: [
        directPart({
          part: 0,
          occurrenceId: "row-frame",
          sourceLength: 200,
          origin: 0,
          length: 100,
          orientation: "+",
          features: [
            feature("cds", "FRAME_CDS", [{ start: 25, end: 60 }], {
              qualifiers: [{ key: "codon_start", value: "1" }],
            }),
          ],
        }),
      ],
      productLength: 72,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const window = outcome.parts[0]?.featureWindow;
    if (window === null || window === undefined) throw new Error("no window");
    const remap = remapGibsonFeatures([window], 72, "linear");
    expect(remap.ok).toBe(true);
    if (!remap.ok) return;
    expect(remap.cdsFlags[0]).toMatchObject({
      lostLeadingBases: 3,
      survivingCodonStart: 1,
      phaseAligned: true,
      fullTranslationValid: false,
    });
    expect(remap.features[0]?.qualifiers.filter((entry) => entry.key === "codon_start")).toEqual([
      { key: "codon_start", value: "1" },
    ]);
  });
});

describe("named refusal and run builders", () => {
  it("refuses a mapping whose source window leaves the prepared part", () => {
    const outcome = composeGibsonProvenance({
      resolved: resolvedOf(
        [
          {
            part: 0,
            orientation: "+",
            sourceStart: 0,
            sourceEnd: 80,
            productStart: 0,
            productEnd: 80,
          },
        ],
        1,
        80,
      ),
      parts: [
        directPart({
          part: 0,
          occurrenceId: "row-short",
          sourceLength: 200,
          origin: 0,
          length: 60,
          orientation: "+",
        }),
      ],
      productLength: 80,
    });
    expect(outcome).toMatchObject({
      ok: false,
      code: "assembly.gibson.provenance-unrepresentable",
    });
  });

  it("splits a direct circular wrap and a reversed PCR amplicon's tails", () => {
    expect(
      runsOf(
        directPartRuns({
          origin: 90,
          length: 20,
          sourceLength: 100,
          topology: "circular",
          orientation: "+",
        }),
      ),
    ).toEqual([
      {
        preparedStart: 0,
        preparedEnd: 10,
        source: { start: 90, end: 100, wraps: false },
        reversed: false,
      },
      {
        preparedStart: 10,
        preparedEnd: 20,
        source: { start: 0, end: 10, wraps: false },
        reversed: false,
      },
    ]);
    expect(
      runsOf(
        pcrPartRuns({
          sourceStart: 500,
          sourceEnd: 600,
          sourceLength: 1200,
          topology: "linear",
          orientation: "-",
          forwardFlank: 20,
          reverseFlank: 15,
          preparedLength: 135,
        }),
      ),
    ).toEqual([
      { preparedStart: 0, preparedEnd: 20, source: null, reversed: false },
      {
        preparedStart: 20,
        preparedEnd: 120,
        source: { start: 500, end: 600, wraps: false },
        reversed: true,
      },
      { preparedStart: 120, preparedEnd: 135, source: null, reversed: false },
    ]);
  });
});
