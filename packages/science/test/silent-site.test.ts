/**
 * Silent restriction-site engineering.
 *
 * Every positive case proves the invariant the operation promises: the
 * candidate's region residues are translated again through the `translation`
 * operation and must equal the protein the handler published. The edit shapes are
 * chosen so the expected answer is derived by hand from the genetic code, not
 * copied from the implementation.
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
  type SilentSiteEditOutput,
  type SilentSiteEditParameters,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function request(parameters: SilentSiteEditParameters, residues: string): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "silent-site-test",
    operation: "silent-site-edit",
    capabilityVersion: "1.0",
    parameters: parameters,
    inputs: [dna(residues)],
  };
}

async function run(parameters: SilentSiteEditParameters, residues: string): Promise<ScienceResult> {
  return ENGINE.run(request(parameters, residues));
}

async function ok(
  parameters: SilentSiteEditParameters,
  residues: string,
): Promise<SilentSiteEditOutput & { readonly diagnostics: readonly Diagnostic[] }> {
  const result = await run(parameters, residues);
  if (result.status !== "ok") {
    throw new Error(
      `expected a silent-site answer, got ${result.diagnostics
        .map((entry) => `${entry.code}: ${entry.message}`)
        .join(" | ")}`,
    );
  }
  const output = result.outputs[0]?.value as unknown as SilentSiteEditOutput;
  return { ...output, diagnostics: result.diagnostics };
}

async function codes(
  parameters: SilentSiteEditParameters,
  residues: string,
): Promise<readonly string[]> {
  const result = await run(parameters, residues);
  expect(result.status).toBe("error");
  return result.diagnostics.map((entry) => entry.code);
}

/** Translate a candidate's region residues through the public operation. */
async function translate(residues: string, codonTable = 1, frame: 0 | 1 | 2 = 0): Promise<string> {
  const result = await ENGINE.run({
    schemaVersion: 1,
    requestId: "silent-site-translation",
    operation: "translation",
    capabilityVersion: "1.0",
    parameters: { frame, codonTable },
    inputs: [dna(residues)],
  });
  if (result.status !== "ok") {
    throw new Error("the translation probe failed");
  }
  const output = result.outputs[0]?.value as unknown as { readonly residues: string };
  return output.residues;
}

async function expectInvariant(
  answer: SilentSiteEditOutput,
  codonTable = 1,
  frame: 0 | 1 | 2 = 0,
): Promise<void> {
  for (const candidate of answer.candidates) {
    expect(await translate(candidate.residues, codonTable, frame)).toBe(answer.protein);
  }
}

const CREATE_BAMHI: SilentSiteEditParameters = {
  start: 4,
  end: 16,
  frameStart: 0,
  enzyme: "BamHI",
  mode: "create",
  maxChanges: 1,
};

const FLANKED = "TTTT" + "ATGGGATCTTAA" + "CCCC";

describe("silent-site-edit", () => {
  it("creates a BamHI site with one synonymous base inside the region", async () => {
    const answer = await ok(CREATE_BAMHI, FLANKED);

    expect(answer.protein).toBe("MGS*");
    expect(answer.enzyme).toEqual({ name: "BamHI", site: "GGATCC" });
    expect(answer.mode).toBe("create");
    expect(answer.candidates).toHaveLength(1);
    const candidate = answer.candidates[0];
    expect(candidate?.changes).toEqual([{ position: 12, from: "T", to: "C" }]);
    // The replacement is the region only, not the whole molecule.
    expect(candidate?.residues).toBe("ATGGGATCCTAA");
    expect(candidate?.createdSites).toEqual([{ position: 7, strand: 1 }]);
    expect(candidate?.removedSites).toEqual([]);
    await expectInvariant(answer);
  });

  it("keeps the bases before the first codon and reports input coordinates", async () => {
    const answer = await ok(
      {
        start: 0,
        end: 13,
        frameStart: 1,
        enzyme: "BamHI",
        mode: "create",
        maxChanges: 1,
      },
      "AATGGGATCTTAA",
    );

    expect(answer.protein).toBe("MGS*");
    expect(answer.diagnostics).toEqual([]);
    expect(answer.candidates).toHaveLength(1);
    const candidate = answer.candidates[0];
    expect(candidate?.changes).toEqual([{ position: 9, from: "T", to: "C" }]);
    expect(candidate?.residues).toBe("AATGGGATCCTAA");
    expect(candidate?.residues.charAt(0)).toBe("A");
    await expectInvariant(answer, 1, 1);
  });

  it("creates a site that starts in the non-coding frame offset", async () => {
    // The occurrence at 0..5 needs only the coding base at 3 changed: GAC
    // (aspartate) becomes GAT (aspartate), so the leading base at 0 is kept.
    const answer = await ok(
      {
        start: 0,
        end: 13,
        frameStart: 1,
        enzyme: "BamHI",
        mode: "create",
        maxChanges: 1,
      },
      "GGACCCTGCTTAA",
    );

    expect(answer.protein).toBe("DPA*");
    expect(answer.candidates).toHaveLength(1);
    const candidate = answer.candidates[0];
    expect(candidate?.changes).toEqual([{ position: 3, from: "C", to: "T" }]);
    expect(candidate?.residues).toBe("GGATCCTGCTTAA");
    expect(candidate?.createdSites).toEqual([{ position: 0, strand: 1 }]);
    expect(candidate?.removedSites).toEqual([]);
    await expectInvariant(answer, 1, 1);
  });

  it("removes every occurrence of a repeated site with minimal substitutions", async () => {
    const answer = await ok(
      {
        start: 0,
        end: 18,
        frameStart: 0,
        enzyme: "BamHI",
        mode: "destroy",
        maxChanges: 2,
      },
      "ATGGGATCCGGATCCTAA",
    );

    expect(answer.protein).toBe("MGSGS*");
    // Four codon positions can break the two occurrences, so 3 x 3 x 4 pairs.
    expect(answer.candidates).toHaveLength(36);
    for (const candidate of answer.candidates) {
      expect(candidate.changes).toHaveLength(2);
      expect(candidate.createdSites).toEqual([]);
      expect(candidate.removedSites).toEqual([
        { position: 3, strand: 1 },
        { position: 9, strand: 1 },
      ]);
    }
    const first = answer.candidates[0];
    expect(first?.changes).toEqual([
      { position: 5, from: "A", to: "C" },
      { position: 11, from: "A", to: "C" },
    ]);
    expect(first?.residues).toBe("ATGGGCTCCGGCTCCTAA");
    await expectInvariant(answer);
  });

  it("refuses a single-substitution destroy when both occurrences must be broken", async () => {
    expect(
      await codes(
        {
          start: 0,
          end: 18,
          frameStart: 0,
          enzyme: "BamHI",
          mode: "destroy",
          maxChanges: 1,
        },
        "ATGGGATCCGGATCCTAA",
      ),
    ).toEqual(["science.silent-site.no-candidate"]);
  });

  it("recognises a site on the reverse strand", async () => {
    const answer = await ok(
      {
        start: 0,
        end: 12,
        frameStart: 0,
        enzyme: "BsaI",
        mode: "create",
        maxChanges: 1,
      },
      "ATGGAGACTTAA",
    );

    expect(answer.enzyme).toEqual({ name: "BsaI", site: "GGTCTC" });
    expect(answer.protein).toBe("MET*");
    expect(answer.candidates).toHaveLength(1);
    const candidate = answer.candidates[0];
    expect(candidate?.changes).toEqual([{ position: 8, from: "T", to: "C" }]);
    expect(candidate?.createdSites).toEqual([{ position: 3, strand: -1 }]);
    expect(candidate?.removedSites).toEqual([]);
    await expectInvariant(answer);
  });

  it("matches IUPAC recognition codes and orders equal positions by base", async () => {
    const answer = await ok(
      {
        start: 0,
        end: 12,
        frameStart: 0,
        enzyme: "EcoRII",
        mode: "create",
        maxChanges: 1,
      },
      "ATGCCGGGTTAA",
    );

    expect(answer.enzyme).toEqual({ name: "EcoRII", site: "CCWGG" });
    expect(answer.protein).toBe("MPG*");
    expect(answer.candidates.map((candidate) => candidate.changes)).toEqual([
      [{ position: 5, from: "G", to: "A" }],
      [{ position: 5, from: "G", to: "T" }],
    ]);
    for (const candidate of answer.candidates) {
      expect(candidate.createdSites).toEqual([{ position: 3, strand: 1 }]);
    }
    expect(answer.candidates.map((candidate) => candidate.residues)).toEqual([
      "ATGCCAGGTTAA",
      "ATGCCTGGTTAA",
    ]);
    await expectInvariant(answer);
  });

  it("finds a two-base creation only when maxChanges allows it", async () => {
    const parameters: SilentSiteEditParameters = {
      start: 0,
      end: 12,
      frameStart: 0,
      enzyme: "BamHI",
      mode: "create",
      maxChanges: 2,
    };
    const answer = await ok(parameters, "ATGGGTTCTTAA");
    expect(answer.protein).toBe("MGS*");
    expect(answer.candidates).toHaveLength(1);
    const candidate = answer.candidates[0];
    expect(candidate?.changes).toEqual([
      { position: 5, from: "T", to: "A" },
      { position: 8, from: "T", to: "C" },
    ]);
    expect(candidate?.createdSites).toEqual([{ position: 3, strand: 1 }]);
    await expectInvariant(answer);

    expect(await codes({ ...parameters, maxChanges: 1 }, "ATGGGTTCTTAA")).toEqual([
      "science.silent-site.no-candidate",
    ]);
  });

  it("returns the same deterministic list for the same request", async () => {
    const first = await ok(
      {
        start: 0,
        end: 18,
        frameStart: 0,
        enzyme: "BamHI",
        mode: "destroy",
        maxChanges: 2,
      },
      "ATGGGATCCGGATCCTAA",
    );
    const second = await ok(
      {
        start: 0,
        end: 18,
        frameStart: 0,
        enzyme: "BamHI",
        mode: "destroy",
        maxChanges: 2,
      },
      "ATGGGATCCGGATCCTAA",
    );
    expect(second.candidates).toEqual(first.candidates);
    const positions = first.candidates.map((candidate) => candidate.changes[0]?.position ?? -1);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
  });

  it("warns when a create candidate also removes an existing occurrence", async () => {
    const answer = await ok(
      {
        start: 0,
        end: 9,
        frameStart: 0,
        enzyme: "AAG",
        mode: "create",
        maxChanges: 1,
      },
      "ATGAAGAGT",
    );

    expect(answer.protein).toBe("MKS");
    expect(answer.candidates).toHaveLength(1);
    expect(answer.candidates[0]?.createdSites).toEqual([{ position: 5, strand: 1 }]);
    expect(answer.candidates[0]?.removedSites).toEqual([{ position: 3, strand: 1 }]);
    expect(answer.diagnostics.map((entry) => [entry.code, entry.severity])).toEqual([
      ["science.silent-site.side-effect", "warning"],
    ]);
    await expectInvariant(answer);
  });

  it("refuses an unknown enzyme by name", async () => {
    expect(await codes({ ...CREATE_BAMHI, enzyme: "NotAnEnzyme" }, FLANKED)).toEqual([
      "science.silent-site.unknown-enzyme",
    ]);
  });

  it("refuses a region that is not a whole number of codons", async () => {
    expect(await codes({ ...CREATE_BAMHI, start: 4, end: 15 }, FLANKED)).toEqual([
      "science.silent-site.region-not-codon-multiple",
    ]);
  });

  it("refuses a region outside the molecule or empty", async () => {
    expect(await codes({ ...CREATE_BAMHI, end: 999 }, FLANKED)).toEqual([
      "science.silent-site.region-out-of-range",
    ]);
    expect(await codes({ ...CREATE_BAMHI, start: 10, end: 10 }, FLANKED)).toEqual([
      "science.silent-site.region-out-of-range",
    ]);
    expect(await codes({ ...CREATE_BAMHI, start: 0, end: 0 }, FLANKED)).toEqual([
      "science.silent-site.region-out-of-range",
    ]);
  });

  it("refuses a region whose codons have no synonyms", async () => {
    expect(
      await codes(
        {
          start: 0,
          end: 12,
          frameStart: 0,
          enzyme: "BamHI",
          mode: "create",
        },
        "ATGTGGATGTGG",
      ),
    ).toEqual(["science.silent-site.no-editable-codon"]);
  });

  it("refuses an ambiguous codon", async () => {
    expect(
      await codes(
        {
          start: 0,
          end: 9,
          frameStart: 0,
          enzyme: "BamHI",
          mode: "create",
        },
        "ATGNNTAAA",
      ),
    ).toEqual(["science.silent-site.ambiguous-codon"]);
  });

  it("refuses a destroy request when the site is absent", async () => {
    expect(
      await codes(
        {
          start: 0,
          end: 12,
          frameStart: 0,
          enzyme: "BamHI",
          mode: "destroy",
        },
        "ATGGGATCTTAA",
      ),
    ).toEqual(["science.silent-site.no-site"]);
  });

  it("removes a site that overlaps the non-coding frame offset", async () => {
    // The occurrence at 0..5 is broken by changing only the coding base at 3:
    // GAT (aspartate) becomes GAC (aspartate).
    const answer = await ok(
      {
        start: 0,
        end: 13,
        frameStart: 1,
        enzyme: "BamHI",
        mode: "destroy",
        maxChanges: 1,
      },
      "GGATCCCGCTTAA",
    );

    expect(answer.protein).toBe("DPA*");
    expect(answer.candidates).toHaveLength(1);
    const candidate = answer.candidates[0];
    expect(candidate?.changes).toEqual([{ position: 3, from: "T", to: "C" }]);
    expect(candidate?.residues).toBe("GGACCCCGCTTAA");
    expect(candidate?.createdSites).toEqual([]);
    expect(candidate?.removedSites).toEqual([{ position: 0, strand: 1 }]);
    await expectInvariant(answer, 1, 1);
  });

  it("refuses a stop introduction even when the protein would be unchanged", async () => {
    // Code 27 translates TGA as tryptophan but also lists it as a stop, so
    // TGG -> TGA preserves the protein and introduces a stop.
    expect(
      await codes(
        {
          start: 0,
          end: 3,
          frameStart: 0,
          enzyme: "TGA",
          mode: "create",
          maxChanges: 1,
          codonTable: 27,
        },
        "TGG",
      ),
    ).toEqual(["science.silent-site.stop-introduced"]);
  });

  it("refuses a saturated region instead of searching unbounded", async () => {
    const saturated = "AAA".repeat(70);
    expect(
      await codes(
        {
          start: 0,
          end: saturated.length,
          frameStart: 0,
          enzyme: "AA",
          mode: "destroy",
          maxChanges: 2,
        },
        saturated,
      ),
    ).toEqual(["science.silent-site.search-limited"]);
  });

  it("rejects parameters outside the contract before the handler runs", async () => {
    const result = await run({ ...CREATE_BAMHI, maxChanges: 0 }, FLANKED);
    expect(result.status).toBe("error");
    expect(result.diagnostics.map((entry) => entry.code)).toEqual(["science.invalid-parameters"]);
  });
});
