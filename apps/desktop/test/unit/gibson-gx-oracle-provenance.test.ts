/**
 * GX11 independent oracles: source -> prepared -> product identity, and the
 * versioned migration of saved overlap settings (contract §9 rows 8 and 10).
 *
 * The expected occurrence ids, windows and numeric values are fixed by
 * `test/fixtures/gibson-gx/oracles.ts` and plain arithmetic; no production
 * planner derives them.
 */
import type { Feature } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { resolveGibsonContributions } from "../../src/renderer/src/assembly-contribution";
import {
  composeGibsonProvenance,
  gibsonPrimerIdentities,
  type PrimerOccurrencePart,
  type ProvenancePartInput,
} from "../../src/renderer/src/assembly-provenance";
import {
  assemblySettingsAfterAssemble,
  assemblyWizardSeedOf,
} from "../../src/renderer/src/components/assembly/assembly-settings";
import type { PrimerChoice } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  readAssemblySettings,
  type AssemblySettings,
} from "../../src/shared/assembly-settings";
import {
  DIRECT_VECTOR_600,
  END_ARM,
  INSERT_SOURCE_39,
  START_ARM,
  fixtureConflicts,
} from "../fixtures/gibson-gx/oracles";

const SOURCE_FEATURE: Feature = {
  id: "feature-repeat-region",
  name: "reported region",
  type: "misc_feature",
  strand: "forward",
  location: { kind: "single", segments: [{ start: 2, end: 12 }] },
  color: null,
  qualifiers: [],
  originNodeId: null,
  metadata: {},
};

describe("GX11 fixture arithmetic (provenance)", () => {
  it("has no self-contradictory derived values", () => {
    expect(fixtureConflicts()).toEqual([]);
    expect(END_ARM).toHaveLength(40);
    expect(START_ARM).toHaveLength(40);
  });
});

describe("GX8: source, prepared and product keep distinct occurrence identities", () => {
  const contributions = [
    {
      part: 0,
      orientation: "+" as const,
      sourceStart: 0,
      sourceEnd: 600,
      productStart: 0,
      productEnd: 600,
    },
    {
      part: 1,
      orientation: "+" as const,
      sourceStart: 40,
      sourceEnd: 79,
      productStart: 600,
      productEnd: 639,
    },
  ];

  const parts: readonly ProvenancePartInput[] = [
    {
      part: 0,
      occurrenceId: "vector-1",
      name: "600 bp vector",
      role: "vector",
      documentId: "doc-vector",
      sourceLength: DIRECT_VECTOR_600.length,
      topology: "linear",
      orientation: "+",
      preparedLength: 600,
      runs: [
        {
          preparedStart: 0,
          preparedEnd: 600,
          source: { start: 0, end: 600, wraps: false },
          reversed: false,
        },
      ],
      features: [SOURCE_FEATURE],
    },
    {
      part: 1,
      occurrenceId: "insert-1",
      name: "39 bp insert",
      role: "insert",
      documentId: "doc-insert",
      sourceLength: INSERT_SOURCE_39.length,
      topology: "linear",
      orientation: "+",
      preparedLength: 119,
      runs: [
        { preparedStart: 0, preparedEnd: 40, source: null, reversed: false },
        {
          preparedStart: 40,
          preparedEnd: 79,
          source: { start: 0, end: 39, wraps: false },
          reversed: false,
        },
        { preparedStart: 79, preparedEnd: 119, source: null, reversed: false },
      ],
      features: [],
    },
  ];

  it("maps the kept source arc and the vector feature onto the 639 bp product", () => {
    const resolved = resolveGibsonContributions({
      contributions,
      partCount: 2,
      productLength: 639,
    });
    if (!resolved.ok) throw new Error(resolved.message);
    const outcome = composeGibsonProvenance({ resolved, parts, productLength: 639 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.parts.map((part) => part.occurrenceId)).toEqual(["vector-1", "insert-1"]);
    const vector = outcome.parts[0];
    const insert = outcome.parts[1];
    expect(vector?.featureWindow).not.toBeNull();
    expect(insert?.prepared).toEqual({ start: 40, end: 79 });
    expect(insert?.product).toEqual({ start: 600, end: 639 });
    expect(insert?.source).toEqual([
      { sourceStart: 0, sourceEnd: 39, productStart: 600, reversed: false },
    ]);
  });

  it("keeps two uses of one document as two primer occurrences", () => {
    const primerParts: readonly PrimerOccurrencePart[] = [
      {
        part: 0,
        occurrenceId: "vector-1",
        role: "vector",
        documentId: "doc-shared",
        pair: { forward: { name: "same_name" }, reverse: { name: "same_name" } },
      },
      {
        part: 1,
        occurrenceId: "insert-1",
        role: "insert",
        documentId: "doc-shared",
        pair: { forward: { name: "same_name" }, reverse: { name: "same_name" } },
      },
    ];
    const identities = gibsonPrimerIdentities(primerParts);
    expect(identities).toHaveLength(4);
    expect(identities.map((identity) => identity.productPrimerId)).toEqual([
      "gibson:vector-1:forward",
      "gibson:vector-1:reverse",
      "gibson:insert-1:forward",
      "gibson:insert-1:reverse",
    ]);
    expect(new Set(identities.map((identity) => identity.productPrimerId)).size).toBe(4);
    // Display names may collide; occurrence identity may not.
    expect(new Set(identities.map((identity) => identity.name)).size).toBe(1);
  });
});

describe("GX10: saved v1 arm settings are not reinterpreted as v2 shared junctions", () => {
  /** The settings shape a v1 (per-primer-arm) build wrote. */
  const v1Group: AssemblySettings = {
    ...DEFAULT_ASSEMBLY_SETTINGS,
    overlapMode: "length",
    fixedOverlapLength: 40,
    overlapLengthMin: 15,
    overlapLengthMax: 25,
    overlapLengthTarget: 20,
  };

  it("reads the saved 40 unchanged", () => {
    const read = readAssemblySettings(JSON.parse(JSON.stringify(v1Group)) as unknown);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.assembly.fixedOverlapLength).toBe(40);
    expect(read.assembly.overlapMode).toBe("length");
  });

  it("publishes a versioned semantics marker instead of silently relabelling 40", () => {
    const seeded = assemblyWizardSeedOf(v1Group, "gibson");
    expect(seeded.fixedOverlapLength).toBe(40);
    // A v1 saved arm is a per-primer addition. Under a v2 shared-junction
    // contract it must be migrated by name, not silently read as "shared 40".
    // GX0 froze the canonical marker spelling as `v1-arm`; the QA draft had
    // proposed `per-primer-arm`. Both name legacy per-primer arms, and the
    // invariant is that the marker is published rather than silently omitted.
    expect(seeded.overlapSemantics).toBe("v1-arm");
  });

  it("writes an accepted fixed choice back without doubling its length", () => {
    const choice: PrimerChoice = {
      ...assemblyWizardSeedOf(v1Group, "gibson"),
      amplifyVector: false,
      overlapMode: "fixed40",
      fixedOverlapLength: 40,
    };
    const written = assemblySettingsAfterAssemble(v1Group, choice);
    expect(written.fixedOverlapLength).toBe(40);
    expect(written.overlapMode).toBe("length");
  });
});
