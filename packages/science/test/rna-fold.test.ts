/**
 * R5f RNA secondary structure.
 *
 * The model is a pure TypeScript port of the MIT-licensed seqfold Turner 2004
 * RNA folder. The legacy-derived golden corpus
 * (`tests/science/fixtures/golden/rna-fold.json`) pins the seqfold outputs;
 * these tests keep the local behaviour, the normalised sentinels, the named
 * rejections and the structural invariants readable without the Python oracle.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  foldRnaSequence,
  RNA_FOLD_MAX_LENGTH,
  runRnaFold,
  type RnaFoldOutput,
  type RnaFoldParameters,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();
const FIVE_S = [
  "UGCCUGGCGGCCGUAGCGCGGUGGUCCCACCUGACCCCAUGCCGAACUCAGAAGUGAAACGCCGUAGCGCCGAUGG",
  "UAGUGUGGGGUCUCCCCAUGCGAGAGUAGGGAACUGCCAGGCAU",
].join("");
const TRNA = "GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA";

function rna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "rna",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function parameters(overrides: Partial<RnaFoldParameters> = {}): RnaFoldParameters {
  return { maxLength: RNA_FOLD_MAX_LENGTH, ...overrides };
}

function request(
  value: RnaFoldParameters,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "rna-fold-test",
    operation: "rna-fold",
    capabilityVersion: "1.0",
    parameters: value,
    inputs,
  };
}

function errorCodes(result: ScienceResult): readonly string[] {
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return result.diagnostics.map((entry) => entry.code);
}

/** Mulberry32: deterministic, dependency-free pseudo-random generator. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function assertWellFormed(sequence: string, output: RnaFoldOutput): void {
  expect(output.structure).toHaveLength(sequence.length);
  expect(output.structure).toMatch(/^[.()]*$/);

  let depth = 0;
  const open: number[] = [];
  const pairs: { i: number; j: number }[] = [];
  for (let index = 0; index < output.structure.length; index += 1) {
    const character = output.structure.charAt(index);
    if (character === "(") {
      depth += 1;
      open.push(index);
    } else if (character === ")") {
      depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
      const partner = open.pop();
      if (partner === undefined) {
        throw new Error("closing bracket without an opening bracket");
      }
      pairs.push({ i: partner, j: index });
    }
  }
  expect(depth).toBe(0);
  expect([...output.pairs].sort((left, right) => left.i - right.i)).toEqual(
    pairs.sort((left, right) => left.i - right.i),
  );
  expect(Number.isFinite(output.energy)).toBe(true);
}

describe("rna-fold Turner model", () => {
  it("folds the canonical hairpin to the seqfold structure and energy", () => {
    const output = runRnaFold(parameters(), [rna("GGGAAACCC")]);

    expect(output).toEqual({
      structure: "(((...)))",
      pairs: [
        { i: 0, j: 8 },
        { i: 1, j: 7 },
        { i: 2, j: 6 },
      ],
      energy: -1.2,
    });
  });

  it("folds a tRNA-like sequence to the seqfold structure and energy", () => {
    const output = runRnaFold(parameters(), [rna(TRNA)]);

    expect(output.energy).toBe(-21.9);
    expect(output.structure).toBe(
      "((.......((((........)))).........((..((((..((((........)).)).)))).)).))....",
    );
    assertWellFormed(TRNA, output);
  });

  it("matches the seqfold 5S rRNA fold within the hard length cap", () => {
    expect(FIVE_S).toHaveLength(120);
    const output = runRnaFold(parameters(), [rna(FIVE_S)]);

    expect(output.energy).toBe(-51.1);
    expect(output.structure).toBe(
      "((((((((..((.((.(((..(((.(((((((....((((..((.(((((....)))......))..))...)))).)).)))))......))).)))....)).))....)))))))).",
    );
    assertWellFormed(FIVE_S, output);
  });

  it("normalises T to U instead of folding the DNA parameter set", () => {
    const output = runRnaFold(parameters(), [dna("GGGAAACCCTTT")]);

    // seqfold would choose its DNA tables for a T sequence and report -0.8;
    // the operation folds the U-normalised RNA sequence, which is -2.4.
    expect(output).toEqual({
      structure: "(((...)))...",
      pairs: [
        { i: 0, j: 8 },
        { i: 1, j: 7 },
        { i: 2, j: 6 },
      ],
      energy: -2.4,
    });
  });

  it("reports an empty structure and zero energy when no pair is possible", () => {
    const sequence = "ACACACACACACACACACAC";
    const output = foldRnaSequence(sequence);

    // seqfold returns -inf and a malformed trailing ")" here; the port reports
    // the honest empty structure, which is the documented sentinel divergence.
    expect(output).toEqual({ structure: ".".repeat(sequence.length), pairs: [], energy: 0 });
  });

  it("reports an empty structure below the minimum hairpin span", () => {
    expect(foldRnaSequence("ACGU")).toEqual({ structure: "....", pairs: [], energy: 0 });
    expect(foldRnaSequence("")).toEqual({ structure: "", pairs: [], energy: 0 });
  });

  it("is deterministic across repeated runs", () => {
    const first = runRnaFold(parameters(), [rna(FIVE_S)]);
    const second = runRnaFold(parameters(), [rna(FIVE_S)]);
    const third = foldRnaSequence(FIVE_S);

    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it("keeps the dot-bracket well-formed and balanced on generated sequences", () => {
    const random = prng(0x5f_2a_11);
    for (let length = 1; length <= 80; length += 1) {
      for (let repeat = 0; repeat < 2; repeat += 1) {
        let sequence = "";
        for (let index = 0; index < length; index += 1) {
          sequence += "ACGU".charAt(Math.floor(random() * 4));
        }
        assertWellFormed(sequence, foldRnaSequence(sequence));
      }
    }
  });

  it("keeps the dot-bracket well-formed on GC-rich and homopolymer sequences", () => {
    for (const sequence of [
      "G".repeat(40),
      "GC".repeat(40),
      "AU".repeat(40),
      "GGGAAACCC".repeat(8),
      "A".repeat(79) + "U",
    ]) {
      assertWellFormed(sequence, foldRnaSequence(sequence));
    }
  });
});

describe("rna-fold rejections", () => {
  it("rejects an ambiguous IUPAC base by name", async () => {
    const result = await ENGINE.run(request(parameters(), [rna("GGGAAACCCN")]));

    expect(errorCodes(result)).toContain("science.rna-fold.ambiguous-base");
  });

  it("rejects a non-IUPAC residue by name at the handler boundary", () => {
    expect(() => runRnaFold(parameters(), [rna("GGGAAACCX")])).toThrowError(/not an RNA base/u);
    try {
      runRnaFold(parameters(), [rna("GGGAAACCX")]);
    } catch (error) {
      expect((error as { readonly code?: string }).code).toBe("science.rna-fold.invalid-base");
    }
  });

  it("rejects a sequence above the caller's maximum length", async () => {
    const result = await ENGINE.run(request({ maxLength: 19 }, [rna("ACACACACACACACACACAC")]));

    expect(errorCodes(result)).toContain("science.rna-fold.sequence-too-long");
  });

  it("rejects an empty sequence", () => {
    expect(() => runRnaFold(parameters(), [rna("")])).toThrowError(/at least one base/u);
  });

  it("rejects a protein input", async () => {
    const protein: ScienceSequenceInput = {
      kind: "sequence",
      molecule: "protein",
      topology: "linear",
      strandedness: "single",
      residues: "ACDEFGHIK",
    };
    const result = await ENGINE.run(request(parameters(), [protein]));

    expect(errorCodes(result)).toContain("science.rna-fold.unsupported-molecule");
  });

  it("rejects zero and multiple sequence inputs", async () => {
    // Core enforces at least one input, so the zero-input handler guard is
    // exercised directly; a second valid input reaches the handler through core.
    expect(() => runRnaFold(parameters(), [])).toThrowError(/exactly one sequence input/u);
    const many = await ENGINE.run(request(parameters(), [rna("GGGAAACCC"), rna("GGGAAACCC")]));
    expect(errorCodes(many)).toContain("science.rna-fold.input-count");
  });

  it("enforces the 150-base contract cap for a direct caller that asks for more", () => {
    const long = "A".repeat(RNA_FOLD_MAX_LENGTH + 1);

    expect(() => runRnaFold({ maxLength: 1_000 }, [rna(long)])).toThrowError(/contract maximum/u);
  });

  it("rejects a maximum length outside the contract instead of clamping it", async () => {
    const zero = await ENGINE.run(request({ maxLength: 0 }, [rna("GGGAAACCC")]));
    const huge = await ENGINE.run(
      request({ maxLength: RNA_FOLD_MAX_LENGTH + 1 }, [rna("GGGAAACCC")]),
    );

    expect(errorCodes(zero)).toContain("science.invalid-parameters");
    expect(errorCodes(huge)).toContain("science.invalid-parameters");
  });
});
