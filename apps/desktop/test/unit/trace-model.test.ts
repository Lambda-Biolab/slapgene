import type { MoleculeDocument } from "@slapgene/core";
import { createSlapGeneScienceEngine, reverseComplement, type Trace } from "@slapgene/science";
import { describe, expect, it } from "vitest";
import {
  TRACE_CIRCULAR_GAP_MIN,
  TRACE_PLOT_WIDTH,
  TRACE_QUALITY_MAX,
  TRACE_TRIM_QUALITY_THRESHOLD,
  TRACE_WINDOW_MIN,
  alignTraceToReference,
  alignmentMismatches,
  baseSamplePositions,
  buildTraceWindow,
  channelMaximum,
  channelPoints,
  circularOriginWarning,
  clampTraceWindow,
  loadTrace,
  moveTraceWindow,
  nearestBaseIndex,
  qualityShade,
  traceReadout,
  trimTraceEnds,
  type TraceAlignment,
} from "../../src/renderer/src/trace-model";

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
  return {
    format: "abi",
    name: "synthetic.ab1",
    baseCalls: "ACGT",
    positions: [0, 100, 200, 300],
    quality: [0, 51, 255, 128],
    channels: {
      A: [0, 100, 0, 0],
      C: [0, 50, 0, 0],
      G: [0, 200, 0, 0],
      T: [0, 25, 0, 0],
    },
    sampleCount: 400,
    metadata: METADATA,
    ...overrides,
  };
}

function dnaDocument(residues: string, name = "reference"): MoleculeDocument {
  return {
    schemaVersion: 1,
    documentId: "doc-trace",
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

describe("trace windowing", () => {
  it("clamps the window to the samples and a minimum span", () => {
    const value = trace();
    expect(clampTraceWindow(value, 0, 1000)).toEqual({
      startSample: 0,
      endSample: 400,
      span: 400,
    });
    expect(clampTraceWindow(value, 350, 1000)).toEqual({
      startSample: 0,
      endSample: 400,
      span: 400,
    });
    expect(clampTraceWindow(value, 0, 10)).toEqual({
      startSample: 0,
      endSample: TRACE_WINDOW_MIN,
      span: TRACE_WINDOW_MIN,
    });
    expect(clampTraceWindow(trace({ sampleCount: 0 }), 0, 1000)).toEqual({
      startSample: 0,
      endSample: 0,
      span: 0,
    });
  });

  it("steps one span at a time and stops at the edges", () => {
    const value = trace({ sampleCount: 1000 });
    expect(moveTraceWindow(value, 0, 400, 1)).toBe(400);
    expect(moveTraceWindow(value, 400, 400, 1)).toBe(600);
    expect(moveTraceWindow(value, 600, 400, 1)).toBe(600);
    expect(moveTraceWindow(value, 0, 400, -1)).toBe(0);
    expect(moveTraceWindow(value, 400, 400, -1)).toBe(0);
  });

  it("clamps the final window of a non-multiple trace to the last sample", () => {
    const value = trace({
      sampleCount: 15920,
      baseCalls: "AC",
      positions: [0, 15918],
      quality: [1, 2],
      channels: {
        A: new Array<number>(15920).fill(0),
        C: new Array<number>(15920).fill(0),
        G: new Array<number>(15920).fill(0),
        T: new Array<number>(15920).fill(0),
      },
    });
    let start = 0;
    for (let step = 0; step < 40; step += 1) {
      const next = moveTraceWindow(value, start, 1000, 1);
      if (next === start) break;
      start = next;
    }
    expect(start).toBe(14920);
    const window = buildTraceWindow(value, start, 1000, 900, 100);
    expect(window).toMatchObject({ startSample: 14920, endSample: 15920, span: 1000 });
    expect(window.bases.map((mark) => mark.index)).toEqual([1]);
    expect(window.firstBaseIndex).toBe(1);
    expect(window.lastBaseIndex).toBe(1);
  });

  it("renders a trace shorter than the window without a zero span", () => {
    const value = trace();
    const window = buildTraceWindow(value, 0, 1000, 900, 100);
    expect(window).toMatchObject({ startSample: 0, endSample: 400, span: 400 });
    expect(window.bases).toHaveLength(4);
    for (const mark of window.bases) expect(Number.isFinite(mark.x)).toBe(true);
    for (const channel of window.channels) {
      expect(channel.points).not.toBe("");
      expect(channel.points).not.toContain("NaN");
    }
    expect(moveTraceWindow(value, 0, 1000, 1)).toBe(0);
  });

  it("lists only the bases inside the window with their sample x", () => {
    const window = buildTraceWindow(trace(), 100, 200, 900, 100);
    expect(window.bases).toHaveLength(2);
    expect(window.bases[0]).toMatchObject({ index: 1, base: "C", sample: 100, x: 0 });
    expect(window.bases[1]).toMatchObject({ index: 2, base: "G", sample: 200, x: 450 });
    expect(window.firstBaseIndex).toBe(1);
    expect(window.lastBaseIndex).toBe(2);
    expect(window.totalSamples).toBe(400);
  });

  it("places the first and last base at the plot edges for the full trace", () => {
    const window = buildTraceWindow(trace(), 0, 400, 900, 100);
    expect(window.bases.map((mark) => mark.x)).toEqual([0, 225, 450, 675]);
    expect(window.bases.map((mark) => mark.base)).toEqual(["A", "C", "G", "T"]);
  });

  it("falls back to an even spread when the format carries no positions", () => {
    const value = trace({ baseCalls: "ACG", positions: [], quality: [], sampleCount: 5 });
    expect(baseSamplePositions(value)).toEqual([0, 2, 4]);
    expect(baseSamplePositions(trace({ baseCalls: "A", positions: [], sampleCount: 5 }))).toEqual([
      0,
    ]);
  });
});

describe("trace channel scaling", () => {
  it("uses one global maximum for all four channels", () => {
    expect(channelMaximum(trace())).toBe(200);
  });

  it("maps the maximum to the top and zero to the baseline", () => {
    const window = clampTraceWindow(trace(), 0, 400);
    const points = channelPoints(trace(), "G", window, 200, 400, 100).split(" ");
    expect(points[0]).toBe("0,100");
    expect(points[1]).toBe("1,0");
    expect(points[2]).toBe("2,100");
  });

  it("keeps the baseline flat when every sample is zero", () => {
    const flat = trace({
      channels: { A: [0, 0], C: [0, 0], G: [0, 0], T: [0, 0] },
      sampleCount: 2,
      positions: [0, 1],
      baseCalls: "AC",
    });
    expect(channelPoints(flat, "A", clampTraceWindow(flat, 0, 400), 0, 400, 100)).toBe(
      "0,100 200,100",
    );
  });

  it("returns no points for an empty window", () => {
    expect(
      channelPoints(
        trace({ sampleCount: 0 }),
        "A",
        clampTraceWindow(trace({ sampleCount: 0 }), 0, 10),
        0,
      ),
    ).toBe("");
  });
});

describe("trace quality mapping", () => {
  it("maps bytes to a bounded 0-1 shading fraction", () => {
    expect(qualityShade(0)).toBe(0);
    expect(qualityShade(51)).toBe(0.2);
    expect(qualityShade(TRACE_QUALITY_MAX)).toBe(1);
    expect(qualityShade(400)).toBe(1);
    expect(qualityShade(Number.NaN)).toBe(0);
  });

  it("marks only bases whose quality is reported", () => {
    const window = buildTraceWindow(trace(), 0, 400, 900, 100);
    expect(window.quality.map((mark) => [mark.index, mark.shade])).toEqual([
      [0, 0],
      [1, 0.2],
      [2, 1],
      [3, 128 / 255],
    ]);
    const noQuality = buildTraceWindow(trace({ quality: [] }), 0, 400);
    expect(noQuality.quality).toHaveLength(0);
  });
});

describe("trace base readout", () => {
  it("finds the nearest base to a sample position", () => {
    expect(nearestBaseIndex(trace(), 140)).toBe(1);
    expect(nearestBaseIndex(trace(), 220)).toBe(2);
    expect(nearestBaseIndex(trace({ baseCalls: "", positions: [], sampleCount: 0 }), 10)).toBe(
      null,
    );
  });

  it("reads the base, sample and quality without inventing one", () => {
    expect(traceReadout(trace(), 2)).toMatchObject({
      index: 2,
      base: "G",
      sample: 200,
      quality: 255,
      text: "Base 3 · G · sample 200 · quality 255",
    });
    expect(traceReadout(trace({ quality: [] }), 1)?.text).toBe(
      "Base 2 · C · sample 100 · quality not reported",
    );
    expect(traceReadout(trace(), 9)).toBeNull();
  });
});

describe("trace loading", () => {
  it("keeps the science reader's named code for a malformed file", () => {
    const malformed = loadTrace("broken.ab1", btoa("not a trace"));
    expect(malformed.ok).toBe(false);
    if (malformed.ok) return;
    expect(malformed.code).toBe("science.trace.unknown-format");
  });

  it("reports an empty file and an invalid payload by name", () => {
    expect(loadTrace("empty.ab1", "")).toMatchObject({
      ok: false,
      code: "science.trace.empty-input",
    });
    expect(loadTrace("bad.ab1", "!!!")).toMatchObject({
      ok: false,
      code: "science.trace.invalid-base64",
    });
  });
});

describe("trace reference alignment", () => {
  it("extracts mismatches by column and skips gap columns", () => {
    expect(alignmentMismatches("ACGT-", "ACGA")).toEqual([
      { column: 3, referenceBase: "T", readBase: "A", referenceIndex: 3, readIndex: 3 },
    ]);
    expect(alignmentMismatches("ACG", "ACGT")).toEqual([]);
  });

  it("aligns an identical reference through the science operation", async () => {
    const read = "ACGTACGTACGTACGTACGTACGTACGTAC";
    const outcome = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: read, positions: [], quality: [] }),
      dnaDocument(read, "identical"),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.alignment.identity).toBe(1);
    expect(outcome.alignment.orientation).toBe("forward");
    expect(outcome.alignment.referenceName).toBe("identical");
    expect(outcome.alignment.traceName).toBe("synthetic.ab1");
    expect(outcome.alignment.referenceSpan).toBe(read.length);
    expect(outcome.alignment.readSpan).toBe(read.length);
    expect(outcome.alignment.mismatches).toEqual([]);
  });

  it("reports identity, span and a visible mismatch for a one-base difference", async () => {
    const reference = "ACGTACGTACGTACGTACGTACGTACGTAC";
    const read = `${reference.slice(0, 14)}A${reference.slice(15)}`;
    const outcome = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: read, positions: [], quality: [] }),
      dnaDocument(reference),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.alignment.identity).toBeCloseTo(29 / 30, 12);
    expect(outcome.alignment.mismatches).toHaveLength(1);
    expect(outcome.alignment.mismatches[0]).toMatchObject({
      referenceBase: "G",
      readBase: "A",
    });
  });

  it("refuses a trace too short to align by name", async () => {
    const outcome = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: "ACGT", positions: [], quality: [] }),
      dnaDocument("ACGTACGTACGTACGTACGTACGTACGTAC"),
    );
    expect(outcome).toMatchObject({ ok: false, code: "trace.too-short-to-align" });
  });

  it("refuses a non-DNA or empty reference by name", async () => {
    const read = "ACGTACGTACGTACGTACGTACGTACGTAC";
    const protein = dnaDocument("ACGT", "protein");
    const outcome = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: read, positions: [], quality: [] }),
      { ...protein, molecule: "protein" },
    );
    expect(outcome).toMatchObject({ ok: false, code: "trace.alignment-unsupported-molecule" });
    const empty = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: read, positions: [], quality: [] }),
      dnaDocument("", "empty"),
    );
    expect(empty).toMatchObject({ ok: false, code: "trace.alignment-empty-reference" });
  });
});

describe("trace quality trimming", () => {
  function readTrace(baseCalls: string, quality: readonly number[]): Trace {
    return trace({ baseCalls, quality, positions: [], sampleCount: baseCalls.length });
  }

  it("trims leading and trailing bytes below the threshold and keeps the rest", () => {
    const read = "A".repeat(30);
    const value = readTrace(read, [0, 0, ...new Array<number>(27).fill(40), 0]);
    expect(trimTraceEnds(value)).toEqual({
      residues: "A".repeat(27),
      trimmedStart: 2,
      trimmedEnd: 1,
      length: 27,
      qualityReported: true,
    });
  });

  it("keeps a byte exactly at the threshold and trims one below it", () => {
    const read = "A".repeat(30);
    const atThreshold = readTrace(read, [
      TRACE_TRIM_QUALITY_THRESHOLD,
      ...new Array<number>(29).fill(40),
    ]);
    expect(trimTraceEnds(atThreshold).trimmedStart).toBe(0);
    const below = readTrace(read, [
      TRACE_TRIM_QUALITY_THRESHOLD - 1,
      ...new Array<number>(29).fill(40),
    ]);
    expect(trimTraceEnds(below)).toMatchObject({ trimmedStart: 1, trimmedEnd: 0, length: 29 });
  });

  it("trims an all-low-quality read to empty rather than keeping a low-quality base", () => {
    const read = "A".repeat(30);
    const value = readTrace(read, new Array<number>(read.length).fill(0));
    expect(trimTraceEnds(value)).toMatchObject({
      residues: "",
      trimmedStart: 30,
      trimmedEnd: 0,
      length: 0,
      qualityReported: true,
    });
  });

  it("does not trim when the trace carries no per-base quality", () => {
    const read = "A".repeat(30);
    const value = readTrace(read, []);
    expect(trimTraceEnds(value)).toMatchObject({
      residues: value.baseCalls,
      trimmedStart: 0,
      trimmedEnd: 0,
      length: 30,
      qualityReported: false,
    });
  });

  it("aligns a trace that keeps exactly the minimum after trimming", async () => {
    const trimmedRead = "ACGTACGTACGTACGTACGT";
    const value = readTrace(`AA${trimmedRead}CC`, [1, 1, ...new Array<number>(20).fill(40), 1, 1]);
    const outcome = await alignTraceToReference(ENGINE, value, dnaDocument(trimmedRead, "trimmed"));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.alignment).toMatchObject({
      trimmedStart: 2,
      trimmedEnd: 2,
      readLength: 20,
      orientation: "forward",
      identity: 1,
    });
  });

  it("refuses an all-low-quality trace after trimming by name, and aligns it when trimming is off", async () => {
    const read = "AC".repeat(15);
    const value = readTrace(read, new Array<number>(read.length).fill(0));
    const refused = await alignTraceToReference(ENGINE, value, dnaDocument(read));
    expect(refused).toMatchObject({ ok: false, code: "trace.too-short-after-trim" });
    if (refused.ok) return;
    expect(refused.message).toContain("30 leading and 0 trailing");
    const untrimmed = await alignTraceToReference(ENGINE, value, dnaDocument(read), {
      trim: false,
    });
    expect(untrimmed.ok).toBe(true);
    if (!untrimmed.ok) return;
    expect(untrimmed.alignment).toMatchObject({ trimmedStart: 0, trimmedEnd: 0, identity: 1 });
  });
});

describe("trace alignment orientation", () => {
  const REFERENCE = "ACGTTGCAGATCCGTAGCTAGGCATCGATCGA";

  it("chooses the reverse complement when it is the better alignment", async () => {
    const orientationRead = reverseComplement(REFERENCE);
    const outcome = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: orientationRead, positions: [], quality: [] }),
      dnaDocument(REFERENCE),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.alignment.orientation).toBe("reverse-complement");
    expect(outcome.alignment.identity).toBe(1);
    expect(outcome.alignment.mismatches).toEqual([]);
  });

  it("reports an oriented mismatch against the reverse-complemented read", async () => {
    const traceRead = reverseComplement(REFERENCE);
    const mutatedRead = `${traceRead.slice(0, 16)}C${traceRead.slice(17)}`;
    const orientedRead = reverseComplement(mutatedRead);
    const outcome = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: mutatedRead, positions: [], quality: [] }),
      dnaDocument(REFERENCE),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.alignment.orientation).toBe("reverse-complement");
    expect(outcome.alignment.mismatches).toHaveLength(1);
    const mismatch = outcome.alignment.mismatches[0];
    if (mismatch === undefined) return;
    expect(mismatch.referenceBase).toBe(REFERENCE.charAt(mismatch.referenceIndex));
    expect(mismatch.readBase).toBe(orientedRead.charAt(mismatch.readIndex));
    expect(mismatch.referenceBase).not.toBe(mismatch.readBase);
    expect(mismatch.referenceIndex).toBe(15);
    expect(mismatch.readIndex).toBe(15);
  });

  it("keeps forward when the read and its reverse complement score equally", async () => {
    const palindrome = "ACGT".repeat(8);
    expect(reverseComplement(palindrome)).toBe(palindrome);
    const outcome = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: palindrome, positions: [], quality: [] }),
      dnaDocument(palindrome),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.alignment.orientation).toBe("forward");
    expect(outcome.alignment.identity).toBe(1);
  });
});

describe("circular-origin warning", () => {
  function circularDocument(residues: string, name: string): MoleculeDocument {
    return { ...dnaDocument(residues, name), topology: "circular" };
  }

  function alignment(overrides: Partial<TraceAlignment> = {}): TraceAlignment {
    return {
      referenceName: "circular",
      traceName: "synthetic.ab1",
      identity: 1,
      score: 100,
      gaps: 0,
      columns: 100,
      referenceSpan: 100,
      readSpan: 100,
      referenceStart: 0,
      referenceEnd: 100,
      orientation: "forward",
      readLength: 100,
      trimmedStart: 0,
      trimmedEnd: 0,
      target: "A".repeat(100),
      query: "A".repeat(100),
      mismatches: [],
      ...overrides,
    };
  }

  it("fires when a circular reference is touched at its start with a large clipped read", () => {
    const reference = circularDocument("A".repeat(100), "circular");
    const warning = circularOriginWarning(reference, alignment({ readLength: 140 }));
    expect(warning).toMatchObject({
      code: "trace.circular-origin",
      end: "start",
      clippedBases: 40,
    });
    expect(warning?.message).toContain("rotate the reference");
    expect(warning?.message).toContain("heuristic");
    expect(warning?.message).toContain("40 read bases outside the aligned segment");
    expect(warning?.message).not.toContain("trimmed read bases");
  });

  it("fires when the read touches the reference end", () => {
    const reference = circularDocument("A".repeat(200), "circular");
    const warning = circularOriginWarning(
      reference,
      alignment({ referenceStart: 100, referenceEnd: 200, readLength: 150 }),
    );
    expect(warning).toMatchObject({ end: "end", clippedBases: 50 });
  });

  it("stays silent for a linear reference, a small gap or an internal alignment", () => {
    const linear = dnaDocument("A".repeat(200), "linear");
    expect(circularOriginWarning(linear, alignment({ readLength: 150 }))).toBeNull();
    const circular = circularDocument("A".repeat(200), "circular");
    expect(
      circularOriginWarning(circular, alignment({ readLength: 100 + TRACE_CIRCULAR_GAP_MIN - 1 })),
    ).toBeNull();
    expect(
      circularOriginWarning(
        circular,
        alignment({ referenceStart: 50, referenceEnd: 150, readLength: 150 }),
      ),
    ).toBeNull();
  });

  it("fires on a real local alignment whose read extends past a circular reference end", async () => {
    const read = "ACGTTGCA".repeat(8);
    const reference = circularDocument(read.slice(0, 30), "circular");
    const outcome = await alignTraceToReference(
      ENGINE,
      trace({ baseCalls: read, positions: [], quality: [] }),
      reference,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(circularOriginWarning(reference, outcome.alignment)).toMatchObject({
      code: "trace.circular-origin",
    });
    const linear = dnaDocument(reference.residues, "linear");
    expect(circularOriginWarning(linear, outcome.alignment)).toBeNull();
  });
});

describe("trace window width", () => {
  it("keeps base x inside the declared plot width", () => {
    const window = buildTraceWindow(trace(), 0, 400);
    for (const mark of window.bases) {
      expect(mark.x).toBeGreaterThanOrEqual(0);
      expect(mark.x).toBeLessThanOrEqual(TRACE_PLOT_WIDTH);
    }
  });
});
