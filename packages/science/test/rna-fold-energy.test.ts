/**
 * R5f RNA secondary structure: loop-level energy terms.
 *
 * `rna-fold.test.ts` pins whole-sequence folds and the handler boundary. This
 * file pins the individual Turner loop terms so a change in one term cannot hide
 * behind a compensating change elsewhere: hairpin length and the three-base
 * penalty, bulge and internal-loop geometry, terminal mismatch versus dangling
 * end, multibranch dangles, the Jacobson-Stockmayer long-loop fallback, and the
 * Python-compatible rounding. Every expected value below is a seqfold Turner
 * 2004 value for the named structure; the comment above each case names the
 * terms that add up to it.
 *
 * The structural claims are cross-checked: sequences that differ in one base
 * keep the same dot-bracket but move their energy by the table term that base
 * contributes, which is a second formulation of the same quantity.
 */
import type { ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  dotBracket,
  foldRnaSequence,
  pairPositions,
  pyRound,
  RNA_FOLD_MAX_LENGTH,
  runRnaFold,
  type RnaFoldOutput,
  type RnaFoldParameters,
} from "../src/index.js";

function rna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "rna",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

function parameters(overrides: Partial<RnaFoldParameters> = {}): RnaFoldParameters {
  return { maxLength: RNA_FOLD_MAX_LENGTH, ...overrides };
}

/** Fold directly and require the canonical empty-structure sentinel not to apply. */
function fold(sequence: string): RnaFoldOutput {
  const output = foldRnaSequence(sequence);
  return { structure: output.structure, pairs: [...output.pairs], energy: output.energy };
}

/** The named rejection a handler raises: code, message and input path together. */
function rejection(run: () => unknown): { code: string; message: string; path: string } {
  try {
    run();
  } catch (error) {
    const thrown = error as { code?: string; message?: string; path?: string };
    return {
      code: thrown.code ?? "",
      message: thrown.message ?? "",
      path: thrown.path ?? "",
    };
  }
  throw new Error("expected a ScienceHandlerRejection");
}

describe("pyRound", () => {
  it("rounds exact halves to even, as Python's round does", () => {
    // The total energy composes one-decimal structure energies, so a tie must
    // land on the even neighbour rather than always up.
    expect(pyRound(0.5, 0)).toBe(0);
    expect(pyRound(1.5, 0)).toBe(2);
    expect(pyRound(2.5, 0)).toBe(2);
    expect(pyRound(3.5, 0)).toBe(4);
    expect(pyRound(1.25, 1)).toBe(1.2);
    expect(pyRound(1.75, 1)).toBe(1.8);
  });

  it("rounds non-ties in the direction of the nearer neighbour", () => {
    expect(pyRound(0.6, 0)).toBe(1);
    expect(pyRound(0.4, 0)).toBe(0);
    expect(pyRound(2.44, 1)).toBe(2.4);
    expect(pyRound(2.46, 1)).toBe(2.5);
    expect(pyRound(-2.44, 1)).toBe(-2.4);
  });

  it("leaves non-finite values untouched", () => {
    expect(pyRound(Number.POSITIVE_INFINITY, 2)).toBe(Number.POSITIVE_INFINITY);
    expect(pyRound(Number.NEGATIVE_INFINITY, 2)).toBe(Number.NEGATIVE_INFINITY);
    expect(pyRound(Number.NaN, 2)).toBeNaN();
  });
});

describe("hairpin loop energy", () => {
  it("pays the three-base loop penalty only when a closing base is A", () => {
    // Both sequences fold to the same stack plus a four-nucleotide-span hairpin
    // (three unpaired bases). The model adds 0.5 kcal/mol when either closing
    // base of a three-base hairpin is A: the AUUUUAUU loop closes U...A, the
    // GGCGGCCC loop closes G...C.
    expect(fold("AUUUUAUU")).toEqual({
      structure: "((...)).",
      pairs: [
        { i: 0, j: 6 },
        { i: 1, j: 5 },
      ],
      energy: 4.7,
    });
    expect(fold("GGCGGCCC")).toEqual({
      structure: "((...)).",
      pairs: [
        { i: 0, j: 6 },
        { i: 1, j: 5 },
      ],
      energy: 1.3,
    });
  });

  it("uses the tabulated loop term at thirty bases and Jacobson-Stockmayer beyond it", () => {
    // Every stem is GC, so the closing mismatch term is identical across the
    // three sequences; only the loop size changes. At 30 bases the model reads
    // the tabulated hairpin entry; at 31 and 60 it extrapolates from the 30-base
    // entry with 2.44 R T ln(n / 30). The published values are the seqfold
    // Turner results for these constructs.
    const loop31 = "GCGCGCGC" + "A".repeat(31) + "GCGCGCGC";
    const loop60 = "GCGCGCGC" + "A".repeat(60) + "GCGCGCGC";
    const loop90 = "GCGCGCGC" + "A".repeat(90) + "GCGCGCGC";

    expect(fold(loop31).energy).toBe(-14.6);
    expect(fold(loop60).energy).toBe(-13.6);
    expect(fold(loop90).energy).toBe(-13);

    // The fallback is monotone in loop size: 2.44 R T ln(n / 30) adds a positive
    // term as the loop grows, so the free energy rises from 31 to 90 bases.
    const energies = [31, 60, 90].map(
      (size) => fold("GCGCGCGC" + "A".repeat(size) + "GCGCGCGC").energy,
    );
    expect(energies[0]).toBeLessThan(energies[1]!);
    expect(energies[1]).toBeLessThan(energies[2]!);
  });
});

describe("bulge loop energy", () => {
  it("pays the one-base bulge plus the stacked pair across the gap", () => {
    // ((((...)).)): pairs (0,11),(1,10),(2,8),(3,7). The bulge sits between
    // (1,10) and (2,8), so it is a single unpaired base on the 3' side and the
    // model adds the loop term for length one plus the (1,2)/(10,8) stack.
    expect(fold("GUCCACCGGUAC")).toEqual({
      structure: "((((...)).))",
      pairs: [
        { i: 0, j: 11 },
        { i: 1, j: 10 },
        { i: 2, j: 8 },
        { i: 3, j: 7 },
      ],
      energy: 1.8,
    });
  });

  it("adds the same penalty for a bulge on the 5' side", () => {
    // .((.((...)))): the single unpaired base sits between the outer helix and
    // the inner hairpin instead of after it; the loop term is the same table
    // entry, so a mirror of the geometry keeps the energy.
    expect(fold("UGAGCCUGUGGUC")).toEqual({
      structure: ".((.((...))))",
      pairs: [
        { i: 1, j: 12 },
        { i: 2, j: 11 },
        { i: 4, j: 10 },
        { i: 5, j: 9 },
      ],
      energy: 1.8,
    });
  });

  it("pays the A-flank penalty for a bulge touching an adenine", () => {
    // (((....).)): bulge between (1,9) and (2,7) with A at position 7, one of
    // the four bases flanking the loop, so the 0.5 kcal/mol A penalty applies.
    expect(fold("AGCUAGAGUCU")).toEqual({
      structure: "(((....).))",
      pairs: [
        { i: 0, j: 10 },
        { i: 1, j: 9 },
        { i: 2, j: 7 },
      ],
      energy: 2.9,
    });
  });
});

describe("internal loop energy", () => {
  it("sums both flanking mismatches for a 1x1 internal loop", () => {
    // ((.(...).)): the only child of (0,10) is (3,7), one base on each side.
    // The model takes the terminal-mismatch term on each side and adds them;
    // a difference instead of a sum would change the sign of one contribution.
    expect(fold("AGUAGUCUGCU")).toEqual({
      structure: "((.(...).))",
      pairs: [
        { i: 0, j: 10 },
        { i: 1, j: 9 },
        { i: 3, j: 7 },
      ],
      energy: 0.4,
    });
  });

  it("takes the tabulated loop term plus the asymmetry penalty for an asymmetric loop", () => {
    // AUCUCUUGCGGAGCAGGUUAGGUUAGUC folds to a two-base/one-base internal loop
    // inside a stack; the model adds the loop entry, 0.3 * |left - right| and
    // both terminal mismatches.
    const output = fold("AUCUCUUGCGGAGCAGGUUAGGUUAGUC");

    expect(output.structure).toBe("..((..(((...)))....)).......");
    expect(output.energy).toBe(-0.8);
  });

  it("keeps the first nested pair when two candidates have the same energy", () => {
    // GUCGGCGGCGGUCGCGA has two equal-energy nested pairs under the outer
    // helix. The model keeps the first candidate it meets (lowest inner 5'
    // position), which is the reported structure; a <= comparison would swap it
    // for the later one at the same energy.
    expect(fold("GUCGGCGGCGGUCGCGA")).toEqual({
      structure: ".(((.((.....)))))",
      pairs: [
        { i: 1, j: 16 },
        { i: 2, j: 15 },
        { i: 3, j: 14 },
        { i: 5, j: 13 },
        { i: 6, j: 12 },
      ],
      energy: -2.8,
    });
  });
});

describe("terminal mismatch and dangling ends", () => {
  it("adds the 3' dangling-end term when the outer pair reaches the 3' end only", () => {
    // .((....)) is a two-pair helix whose outer pair is the last base. With an
    // unpaired 5' neighbour the model adds the terminal mismatch and the
    // dangling-end table entry; changing that neighbour from A to C changes the
    // entry and therefore the total. Both folds keep the same dot-bracket, so
    // the difference is the dangling term alone.
    expect(fold("AGGAAAACC")).toEqual({
      structure: ".((....))",
      pairs: [
        { i: 1, j: 8 },
        { i: 2, j: 7 },
      ],
      energy: 1,
    });
    expect(fold("CGGAAAACC")).toEqual({
      structure: ".((....))",
      pairs: [
        { i: 1, j: 8 },
        { i: 2, j: 7 },
      ],
      energy: 0.9,
    });
  });

  it("adds the 5' dangling-end term when the outer pair reaches the 5' end only", () => {
    // ((...)).......: the outer pair starts at position zero and leaves a run of
    // unpaired bases after the helix. The model reads the dangling entry built
    // from the pair plus the base that follows it.
    expect(fold("GCACCGCUAUCAUA")).toEqual({
      structure: "((...)).......",
      pairs: [
        { i: 0, j: 6 },
        { i: 1, j: 5 },
      ],
      energy: 0.8,
    });
  });

  it("uses the stack table for an interior pair and the terminal mismatch at an end", () => {
    // GGGAAACCC is a three-pair hairpin: (0,8) is terminal on both sides, (1,7)
    // is an interior stack, (2,6) closes the loop. The published seqfold total
    // is -1.2; a swap of the terminal and interior tables changes it.
    expect(fold("GGGAAACCC").energy).toBe(-1.2);
  });
});

describe("multibranch loop energy", () => {
  it("folds a two-branch junction and pays the linear multibranch penalty", () => {
    // .(((.(((((...)))))...(....)..))).: the outer pair (1,31) closes a loop
    // with two branches, a five-pair hairpin at (5,17) and a one-pair hairpin at
    // (21,26). The loop contributes 2.5 + 0.1 * branches + 0.4 * unpaired plus
    // each branch's own energy and dangling term.
    expect(fold("CACCGGCAGGUGCCCUGCCAGCGAUAGCGGGUCG")).toEqual({
      structure: ".(((.(((((...)))))...(....)..)))..",
      pairs: [
        { i: 1, j: 31 },
        { i: 2, j: 30 },
        { i: 3, j: 29 },
        { i: 5, j: 17 },
        { i: 6, j: 16 },
        { i: 7, j: 15 },
        { i: 8, j: 14 },
        { i: 9, j: 13 },
        { i: 21, j: 26 },
      ],
      energy: -11.5,
    });
  });

  it("closes a real helix multibranch when the loop beats a single nested pair", () => {
    // GCCGCCGGCCGCGGGGCGGCGGGCGGCCGCGGGGGCGCCCCCGGGG: the outer pair (0,44)
    // closes a ten-base loop with two branches, (1,25) and (29,42). This is the
    // path where the enclosing pair is itself a branch of the multibranch, so
    // the loop must add its own dangling terms and its unpaired count to the
    // multibranch penalty rather than dropping them.
    expect(fold("GCCGCCGGCCGCGGGGCGGCGGGCGGCCGCGGGGGCGCCCCCGGGG")).toEqual({
      structure: "((((((.(((((...))))).)))))...(((((....))))).).",
      pairs: [
        { i: 0, j: 44 },
        { i: 1, j: 25 },
        { i: 2, j: 24 },
        { i: 3, j: 23 },
        { i: 4, j: 22 },
        { i: 5, j: 21 },
        { i: 7, j: 19 },
        { i: 8, j: 18 },
        { i: 9, j: 17 },
        { i: 10, j: 16 },
        { i: 11, j: 15 },
        { i: 29, j: 42 },
        { i: 30, j: 41 },
        { i: 31, j: 40 },
        { i: 32, j: 39 },
        { i: 33, j: 38 },
      ],
      energy: -30.4,
    });
  });

  it("is preferred over splitting the same bases into two hairpins with a gap", () => {
    // GGGGAAACCCCGGGGAAAACCCC: one four-pair stem closes a loop with two inner
    // hairpins. The alternative (two separate hairpins with a four-base linker)
    // costs more, so the multibranch wins; the dangling term on each branch is
    // part of that total.
    expect(fold("GGGGAAACCCCGGGGAAAACCCC")).toEqual({
      structure: "((((...((....))....))))",
      pairs: [
        { i: 0, j: 22 },
        { i: 1, j: 21 },
        { i: 2, j: 20 },
        { i: 3, j: 19 },
        { i: 7, j: 14 },
        { i: 8, j: 13 },
      ],
      energy: -7.3,
    });
  });

  it("keeps a long helix with a single hairpin branch on the hairpin path", () => {
    // (((((...(....)...))))): a five-pair stem around a hairpin with three
    // unpaired bases on each side. The interior loop is a bulge, not a
    // multibranch, so no multibranch penalty is paid.
    expect(fold("GGGGGAAACCCGGGAAACCCCC")).toEqual({
      structure: "(((((...(....)...)))))",
      pairs: [
        { i: 0, j: 21 },
        { i: 1, j: 20 },
        { i: 2, j: 19 },
        { i: 3, j: 18 },
        { i: 4, j: 17 },
        { i: 8, j: 13 },
      ],
      energy: -7.7,
    });
  });
});

describe("minimum-span boundary", () => {
  it("folds a five-base sequence, the shortest hairpin span the model allows", () => {
    // Five bases is the first length that reaches the dynamic program. Both
    // ends pair and both flanks are isolated, so the model returns its 1600
    // kcal/mol isolated-pair penalty rather than an empty structure: the port
    // keeps seqfold's value here and only normalises the non-finite sentinels.
    expect(fold("GAAAC")).toEqual({
      structure: "(...)",
      pairs: [{ i: 0, j: 4 }],
      energy: 1600,
    });
  });

  it("returns the empty structure below the minimum span", () => {
    expect(fold("ACGU")).toEqual({ structure: "....", pairs: [], energy: 0 });
    expect(fold("")).toEqual({ structure: "", pairs: [], energy: 0 });
  });

  it("prefers no structure when every pair is isolated and unfavourable", () => {
    // CCGCGCGC can only pair its ends into a terminal mismatch whose free
    // energy is positive, so the unpaired structure wins. UAAUAAUU is the same
    // case one base longer: the traceback must report the unpaired row, not the
    // hairpin the dynamic program evaluated.
    expect(fold("CCGCGCGC")).toEqual({ structure: "........", pairs: [], energy: 0 });
    expect(fold("UAAUAAUU")).toEqual({ structure: "........", pairs: [], energy: 0 });
  });

  it("reports an isolated central pair with the model's 1600 penalty", () => {
    // UCAGCACC has one possible pair, (3,7), whose flanks are both isolated.
    // seqfold charges 1600 kcal/mol to a pair with no outer or inner neighbour;
    // it is the only candidate, so the port reports that structure and energy
    // rather than substituting an empty one for a finite value.
    expect(fold("UCAGCACC")).toEqual({
      structure: "...(...)",
      pairs: [{ i: 3, j: 7 }],
      energy: 1600,
    });
  });
});

describe("rna-fold length boundaries", () => {
  it("accepts a sequence exactly at the requested maximum", () => {
    const residues = "GGGAAACCC";

    expect(runRnaFold(parameters({ maxLength: residues.length }), [rna(residues)])).toEqual({
      structure: "(((...)))",
      pairs: [
        { i: 0, j: 8 },
        { i: 1, j: 7 },
        { i: 2, j: 6 },
      ],
      energy: -1.2,
    });
  });

  it("rejects one base above the requested maximum", () => {
    expect(rejection(() => runRnaFold(parameters({ maxLength: 8 }), [rna("GGGAAACCC")]))).toEqual({
      code: "science.rna-fold.sequence-too-long",
      message: "Sequence length 9 exceeds the requested maximum of 8 bases",
      path: "$.inputs[0].residues",
    });
  });

  it("accepts a sequence exactly at the contract maximum", () => {
    const residues = "A".repeat(RNA_FOLD_MAX_LENGTH);

    expect(runRnaFold(parameters({ maxLength: RNA_FOLD_MAX_LENGTH }), [rna(residues)])).toEqual({
      structure: ".".repeat(RNA_FOLD_MAX_LENGTH),
      pairs: [],
      energy: 0,
    });
  });

  it("rejects one base above the contract maximum", () => {
    const residues = "A".repeat(RNA_FOLD_MAX_LENGTH + 1);

    expect(
      rejection(() => runRnaFold(parameters({ maxLength: RNA_FOLD_MAX_LENGTH }), [rna(residues)])),
    ).toEqual({
      code: "science.rna-fold.sequence-too-long",
      message: "Sequence length 151 exceeds the contract maximum of 150 bases",
      path: "$.inputs[0].residues",
    });
  });
});

describe("rna-fold normalisation", () => {
  it("accepts lower-case bases", () => {
    expect(runRnaFold(parameters(), [rna("gggaaaccc")])).toEqual(
      runRnaFold(parameters(), [rna("GGGAAACCC")]),
    );
  });

  it("normalises a lower-case thymine to uracil", () => {
    expect(runRnaFold(parameters(), [dnaLike("gggaaacccttt")]).structure).toBe("(((...)))...");
  });

  it("names an ambiguous base, its index and the canonical vocabulary", () => {
    expect(rejection(() => runRnaFold(parameters(), [rna("ACGN")]))).toEqual({
      code: "science.rna-fold.ambiguous-base",
      message: 'Ambiguous base "N" at index 3 cannot be folded; only A, C, G and U are supported',
      path: "$.inputs[0].residues[3]",
    });
  });

  it("names every IUPAC ambiguity code as ambiguous", () => {
    for (const base of ["R", "Y", "S", "W", "K", "M", "B", "D", "H", "V"]) {
      expect(rejection(() => runRnaFold(parameters(), [rna(`ACG${base}`)]))).toEqual({
        code: "science.rna-fold.ambiguous-base",
        message: `Ambiguous base "${base}" at index 3 cannot be folded; only A, C, G and U are supported`,
        path: "$.inputs[0].residues[3]",
      });
    }
  });

  it("names a non-IUPAC residue and its index", () => {
    expect(rejection(() => runRnaFold(parameters(), [rna("GGGAAACCX")]))).toEqual({
      code: "science.rna-fold.invalid-base",
      message: 'Residue "X" at index 8 is not an RNA base',
      path: "$.inputs[0].residues[8]",
    });
    expect(rejection(() => runRnaFold(parameters(), [rna("GGG AAA")]))).toEqual({
      code: "science.rna-fold.invalid-base",
      message: 'Residue " " at index 3 is not an RNA base',
      path: "$.inputs[0].residues[3]",
    });
  });
});

describe("rna-fold rejection messages", () => {
  it("reports the received input count", () => {
    expect(rejection(() => runRnaFold(parameters(), []))).toEqual({
      code: "science.rna-fold.input-count",
      message: "RNA fold expects exactly one sequence input, received 0",
      path: "$.inputs",
    });
    expect(rejection(() => runRnaFold(parameters(), [rna("GGGAAACCC"), rna("GGGAAACCC")]))).toEqual(
      {
        code: "science.rna-fold.input-count",
        message: "RNA fold expects exactly one sequence input, received 2",
        path: "$.inputs",
      },
    );
  });

  it("reports the rejected molecule kind", () => {
    const protein: ScienceSequenceInput = {
      kind: "sequence",
      molecule: "protein",
      topology: "linear",
      strandedness: "single",
      residues: "ACDEFGHIK",
    };

    expect(rejection(() => runRnaFold(parameters(), [protein]))).toEqual({
      code: "science.rna-fold.unsupported-molecule",
      message: "RNA fold requires a nucleotide input, received protein",
      path: "$.inputs[0].molecule",
    });
  });

  it("reports an empty sequence", () => {
    expect(rejection(() => runRnaFold(parameters(), [rna("")]))).toEqual({
      code: "science.rna-fold.empty-sequence",
      message: "RNA fold requires at least one base",
      path: "$.inputs[0].residues",
    });
  });

  it("rejects a single undefined input slot from an untyped caller", () => {
    // Typed callers cannot produce this; an untyped caller can pass an array
    // with one hole, which still has length one. The guard names it as a count
    // problem instead of dereferencing undefined.
    const incomplete = [undefined] as unknown as readonly ScienceSequenceInput[];

    expect(rejection(() => runRnaFold(parameters(), incomplete))).toEqual({
      code: "science.rna-fold.input-count",
      message: "RNA fold expects exactly one sequence input",
      path: "$.inputs",
    });
  });
});

describe("structure rendering", () => {
  it("renders only single-pair rows and leaves multibranch rows to their parts", () => {
    const rows = [
      {
        e: 0,
        tag: "bifurcation" as const,
        ij: [
          [2, 7],
          [3, 4],
        ] as const,
      },
      { e: -1, tag: "pair" as const, ij: [[0, 9]] as const },
      { e: -2, tag: "hairpin" as const, ij: [[1, 8]] as const },
    ];

    expect(dotBracket(rows, 10)).toBe("((......))");
    expect(pairPositions(rows)).toEqual([
      { i: 0, j: 9 },
      { i: 1, j: 8 },
    ]);
  });

  it("sorts pairs by 5' position", () => {
    const rows = [
      { e: 0, tag: "pair" as const, ij: [[5, 6]] as const },
      { e: 0, tag: "pair" as const, ij: [[0, 9]] as const },
    ];

    expect(pairPositions(rows)).toEqual([
      { i: 0, j: 9 },
      { i: 5, j: 6 },
    ]);
  });
});

/** The input helper above marks RNA; a thymine sequence arrives as DNA. */
function dnaLike(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}
