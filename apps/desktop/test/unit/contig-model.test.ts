import type { MoleculeDocument } from "@slapgene/core";
import { reverseComplementResidues } from "@slapgene/core";
import { createSlapGeneScienceEngine, type Trace } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  CONTIG_MAX_READS,
  CONTIG_TRACK_COLUMNS,
  admitRead,
  alignReadToReference,
  buildContigColumns,
  buildContigTrack,
  clampPosition,
  consensusForColumn,
  coveragePoints,
  formatIdentity,
  placementFromAlignment,
  positionAtFraction,
  stepPosition,
  describeTrimming,
  type ContigPlacement,
} from "../../src/renderer/src/contig-model";

const ENGINE = createSlapGeneScienceEngine();

const METADATA = {
  version: "1",
  sampleName: "synthetic",
  dyeSet: "",
  machineModel: "",
  baseOrder: "GATC",
  comment: "",
} as const;

function trace(overrides: Partial<Trace> = {}): Trace {
  const baseCalls = overrides.baseCalls ?? "ACGTACGTACGTACGTACGTACGTACGTAC";
  return {
    format: "abi",
    name: "synthetic.ab1",
    baseCalls,
    positions: [],
    quality: new Array<number>(baseCalls.length).fill(200),
    channels: { A: [], C: [], G: [], T: [] },
    sampleCount: baseCalls.length * 10,
    metadata: METADATA,
    ...overrides,
  };
}

function dnaDocument(residues: string, name = "reference"): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-contig",
    revision: 0,
    name,
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
  };
}

function placement(start: number, bases: readonly (string | null)[]): ContigPlacement {
  return { referenceStart: start, bases };
}

describe("contig read trimming", () => {
  it("trims floor-quality bases from both ends", () => {
    const read = trace({
      baseCalls: "ACGTACGTACGTACGTACGTACGTACGTAC",
      quality: [
        0, 0, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200,
        200, 200, 200, 200, 200, 200, 200, 200, 0, 0, 0,
      ],
    });
    const trimmed = describeTrimming(read);
    expect(trimmed.trimmed).toBe(true);
    expect(trimmed.trimStart).toBe(2);
    expect(trimmed.trimEnd).toBe(3);
    expect(trimmed.totalBases).toBe(30);
    expect(trimmed.trimmedBases).toBe(25);
    expect(trimmed.baseCalls).toBe("GTACGTACGTACGTACGTACGTACG");
  });

  it("leaves a read whole when the format reports no quality", () => {
    const read = trace({ quality: [] });
    const trimmed = describeTrimming(read);
    expect(trimmed.trimmed).toBe(false);
    expect(trimmed.qualityReported).toBe(false);
    expect(trimmed.trimmedBases).toBe(read.baseCalls.length);
    expect(trimmed.note).toContain("no quality");
  });

  it("trims below the alignment minimum and leaves the refusal to the caller", () => {
    const read = trace({
      baseCalls: "ACGTACGTACGTACGTACGTACGT",
      quality: [0, 0, 0, 0, 0, 200, 200, 200, 200, 200, 200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    });
    const trimmed = describeTrimming(read);
    expect(trimmed.trimmed).toBe(true);
    expect(trimmed.trimmedBases).toBe(6);
    expect(trimmed.trimStart).toBe(5);
    expect(trimmed.trimEnd).toBe(13);
  });

  it("keeps a base exactly at the confidence cutoff", () => {
    const read = trace({
      baseCalls: "ACGTACGTACGTACGTACGTACGTAC",
      quality: [
        0, 0, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20,
        20, 19, 19,
      ],
    });
    const trimmed = describeTrimming(read);
    expect(trimmed.trimmed).toBe(true);
    expect(trimmed.trimStart).toBe(2);
    expect(trimmed.trimEnd).toBe(2);
    expect(trimmed.trimmedBases).toBe(22);
  });

  it("is a no-op for a fully confident read", () => {
    const trimmed = describeTrimming(trace());
    expect(trimmed.trimmed).toBe(false);
    expect(trimmed.trimStart).toBe(0);
    expect(trimmed.trimEnd).toBe(0);
    expect(trimmed.note).toBeNull();
  });
});

describe("contig read cap", () => {
  it("admits reads up to the held cap and names the refused file", () => {
    for (let count = 0; count < CONTIG_MAX_READS; count += 1) {
      expect(admitRead(count, `read-${String(count)}.ab1`)).toEqual({ ok: true, message: "" });
    }
    const refused = admitRead(CONTIG_MAX_READS, "ninth.ab1");
    expect(refused.ok).toBe(false);
    expect(refused.message).toContain("ninth.ab1");
    expect(refused.message).toContain(String(CONTIG_MAX_READS));
  });
});

describe("contig consensus arithmetic", () => {
  it("reports nothing for an uncovered column", () => {
    const column = consensusForColumn(4, "G", []);
    expect(column.coverage).toBe(0);
    expect(column.consensus).toBeNull();
    expect(column.flagged).toBe(false);
    expect(column.counts).toEqual({ A: 0, C: 0, G: 0, T: 0, other: 0 });
  });

  it("reports one read's base as the consensus and flags a reference mismatch", () => {
    const matching = consensusForColumn(0, "A", ["A"]);
    expect(matching.consensus).toBe("A");
    expect(matching.flagged).toBe(false);
    const mismatching = consensusForColumn(0, "G", ["A"]);
    expect(mismatching.consensus).toBe("A");
    expect(mismatching.referenceMismatch).toBe(true);
    expect(mismatching.flagged).toBe(true);
  });

  it("counts all four bases and reports a tie without inventing an allele", () => {
    const column = consensusForColumn(0, "T", ["T", "G", "C", "A"]);
    expect(column.coverage).toBe(4);
    expect(column.counts).toEqual({ A: 1, C: 1, G: 1, T: 1, other: 0 });
    expect(column.tied).toBe(true);
    expect(column.tiedBases).toEqual(["A", "C", "G", "T"]);
    expect(column.consensus).toBe("A");
    expect(column.readDisagreement).toBe(true);
    expect(column.flagged).toBe(true);
  });

  it("keeps the plurality base when the tie is broken by count", () => {
    const column = consensusForColumn(0, "A", ["A", "A", "T"]);
    expect(column.consensus).toBe("A");
    expect(column.tied).toBe(false);
    expect(column.readDisagreement).toBe(true);
    expect(column.referenceMismatch).toBe(false);
    expect(column.flagged).toBe(true);
  });

  it("reports a two-base tie in the stated A, C, G, T order", () => {
    const column = consensusForColumn(0, "G", ["T", "A"]);
    expect(column.tied).toBe(true);
    expect(column.tiedBases).toEqual(["A", "T"]);
    expect(column.consensus).toBe("A");
  });

  it("does not treat a gapped read as a base", () => {
    const column = consensusForColumn(0, "A", ["A", null]);
    expect(column.coverage).toBe(1);
    expect(column.consensus).toBe("A");
    expect(column.readDisagreement).toBe(false);
  });

  it("falls back to the ambiguous base the caller emitted", () => {
    const column = consensusForColumn(0, "A", ["N", "N"]);
    expect(column.counts.other).toBe(2);
    expect(column.consensus).toBe("N");
    expect(column.referenceMismatch).toBe(true);
    expect(column.flagged).toBe(true);
  });
});

describe("contig placement arithmetic", () => {
  it("projects placements onto the reference and leaves the uncovered gap empty", () => {
    const reference = "ACGTACGTAC";
    const assembly = buildContigColumns(reference, [
      placement(0, ["A", "C", "G"]),
      placement(7, ["A", "C", "G"]),
    ]);
    expect(assembly.columns).toHaveLength(reference.length);
    expect(assembly.coveredPositions).toBe(6);
    expect(assembly.coveredFraction).toBeCloseTo(0.6, 12);
    expect(assembly.maxCoverage).toBe(1);
    expect(assembly.columns[3]?.consensus).toBeNull();
    expect(assembly.columns[3]?.coverage).toBe(0);
    expect(assembly.columns[0]?.consensus).toBe("A");
    expect(assembly.columns[9]?.consensus).toBe("G");
  });

  it("reports overlap, the covered fraction and every flagged position", () => {
    const assembly = buildContigColumns("ACGT", [
      placement(0, ["A", "T", "G", "T"]),
      placement(0, ["A", "C", "A", "T"]),
    ]);
    expect(assembly.maxCoverage).toBe(2);
    expect(assembly.coveredFraction).toBe(1);
    expect(assembly.columns[1]).toMatchObject({ coverage: 2, consensus: "C", flagged: true });
    expect(assembly.columns[2]).toMatchObject({ coverage: 2, consensus: "A", flagged: true });
    expect(assembly.columns[0]?.flagged).toBe(false);
    expect(assembly.columns[3]?.flagged).toBe(false);
    expect(assembly.flaggedPositions).toBe(2);
  });

  it("ignores a placement that runs past the reference end", () => {
    const assembly = buildContigColumns("AC", [placement(1, ["C", "G", "T"])]);
    expect(assembly.columns).toHaveLength(2);
    expect(assembly.coveredPositions).toBe(1);
    expect(assembly.maxCoverage).toBe(1);
  });

  it("has no coverage for an empty read list", () => {
    const assembly = buildContigColumns("ACGT", []);
    expect(assembly.coveredPositions).toBe(0);
    expect(assembly.coveredFraction).toBe(0);
    expect(assembly.maxCoverage).toBe(0);
    expect(assembly.columns.every((column) => column.consensus === null)).toBe(true);
  });
});

describe("contig track bucketing", () => {
  it("keeps one bucket per position on a short reference", () => {
    const assembly = buildContigColumns("ACGT", [placement(0, ["A", "C", "G", "T"])]);
    const track = buildContigTrack(assembly.columns);
    expect(track).toHaveLength(4);
    expect(track[0]).toEqual({ start: 0, end: 1, maxCoverage: 1, covered: 1, flagged: 0 });
  });

  it("bounds a long reference to the declared bucket count without gaps", () => {
    const reference = "ACGT".repeat(672).slice(0, 2686);
    const assembly = buildContigColumns(reference, [placement(0, [...reference])]);
    const track = buildContigTrack(assembly.columns);
    expect(track).toHaveLength(CONTIG_TRACK_COLUMNS);
    expect(track[0]?.start).toBe(0);
    expect(track[track.length - 1]?.end).toBe(reference.length);
    for (let index = 1; index < track.length; index += 1) {
      expect(track[index]?.start).toBe(track[index - 1]?.end);
    }
    expect(track[0]?.maxCoverage).toBe(1);
  });
});

describe("contig coverage polyline", () => {
  it("has one point per bucket and stays inside the plot", () => {
    const assembly = buildContigColumns("ACGTAC", [
      placement(0, ["A", "C", "G", "T"]),
      placement(1, ["C", "G", "T", "A"]),
    ]);
    const track = buildContigTrack(assembly.columns);
    const points = coveragePoints(track, 6, 2, 600, 60);
    const parsed = points.split(" ").map((point) => point.split(",").map(Number));
    expect(parsed).toHaveLength(6);
    for (const [x, y] of parsed) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(600);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(60);
    }
    expect(coveragePoints([], 0, 0)).toBe("");
  });
});

describe("contig navigation", () => {
  it("clamps, steps and maps a pointer fraction to a reference position", () => {
    expect(clampPosition(-5, 100)).toBe(0);
    expect(clampPosition(500, 100)).toBe(99);
    expect(clampPosition(Number.NaN, 100)).toBe(0);
    expect(clampPosition(1, 0)).toBe(0);
    expect(stepPosition(0, -1, 100)).toBe(0);
    expect(stepPosition(0, 5, 100)).toBe(5);
    expect(stepPosition(99, 1, 100)).toBe(99);
    expect(positionAtFraction(0, 100)).toBe(0);
    expect(positionAtFraction(0.5, 100)).toBe(50);
    expect(positionAtFraction(1, 100)).toBe(99);
    expect(positionAtFraction(2, 100)).toBe(99);
  });
});

describe("contig block placement", () => {
  it("maps gapped strings to reference coordinates without inventing a base", () => {
    const found = placementFromAlignment("AACGT", {
      target: "AC-GT",
      query: "ACGGT",
      referenceStart: 1,
    });
    expect(found).toEqual({ referenceStart: 1, bases: ["A", "C", "G", "T"] });
    const deletion = placementFromAlignment("AACGGT", {
      target: "ACGGT",
      query: "AC-GT",
      referenceStart: 1,
    });
    expect(deletion).toEqual({ referenceStart: 1, bases: ["A", "C", null, "G", "T"] });
  });

  it("keeps the coordinate the operation reported instead of searching again", () => {
    const repeated = placementFromAlignment("ACGTACGT", {
      target: "ACG",
      query: "ACG",
      referenceStart: 4,
    });
    expect(repeated?.referenceStart).toBe(4);
  });

  it("refuses a coordinate that does not describe the reference", () => {
    // The operation falls back to 0 when its aligned segment is absent, which
    // must not become coverage drawn at a guessed position.
    expect(
      placementFromAlignment("ACGT", { target: "TTT", query: "TTT", referenceStart: 0 }),
    ).toBeNull();
    expect(
      placementFromAlignment("ACGT", { target: "ACG", query: "ACG", referenceStart: 1 }),
    ).toBeNull();
    expect(placementFromAlignment("ACGT", { target: "", query: "", referenceStart: 0 })).toBeNull();
  });
});

describe("contig read alignment", () => {
  it("aligns a forward read and places it on the reference", async () => {
    const reference = "TTGACAATAGTACCTGATCGTAGCTAGGCTAACGTAGCTAGCAT";
    const read = reference.slice(4, 36);
    const outcome = await alignReadToReference(
      ENGINE,
      trace({ baseCalls: read }),
      dnaDocument(reference),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.orientation).toBe("forward");
    expect(outcome.identity).toBe(1);
    expect(outcome.referenceStart).toBe(4);
    expect(outcome.referenceEnd).toBe(36);
    expect(outcome.trimming.trimmed).toBe(false);
    expect(formatIdentity(outcome.identity)).toBe("100.0%");
  });

  it("reverse-complements a read that only matches on the other strand", async () => {
    const reference = "TTGACAATAGTACCTGATCGTAGCTAGGCTAACGTAGCTAGCAT";
    const segment = reference.slice(5, 35);
    const read = reverseComplementResidues(segment, "dna");
    const outcome = await alignReadToReference(
      ENGINE,
      trace({ baseCalls: read }),
      dnaDocument(reference),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.orientation).toBe("reverse-complement");
    expect(outcome.identity).toBe(1);
    expect(outcome.referenceStart).toBe(5);
  });

  it("refuses a read below the alignment minimum with the shared code", async () => {
    const outcome = await alignReadToReference(
      ENGINE,
      trace({ baseCalls: "ACGTACGTAC" }),
      dnaDocument("ACGT".repeat(20)),
    );
    expect(outcome).toMatchObject({ ok: false, code: "trace.too-short-to-align" });
    if (outcome.ok) return;
    expect(outcome.message).toContain("this one has 10");
  });

  it("refuses an all-floor-quality read by name with its trim counts", async () => {
    const read = trace({
      baseCalls: "ACGTACGTACGTACGTACGTACGTACGTAC",
      quality: new Array<number>(30).fill(0),
    });
    const outcome = await alignReadToReference(ENGINE, read, dnaDocument("ACGT".repeat(20)));
    expect(outcome).toMatchObject({ ok: false, code: "trace.too-short-after-trim" });
    if (outcome.ok) return;
    expect(outcome.message).toContain("removed 30 leading and 0 trailing");
  });

  it("passes the reference guards through by name", async () => {
    const read = trace({ baseCalls: "ACGTACGTACGTACGTACGTACGTACGTAC" });
    const protein = await alignReadToReference(ENGINE, read, {
      ...dnaDocument("ACGT"),
      molecule: "protein",
    });
    expect(protein).toMatchObject({ ok: false, code: "trace.alignment-unsupported-molecule" });
  });
});
