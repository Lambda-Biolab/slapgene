/**
 * R5a handler conformance: the real engine against the committed corpus.
 *
 * This suite runs the TS implementations, not an echo double: every positive
 * case must reproduce the legacy-derived expectation and the rejection case must
 * fail with the recorded diagnostic code.
 */
import { fileURLToPath } from "node:url";

import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  IMPLEMENTED_SCIENCE_OPERATIONS,
  reverseComplement,
  SCIENCE_OPERATION_SPECS,
  verifyGoldenCorpus,
  type GoldenFixture,
} from "../src/index.js";
import { readGoldenCorpus } from "../src/node.js";
import { issueCodes } from "./helpers.js";

const FIXTURE_DIR = fileURLToPath(
  new URL("../../../tests/science/fixtures/golden", import.meta.url),
);

function loadCorpus(): readonly GoldenFixture[] {
  const parsed = readGoldenCorpus(FIXTURE_DIR, SCIENCE_OPERATION_SPECS);
  if (!parsed.ok) {
    throw new Error(
      `Invalid corpus: ${parsed.diagnostics.map((entry) => `${entry.code} ${entry.message}`).join(" | ")}`,
    );
  }
  return parsed.value;
}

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

async function errorCodes(result: ScienceResult): Promise<readonly string[]> {
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  expect(result.reason).toBe("failed");
  return issueCodes(result.diagnostics);
}

const ENGINE = createSlapGeneScienceEngine();
const FORWARD = "AACCGGTTACGTACCA";
const REVERSE = "TTGCATGCGGATCCTAA";

describe("R5b implemented science engine", () => {
  it("advertises exactly the implemented operations", () => {
    expect(
      ENGINE.capabilities()
        .map((entry) => entry.operation)
        .sort(),
    ).toEqual([...IMPLEMENTED_SCIENCE_OPERATIONS].sort());
    expect([...IMPLEMENTED_SCIENCE_OPERATIONS].sort()).toEqual([
      "cloning-digest",
      "cloning-ligation",
      "codon-optimisation",
      "codon-usage",
      "contig-overlap",
      "crispr-guide-finding",
      "crispr-off-target-scan",
      "dna-calculations",
      "enzyme-site-search",
      "gateway-bp",
      "gateway-bp-lr",
      "gateway-lr",
      "gc-cloning",
      "gel-simulation",
      "gibson-assembly",
      "golden-gate-assembly",
      "in-fusion-assembly",
      "melting-temperature",
      "mutagenesis-apply",
      "mutagenesis-primer-design",
      "oligo-hairpin",
      "oligo-heterodimer",
      "oligo-homodimer",
      "orf-finding",
      "overlapping-primer-design",
      "pairwise-alignment",
      "pcr-amplification",
      "pcr-inverse",
      "pcr-overlap-extension",
      "pcr-primer-design",
      "primer-binding-sites",
      "primer-hybridization",
      "protein-properties",
      "restriction-digest",
      "reverse-complement",
      "rna-fold",
      "silent-site-edit",
      "ta-cloning",
      "topo-blunt-cloning",
      "topo-directional-cloning",
      "topo-ta-cloning",
      "translation",
    ]);
  });

  it("reproduces every golden case, including the rejections", async () => {
    const corpus = loadCorpus().filter((fixture) =>
      IMPLEMENTED_SCIENCE_OPERATIONS.includes(fixture.operation),
    );
    const report = await verifyGoldenCorpus(ENGINE, corpus);

    expect(report.checked).toBe(251);
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
  });

  describe("pcr-amplification rejections", () => {
    it("names a forward primer with no binding site", async () => {
      const result = await ENGINE.run(
        request(
          "pcr-amplification",
          { forwardPrimer: "GGGGGGGGGGGGGGGG", reversePrimer: REVERSE, circular: false },
          [dna(FORWARD + REVERSE)],
        ),
      );
      expect(await errorCodes(result)).toContain("science.pcr.forward-primer-not-annealed");
    });

    it("names a forward primer supplied in the reverse orientation", async () => {
      const result = await ENGINE.run(
        request(
          "pcr-amplification",
          {
            forwardPrimer: "TGGTACGTAACCGGTT",
            reversePrimer: REVERSE,
            circular: false,
          },
          [dna(FORWARD + REVERSE)],
        ),
      );
      expect(await errorCodes(result)).toContain("science.pcr.primer-orientation-mismatch");
    });

    it("names out-of-range binding sites on a linear template", async () => {
      const result = await ENGINE.run(
        request(
          "pcr-amplification",
          {
            forwardPrimer: REVERSE,
            reversePrimer: "TGGTACGTAACCGGTT",
            circular: false,
          },
          [dna(FORWARD + REVERSE)],
        ),
      );
      expect(await errorCodes(result)).toContain("science.pcr.amplicon-out-of-range");
    });

    it("names a primer shorter than the legacy annealing floor", async () => {
      const result = await ENGINE.run(
        request(
          "pcr-amplification",
          { forwardPrimer: FORWARD.slice(0, 12), reversePrimer: REVERSE, circular: false },
          [dna(FORWARD + REVERSE)],
        ),
      );
      expect(await errorCodes(result)).toContain("science.pcr.primer-too-short");
    });

    it("names an ambiguous multi-site product", async () => {
      const template = FORWARD + "GGGG" + FORWARD + REVERSE;
      const result = await ENGINE.run(
        request(
          "pcr-amplification",
          {
            forwardPrimer: FORWARD,
            reversePrimer: reverseComplement(REVERSE),
            circular: false,
          },
          [dna(template)],
        ),
      );
      expect(await errorCodes(result)).toContain("science.pcr.ambiguous-product");
    });
  });

  describe("pcr-inverse rejection", () => {
    it("requires a circular template", async () => {
      const result = await ENGINE.run(
        request("pcr-inverse", { forwardPrimer: REVERSE, reversePrimer: "TGGTACGTAACCGGTT" }, [
          dna(FORWARD + REVERSE),
        ]),
      );
      expect(await errorCodes(result)).toContain("science.pcr.template-not-circular");
    });
  });

  describe("R5b analysis rejections", () => {
    it("rejects a protein input for reverse complement", async () => {
      const result = await ENGINE.run(request("reverse-complement", {}, [protein("MK")]));
      expect(await errorCodes(result)).toContain("science.reverse-complement.unsupported-molecule");
    });

    it("names an unassigned translation table", async () => {
      const result = await ENGINE.run(
        request("translation", { frame: 0, codonTable: 7 }, [dna("ATGTGA")]),
      );
      expect(await errorCodes(result)).toContain("science.translation.unsupported-codon-table");
    });

    it("names an unassigned ORF table", async () => {
      const result = await ENGINE.run(
        request("orf-finding", { minAminoAcids: 1, codonTable: 7, requireStart: true }, [
          dna("ATGAAATAG"),
        ]),
      );
      expect(await errorCodes(result)).toContain("science.orf.unsupported-codon-table");
    });

    it("rejects a non-ACGT oligo instead of returning the legacy zero sentinel", async () => {
      const result = await ENGINE.run(
        request("melting-temperature", { naMillimolar: 50, oligoNanomolar: 250 }, [dna("AN")]),
      );
      expect(await errorCodes(result)).toContain("science.melting-temperature.invalid-oligo");
    });

    it("rejects an empty digest template", async () => {
      const result = await ENGINE.run(
        request(
          "restriction-digest",
          {
            enzymes: [{ name: "EcoRI", site: "GAATTC", cutFwd: 1, cutRev: 5, overhang: "5'" }],
          },
          [dna("")],
        ),
      );
      expect(await errorCodes(result)).toContain("science.digest.empty-template");
    });

    it("names both enzymes and both ends when two cuts collide at one position", async () => {
      const result = await ENGINE.run(
        request(
          "cloning-digest",
          {
            enzymes: [
              { name: "StickyRI", site: "GAATTC", cutFwd: 1, cutRev: 5, overhang: "5'" },
              { name: "BluntRI", site: "GAATTC", cutFwd: 1, cutRev: 1, overhang: "blunt" },
            ],
          },
          [dna("TTTGAATTCTTT")],
        ),
      );
      expect(await errorCodes(result)).toContain("science.digest.ambiguous-cut");
      if (result.status !== "error") {
        throw new Error("expected an error result");
      }
      const message = result.diagnostics.map((entry) => entry.message).join(" | ");
      // The user can only recover by deselecting one of the two enzymes, so the
      // diagnostic has to name both of them and the ends that disagree.
      expect(message).toContain("StickyRI");
      expect(message).toContain("BluntRI");
      expect(message).toContain("5' AATT");
      expect(message).toContain("blunt");
    });

    it("rejects methylation blocking on a non-palindromic site", async () => {
      const result = await ENGINE.run(
        request(
          "enzyme-site-search",
          {
            enzymes: [{ name: "BsaI", site: "GGTCTC", cutFwd: 7, cutRev: 11, overhang: "5'" }],
            methylationSources: ["dam"],
          },
          [dna("AAAAGGTCTCAAAAAGAGACCTTTT")],
        ),
      );
      expect(await errorCodes(result)).toContain(
        "science.enzyme-search.unsupported-methylation-enzyme",
      );
    });

    it("rejects a protein template for enzyme site search", async () => {
      const result = await ENGINE.run(
        request(
          "enzyme-site-search",
          {
            enzymes: [{ name: "MboI", site: "GATC", cutFwd: 0, cutRev: 4, overhang: "5'" }],
            methylationSources: ["dam"],
          },
          [protein("MK")],
        ),
      );
      expect(await errorCodes(result)).toContain("science.enzyme-search.unsupported-molecule");
    });

    it("rejects an invalid methylation source before the handler runs", async () => {
      const result = await ENGINE.run(
        request(
          "enzyme-site-search",
          {
            enzymes: [{ name: "MboI", site: "GATC", cutFwd: 0, cutRev: 4, overhang: "5'" }],
            methylationSources: ["dam", "bogus"],
          },
          [dna("GATC")],
        ),
      );
      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(result.reason).toBe("invalid-request");
        expect(issueCodes(result.diagnostics)).toContain("science.invalid-parameters");
      }
    });
  });

  describe("R5b translation compatibility", () => {
    it("resolves table-2 degenerate codons as Biopython does but keeps table 1 literal", async () => {
      // Legacy oracle: translate("GCNCCNAGRRACSAAATGMTC", 0, 2) == "AP*BZMJ"
      // through Biopython; the legacy table-1 dictionary returns "XXXXXMX".
      const residues = "GCNCCNAGRRACSAAATGMTC";
      const table2 = await ENGINE.run(
        request("translation", { frame: 0, codonTable: 2 }, [dna(residues)]),
      );
      expect(table2.status).toBe("ok");
      if (table2.status === "ok") {
        expect(table2.outputs[0]?.value).toEqual({ residues: "AP*BZMJ" });
      }

      const table1 = await ENGINE.run(
        request("translation", { frame: 0, codonTable: 1 }, [dna(residues)]),
      );
      expect(table1.status).toBe("ok");
      if (table1.status === "ok") {
        expect(table1.outputs[0]?.value).toEqual({ residues: "XXXXXMX" });
      }
    });

    it("rejects a one-base oligo instead of returning a number", async () => {
      const result = await ENGINE.run(
        request("melting-temperature", { naMillimolar: 50, oligoNanomolar: 250 }, [dna("A")]),
      );
      expect(await errorCodes(result)).toContain("science.melting-temperature.invalid-oligo");
    });
  });

  describe("cloning-ligation rejection", () => {
    it("rejects a sticky end joined to a blunt end", async () => {
      const result = await ENGINE.run(
        request(
          "cloning-ligation",
          {
            circular: false,
            fragments: [
              {
                residues: "AAAA",
                leftEnd: { kind: "blunt", sequence: "" },
                rightEnd: { kind: "5'", sequence: "AATT" },
              },
              {
                residues: "CCCC",
                leftEnd: { kind: "blunt", sequence: "" },
                rightEnd: { kind: "blunt", sequence: "" },
              },
            ],
          },
          [dna("AAAACCCC")],
        ),
      );
      expect(await errorCodes(result)).toContain("science.ligation.incompatible-ends");
    });

    it("accepts a compatible circular junction", async () => {
      const result = await ENGINE.run(
        request(
          "cloning-ligation",
          {
            circular: true,
            fragments: [
              {
                residues: "AATTCCCC",
                leftEnd: { kind: "5'", sequence: "AATT" },
                rightEnd: { kind: "5'", sequence: "AATT" },
              },
            ],
          },
          [dna("AATTCCCC", "circular")],
        ),
      );
      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.outputs[0]?.value).toEqual({
          product: "AATTCCCC",
          length: 8,
          topology: "circular",
          junctions: [],
        });
      }
    });
  });

  describe("R6a alignment and contig rejections", () => {
    const scoring = { match: 2, mismatch: -1, gapOpen: -0.5, gapExtend: -0.1 };
    const contigScoring = { ...scoring, gapOpen: -2, gapExtend: -0.5 };

    it("names a pairwise request without exactly two inputs", async () => {
      const result = await ENGINE.run(
        request("pairwise-alignment", { ...scoring, mode: "global" }, [dna("ACGT")]),
      );
      expect(await errorCodes(result)).toContain("science.alignment.input-count");
    });

    it("names a local alignment with no positive match", async () => {
      const result = await ENGINE.run(
        request("pairwise-alignment", { ...scoring, mode: "local" }, [dna("GGGG"), dna("TTTT")]),
      );
      expect(await errorCodes(result)).toContain("science.alignment.no-local-match");
    });

    it("names a contig overlap below the minimum length", async () => {
      const result = await ENGINE.run(
        request("contig-overlap", { minOverlap: 20, minIdentity: 0.9, ...contigScoring }, [
          dna("ACGTACGTAC"),
          dna("ACGTACGTAC"),
        ]),
      );
      expect(await errorCodes(result)).toContain("science.contig.overlap-too-short");
    });

    it("names a contig overlap below the minimum identity", async () => {
      const result = await ENGINE.run(
        request("contig-overlap", { minOverlap: 10, minIdentity: 1.0, ...contigScoring }, [
          dna("ACGTACGTACGTACGTACGT"),
          dna("ACGTACGTACGTACGTTCGT"),
        ]),
      );
      expect(await errorCodes(result)).toContain("science.contig.overlap-identity-too-low");
    });

    it("names a pair with no positive end-anchored overlap", async () => {
      const result = await ENGINE.run(
        request("contig-overlap", { minOverlap: 10, minIdentity: 0.9, ...contigScoring }, [
          dna("AAAAAAAAAAAAAAAAAAAA"),
          dna("CCCCCCCCCCCCCCCCCCCC"),
        ]),
      );
      expect(await errorCodes(result)).toContain("science.contig.no-overlap");
    });

    it("rejects a protein read for contig overlap", async () => {
      const result = await ENGINE.run(
        request("contig-overlap", { minOverlap: 1, minIdentity: 0.9, ...contigScoring }, [
          protein("MK"),
          dna("ACGT"),
        ]),
      );
      expect(await errorCodes(result)).toContain("science.contig.unsupported-molecule");
    });
  });
});
