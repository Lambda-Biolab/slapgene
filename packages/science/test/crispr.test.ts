/**
 * R5d CRISPR guide enumeration and off-target boundary.
 *
 * These tests exercise the real engine. Positive expectations are the same
 * legacy-derived values committed in the golden corpus; rejections must carry
 * their named diagnostic rather than an empty guide list or a fabricated score.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  DEFAULT_CRISPR_GUIDE_LENGTH,
  DEFAULT_CRISPR_PAM,
  type CrisprGuideOutput,
} from "../src/index.js";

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

function request(
  operation: string,
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: `${operation}-test`,
    operation,
    capabilityVersion: "1.0",
    parameters: parameters as unknown as ScienceRequest["parameters"],
    inputs,
  };
}

function outputOf(result: ScienceResult): CrisprGuideOutput {
  expect(result.status).toBe("ok");
  if (result.status !== "ok") {
    throw new Error("expected an ok result");
  }
  const value = result.outputs[0]?.value as unknown as CrisprGuideOutput;
  expect(value).toBeDefined();
  return value;
}

function failure(result: ScienceResult, code: string): readonly string[] {
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  const codes = result.diagnostics.map((entry) => entry.code);
  expect(codes).toContain(code);
  return result.diagnostics.map((entry) => entry.message);
}

const BOTH_STRANDS = "ACGTACGTACGTACGTACGTAGGAAAAAAAAAACCTGCGCGCGCGCGCGCGCGCGCAAAAAAAAAA";

describe("crispr-guide-finding", () => {
  it("enumerates both strands with the default SpCas9 PAM and 20-base guide", async () => {
    expect(DEFAULT_CRISPR_PAM).toBe("NGG");
    expect(DEFAULT_CRISPR_GUIDE_LENGTH).toBe(20);

    const output = outputOf(
      await ENGINE.run(request("crispr-guide-finding", {}, [dna(BOTH_STRANDS, "circular")])),
    );

    expect(output.pam).toBe("NGG");
    expect(output.guideLength).toBe(20);
    expect(output.guides.map((guide) => guide.strand)).toEqual(["+", "-"]);
    expect(output.guides[0]).toMatchObject({
      spacer: "ACGTACGTACGTACGTACGT",
      pam: "AGG",
      pamStart: 20,
      spacerStart: 0,
      strand: "+",
      gcContent: 0.5,
      polyT: false,
    });
    expect(output.guides[1]).toMatchObject({
      spacer: "GCGCGCGCGCGCGCGCGCGC",
      pam: "AGG",
      pamStart: 33,
      spacerStart: 36,
      strand: "-",
      gcContent: 1,
      polyT: false,
    });
  });

  it("returns no guides for a PAM-free sequence", async () => {
    const output = outputOf(
      await ENGINE.run(request("crispr-guide-finding", {}, [dna("A".repeat(60))])),
    );

    expect(output.guides).toEqual([]);
  });

  it("flags a poly-T guide and applies the legacy Pol III penalty", async () => {
    const output = outputOf(
      await ENGINE.run(
        request("crispr-guide-finding", { pam: "NGG", guideLength: 20 }, [
          dna("ACGTTTTTACGTACGTACGTAGG"),
        ]),
      ),
    );

    expect(output.guides).toHaveLength(1);
    expect(output.guides[0]).toMatchObject({ polyT: true });
    expect(output.guides[0]?.efficacy.polyTPenalty).toBe(-0.5);
    expect(output.guides[0]?.efficacy.homopolymerPenalty).toBe(-0.2);
    expect(output.guides[0]?.efficacy.total).toBeCloseTo(0.3, 6);
  });

  it("reports GC extremes with the legacy clamp", async () => {
    const sequence =
      "GCGCGCGCGCGCGCGCGCGC" + "AGG" + "A".repeat(10) + "ATATATATATATATATATAT" + "AGG";
    const output = outputOf(
      await ENGINE.run(
        request("crispr-guide-finding", { pam: "NGG", guideLength: 20 }, [dna(sequence)]),
      ),
    );

    expect(output.guides).toHaveLength(2);
    expect(output.guides[0]?.gcContent).toBe(1);
    expect(output.guides[0]?.efficacy.gcScore).toBe(0);
    expect(output.guides[1]?.gcContent).toBe(0);
    expect(output.guides[1]?.efficacy.gcScore).toBe(0);
    for (const guide of output.guides) {
      expect(guide.efficacy.total).toBeLessThanOrEqual(0.3);
    }
  });

  it("accepts a configurable IUPAC PAM and guide length", async () => {
    const output = outputOf(
      await ENGINE.run(
        request("crispr-guide-finding", { pam: "NNGRRT", guideLength: 21 }, [
          dna("ACGTACGTACGTACGTACGTA" + "AAGAAT"),
        ]),
      ),
    );

    expect(output.pam).toBe("NNGRRT");
    expect(output.guideLength).toBe(21);
    expect(output.guides).toHaveLength(1);
    expect(output.guides[0]).toMatchObject({
      spacer: "ACGTACGTACGTACGTACGTA",
      pam: "AAGAAT",
      pamStart: 21,
      spacerStart: 0,
    });
  });

  it("accepts an eighteen-base guide", async () => {
    const output = outputOf(
      await ENGINE.run(
        request("crispr-guide-finding", { pam: "NGG", guideLength: 18 }, [
          dna("ACGTACGTACGTACGTAC" + "TGG"),
        ]),
      ),
    );

    expect(output.guideLength).toBe(18);
    expect(output.guides).toHaveLength(1);
    expect(output.guides[0]?.spacer).toBe("ACGTACGTACGTACGTAC");
  });

  it("rejects a sequence too short to contain a guide by name", async () => {
    const messages = failure(
      await ENGINE.run(
        request("crispr-guide-finding", { pam: "NGG", guideLength: 20 }, [dna("ACGTACGT")]),
      ),
      "science.crispr.sequence-too-short",
    );
    expect(messages.join(" ")).toContain("at least 23 bases are required");
  });

  it("rejects a PAM pattern outside the IUPAC DNA alphabet by name", async () => {
    failure(
      await ENGINE.run(
        request("crispr-guide-finding", { pam: "NGGX", guideLength: 20 }, [dna("ACGT".repeat(10))]),
      ),
      "science.crispr.invalid-pam",
    );
  });

  it("rejects a protein input", async () => {
    failure(
      await ENGINE.run(request("crispr-guide-finding", {}, [protein("MAG")])),
      "science.crispr.unsupported-molecule",
    );
  });
});

describe("crispr-off-target-scan", () => {
  const guides = ["ACGTACGTACGTACGTACGT"];

  it("names the unsupported scan and its Cas-OFFinder reason", async () => {
    const messages = failure(
      await ENGINE.run(
        request(
          "crispr-off-target-scan",
          { guides, pam: "NGG", guideLength: 20, maxMismatches: 4 },
          [dna("A".repeat(60))],
        ),
      ),
      "science.crispr.off-target-scan-unavailable",
    );
    expect(messages.join(" ")).toContain("Cas-OFFinder");
    expect(messages.join(" ")).toContain("reference genome");
  });

  it("rejects a guide whose length does not match the declared parameter", async () => {
    failure(
      await ENGINE.run(
        request("crispr-off-target-scan", { guides: ["ACGT"], pam: "NGG", guideLength: 20 }, [
          dna("A".repeat(60)),
        ]),
      ),
      "science.crispr.guide-length-mismatch",
    );
  });

  it("rejects an ambiguous guide before the unsupported boundary", async () => {
    failure(
      await ENGINE.run(
        request(
          "crispr-off-target-scan",
          { guides: ["ACGTNCGTACGTACGTACGT"], pam: "NGG", guideLength: 20 },
          [dna("A".repeat(60))],
        ),
      ),
      "science.crispr.ambiguous-guide",
    );
  });

  it("rejects an empty reference sequence", async () => {
    failure(
      await ENGINE.run(
        request("crispr-off-target-scan", { guides, pam: "NGG", guideLength: 20 }, [dna("")]),
      ),
      "science.crispr.empty-reference",
    );
  });
});
