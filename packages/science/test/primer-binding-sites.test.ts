/**
 * R5e primer binding-site mapping.
 *
 * The legacy-derived corpus (`tests/science/fixtures/golden/primer-binding-sites.json`)
 * is the parity authority; these tests keep the operation readable and pin the
 * circular span convention, the IUPAC matching rule and every named rejection.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  reverseComplement,
  runPrimerBindingSites,
  type PrimerBindingSitesOutput,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

function dna(residues: string, topology: "linear" | "circular" = "linear"): ScienceSequenceInput {
  return { kind: "sequence", molecule: "dna", topology, strandedness: "double", residues };
}

function rna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "rna",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

function request(primer: string, inputs: readonly ScienceSequenceInput[]): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "primer-binding-sites-test",
    operation: "primer-binding-sites",
    capabilityVersion: "1.0",
    parameters: { primer },
    inputs,
  };
}

async function run(
  primer: string,
  inputs: readonly ScienceSequenceInput[],
): Promise<ScienceResult> {
  return ENGINE.run(request(primer, inputs));
}

function rejectionCode(result: ScienceResult): string {
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  expect(result.reason).toBe("failed");
  return result.diagnostics.map((entry) => entry.code).join(",");
}

function output(result: ScienceResult): PrimerBindingSitesOutput {
  expect(result.status).toBe("ok");
  if (result.status !== "ok") {
    throw new Error("expected an ok result");
  }
  const value = result.outputs[0]?.value;
  expect(value).toBeDefined();
  return value as PrimerBindingSitesOutput;
}

describe("primer-binding-sites matching", () => {
  it("finds a forward site with legacy coordinates, GC and Tm", async () => {
    const sites = output(await run("GATTACA", [dna("AAAGATTACATTT")])).sites;

    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({
      start: 3,
      end: 10,
      strand: 1,
      sequence: "GATTACA",
    });
    expect(sites[0]?.gcPercent).toBeCloseTo(28.57142857142857, 10);
    expect(sites[0]?.tm).toBeCloseTo(-3.743971424158474, 6);
  });

  it("finds a reverse-strand site and reports the top-strand footprint", async () => {
    const sites = output(await run("CGTAAGC", [dna("TTTGCTTACGAAA")])).sites;

    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({
      start: 3,
      end: 10,
      strand: -1,
      sequence: reverseComplement("CGTAAGC"),
    });
    expect(sites[0]?.tm).toBeCloseTo(11.104052289520723, 6);
  });

  it("reports a circular origin-spanning site without leaving [0, size]", async () => {
    const template = "GGTTA" + "T".repeat(14) + "G" + "AACC";
    const sites = output(await run("AACCGGTTA", [dna(template, "circular")])).sites;

    expect(template).toHaveLength(24);
    expect(sites).toEqual([
      expect.objectContaining({
        start: 20,
        end: 5,
        strand: 1,
        sequence: "AACCGGTTA",
      }),
    ]);
    const site = sites[0];
    expect(site?.start).toBeGreaterThanOrEqual(0);
    expect(site?.end).toBeGreaterThanOrEqual(0);
    expect(site?.end).toBeLessThan(site?.start ?? 0);
    expect((template.slice(20) + template).slice(0, 9)).toBe("AACCGGTTA");
  });

  it("does not invent an origin-spanning site on a linear template", async () => {
    const template = "GGTTA" + "T".repeat(14) + "G" + "AACC";
    const sites = output(await run("AACCGGTTA", [dna(template)])).sites;

    expect(sites).toEqual([]);
  });

  it("reports a reverse-strand circular wrap with the same convention", async () => {
    const template = "ACG" + "T".repeat(13) + "GCTT";
    const sites = output(await run("CGTAAGC", [dna(template, "circular")])).sites;

    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({
      start: 16,
      end: 3,
      strand: -1,
      sequence: "GCTTACG",
    });
  });

  it("treats the primer as an IUPAC pattern on both strands", async () => {
    const sites = output(await run("GCN", [dna("AAAGCATTTGCCAAA")])).sites;

    expect(sites.map((site) => [site.start, site.strand, site.sequence, site.tm])).toEqual([
      [2, -1, "NGC", null],
      [3, 1, "GCN", null],
      [8, -1, "NGC", null],
      [9, 1, "GCN", null],
    ]);
    expect(sites.every((site) => site.gcPercent === (2 / 3) * 100)).toBe(true);
  });

  it("returns an empty site list when nothing matches", async () => {
    const result = await run("GGGGCCCC", [dna("AAAAAAAAAA")]);

    expect(result.status).toBe("ok");
    expect(output(result)).toEqual({ sites: [] });
  });

  it("reports every duplicate site", async () => {
    const template = "AAA" + "AGCTGA" + "CCC" + "AGCTGA" + "TTT";
    const sites = output(await run("AGCTGA", [dna(template)])).sites;

    expect(sites.map((site) => site.start)).toEqual([3, 12]);
    expect(sites.map((site) => site.end)).toEqual([9, 18]);
  });

  it("scans the reverse strand once for a palindromic primer", async () => {
    const sites = output(await run("GAATTC", [dna("AAAGAATTCTTT")])).sites;

    expect(sites.map((site) => [site.start, site.strand])).toEqual([[3, 1]]);
  });

  it("uppercases a lowercase primer like the legacy scan", () => {
    const sites = runPrimerBindingSites({ primer: "gattaca" }, [dna("AAAGATTACATTT")]).sites;

    expect(sites).toHaveLength(1);
    expect(sites[0]?.sequence).toBe("GATTACA");
  });
});

describe("primer-binding-sites rejections", () => {
  it("names an empty primer", async () => {
    expect(rejectionCode(await run("", [dna("ACGT")]))).toContain(
      "science.primer-binding-sites.empty-primer",
    );
  });

  it("names a primer containing a non-DNA character", async () => {
    for (const primer of ["GATTACZ", "ACGU"] as const) {
      expect(rejectionCode(await run(primer, [dna("ACGTACGT")]))).toContain(
        "science.primer-binding-sites.non-dna-primer",
      );
    }
  });

  it("names a primer longer than the template", async () => {
    expect(rejectionCode(await run("ACGTACGT", [dna("ACG")]))).toContain(
      "science.primer-binding-sites.primer-longer-than-template",
    );
  });

  it("names a non-DNA template molecule", async () => {
    expect(rejectionCode(await run("ACGT", [rna("ACGUACGU")]))).toContain(
      "science.primer-binding-sites.unsupported-molecule",
    );
  });

  it("names a wrong template input count", async () => {
    expect(rejectionCode(await run("ACGT", [dna("ACGT"), dna("ACGT")]))).toContain(
      "science.primer-binding-sites.input-count",
    );
  });
});
