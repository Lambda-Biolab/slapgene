/**
 * Mutagenesis primer design and application: TS handlers against the legacy rules.
 *
 * The corpus is the parity gate; this file pins the behaviour the corpus only
 * samples: the kit-dependent primer length and its 25-45 bp clamp, the
 * centred-pair geometry, the degenerate-codon Tm fallback, the codon-row
 * application as one order-independent edit, the legacy length bookkeeping, and
 * every named rejection.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  MUTAGENESIS_CODON_LENGTH,
  runMeltingTemperature,
  type MutagenesisApplyOutput,
  type MutagenesisPrimerDesignOutput,
} from "../src/index.js";
import { issueCodes } from "./helpers.js";

const ENGINE = createSlapGeneScienceEngine();

/** A 170 bp window of the committed pUC19 reference, the corpus template. */
const TEMPLATE =
  "TACGCCAGCTGGCGAAAGGGGGATGTGCTGCAAGGCGATTAAGTTGGGTAACGCCAGGGTTTTCCCAGTCACGACGTTGTAAAACGACGG" +
  "CCAGTGAATTCGAGCTCGGTACCCGGGGATCCTCTAGAGTCGACCTGCAGGCATGCAAGCTTGGCGTAATCATGGTCATA";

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
  mutations: readonly { readonly position: number; readonly bases: string }[],
  parameters: Record<string, unknown> = {},
  residues: string = TEMPLATE,
): Promise<MutagenesisPrimerDesignOutput> {
  const result = await ENGINE.run(
    request("mutagenesis-primer-design", { mutations, ...parameters }, [dna(residues)]),
  );
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as MutagenesisPrimerDesignOutput;
}

async function apply(
  mutations: readonly { readonly position: number; readonly bases: string }[],
  residues: string = TEMPLATE,
): Promise<MutagenesisApplyOutput> {
  const result = await ENGINE.run(request("mutagenesis-apply", { mutations }, [dna(residues)]));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as MutagenesisApplyOutput;
}

async function rejectionCodes(
  operation: string,
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): Promise<readonly string[]> {
  const result: ScienceResult = await ENGINE.run(request(operation, parameters, inputs));
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return issueCodes(result.diagnostics);
}

function gcPercentOf(sequence: string): number {
  const gc = [...sequence].filter((base) => base === "G" || base === "C").length;
  return (gc / sequence.length) * 100;
}

describe("mutagenesis primer design", () => {
  it("uses the site-directed 35 bp default and centres the mutation", async () => {
    const { pairs } = await design([{ position: 60, bases: "GCT" }]);
    expect(pairs).toHaveLength(1);
    const pair = pairs[0];
    if (pair === undefined) throw new Error("missing pair");
    // 35 bp is odd, so the flank split is 16 / 16 and the mutation starts at 16.
    expect(pair.forward).toHaveLength(35);
    expect(pair.mutationOffset).toBe(16);
    expect(pair.forward.slice(16, 19)).toBe("GCT");
    expect(TEMPLATE.slice(44, 60)).toBe(pair.forward.slice(0, 16));
    expect(TEMPLATE.slice(63, 79)).toBe(pair.forward.slice(19));
  });

  it("uses the q5 25 bp default and keeps the reverse the forward's reverse complement", async () => {
    const { pairs } = await design([{ position: 60, bases: "GCT" }], { kit: "q5" });
    const pair = pairs[0];
    if (pair === undefined) throw new Error("missing pair");
    expect(pair.forward).toHaveLength(25);
    expect([...pair.reverse].reverse().join("")).toBe(
      pair.forward
        .replaceAll("A", "t")
        .replaceAll("T", "a")
        .replaceAll("C", "g")
        .replaceAll("G", "c")
        .toUpperCase(),
    );
  });

  it("clamps an explicit target length to the legacy 25-45 bp window", async () => {
    const low = await design([{ position: 60, bases: "GCT" }], { targetLength: 18 });
    const high = await design([{ position: 60, bases: "GCT" }], { targetLength: 60 });
    const explicit = await design([{ position: 60, bases: "GCT" }], { targetLength: 42 });
    expect(low.pairs[0]?.forward).toHaveLength(25);
    expect(explicit.pairs[0]?.forward).toHaveLength(42);
    expect(high.pairs[0]?.forward).toHaveLength(45);
  });

  it("publishes the forward GC and a Tm consistent with melting-temperature", async () => {
    const { pairs } = await design([{ position: 60, bases: "GCT" }]);
    const pair = pairs[0];
    if (pair === undefined) throw new Error("missing pair");
    expect(pair.gcPercent).toBe(gcPercentOf(pair.forward));
    const { celsius } = runMeltingTemperature({ naMillimolar: 50, oligoNanomolar: 250 }, [
      dna(pair.forward),
    ]);
    expect(pair.tmCelsius).toBe(celsius);
  });

  it("takes the degenerate codon's Tm from the template-annealed span", async () => {
    const { pairs } = await design([{ position: 70, bases: "NNK" }]);
    const pair = pairs[0];
    if (pair === undefined) throw new Error("missing pair");
    expect(pair.forward.slice(pair.mutationOffset, pair.mutationOffset + 3)).toBe("NNK");
    const span = TEMPLATE.slice(
      pair.mutationOffset === 0 ? 0 : 70 - pair.mutationOffset,
      73 + (pair.forward.length - pair.mutationOffset - 3),
    );
    const { celsius } = runMeltingTemperature({ naMillimolar: 50, oligoNanomolar: 250 }, [
      dna(span),
    ]);
    expect(pair.tmCelsius).toBe(celsius);
    // The ambiguity codes dilute the literal G+C count exactly as gc_content does.
    expect(pair.gcPercent).toBe(gcPercentOf(pair.forward));
  });

  it("designs one independent pair per row against the original template", async () => {
    const { pairs } = await design([
      { position: 40, bases: "AAA" },
      { position: 120, bases: "CGT" },
    ]);
    expect(pairs).toHaveLength(2);
    expect(pairs[0]?.forward.slice(16, 19)).toBe("AAA");
    expect(pairs[1]?.forward.slice(16, 19)).toBe("CGT");
  });

  it("names every refusal", async () => {
    const mutations = [{ position: 60, bases: "GCT" }];
    expect(
      await rejectionCodes("mutagenesis-primer-design", { mutations: [] }, [dna(TEMPLATE)]),
    ).toEqual(["science.mutagenesis-primer-design.no-mutations"]);
    expect(
      await rejectionCodes(
        "mutagenesis-primer-design",
        { mutations: [{ position: 60, bases: "ACGT" }] },
        [dna(TEMPLATE)],
      ),
    ).toEqual(["science.mutagenesis-primer-design.non-codon-row"]);
    expect(
      await rejectionCodes(
        "mutagenesis-primer-design",
        { mutations: [{ position: -1, bases: "GCT" }] },
        [dna(TEMPLATE)],
      ),
    ).toEqual(["science.mutagenesis-primer-design.negative-position"]);
    expect(
      await rejectionCodes(
        "mutagenesis-primer-design",
        { mutations: [{ position: TEMPLATE.length - 2, bases: "GCT" }] },
        [dna(TEMPLATE)],
      ),
    ).toEqual(["science.mutagenesis-primer-design.mutation-out-of-range"]);
    expect(
      await rejectionCodes(
        "mutagenesis-primer-design",
        { mutations: [{ position: 5, bases: "GCT" }] },
        [dna(TEMPLATE)],
      ),
    ).toEqual(["science.mutagenesis-primer-design.flank-too-short"]);
    expect(
      await rejectionCodes(
        "mutagenesis-primer-design",
        { mutations: [{ position: TEMPLATE.length - 8, bases: "GCT" }] },
        [dna(TEMPLATE)],
      ),
    ).toEqual(["science.mutagenesis-primer-design.flank-too-short"]);
    const ambiguous = TEMPLATE.slice(0, 80) + "N" + TEMPLATE.slice(81);
    expect(
      await rejectionCodes(
        "mutagenesis-primer-design",
        { mutations: [{ position: 70, bases: "NNK" }] },
        [dna(ambiguous)],
      ),
    ).toEqual(["science.mutagenesis-primer-design.ambiguous-tm"]);
    expect(
      await rejectionCodes("mutagenesis-primer-design", { mutations }, [dna("", "dna")]),
    ).toEqual(["science.mutagenesis-primer-design.empty-template"]);
    expect(
      await rejectionCodes("mutagenesis-primer-design", { mutations }, [
        {
          kind: "sequence",
          molecule: "rna",
          topology: "linear",
          strandedness: "single",
          residues: "ACGUACGUACGUACGUACGUACGUACGUACGUACGUACGUACGUACGU",
        },
      ]),
    ).toEqual(["science.mutagenesis-primer-design.unsupported-molecule"]);
    expect(
      await rejectionCodes("mutagenesis-primer-design", { mutations }, [
        dna(TEMPLATE),
        dna(TEMPLATE),
      ]),
    ).toEqual(["science.mutagenesis-primer-design.input-count"]);
  });

  it("refuses a parameter set outside the published shape before the handler", async () => {
    const codes = await rejectionCodes(
      "mutagenesis-primer-design",
      { mutations: [{ position: 60, bases: "GCT" }], kit: "taq" },
      [dna(TEMPLATE)],
    );
    expect(codes).toEqual(["science.invalid-parameters"]);
    const negativeFlank = await rejectionCodes(
      "mutagenesis-primer-design",
      { mutations: [{ position: 60, bases: "GCT" }], minFlank: -1 },
      [dna(TEMPLATE)],
    );
    expect(negativeFlank).toEqual(["science.invalid-parameters"]);
  });
});

describe("mutagenesis apply", () => {
  it("applies a codon substitution without changing the length", async () => {
    const product = await apply([{ position: 60, bases: "GCT" }]);
    expect(product.residues).toBe(TEMPLATE.slice(0, 60) + "GCT" + TEMPLATE.slice(63));
    expect(product.length).toBe(TEMPLATE.length);
    expect(product.inserted).toBe(MUTAGENESIS_CODON_LENGTH);
    expect(product.deleted).toBe(MUTAGENESIS_CODON_LENGTH);
  });

  it("applies several rows as one order-independent edit", async () => {
    const rows = [
      { position: 40, bases: "AAA" },
      { position: 120, bases: "CGT" },
    ];
    const forward = await apply(rows);
    const reversed = await apply([...rows].reverse());
    expect(forward).toEqual(reversed);
    expect(forward.residues.slice(40, 43)).toBe("AAA");
    expect(forward.residues.slice(120, 123)).toBe("CGT");
    expect(forward.inserted).toBe(2 * MUTAGENESIS_CODON_LENGTH);
  });

  it("upper-cases the row bases", async () => {
    expect((await apply([{ position: 60, bases: "gct" }])).residues.slice(60, 63)).toBe("GCT");
  });

  it("names every refusal", async () => {
    expect(await rejectionCodes("mutagenesis-apply", { mutations: [] }, [dna(TEMPLATE)])).toEqual([
      "science.mutagenesis-apply.no-mutations",
    ]);
    expect(
      await rejectionCodes("mutagenesis-apply", { mutations: [{ position: 60, bases: "ACGT" }] }, [
        dna(TEMPLATE),
      ]),
    ).toEqual(["science.mutagenesis-apply.non-codon-row"]);
    expect(
      await rejectionCodes(
        "mutagenesis-apply",
        {
          mutations: [
            { position: 60, bases: "AAA" },
            { position: 61, bases: "CCC" },
          ],
        },
        [dna(TEMPLATE)],
      ),
    ).toEqual(["science.mutagenesis-apply.overlapping-rows"]);
    expect(
      await rejectionCodes(
        "mutagenesis-apply",
        { mutations: [{ position: TEMPLATE.length - 2, bases: "GCT" }] },
        [dna(TEMPLATE)],
      ),
    ).toEqual(["science.mutagenesis-apply.mutation-out-of-range"]);
    expect(
      await rejectionCodes("mutagenesis-apply", { mutations: [{ position: 0, bases: "GCT" }] }, [
        dna(""),
      ]),
    ).toEqual(["science.mutagenesis-apply.empty-template"]);
    expect(
      await rejectionCodes("mutagenesis-apply", { mutations: [{ position: 20, bases: "GCT" }] }, [
        {
          kind: "sequence",
          molecule: "rna",
          topology: "linear",
          strandedness: "single",
          residues: "ACGUACGUACGUACGUACGUACGUACGUACGUACGUACGUACGUACGU",
        },
      ]),
    ).toEqual(["science.mutagenesis-apply.unsupported-molecule"]);
    expect(
      await rejectionCodes("mutagenesis-apply", { mutations: [{ position: 20, bases: "GCT" }] }, [
        dna(TEMPLATE),
        dna(TEMPLATE),
      ]),
    ).toEqual(["science.mutagenesis-apply.input-count"]);
  });
});
