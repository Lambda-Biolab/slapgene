/**
 * `primer-hybridization`: the standalone Add Primer science operation.
 *
 * These tests call the handler directly and pin the SnapGene golden case as a
 * unit oracle. The legacy corpus is deliberately not used: it has no Add Primer
 * oracle, and the golden window lives in
 * `apps/desktop/test/fixtures/primer-hybridization-golden.ts`, which a science
 * test must not import across workspaces. The same literals are restated here.
 */
import type {
  Diagnostic,
  ScienceRequest,
  ScienceSequenceInput,
  ScienceResult,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  IMPLEMENTED_SCIENCE_OPERATIONS,
  reverseComplement,
  runPrimerHybridization,
  ScienceHandlerRejection,
  ScienceHandlerResult,
  type PrimerHybridizationOutput,
  type PrimerHybridizationParameters,
  primerHybridizationSpec,
} from "../src/index.js";

/** The article's 60-base top-strand window around the mEGFP start. */
// The scanner matches this DNA fixture as a high-entropy AWS key shape.
const GOLDEN_TEMPLATE = "AAGGGATCCACCGGTCGCCACCATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGT"; // pragma: allowlist secret
/** The full synthesized EcoRI-insertion primer. */
const GOLDEN_PRIMER = "CAGTCAGAATTCATGGTGAGCAAGGGCGAG";

const GOLDEN_PARAMETERS: PrimerHybridizationParameters = {
  primer: GOLDEN_PRIMER,
  minimumAnnealedBases: 18,
  minimumTmCelsius: 40,
  mismatchPolicy: "exact",
  naMillimolar: 50,
  oligoNanomolar: 250,
};

const ENGINE = createSlapGeneScienceEngine();

function dna(residues: string, topology: "linear" | "circular" = "linear"): ScienceSequenceInput {
  return { kind: "sequence", molecule: "dna", topology, strandedness: "double", residues };
}

function protein(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "protein",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

function params(
  overrides: Partial<PrimerHybridizationParameters> = {},
): PrimerHybridizationParameters {
  return { ...GOLDEN_PARAMETERS, ...overrides };
}

type HandlerReturn = PrimerHybridizationOutput | ScienceHandlerResult<PrimerHybridizationOutput>;

function outputOf(result: HandlerReturn): PrimerHybridizationOutput {
  return result instanceof ScienceHandlerResult ? result.value : result;
}

function diagnosticsOf(result: HandlerReturn): readonly Diagnostic[] {
  return result instanceof ScienceHandlerResult ? result.diagnostics : [];
}

function warningCodes(result: HandlerReturn): readonly string[] {
  return diagnosticsOf(result).map((entry) => entry.code);
}

function rejectionOf(action: () => unknown): ScienceHandlerRejection {
  try {
    action();
  } catch (error: unknown) {
    if (error instanceof ScienceHandlerRejection) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a ScienceHandlerRejection");
}

function rejectionCode(action: () => unknown): string {
  return rejectionOf(action).code;
}

async function engineRun(
  parameters: PrimerHybridizationParameters,
  inputs: readonly ScienceSequenceInput[],
): Promise<ScienceResult> {
  const request: ScienceRequest = {
    schemaVersion: 1,
    requestId: "primer-hybridization-test",
    operation: "primer-hybridization",
    capabilityVersion: "1.0",
    parameters,
    inputs,
  };
  return ENGINE.run(request);
}

function goldenOutput(): PrimerHybridizationOutput {
  return {
    primer: GOLDEN_PRIMER,
    length: 30,
    gcPercent: 53.333333333333336,
    sites: [
      {
        start: 21,
        end: 40,
        strand: 1,
        annealedSequence: "CATGGTGAGCAAGGGCGAG",
        annealedLength: 19,
        extensionSequence: "CAGTCAGAATT",
        extensionLength: 11,
        footprint: "CATGGTGAGCAAGGGCGAG",
        tmCelsius: 59.6325767332159,
        tmStatus: "evaluated",
        mismatches: [],
        preferred: true,
      },
    ],
    preferredSiteMatched: true,
  };
}

describe("primer-hybridization > SnapGene golden case", () => {
  it("splits the 30-mer into a 19-base anneal and an 11-base extension at 21..40", () => {
    const result = outputOf(
      runPrimerHybridization(params({ preferredSite: { start: 21, strand: 1 } }), [
        dna(GOLDEN_TEMPLATE),
      ]),
    );

    expect(result).toEqual(goldenOutput());
  });

  it("reports the annealed-region Tm and full-primer GC, not the full-oligo Tm", () => {
    const site = outputOf(runPrimerHybridization(params(), [dna(GOLDEN_TEMPLATE)])).sites[0];

    expect(site?.tmCelsius).toBeCloseTo(59.6325767332159, 9);
    expect(site?.tmCelsius).not.toBeCloseTo(65.724, 1);
    expect(outputOf(runPrimerHybridization(params(), [dna(GOLDEN_TEMPLATE)])).gcPercent).toBe(
      53.333333333333336,
    );
  });
});

describe("primer-hybridization > site derivation", () => {
  const FORWARD_PRIMER = "AGCTGACCGTAGCTTA";
  const FORWARD_TEMPLATE = "TTTAGCTGACCGTAGCTTACCC";

  it("reports a full-length forward site with an empty extension", () => {
    const result = outputOf(
      runPrimerHybridization(params({ primer: FORWARD_PRIMER, minimumAnnealedBases: 16 }), [
        dna(FORWARD_TEMPLATE),
      ]),
    );

    expect(result.sites).toEqual([
      {
        start: 3,
        end: 19,
        strand: 1,
        annealedSequence: FORWARD_PRIMER,
        annealedLength: 16,
        extensionSequence: "",
        extensionLength: 0,
        footprint: FORWARD_PRIMER,
        tmCelsius: expect.any(Number),
        tmStatus: "evaluated",
        mismatches: [],
        preferred: false,
      },
    ]);
  });

  it("reports a full-length reverse site with its reverse-complement footprint", () => {
    const result = outputOf(
      runPrimerHybridization(params({ primer: FORWARD_PRIMER, minimumAnnealedBases: 16 }), [
        dna(`AAA${reverseComplement(FORWARD_PRIMER)}TTTT`),
      ]),
    );

    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]).toMatchObject({
      start: 3,
      end: 19,
      strand: -1,
      annealedSequence: FORWARD_PRIMER,
      annealedLength: 16,
      extensionSequence: "",
      footprint: reverseComplement(FORWARD_PRIMER),
    });
  });

  it("keeps a nonmatching 5' extension from changing the annealed Tm", () => {
    const full = outputOf(
      runPrimerHybridization(params({ primer: FORWARD_PRIMER, minimumAnnealedBases: 16 }), [
        dna(FORWARD_TEMPLATE),
      ]),
    ).sites[0];
    const tailed = outputOf(
      runPrimerHybridization(
        params({ primer: `GGGG${FORWARD_PRIMER}`, minimumAnnealedBases: 16 }),
        [dna(FORWARD_TEMPLATE)],
      ),
    ).sites[0];

    expect(tailed).toMatchObject({
      start: 3,
      end: 19,
      strand: 1,
      annealedSequence: FORWARD_PRIMER,
      extensionSequence: "GGGG",
      extensionLength: 4,
    });
    expect(tailed?.tmCelsius).toBe(full?.tmCelsius);
  });

  it("lets a 5' base that matches the template base upstream stay in the extension", () => {
    // The extension's last base C is not the template base immediately upstream
    // of the anneal, so the split stops where it does: 9 annealed, 1 extension.
    const result = outputOf(
      runPrimerHybridization(
        params({ primer: "CCAGATTACA", minimumAnnealedBases: 6, minimumTmCelsius: null }),
        [dna("AAACAGATTACAGGG")],
      ),
    );

    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]).toMatchObject({
      start: 3,
      end: 12,
      annealedSequence: "CAGATTACA",
      annealedLength: 9,
      extensionSequence: "C",
      extensionLength: 1,
      footprint: "CAGATTACA",
    });
  });

  it("reports each locus with its own annealed length", () => {
    const result = outputOf(
      runPrimerHybridization(
        params({ primer: "CCCAGATTACA", minimumAnnealedBases: 6, minimumTmCelsius: null }),
        [dna("TTTAGATTACAGGGTTTCCATTACAGGG")],
      ),
    );

    expect(
      result.sites.map((site) => [site.start, site.annealedLength, site.extensionLength]),
    ).toEqual([
      [3, 8, 3],
      [19, 6, 5],
    ]);
    expect(result.sites.map((site) => site.annealedSequence)).toEqual(["AGATTACA", "ATTACA"]);
  });

  it("drops a locus whose 3' base does not match at the requested length", () => {
    const exact = outputOf(
      runPrimerHybridization(
        params({ primer: "AGATTACA", minimumAnnealedBases: 8, minimumTmCelsius: null }),
        [dna("TTTAGATTACAGGG")],
      ),
    );
    const mismatched = runPrimerHybridization(
      params({ primer: "AGATTACG", minimumAnnealedBases: 8, minimumTmCelsius: null }),
      [dna("TTTAGATTACAGGG")],
    );

    expect(exact.sites.map((site) => site.start)).toEqual([3]);
    expect(outputOf(mismatched).sites).toEqual([]);
    expect(warningCodes(mismatched)).toContain("science.primer-hybridization.no-site");
  });
});

describe("primer-hybridization > 5'-anchored mode", () => {
  const FORWARD_PRIMER = "AGCTGACCGTAGCTTA";
  const FORWARD_TEMPLATE = "TTTAGCTGACCGTAGCTTACCC";
  const TAILED = `${FORWARD_PRIMER}GGGG`;

  it("publishes the 5' annealed region and a 3' extension", () => {
    const result = outputOf(
      runPrimerHybridization(
        params({
          primer: TAILED,
          minimumAnnealedBases: 16,
          minimumTmCelsius: null,
          anchoring: "5-prime",
        }),
        [dna(FORWARD_TEMPLATE)],
      ),
    );

    expect(result.sites).toEqual([
      {
        start: 3,
        end: 19,
        strand: 1,
        anchoring: "5-prime",
        annealedSequence: FORWARD_PRIMER,
        annealedLength: 16,
        extensionSequence: "GGGG",
        extensionLength: 4,
        footprint: FORWARD_PRIMER,
        tmCelsius: expect.any(Number),
        tmStatus: "evaluated",
        mismatches: [],
        preferred: false,
      },
    ]);
  });

  it("does not let a nonmatching 3' extension change the annealed Tm", () => {
    const plain = outputOf(
      runPrimerHybridization(
        params({
          primer: FORWARD_PRIMER,
          minimumAnnealedBases: 16,
          minimumTmCelsius: null,
          anchoring: "5-prime",
        }),
        [dna(FORWARD_TEMPLATE)],
      ),
    ).sites[0];
    const tailed = outputOf(
      runPrimerHybridization(
        params({
          primer: TAILED,
          minimumAnnealedBases: 16,
          minimumTmCelsius: null,
          anchoring: "5-prime",
        }),
        [dna(FORWARD_TEMPLATE)],
      ),
    ).sites[0];

    expect(tailed?.tmCelsius).toBe(plain?.tmCelsius);
  });

  it("anchors a bottom-strand site through its reverse-complement footprint", () => {
    const result = outputOf(
      runPrimerHybridization(
        params({
          primer: TAILED,
          minimumAnnealedBases: 16,
          minimumTmCelsius: null,
          anchoring: "5-prime",
        }),
        [dna(`AAA${reverseComplement(FORWARD_PRIMER)}TTTT`)],
      ),
    );

    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]).toMatchObject({
      start: 3,
      end: 19,
      strand: -1,
      anchoring: "5-prime",
      annealedSequence: FORWARD_PRIMER,
      annealedLength: 16,
      extensionSequence: "GGGG",
      footprint: reverseComplement(FORWARD_PRIMER),
    });
  });

  it("names one internal mismatch read from the 5' anchor", () => {
    const result = outputOf(
      runPrimerHybridization(
        params({
          primer: FORWARD_PRIMER,
          minimumAnnealedBases: 16,
          minimumTmCelsius: null,
          anchoring: "5-prime",
          mismatchPolicy: "single-isolated",
        }),
        [dna("TTTAGCTGACGGTAGCTTACCC")],
      ),
    );

    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]).toMatchObject({
      start: 3,
      end: 19,
      strand: 1,
      anchoring: "5-prime",
      annealedSequence: FORWARD_PRIMER,
      annealedLength: 16,
      extensionSequence: "",
      footprint: "AGCTGACGGTAGCTTA",
      tmCelsius: null,
      tmStatus: "unknown",
      mismatches: [{ primerIndex: 7, templateIndex: 10, primerBase: "C", templateBase: "G" }],
    });
  });

  it("folds a lone unpaired base at the 3' edge into the extension", () => {
    const result = outputOf(
      runPrimerHybridization(
        params({
          primer: FORWARD_PRIMER,
          minimumAnnealedBases: 15,
          minimumTmCelsius: null,
          anchoring: "5-prime",
          mismatchPolicy: "single-isolated",
        }),
        [dna("TTTAGCTGACCGTAGCTTCCCC")],
      ),
    );

    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]).toMatchObject({
      start: 3,
      end: 18,
      strand: 1,
      anchoring: "5-prime",
      annealedSequence: "AGCTGACCGTAGCTT",
      annealedLength: 15,
      extensionSequence: "A",
      extensionLength: 1,
      footprint: "AGCTGACCGTAGCTT",
      mismatches: [],
    });
  });

  it("never publishes a site whose 5' base does not pair", () => {
    const result = runPrimerHybridization(
      params({
        primer: FORWARD_PRIMER,
        minimumAnnealedBases: 16,
        minimumTmCelsius: null,
        anchoring: "5-prime",
        mismatchPolicy: "single-isolated",
      }),
      [dna("TTTGGCTGACCGTAGCTTACCC")],
    );

    expect(outputOf(result).sites).toEqual([]);
    expect(warningCodes(result)).toContain("science.primer-hybridization.no-site");
  });

  it("omits the field for the default 3'-anchored rule", () => {
    const result = outputOf(
      runPrimerHybridization(params({ primer: FORWARD_PRIMER, minimumAnnealedBases: 16 }), [
        dna(FORWARD_TEMPLATE),
      ]),
    );

    expect(result.sites[0]?.anchoring).toBeUndefined();
    expect(Object.hasOwn(result.sites[0] ?? {}, "anchoring")).toBe(false);
  });
});

describe("primer-hybridization > circular templates", () => {
  it("reports an origin-wrapping footprint with end below start", () => {
    const result = outputOf(
      runPrimerHybridization(
        params({ primer: "GTTGCAA", minimumAnnealedBases: 7, minimumTmCelsius: null }),
        [dna("AACGTTGC", "circular")],
      ),
    );

    expect(result.sites.map((site) => [site.start, site.end, site.strand])).toEqual([
      [3, 2, 1],
      [4, 3, -1],
    ]);
    expect(result.sites[0]).toMatchObject({
      start: 3,
      end: 2,
      strand: 1,
      annealedSequence: "GTTGCAA",
      footprint: "GTTGCAA",
      annealedLength: 7,
    });
  });

  it("excludes an anneal longer than the circle instead of publishing an out-of-range span", () => {
    const result = runPrimerHybridization(
      params({ primer: "ACGTACGTAC", minimumAnnealedBases: 8, minimumTmCelsius: null }),
      [dna("ACGTACGT", "circular")],
    );

    expect(outputOf(result).sites).toEqual([]);
    expect(warningCodes(result)).toContain("science.primer-hybridization.circular-span-excluded");
    expect(warningCodes(result)).toContain("science.primer-hybridization.no-site");
  });

  it("canonicalizes a full-turn homopolymer anneal to one site at [0, size)", () => {
    const result = outputOf(
      runPrimerHybridization(
        params({ primer: "AAAAAAAA", minimumAnnealedBases: 8, minimumTmCelsius: null }),
        [dna("AAAAAAAA", "circular")],
      ),
    );

    expect(result.sites).toHaveLength(1);
    expect(result.sites[0]).toMatchObject({
      start: 0,
      end: 8,
      strand: 1,
      annealedSequence: "AAAAAAAA",
      annealedLength: 8,
      extensionSequence: "",
      extensionLength: 0,
      footprint: "AAAAAAAA",
      preferred: false,
    });
  });
});

describe("primer-hybridization > filters", () => {
  it("applies the requested minimum annealed length, never the PCR floor", () => {
    const tooLong = runPrimerHybridization(params({ minimumAnnealedBases: 20 }), [
      dna(GOLDEN_TEMPLATE),
    ]);
    const exact = outputOf(
      runPrimerHybridization(params({ minimumAnnealedBases: 19 }), [dna(GOLDEN_TEMPLATE)]),
    );

    expect(outputOf(tooLong).sites).toEqual([]);
    expect(warningCodes(tooLong)).toContain("science.primer-hybridization.no-site");
    expect(exact.sites).toHaveLength(1);
  });

  it("drops sites below the Tm floor and keeps sites at or above it", () => {
    const below = runPrimerHybridization(params({ minimumTmCelsius: 60 }), [dna(GOLDEN_TEMPLATE)]);
    const above = outputOf(
      runPrimerHybridization(params({ minimumTmCelsius: 59 }), [dna(GOLDEN_TEMPLATE)]),
    );

    expect(outputOf(below).sites).toEqual([]);
    expect(warningCodes(below)).toContain("science.primer-hybridization.no-site");
    expect(above.sites).toHaveLength(1);
  });

  it("drops a site without an evaluable Tm under a positive floor and names the exclusion", () => {
    const result = runPrimerHybridization(
      params({
        primer: "GATTACN",
        minimumAnnealedBases: 7,
        minimumTmCelsius: 40,
      }),
      [dna("AAAGATTACNTTT")],
    );

    expect(outputOf(result).sites).toEqual([]);
    const codes = warningCodes(result);
    expect(codes).toContain("science.primer-hybridization.tm-unknown-excluded");
    expect(codes).not.toContain("science.primer-hybridization.tm-floor-not-applied");
    const warning = diagnosticsOf(result).find(
      (entry) => entry.code === "science.primer-hybridization.tm-unknown-excluded",
    );
    expect(warning?.message).toContain("1 site(s)");
    expect(warning?.message).toContain("40");
  });

  it("keeps a site without an evaluable Tm when no floor is requested", () => {
    const result = runPrimerHybridization(
      params({
        primer: "GATTACN",
        minimumAnnealedBases: 7,
        minimumTmCelsius: null,
      }),
      [dna("AAAGATTACNTTT")],
    );

    expect(outputOf(result).sites).toHaveLength(1);
    expect(outputOf(result).sites[0]).toMatchObject({
      start: 3,
      end: 10,
      annealedSequence: "GATTACN",
      tmCelsius: null,
      tmStatus: "unknown",
      mismatches: [],
    });
    const codes = warningCodes(result);
    expect(codes).not.toContain("science.primer-hybridization.tm-unknown-excluded");
    expect(codes).not.toContain("science.primer-hybridization.tm-floor-not-applied");
  });
});

describe("primer-hybridization > mismatch policies", () => {
  const TOP_PRIMER = "AGCTGACCGTAGCTTA";
  const TOP_MISMATCH_TEMPLATE = "TTTAGCTGACGGTAGCTTACCC";
  const BOTTOM_MISMATCH_TEMPLATE = "AAATAAGCTACAGTCAGCTTTTT";
  const TOLERANT = {
    primer: TOP_PRIMER,
    minimumAnnealedBases: 13,
    minimumTmCelsius: null,
    mismatchPolicy: "single-isolated",
  } as const;

  it("publishes one internal top-strand mismatch with a null Tm and the aggregate warning", () => {
    const result = runPrimerHybridization(
      params({ ...TOLERANT, preferredSite: { start: 3, strand: 1 } }),
      [dna(TOP_MISMATCH_TEMPLATE)],
    );
    const output = outputOf(result);

    expect(output.sites).toHaveLength(1);
    expect(output.sites[0]).toMatchObject({
      start: 3,
      end: 19,
      strand: 1,
      annealedSequence: TOP_PRIMER,
      annealedLength: 16,
      extensionSequence: "",
      extensionLength: 0,
      footprint: "AGCTGACGGTAGCTTA",
      tmCelsius: null,
      tmStatus: "unknown",
      mismatches: [{ primerIndex: 7, templateIndex: 10, primerBase: "C", templateBase: "G" }],
      preferred: true,
    });
    expect(output.preferredSiteMatched).toBe(true);
    const warning = warningCodes(result).find((code) => code.endsWith(".mismatch-tm-unavailable"));
    expect(warning).toBe("science.primer-hybridization.mismatch-tm-unavailable");
    const message = diagnosticsOf(result).find(
      (entry) => entry.code === "science.primer-hybridization.mismatch-tm-unavailable",
    )?.message;
    expect(message).toContain("1 site(s)");
  });

  it("publishes one internal bottom-strand mismatch in top-strand coordinates", () => {
    const result = runPrimerHybridization(params(TOLERANT), [dna(BOTTOM_MISMATCH_TEMPLATE)]);
    const output = outputOf(result);

    expect(output.sites).toHaveLength(1);
    expect(output.sites[0]).toMatchObject({
      start: 3,
      end: 19,
      strand: -1,
      annealedSequence: TOP_PRIMER,
      annealedLength: 16,
      extensionSequence: "",
      extensionLength: 0,
      footprint: "TAAGCTACAGTCAGCT",
      tmCelsius: null,
      tmStatus: "unknown",
      mismatches: [{ primerIndex: 7, templateIndex: 11, primerBase: "C", templateBase: "A" }],
    });
    expect(warningCodes(result)).toContain("science.primer-hybridization.mismatch-tm-unavailable");
  });

  it("keeps a mismatching 5' extension base out of the annealed region and the mismatch list", () => {
    const result = runPrimerHybridization(params({ ...TOLERANT, primer: `GGGG${TOP_PRIMER}` }), [
      dna("TTTAGCTGACCGTAGCTTACCC"),
    ]);
    const output = outputOf(result);

    expect(output.sites).toHaveLength(1);
    expect(output.sites[0]).toMatchObject({
      start: 3,
      end: 19,
      strand: 1,
      annealedSequence: TOP_PRIMER,
      extensionSequence: "GGGG",
      extensionLength: 4,
      tmCelsius: expect.any(Number),
      tmStatus: "evaluated",
      mismatches: [],
    });
    expect(warningCodes(result)).not.toContain(
      "science.primer-hybridization.mismatch-tm-unavailable",
    );
  });

  it("keeps the template base in the footprint when an unpaired base follows a 5' extension", () => {
    const result = runPrimerHybridization(params({ ...TOLERANT, primer: `GGGG${TOP_PRIMER}` }), [
      dna(TOP_MISMATCH_TEMPLATE),
    ]);
    const output = outputOf(result);

    expect(output.sites).toHaveLength(1);
    expect(output.sites[0]).toMatchObject({
      start: 3,
      end: 19,
      strand: 1,
      annealedSequence: TOP_PRIMER,
      extensionSequence: "GGGG",
      extensionLength: 4,
      footprint: "AGCTGACGGTAGCTTA",
      tmCelsius: null,
      tmStatus: "unknown",
      mismatches: [{ primerIndex: 11, templateIndex: 10, primerBase: "C", templateBase: "G" }],
    });
    expect(warningCodes(result)).toContain("science.primer-hybridization.mismatch-tm-unavailable");
  });

  it("drops a mismatched site under a positive floor with the unknown-Tm exclusion warning", () => {
    const result = runPrimerHybridization(params({ ...TOLERANT, minimumTmCelsius: 40 }), [
      dna(TOP_MISMATCH_TEMPLATE),
    ]);

    expect(outputOf(result).sites).toEqual([]);
    const codes = warningCodes(result);
    expect(codes).toContain("science.primer-hybridization.tm-unknown-excluded");
    expect(codes).not.toContain("science.primer-hybridization.mismatch-tm-unavailable");
    expect(codes).not.toContain("science.primer-hybridization.tm-floor-not-applied");
  });

  it("never admits a 3'-terminal mismatch while exact mode keeps the shorter exact suffix", () => {
    const template = "TTTAGATTACCCCCCGATTACAGTTT";
    const exact = outputOf(
      runPrimerHybridization(
        params({ primer: "AGATTACAG", minimumAnnealedBases: 8, minimumTmCelsius: null }),
        [dna(template)],
      ),
    );
    const tolerant = runPrimerHybridization(
      params({ ...TOLERANT, primer: "AGATTACAG", minimumAnnealedBases: 8 }),
      [dna(template)],
    );
    const sites = outputOf(tolerant).sites;

    expect(exact.sites.map((site) => [site.start, site.annealedLength])).toEqual([[15, 8]]);
    expect(sites.map((site) => [site.start, site.annealedLength])).toEqual([[15, 8]]);
    // The mismatched 3'-terminus placement at [3, 12) is never published.
    expect(sites.every((site) => site.start >= 15)).toBe(true);
    expect(warningCodes(tolerant)).not.toContain(
      "science.primer-hybridization.mismatch-tm-unavailable",
    );
  });
});

describe("primer-hybridization > preferred site", () => {
  it("flags the requested (start, strand) without reordering the sites", () => {
    const result = outputOf(
      runPrimerHybridization(params({ preferredSite: { start: 21, strand: 1 } }), [
        dna(GOLDEN_TEMPLATE),
      ]),
    );

    expect(result.preferredSiteMatched).toBe(true);
    expect(result.sites.map((site) => site.preferred)).toEqual([true]);
  });

  it("clears the match and warns by name when the requested site is absent", () => {
    const result = runPrimerHybridization(params({ preferredSite: { start: 21, strand: -1 } }), [
      dna(GOLDEN_TEMPLATE),
    ]);

    expect(outputOf(result).preferredSiteMatched).toBe(false);
    expect(outputOf(result).sites.map((site) => site.preferred)).toEqual([false]);
    expect(warningCodes(result)).toContain("science.primer-hybridization.preferred-site-absent");
    const warning = diagnosticsOf(result).find(
      (entry) => entry.code === "science.primer-hybridization.preferred-site-absent",
    );
    expect(warning?.message).toContain("21");
    expect(warning?.message).toContain("-1");
  });

  it("is matched with no requested site", () => {
    const result = outputOf(runPrimerHybridization(params(), [dna(GOLDEN_TEMPLATE)]));

    expect(result.preferredSiteMatched).toBe(true);
    expect(result.sites.map((site) => site.preferred)).toEqual([false]);
  });

  it("matches a canonical full-turn site only at start 0", () => {
    const matched = outputOf(
      runPrimerHybridization(
        params({
          primer: "AAAAAAAA",
          minimumAnnealedBases: 8,
          minimumTmCelsius: null,
          preferredSite: { start: 0, strand: 1 },
        }),
        [dna("AAAAAAAA", "circular")],
      ),
    );
    const unmatched = runPrimerHybridization(
      params({
        primer: "AAAAAAAA",
        minimumAnnealedBases: 8,
        minimumTmCelsius: null,
        preferredSite: { start: 3, strand: 1 },
      }),
      [dna("AAAAAAAA", "circular")],
    );

    expect(matched.preferredSiteMatched).toBe(true);
    expect(matched.sites.map((site) => site.preferred)).toEqual([true]);
    expect(outputOf(unmatched).preferredSiteMatched).toBe(false);
    expect(warningCodes(unmatched)).toContain("science.primer-hybridization.preferred-site-absent");
  });
});

describe("primer-hybridization > zero candidates and ordering", () => {
  it("returns an empty candidate set with a warning instead of a fabricated site", () => {
    const result = runPrimerHybridization(params({ primer: "TTTTTTTTTTTT" }), [
      dna(GOLDEN_TEMPLATE),
    ]);

    expect(outputOf(result).sites).toEqual([]);
    expect(warningCodes(result)).toContain("science.primer-hybridization.no-site");
  });

  it("orders equal starts top before bottom and is deterministic", () => {
    const first = outputOf(
      runPrimerHybridization(
        params({ primer: "GAATTC", minimumAnnealedBases: 6, minimumTmCelsius: null }),
        [dna("TTTGAATTCTTT")],
      ),
    );
    const second = outputOf(
      runPrimerHybridization(
        params({ primer: "GAATTC", minimumAnnealedBases: 6, minimumTmCelsius: null }),
        [dna("TTTGAATTCTTT")],
      ),
    );

    expect(first.sites.map((site) => site.strand)).toEqual([1, -1]);
    expect(first.sites.map((site) => [site.start, site.end])).toEqual([
      [3, 9],
      [3, 9],
    ]);
    expect(second).toEqual(first);
  });
});

describe("primer-hybridization > policy determinism", () => {
  it("returns identical sites, coordinates, mismatch lists and diagnostics on repeat", () => {
    const template = "TTTAGCTGACCGTAGCTTACCCGGGTTTAGCTGACGGTAGCTTACCC";
    const request = params({
      primer: "AGCTGACCGTAGCTTA",
      minimumAnnealedBases: 13,
      minimumTmCelsius: null,
      mismatchPolicy: "single-isolated",
    });

    const first = runPrimerHybridization(request, [dna(template)]);
    const second = runPrimerHybridization(request, [dna(template)]);
    const sites = outputOf(first).sites;

    expect(second).toEqual(first);
    expect(sites.some((site) => site.mismatches.length > 0)).toBe(true);
    expect(sites.some((site) => site.mismatches.length === 0)).toBe(true);
    expect(outputOf(second).sites.map((site) => site.mismatches)).toEqual(
      sites.map((site) => site.mismatches),
    );
    expect(warningCodes(second)).toEqual(warningCodes(first));
  });
});

describe("primer-hybridization > degenerate and mismatch thermodynamics", () => {
  it("does not treat an IUPAC primer as a concrete duplex", () => {
    // No exact 13-base region exists, and an ambiguity code is never resolved
    // into a fabricated duplex with a numeric Tm.
    const result = runPrimerHybridization(
      params({ primer: "ACGTNACGTACGT", minimumAnnealedBases: 13, minimumTmCelsius: null }),
      [dna("TTTTACGTACGTACGTTTTT")],
    );

    expect(outputOf(result).sites).toEqual([]);
    expect(warningCodes(result)).toContain("science.primer-hybridization.no-site");
  });

  it("keeps a one-mismatch site's Tm unknown instead of borrowing a number", () => {
    const result = outputOf(
      runPrimerHybridization(
        params({
          primer: "AGCTGACCGTAGCTTA",
          minimumAnnealedBases: 16,
          minimumTmCelsius: null,
          mismatchPolicy: "single-isolated",
        }),
        [dna("TTTAGCTGACGGTAGCTTACCC")],
      ),
    );

    expect(result.sites[0]).toMatchObject({
      tmCelsius: null,
      tmStatus: "unknown",
    });
    expect(result.sites[0]?.mismatches).toHaveLength(1);
  });
});

describe("primer-hybridization > rejections", () => {
  it("requires exactly one template input", () => {
    expect(rejectionCode(() => runPrimerHybridization(params(), []))).toBe(
      "science.primer-hybridization.input-count",
    );
    expect(rejectionCode(() => runPrimerHybridization(params(), [dna("ACGT"), dna("ACGT")]))).toBe(
      "science.primer-hybridization.input-count",
    );
  });

  it("requires a DNA template", () => {
    expect(rejectionCode(() => runPrimerHybridization(params(), [protein("MK")]))).toBe(
      "science.primer-hybridization.unsupported-molecule",
    );
  });

  it("rejects an empty primer", () => {
    expect(rejectionCode(() => runPrimerHybridization(params({ primer: "" }), [dna("ACGT")]))).toBe(
      "science.primer-hybridization.empty-primer",
    );
  });

  it("rejects a non-DNA primer character", () => {
    expect(
      rejectionCode(() => runPrimerHybridization(params({ primer: "GATTACX" }), [dna("GATTACX")])),
    ).toBe("science.primer-hybridization.non-dna-primer");
  });

  it("rejects a zero or negative salt concentration by field", () => {
    for (const naMillimolar of [0, -50]) {
      const rejection = rejectionOf(() =>
        runPrimerHybridization(params({ naMillimolar }), [dna(GOLDEN_TEMPLATE)]),
      );
      expect(rejection.code).toBe("science.primer-hybridization.invalid-concentration");
      expect(rejection.path).toBe("$.parameters.naMillimolar");
      expect(rejection.message).toContain(String(naMillimolar));
    }
  });

  it("rejects a zero or negative oligo concentration by field", () => {
    for (const oligoNanomolar of [0, -250]) {
      const rejection = rejectionOf(() =>
        runPrimerHybridization(params({ oligoNanomolar }), [dna(GOLDEN_TEMPLATE)]),
      );
      expect(rejection.code).toBe("science.primer-hybridization.invalid-concentration");
      expect(rejection.path).toBe("$.parameters.oligoNanomolar");
      expect(rejection.message).toContain(String(oligoNanomolar));
    }
  });
});

describe("primer-hybridization > engine registration", () => {
  it("advertises the operation exactly once", () => {
    expect(
      IMPLEMENTED_SCIENCE_OPERATIONS.filter((operation) => operation === "primer-hybridization"),
    ).toHaveLength(1);
    expect(
      ENGINE.capabilities().filter((entry) => entry.operation === "primer-hybridization"),
    ).toHaveLength(1);
  });

  it("publishes the golden case through the engine with no diagnostics", async () => {
    const result = await engineRun(params({ preferredSite: { start: 21, strand: 1 } }), [
      dna(GOLDEN_TEMPLATE),
    ]);

    expect(result.status).toBe("ok");
    if (result.status !== "ok") {
      throw new Error("expected an ok result");
    }
    expect(result.diagnostics).toEqual([]);
    expect(result.outputs[0]?.value).toEqual(goldenOutput());
  });

  it("runs the single-isolated policy through the engine and keeps the warning", async () => {
    const result = await engineRun(
      params({
        primer: "AGCTGACCGTAGCTTA",
        minimumAnnealedBases: 13,
        minimumTmCelsius: null,
        mismatchPolicy: "single-isolated",
      }),
      [dna("TTTAGCTGACGGTAGCTTACCC")],
    );

    expect(result.status).toBe("ok");
    if (result.status !== "ok") {
      throw new Error("expected an ok result");
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "science.primer-hybridization.mismatch-tm-unavailable",
    );
    const value = result.outputs[0]?.value as unknown as PrimerHybridizationOutput;
    expect(value.sites[0]?.mismatches).toHaveLength(1);
    expect(value.sites[0]?.tmStatus).toBe("unknown");
  });
});

describe("primer-hybridization > frozen output contract", () => {
  it("publishes an exact site with no mismatches and an evaluated Tm", () => {
    const site = outputOf(runPrimerHybridization(params(), [dna(GOLDEN_TEMPLATE)])).sites[0];

    expect(site).toMatchObject({
      tmStatus: "evaluated",
      mismatches: [],
    });
    expect(site?.tmCelsius).not.toBeNull();
  });

  it("ties tmStatus to tmCelsius null-ness in the output validator", () => {
    const output = goldenOutput();
    const site = output.sites[0];
    if (site === undefined) throw new Error("the golden output lost its site");

    expect(primerHybridizationSpec.validateExpected(output)).toBe(true);
    expect(
      primerHybridizationSpec.validateExpected({
        ...output,
        sites: [{ ...site, tmCelsius: null, tmStatus: "evaluated" }],
      }),
    ).toBe(false);
    expect(
      primerHybridizationSpec.validateExpected({
        ...output,
        sites: [{ ...site, tmStatus: "unknown" }],
      }),
    ).toBe(false);
  });

  it("accepts a named mismatch without borrowing the exact Tm", () => {
    const output = goldenOutput();
    const site = output.sites[0];
    if (site === undefined) throw new Error("the golden output lost its site");

    const mismatched = {
      ...output,
      sites: [
        {
          ...site,
          tmCelsius: null,
          tmStatus: "unknown",
          mismatches: [{ primerIndex: 22, templateIndex: 22, primerBase: "A", templateBase: "G" }],
        },
      ],
    };
    expect(primerHybridizationSpec.validateExpected(mismatched)).toBe(true);
    expect(
      primerHybridizationSpec.validateExpected({
        ...output,
        sites: [
          {
            ...site,
            mismatches: [
              { primerIndex: -1, templateIndex: 22, primerBase: "A", templateBase: "G" },
            ],
          },
        ],
      }),
    ).toBe(false);
  });

  it("accepts an optional 5'-anchoring on a site and rejects any other value", () => {
    const output = goldenOutput();
    const site = output.sites[0];
    if (site === undefined) throw new Error("the golden output lost its site");

    expect(
      primerHybridizationSpec.validateExpected({
        ...output,
        sites: [{ ...site, anchoring: "5-prime" }],
      }),
    ).toBe(true);
    expect(
      primerHybridizationSpec.validateExpected({
        ...output,
        sites: [{ ...site, anchoring: "3-prime" }],
      }),
    ).toBe(false);
  });

  it("accepts the optional anchoring in a request and rejects an unknown anchor", () => {
    expect(primerHybridizationSpec.validateParameters(params({ anchoring: "5-prime" }))).toBe(true);
    expect(primerHybridizationSpec.validateParameters(params({ anchoring: "3-prime" }))).toBe(true);
    expect(primerHybridizationSpec.validateParameters(params())).toBe(true);
    expect(
      primerHybridizationSpec.validateParameters({
        ...params(),
        anchoring: "middle",
      }),
    ).toBe(false);
  });
});
