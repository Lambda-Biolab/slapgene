/**
 * R5h edge-binding PCR primer design: TS handler against frozen oracle numbers.
 *
 * The corpus is the parity gate; this file pins the algorithm's reasoning
 * directly: the exact published pair for the flagship template, amplicon
 * identity through `pcr-amplification`, the 3'-GC-clamp rule that skips an
 * otherwise-qualifying 22-mer, the best-effort flag semantics, the named
 * rejections, determinism, and the self-consistency of `tmCelsius` with
 * `melting-temperature` of the published primer.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  type PcrPrimerDesignOutput,
  runMeltingTemperature,
  runPrimerBindingSites,
} from "../src/index.js";
import { issueCodes } from "./helpers.js";

const ENGINE = createSlapGeneScienceEngine();

const BALANCED =
  "GGTAATCCAGCACAATTCGCGTGTGCTGTTAAATCGTACGACCCGCACCCATTTACACGCCCCTTAGAACTTTGAGCTATCGGAGTCAGT" +
  "CGCGCCCGTTTAGATGGAAGAGTGTTGGGGACCTGACTGCTGAACAGTCGTTTGATAGACGCTTGGTTCGTACCCCAAGGGTTGTATACT" +
  "TACCGGAAAAGTGACGTTACTCGCCAGGTGTTTCTTCGCGCCGACTATCAGCTGAGGTGAAATCCGGCGATAAATAACTAAACCGCGGCG" +
  "TGATAATGGTCCCGCGATGAAATGTGGTAG";
const AT_RICH_EDGE = "TAAAATATAATTTTGCGCGCGCGC" + BALANCED.slice(24);
const CLAMP_RUN =
  "ATGATCAGTCACACTAGGGGGGTCGTAGCGACGGCGACGTGATAGTAGTTTTGGATCGCAAGGAATGTCTCAGCACGCAAGTCGGAATAA" +
  "TATACTCGACGTCTTCTTTTATGGTAGGCGCAAGATCGTACCGTCCGTTTTAAATACCTATATTTCCGGAGAAGTTATAGGGTACGGTGT" +
  "TGTAGGAAGATAATAGGCCCGCGCTCTACAGTGAGGGATTCGGGAAAATGCGTCATTGATATCGTGGTACGGTTAAGGTACTAGCGGCGC" +
  "TTGAAGAGCCATGTCTTGCCGAGAGGCGAT";
const AT_RICH_THREE_PRIME =
  "GGGGGTCAGGATGAAAGGATACATACAACGTCCTATATCAATCAGTCCTGCTCCGTGTCCGCTGCTGGCATTTCCAACTTTCTTAGAGAA" +
  "GTACACCCGTGACTAGCACTTCATCACGTCATCGTGGCCTCAACGCGCATCGTCGACGTAGCCTACCCATAAATACCTCCGTACTTAGCC" +
  "ATCGACCCGAACATCGGGTAAAATTTTAATATAATAATATTAATTAAATTTATAAAAT";
const ALL_AT = "ATATTTAAATATTAAATTTATAAATTATTTAAATTAATTTAATTAAATTTAATTAATTAAATT";
const EIGHTEEN = "ATGCGATCGATCGATCGA";

function dna(residues: string, molecule: "dna" | "rna" = "dna"): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule,
    topology: "linear",
    strandedness: molecule === "rna" ? "single" : "double",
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

async function design(
  residues: string,
  molecule: "dna" | "rna" = "dna",
): Promise<PcrPrimerDesignOutput> {
  const result = await ENGINE.run(request("pcr-primer-design", {}, [dna(residues, molecule)]));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as PcrPrimerDesignOutput;
}

async function rejection(
  residues: string,
  molecule: "dna" | "rna" = "dna",
): Promise<ScienceResult> {
  return await ENGINE.run(request("pcr-primer-design", {}, [dna(residues, molecule)]));
}

describe("pcr-primer-design parity with the legacy design_pcr_primers", () => {
  it("publishes the oracle pair for a GC-balanced 300 bp template", async () => {
    const output = await design(BALANCED);

    expect(output).toEqual({
      forward: {
        sequence: "GGTAATCCAGCACAATTCGCG",
        bindingStart: 0,
        bindingEnd: 21,
        tmCelsius: 58.36604752737469,
        gcPercent: 52.38095238095239,
      },
      reverse: {
        sequence: "CTACCACATTTCATCGCGGGA",
        bindingStart: 279,
        bindingEnd: 300,
        tmCelsius: 58.529600333104725,
        gcPercent: 52.38095238095239,
      },
      ampliconLength: 300,
      bestEffort: false,
    });
  });

  it("extends the forward binding through an AT-rich edge to reach the Tm window", async () => {
    const output = await design(AT_RICH_EDGE);

    // The 18..23 bp prefixes of the AT head never reach 58 °C; the first
    // qualifying region is the 24 bp head itself, at 59.98 °C.
    expect(output.forward.sequence).toBe("TAAAATATAATTTTGCGCGCGCGC");
    expect(output.forward.bindingEnd).toBe(24);
    expect(output.forward.tmCelsius).toBeCloseTo(59.9761020178139, 9);
    expect(output.bestEffort).toBe(false);
    expect(output.reverse.sequence).toBe("CTACCACATTTCATCGCGGGA");
  });

  it("skips a 22-mer that qualifies on Tm and GC but ends in six G", async () => {
    const output = await design(CLAMP_RUN);

    // template[:22] = ATGATCAGTCACACTAGGGGGG has Tm 58.75 °C and GC 54.55 %,
    // but its 3' run of six G violates the clamp, so the scan returns 23.
    expect(output.forward.sequence).toBe("ATGATCAGTCACACTAGGGGGGT");
    expect(output.forward.bindingEnd).toBe(23);
    expect(output.reverse.sequence).toBe("ATCGCCTCTCGGCAAGACA");
    expect(output.reverse.bindingStart).toBe(281);
    expect(output.bestEffort).toBe(false);
  });

  it("flags the best-effort pair when a pure-AT 3' edge cannot reach 58 °C", async () => {
    const output = await design(AT_RICH_THREE_PRIME);

    expect(output.forward.sequence).toBe("GGGGGTCAGGATGAAAGGATACA");
    expect(output.bestEffort).toBe(true);
    expect(output.reverse.sequence).toBe("ATTTTATAAATTTAATTAATATTATTATAT");
    expect(output.reverse.bindingStart).toBe(208);
    // The fallback maximises nothing but Tm proximity under the penalties: a
    // 30 bp all-AT suffix at 41.76 °C beats every shorter pure-AT candidate.
    expect(output.reverse.tmCelsius).toBeCloseTo(41.76248901778757, 9);
    expect(output.reverse.gcPercent).toBe(0);
  });

  it("flags both directions on an all-AT template", async () => {
    const output = await design(ALL_AT);

    expect(output.forward.sequence).toBe("ATATTTAAATATTAAATTTATAAATTATTT");
    expect(output.reverse.sequence).toBe("AATTTAATTAATTAAATTTAATTAAATTAA");
    expect(output.reverse.bindingStart).toBe(33);
    expect(output.ampliconLength).toBe(63);
    expect(output.bestEffort).toBe(true);
  });

  it("answers an 18 bp template with the whole molecule in both directions", async () => {
    const output = await design(EIGHTEEN);

    // With a single possible span, the fallback is forced: 54.92 °C misses the
    // window and the flag says so.
    expect(output.forward.sequence).toBe(EIGHTEEN);
    expect(output.reverse.sequence).toBe("TCGATCGATCGATCGCAT");
    expect(output.reverse.bindingStart).toBe(0);
    expect(output.ampliconLength).toBe(18);
    expect(output.bestEffort).toBe(true);
  });
});

describe("pcr-primer-design cross-operation consistency", () => {
  it("amplifies the template exactly through pcr-amplification", async () => {
    for (const template of [BALANCED, AT_RICH_EDGE, CLAMP_RUN]) {
      const output = await design(template);
      const pcr = await ENGINE.run(
        request(
          "pcr-amplification",
          {
            forwardPrimer: output.forward.sequence,
            reversePrimer: output.reverse.sequence,
            circular: false,
          },
          [dna(template)],
        ),
      );
      expect(pcr.status).toBe("ok");
      if (pcr.status === "ok") {
        const product = pcr.outputs[0]?.value as { product: string } | undefined;
        expect(product?.product).toBe(template);
      }
    }
  });

  it("finds the published pair at its declared spans with primer-binding-sites", async () => {
    const template = BALANCED;
    const output = await design(template);

    const sites = runPrimerBindingSites({ primer: output.forward.sequence }, [dna(template)]).sites;
    const forwardSites = sites.filter((site) => site.strand === 1);
    expect(forwardSites).toHaveLength(1);
    expect(forwardSites[0]).toMatchObject({ start: 0, end: 21 });

    const reverseSites = runPrimerBindingSites({ primer: output.reverse.sequence }, [
      dna(template),
    ]).sites;
    const reverseOnBottom = reverseSites.filter((site) => site.strand === -1);
    expect(reverseOnBottom).toHaveLength(1);
    expect(reverseOnBottom[0]).toMatchObject({ start: 279, end: 300 });
  });

  it("publishes a reverse Tm equal to melting-temperature of the published primer", async () => {
    const output = await design(CLAMP_RUN);
    const { celsius } = runMeltingTemperature({ naMillimolar: 50, oligoNanomolar: 250 }, [
      dna(output.reverse.sequence, "dna"),
    ]);
    expect(output.reverse.tmCelsius).toBe(celsius);
  });

  it("is deterministic across repeated calls", async () => {
    const first = JSON.stringify(await design(AT_RICH_THREE_PRIME));
    const second = JSON.stringify(await design(AT_RICH_THREE_PRIME));
    expect(second).toBe(first);
  });

  it("lets the core envelope reject a lowercase template before the handler", async () => {
    const result = await ENGINE.run(
      request("pcr-primer-design", {}, [dna(BALANCED.toLowerCase())]),
    );
    // The core schema admits only upper-case IUPAC residues, so the handler's
    // defensive upper-casing is reachable only through a direct call.
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain("science.invalid-residues");
    }
  });
});

describe("pcr-primer-design rejections", () => {
  it("names a template shorter than the 18 bp binding floor", async () => {
    const result = await rejection(CLAMP_RUN.slice(0, 17));
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.pcr-primer-design.template-too-short",
      );
    }
  });

  it("names an ambiguous residue instead of degrading through the legacy 0.0 sentinel", async () => {
    const result = await rejection(BALANCED.slice(0, 40) + "N" + BALANCED.slice(40, 44));
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain("science.pcr-primer-design.invalid-base");
    }
  });

  it("names an empty template", async () => {
    const result = await rejection("");
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain("science.pcr-primer-design.empty-template");
    }
  });

  it("names an RNA template", async () => {
    const result = await rejection("ACGUACGUACGUACGUACGUA", "rna");
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.pcr-primer-design.unsupported-molecule",
      );
    }
  });

  it("names a request with two sequence inputs", async () => {
    const result = await ENGINE.run(
      request("pcr-primer-design", {}, [dna(BALANCED), dna(CLAMP_RUN)]),
    );
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain("science.pcr-primer-design.input-count");
    }
  });
});
