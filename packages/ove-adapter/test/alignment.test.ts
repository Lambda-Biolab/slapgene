import type { MoleculeDocument } from "@slapgene/core";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  SANGER_ALIGNMENT_TYPE,
  alignmentRunFromTrace,
  type AlignmentRunResult,
  type TraceAlignmentFacts,
} from "../src/alignment.js";

/** A one-off reference; the projection only needs valid core DNA. */
function document(
  residues: string,
  name = "reference",
  molecule: "dna" | "rna" = "dna",
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-alignment",
    name,
    molecule,
    topology: "linear",
    residues,
  });
}

function facts(overrides: Partial<TraceAlignmentFacts> = {}): TraceAlignmentFacts {
  return {
    target: "",
    query: "",
    referenceStart: 0,
    referenceEnd: 0,
    orientation: "forward",
    trimmedStart: 0,
    trimmedEnd: 0,
    traceName: "read.ab1",
    ...overrides,
  };
}

function succeed(result: AlignmentRunResult) {
  if (!result.ok) {
    throw new Error(`expected a run, got ${result.code}: ${result.message}`);
  }
  return result.run;
}

/** 20 bp, deliberately non-repetitive so an off-by-one is visible. */
const REFERENCE = "GGGAACCCGGGTTTAAACCC";

describe("alignment run projection", () => {
  it("places a read at the start of the reference", () => {
    const run = succeed(
      alignmentRunFromTrace({
        runId: "run-start",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({
          target: "GGGAACCC",
          query: "GGGTACCC",
          referenceStart: 0,
          referenceEnd: 8,
        }),
      }),
    );

    expect(run.id).toBe("run-start");
    expect(run.name).toBe("pRef vs read.ab1");
    expect(run.alignmentType).toBe(SANGER_ALIGNMENT_TYPE);
    expect(run.alignmentTracks).toHaveLength(2);

    const [template, read] = run.alignmentTracks;
    expect(template?.alignmentData).toEqual({ sequence: REFERENCE, name: "pRef" });
    expect(read?.alignmentData).toEqual({
      sequence: "GGGTACCC------------",
      name: "read.ab1",
    });
    expect(template?.sequenceData.sequence).toBe(REFERENCE);
    expect(read?.sequenceData.sequence).toBe("GGGTACCC");
    expect(read?.sequenceData.size).toBe(8);
  });

  it("places a read in the middle with an internal gap", () => {
    const run = succeed(
      alignmentRunFromTrace({
        runId: "run-middle",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({
          target: "CCGGGTTT",
          query: "CCGG-TTT",
          referenceStart: 6,
          referenceEnd: 14,
        }),
      }),
    );
    const [template, read] = run.alignmentTracks;

    expect(template?.alignmentData.sequence).toBe(REFERENCE);
    expect(read?.alignmentData.sequence).toBe("------CCGG-TTT------");
    expect(read?.sequenceData.sequence).toBe("CCGGTTT");
    expect(read?.sequenceData.size).toBe(7);
    // Every gapped row shares one length, the reference's own.
    expect(read?.alignmentData.sequence).toHaveLength(REFERENCE.length);
    expect(template?.alignmentData.sequence).toHaveLength(REFERENCE.length);
  });

  it("places a read at the end of the reference", () => {
    const run = succeed(
      alignmentRunFromTrace({
        runId: "run-end",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({
          target: "TTAAACCC",
          query: "TTAAGCCC",
          referenceStart: 12,
          referenceEnd: 20,
        }),
      }),
    );
    const [template, read] = run.alignmentTracks;

    expect(template?.alignmentData.sequence).toBe(REFERENCE);
    expect(read?.alignmentData.sequence).toBe("------------TTAAGCCC");
    expect(read?.sequenceData.sequence).toBe("TTAAGCCC");
  });

  it("keeps the oriented reverse-complement read and marks it", () => {
    // The renderer aligns both orientations and hands over the winner already
    // oriented; the projection must not reverse anything again.
    const run = succeed(
      alignmentRunFromTrace({
        runId: "run-reverse",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({
          target: "GGGAACCC",
          query: "GGGTTCCC",
          referenceStart: 0,
          referenceEnd: 8,
          orientation: "reverse-complement",
        }),
      }),
    );
    const read = run.alignmentTracks[1];
    expect(read?.isReversed).toBe(true);
    expect(read?.sequenceData.sequence).toBe("GGGTTCCC");
  });

  it("marks a run whose read ends were trimmed", () => {
    const run = succeed(
      alignmentRunFromTrace({
        runId: "run-trimmed",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({
          target: "GGGAACCC",
          query: "GGGAACCC",
          referenceStart: 0,
          referenceEnd: 8,
          trimmedStart: 3,
          trimmedEnd: 4,
        }),
      }),
    );
    expect(run.alignmentTracks[1]?.wasTrimmed).toBe(true);
    expect(run.alignmentTracks[1]?.isReversed).toBeUndefined();
  });

  it("keeps the reference's projected features and identity", () => {
    const raw: unknown = JSON.parse(
      readFileSync(
        new URL("../../core/test/fixtures/annotated-circular.document.json", import.meta.url),
        "utf8",
      ),
    );
    const reference = raw as MoleculeDocument;
    const run = succeed(
      alignmentRunFromTrace({
        runId: "run-fixture",
        reference,
        surfaceId: "surface-fixture",
        trace: facts({
          target: reference.residues.slice(100, 130),
          query: reference.residues.slice(100, 130),
          referenceStart: 100,
          referenceEnd: 130,
        }),
      }),
    );
    const template = run.alignmentTracks[0];
    expect(template?.sequenceData.id).toBe(reference.documentId);
    expect(template?.sequenceData.name).toBe(reference.name);
    expect(template?.sequenceData.features.map((feature) => feature.id)).toEqual([
      "feat-cds-circular",
      "feat-origin-spanner",
      "feat-reverse-joined",
    ]);
    expect(template?.alignmentData.sequence).toBe(reference.residues);
  });

  it("refuses a non-DNA reference by name", () => {
    const result = alignmentRunFromTrace({
      runId: "run-rna",
      reference: document("ACGU", "rna-ref", "rna"),
      surfaceId: "surface-a",
      trace: facts({ target: "ACGU", query: "ACGU", referenceEnd: 4 }),
    });
    expect(result).toMatchObject({
      ok: false,
      code: "adapter.alignment-unsupported-molecule",
    });
  });

  it("refuses an empty reference, an empty read and an empty run id", () => {
    expect(
      alignmentRunFromTrace({
        runId: "run-empty",
        reference: document("", "empty"),
        surfaceId: "surface-a",
        trace: facts(),
      }),
    ).toMatchObject({ ok: false, code: "adapter.alignment-empty-reference" });

    expect(
      alignmentRunFromTrace({
        runId: "run-empty-read",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({ target: "------", query: "------", referenceStart: 0, referenceEnd: 6 }),
      }),
    ).toMatchObject({ ok: false, code: "adapter.alignment-empty-read" });

    expect(
      alignmentRunFromTrace({
        runId: " ",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({ target: "GGG", query: "GGG", referenceEnd: 3 }),
      }),
    ).toMatchObject({ ok: false, code: "adapter.alignment-invalid-run-id" });
  });

  it("refuses mismatched columns and a region outside the reference", () => {
    expect(
      alignmentRunFromTrace({
        runId: "run-columns",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({ target: "GGGAACCC", query: "GGG", referenceEnd: 8 }),
      }),
    ).toMatchObject({ ok: false, code: "adapter.alignment-column-mismatch" });

    expect(
      alignmentRunFromTrace({
        runId: "run-bounds",
        reference: document(REFERENCE, "pRef"),
        surfaceId: "surface-a",
        trace: facts({
          target: REFERENCE.slice(18),
          query: REFERENCE.slice(18),
          referenceStart: 18,
          referenceEnd: 22,
        }),
      }),
    ).toMatchObject({ ok: false, code: "adapter.alignment-region-out-of-bounds" });
  });

  it("refuses an alignment produced against a different sequence", () => {
    const result = alignmentRunFromTrace({
      runId: "run-wrong-reference",
      reference: document(REFERENCE, "pRef"),
      surfaceId: "surface-a",
      trace: facts({
        target: "TTTTTTTT",
        query: "TTTTTTTT",
        referenceStart: 0,
        referenceEnd: 8,
      }),
    });
    expect(result).toMatchObject({ ok: false, code: "adapter.alignment-reference-mismatch" });
  });

  it("computes no alignment: the projection module imports no aligner", () => {
    const source = readFileSync(new URL("../src/alignment.ts", import.meta.url), "utf8");
    // Identifiers, with call syntax, so the interface's own "orientation"
    // literal and the prose explaining the boundary do not trip the scan.
    for (const forbidden of [
      "alignPair(",
      "alignTraceToReference(",
      "createSlapGeneScienceEngine(",
    ]) {
      expect(source).not.toContain(forbidden);
    }
    const modules = [...source.matchAll(/from\s+"([^"]+)"/gu)].map((match) => match[1] ?? "");
    expect(modules.length).toBeGreaterThan(0);
    expect(
      modules.every(
        (module) => module === "./projection.js" || module.startsWith("@slapgene/core"),
      ),
    ).toBe(true);
  });
});
