/**
 * `overlapping-primer-design`: the legacy `design_overlapping_primers` port.
 *
 * The corpus is the parity gate for parameterised cases; this file pins the
 * algorithm's reasoning directly against the legacy oracle: the default pair
 * for a two-fragment circular assembly (tail lengths and junction bases
 * recomputed from the neighbour fragments), the linear assembly whose first
 * forward and last reverse tails are empty, that an input supplied in the
 * reverse orientation is designed as given rather than silently flipped,
 * `matchOverlapTm` choosing per-fragment overlap lengths, phosphorylation
 * reaching both primers, and every named rejection.
 */
import type { ScienceRequest, ScienceSequenceInput, ScienceResult } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  reverseComplement,
  runMeltingTemperature,
  type OverlappingPrimerDesignOutput,
  type OverlappingPrimerDesignPair,
} from "../src/index.js";
import { issueCodes } from "./helpers.js";

const ENGINE = createSlapGeneScienceEngine();

const VECTOR =
  "ATGCAACCGTTAGGCACTAGCATCGGAACCTTGAGCTACGGTACCAATTGCCGAGTCATTCAGGAACGTTACCGATACTTGCAAGGTCATTGACC" +
  "GATTGCAGTCACCGGTTAGCACGATCCGTTA";
const INSERT = "GCTAGCATGGATCCAGTAACGGTACCGATTGCAGCTGTACCGGTACTTAGGCACATCGGATCCGTTACAGGTCAC";
/** A third ordered part for the multi-fragment circular and linear cases. */
const THIRD =
  "TGACCTAGGCTTACCGATTCGAGGTCAACCTTGGCATACGTTAGCCGATCGTTAACGGCTAGGCATTACCGTACGATCGTTACCAGGTCA";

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
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "overlapping-primer-design-test",
    operation: "overlapping-primer-design",
    capabilityVersion: "1.0",
    parameters: parameters as unknown as ScienceRequest["parameters"],
    inputs,
  };
}

async function design(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): Promise<OverlappingPrimerDesignOutput> {
  const result = await ENGINE.run(request(parameters, inputs));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as OverlappingPrimerDesignOutput;
}

async function rejection(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): Promise<ScienceResult> {
  return await ENGINE.run(request(parameters, inputs));
}

function pairAt(output: OverlappingPrimerDesignOutput, index: number): OverlappingPrimerDesignPair {
  const pair = output.primers[index];
  if (pair === undefined) {
    throw new Error(`missing pair ${String(index)}`);
  }
  return pair;
}

describe("overlapping-primer-design circular assembly", () => {
  it("pins the legacy default pair and both wrapped junction bases", async () => {
    const output = await design({}, [dna(VECTOR), dna(INSERT)]);
    expect(output.primers).toHaveLength(2);

    const first = pairAt(output, 0);
    expect(first.index).toBe(0);
    expect(first.forward).toEqual({
      name: "fragment_1_forward",
      sequence: "GCACATCGGATCCGTTACAGGTCACATGCAACCGTTAGGCACTAGC",
      bindingRegion: "ATGCAACCGTTAGGCACTAGC",
      bindingStart: 0,
      bindingEnd: 21,
      tail: "GCACATCGGATCCGTTACAGGTCAC",
      overlapLength: 25,
      tmCelsius: 59.069488628344175,
      overlapTmCelsius: 62.93979809810679,
      gcPercent: 54.347826086956516,
      phosphorylated5Prime: false,
    });
    expect(first.reverse).toEqual({
      name: "fragment_1_reverse",
      sequence: "GTACCGTTACTGGATCCATGCTAGCTAACGGATCGTGCTAACCGG",
      bindingRegion: "TAACGGATCGTGCTAACCGG",
      bindingStart: 106,
      bindingEnd: 126,
      tail: "GTACCGTTACTGGATCCATGCTAGC",
      overlapLength: 25,
      tmCelsius: 58.188346039518365,
      overlapTmCelsius: 60.373266876645346,
      gcPercent: 53.333333333333336,
      phosphorylated5Prime: false,
    });

    const second = pairAt(output, 1);
    expect(second.index).toBe(1);
    expect(second.forward.sequence).toBe("AGTCACCGGTTAGCACGATCCGTTAGCTAGCATGGATCCAGTAACGG");
    expect(second.forward.bindingRegion).toBe("GCTAGCATGGATCCAGTAACGG");
    expect(second.forward.bindingStart).toBe(0);
    expect(second.forward.bindingEnd).toBe(22);
    expect(second.reverse.sequence).toBe("CGATGCTAGTGCCTAACGGTTGCATGTGACCTGTAACGGATCCGATG");
    expect(second.reverse.bindingRegion).toBe("GTGACCTGTAACGGATCCGATG");
    expect(second.reverse.bindingStart).toBe(53);
    expect(second.reverse.bindingEnd).toBe(75);

    // Junction bases are copied from the neighbours, not synthesised: fragment
    // 1's forward arm is the insert's 3' end and its reverse arm is the reverse
    // complement of the insert's 5' start, so the two junctions meet.
    expect(first.forward.tail).toBe(INSERT.slice(-25));
    expect(first.reverse.tail).toBe(reverseComplement(INSERT.slice(0, 25)));
    expect(second.forward.tail).toBe(VECTOR.slice(-25));
    expect(second.reverse.tail).toBe(reverseComplement(VECTOR.slice(0, 25)));
  });

  it("makes the published Tm the annealing-duplex Tm of the binding region", async () => {
    const output = await design({}, [dna(VECTOR), dna(INSERT)]);
    const second = pairAt(output, 1);
    const { celsius } = runMeltingTemperature({ naMillimolar: 50, oligoNanomolar: 250 }, [
      dna(second.reverse.bindingRegion),
    ]);
    expect(second.reverse.tmCelsius).toBe(celsius);
  });
});

describe("overlapping-primer-design independent overlap target", () => {
  it("moves the chosen overlap length from the binding Tm to the overlap target", async () => {
    const window = { overlapLengthMin: 15, overlapLengthMax: 25 } as const;
    const bindingTarget = await design({ ...window, matchOverlapTm: true }, [
      dna(VECTOR),
      dna(INSERT),
    ]);
    const overlapTarget = await design({ ...window, matchOverlapTm: true, overlapTmTarget: 50 }, [
      dna(VECTOR),
      dna(INSERT),
    ]);

    // The legacy search selects the arm nearest each fragment's binding Tm
    // (~58.7 and ~58.2 °C); the independent 50 °C target selects shorter arms
    // whose own Tm is nearer 50.
    expect(bindingTarget.primers.map((pair) => pair.forward.overlapLength)).toEqual([22, 20]);
    expect(overlapTarget.primers.map((pair) => pair.forward.overlapLength)).toEqual([17, 17]);
    for (const pair of overlapTarget.primers) {
      expect(pair.forward.tail).toHaveLength(17);
      expect(pair.reverse.tail).toHaveLength(17);
      expect(Math.abs(pair.forward.overlapTmCelsius - 50)).toBeLessThan(
        Math.abs((bindingTarget.primers[pair.index]?.forward.overlapTmCelsius ?? 0) - 50),
      );
    }
  });

  it("drives the length search even without matchOverlapTm", async () => {
    const output = await design(
      { overlapLengthMin: 15, overlapLengthMax: 25, overlapTmTarget: 60 },
      [dna(VECTOR), dna(INSERT)],
    );
    expect(output.primers.map((pair) => pair.forward.overlapLength)).toEqual([23, 21]);
  });

  it("applies the target to both primer orientations", async () => {
    const window = { overlapLengthMin: 15, overlapLengthMax: 25 } as const;
    for (const insert of [INSERT, reverseComplement(INSERT)]) {
      const bindingTarget = await design({ ...window, matchOverlapTm: true }, [
        dna(VECTOR),
        dna(insert),
      ]);
      const overlapTarget = await design({ ...window, matchOverlapTm: true, overlapTmTarget: 50 }, [
        dna(VECTOR),
        dna(insert),
      ]);
      // Each orientation's target-50 arm sits nearer 50 °C than the arm the
      // binding-Tm search chose for the same orientation.
      for (const pair of overlapTarget.primers) {
        expect(Math.abs(pair.forward.overlapTmCelsius - 50)).toBeLessThan(
          Math.abs((bindingTarget.primers[pair.index]?.forward.overlapTmCelsius ?? 0) - 50),
        );
        if (pair.forward.overlapLength > 0) {
          expect(pair.forward.overlapTmCelsius).not.toBe(0);
        }
      }
    }
  });

  it("refuses a target outside the supported range", async () => {
    for (const overlapTmTarget of [20, 95]) {
      const result = await rejection({ matchOverlapTm: true, overlapTmTarget }, [
        dna(VECTOR),
        dna(INSERT),
      ]);
      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(issueCodes(result.diagnostics)).toContain(
          "science.overlapping-primer-design.invalid-parameters",
        );
        expect(result.diagnostics[0]?.message).toContain("overlapTmTarget");
      }
    }
  });
});

describe("overlapping-primer-design restriction-site regeneration", () => {
  // A 102 bp circular vector with the site at 10..16 and the cut inside it, so
  // the vector is supplied rotated to its nick: the forward tail is the
  // molecule's end (the upstream half) and the reverse tail the reverse
  // complement of its start (the downstream half).
  const TAIL_CORE =
    "TTGCAAGTCCTAGGCTAACGTTAGCGATCGATCGTAGCTAGCTAACGTTAGCATCGATCGTAGCTAGCTACGATCGATCGTAGCTA";
  const SMA_VECTOR = `ACGTACGTACCCCGGG${TAIL_CORE}`;
  const ECO_VECTOR = `ACGTACGTACGAATTC${TAIL_CORE}`;
  const SMA_CUT = 13;
  const ECO_CUT = 11;
  const WINDOW = {
    overlapLengthMin: 20,
    overlapLengthMax: 20,
    overlapLengthTarget: 20,
  } as const;

  function rotated(residues: string, cut: number): string {
    return `${residues.slice(cut)}${residues.slice(0, cut)}`;
  }

  function inputs(vector: string): readonly ScienceSequenceInput[] {
    return [dna(vector), dna(INSERT)];
  }

  it("adds the downstream half to the forward primer and the upstream half to the reverse (SmaI, blunt palindromic)", async () => {
    const vector = rotated(SMA_VECTOR, SMA_CUT);
    const baseline = await design(WINDOW, inputs(vector));
    const output = await design(
      {
        ...WINDOW,
        regenerateSites: [
          { fragmentIndex: 1, primer: "forward", recognition: "CCCGGG", cutOffset: 3 },
          { fragmentIndex: 1, primer: "reverse", recognition: "CCCGGG", cutOffset: 3 },
        ],
      },
      inputs(vector),
    );
    const before = pairAt(baseline, 1);
    const pair = pairAt(output, 1);

    // The split is CCC | GGG. The tail already carries CCC at the nick, so the
    // forward primer appends GGG; the reverse primer's tail carries the
    // reverse complement of GGG and appends the reverse complement of CCC.
    expect(before.forward.siteExtension).toBeUndefined();
    expect(pair.forward.tail.endsWith("CCC")).toBe(true);
    expect(pair.forward.siteExtension).toBe("GGG");
    expect(pair.forward.sequence).toBe(`${pair.forward.tail}GGG${pair.forward.bindingRegion}`);
    expect(pair.reverse.tail.endsWith(reverseComplement("GGG"))).toBe(true);
    expect(pair.reverse.siteExtension).toBe("GGG");
    expect(pair.reverse.sequence).toBe(`${pair.reverse.tail}GGG${pair.reverse.bindingRegion}`);

    // The extension restores the site on the product's top strand at each
    // junction, which is the objective half-site rule rather than a string
    // search: forward tail+extension ends in the site; the reverse primer's
    // top-strand equivalent begins with it.
    expect(`${pair.forward.tail}${pair.forward.siteExtension}`.endsWith("CCCGGG")).toBe(true);
    expect(
      reverseComplement(`${pair.reverse.tail}${pair.reverse.siteExtension}`).startsWith("CCCGGG"),
    ).toBe(true);

    // Additive only: the tail, its length and Tm, the binding region and span,
    // and the binding Tm keep the values the same design published without it.
    for (const side of ["forward", "reverse"] as const) {
      expect(pair[side].tail).toBe(before[side].tail);
      expect(pair[side].overlapLength).toBe(before[side].overlapLength);
      expect(pair[side].overlapTmCelsius).toBe(before[side].overlapTmCelsius);
      expect(pair[side].tmCelsius).toBe(before[side].tmCelsius);
      expect(pair[side].bindingRegion).toBe(before[side].bindingRegion);
      expect(pair[side].bindingStart).toBe(before[side].bindingStart);
      expect(pair[side].bindingEnd).toBe(before[side].bindingEnd);
      // gcPercent is the literal G/C of the published sequence, so it follows
      // the added bases instead of being frozen at the pre-extension value.
      const gc = [...pair[side].sequence].filter((base) => base === "G" || base === "C").length;
      expect(pair[side].gcPercent).toBeCloseTo((gc / pair[side].sequence.length) * 100, 12);
    }
  });

  it("applies the asymmetric EcoRI halves on the correct strands", async () => {
    const vector = rotated(ECO_VECTOR, ECO_CUT);
    const output = await design(
      {
        ...WINDOW,
        regenerateSites: [
          { fragmentIndex: 1, primer: "forward", recognition: "GAATTC", cutOffset: 1 },
          { fragmentIndex: 1, primer: "reverse", recognition: "GAATTC", cutOffset: 1 },
        ],
      },
      inputs(vector),
    );
    const pair = pairAt(output, 1);

    // G | AATTC: the forward primer appends the five downstream bases, the
    // reverse primer the one upstream base written on its own strand.
    expect(pair.forward.tail.endsWith("G")).toBe(true);
    expect(pair.forward.siteExtension).toBe("AATTC");
    expect(pair.reverse.tail.endsWith(reverseComplement("AATTC"))).toBe(true);
    expect(pair.reverse.siteExtension).toBe(reverseComplement("G"));
    expect(`${pair.forward.tail}${pair.forward.siteExtension}`.endsWith("GAATTC")).toBe(true);
    expect(
      reverseComplement(`${pair.reverse.tail}${pair.reverse.siteExtension}`).startsWith("GAATTC"),
    ).toBe(true);
  });

  it("leaves the other primer untouched for a one-sided request", async () => {
    const vector = rotated(SMA_VECTOR, SMA_CUT);
    const output = await design(
      {
        ...WINDOW,
        regenerateSites: [
          { fragmentIndex: 1, primer: "forward", recognition: "CCCGGG", cutOffset: 3 },
        ],
      },
      inputs(vector),
    );
    const pair = pairAt(output, 1);
    expect(pair.forward.siteExtension).toBe("GGG");
    expect(pair.reverse.siteExtension).toBeUndefined();
    expect(pair.reverse.sequence).toBe(`${pair.reverse.tail}${pair.reverse.bindingRegion}`);
  });

  it("stays byte-identical when the parameter is absent", async () => {
    const vector = rotated(SMA_VECTOR, SMA_CUT);
    const absent = await design(WINDOW, inputs(vector));
    const empty = await design({ ...WINDOW, regenerateSites: [] }, inputs(vector));
    expect(empty).toEqual(absent);
    for (const pair of absent.primers) {
      expect(pair.forward.siteExtension).toBeUndefined();
      expect(pair.reverse.siteExtension).toBeUndefined();
      expect(pair.forward.sequence).toBe(`${pair.forward.tail}${pair.forward.bindingRegion}`);
      expect(pair.reverse.sequence).toBe(`${pair.reverse.tail}${pair.reverse.bindingRegion}`);
    }
  });

  it("refuses a degenerate recognition by name", async () => {
    for (const recognition of ["CCWGG", "ccCGGG", "CCNGGG", ""]) {
      const result = await rejection(
        {
          ...WINDOW,
          regenerateSites: [{ fragmentIndex: 1, primer: "forward", recognition, cutOffset: 2 }],
        },
        inputs(rotated(SMA_VECTOR, SMA_CUT)),
      );
      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(issueCodes(result.diagnostics)).toContain(
          "science.overlapping-primer-design.degenerate-recognition",
        );
      }
    }
  });

  it("refuses a cut outside the site by name (EcoRII cutFwd 0)", async () => {
    for (const cutOffset of [0, 6, -1]) {
      const result = await rejection(
        {
          ...WINDOW,
          regenerateSites: [
            { fragmentIndex: 1, primer: "forward", recognition: "CCCGGG", cutOffset },
          ],
        },
        inputs(rotated(SMA_VECTOR, SMA_CUT)),
      );
      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(issueCodes(result.diagnostics)).toContain(
          "science.overlapping-primer-design.cut-outside-site",
        );
      }
    }
  });

  it("refuses a tail that does not end with the expected half", async () => {
    // The vector's own forward tail comes from the insert, not from this
    // flank, so SmaI's upstream half is not there.
    const result = await rejection(
      {
        ...WINDOW,
        regenerateSites: [
          { fragmentIndex: 0, primer: "forward", recognition: "CCCGGG", cutOffset: 3 },
        ],
      },
      inputs(rotated(SMA_VECTOR, SMA_CUT)),
    );
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.tail-mismatch",
      );
    }
  });

  it("refuses the same fragment and primer twice", async () => {
    const request = {
      fragmentIndex: 1,
      primer: "forward",
      recognition: "CCCGGG",
      cutOffset: 3,
    };
    const result = await rejection(
      { ...WINDOW, regenerateSites: [request, request] },
      inputs(rotated(SMA_VECTOR, SMA_CUT)),
    );
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.duplicate-regeneration",
      );
    }
  });

  it("refuses an out-of-range fragment index", async () => {
    for (const fragmentIndex of [-1, 2]) {
      const result = await rejection(
        {
          ...WINDOW,
          regenerateSites: [
            { fragmentIndex, primer: "forward", recognition: "CCCGGG", cutOffset: 3 },
          ],
        },
        inputs(rotated(SMA_VECTOR, SMA_CUT)),
      );
      expect(result.status).toBe("error");
      if (result.status === "error") {
        expect(issueCodes(result.diagnostics)).toContain(
          "science.overlapping-primer-design.regeneration-out-of-range",
        );
      }
    }
  });
});

describe("overlapping-primer-design linear assembly", () => {
  it("leaves the first forward and last reverse tails empty", async () => {
    const output = await design({ circularAssembly: false }, [dna(VECTOR), dna(INSERT)]);
    const first = pairAt(output, 0);
    const second = pairAt(output, 1);

    expect(first.forward.sequence).toBe("ATGCAACCGTTAGGCACTAGC");
    expect(first.forward.tail).toBe("");
    expect(first.forward.overlapLength).toBe(0);
    expect(first.forward.overlapTmCelsius).toBe(0);
    expect(first.forward.bindingStart).toBe(0);
    expect(first.forward.bindingEnd).toBe(21);

    expect(second.reverse.sequence).toBe("GTGACCTGTAACGGATCCGATG");
    expect(second.reverse.tail).toBe("");
    expect(second.reverse.overlapLength).toBe(0);
    expect(second.reverse.overlapTmCelsius).toBe(0);
    expect(second.reverse.bindingStart).toBe(53);
    expect(second.reverse.bindingEnd).toBe(75);

    // The interior junction still wraps in both directions: fragment 1's
    // reverse arm is the insert's 5' start, fragment 2's forward arm is the
    // vector's 3' end.
    expect(first.reverse.tail).toBe(reverseComplement(INSERT.slice(0, 25)));
    expect(second.forward.tail).toBe(VECTOR.slice(-25));
  });
});

describe("overlapping-primer-design multi-fragment assembly", () => {
  const THREE = [dna(VECTOR), dna(INSERT), dna(THIRD)];

  it("wraps every junction of a circular three-fragment assembly from its neighbour", async () => {
    const output = await design({}, THREE);
    expect(output.primers.map((pair) => pair.index)).toEqual([0, 1, 2]);
    const first = pairAt(output, 0);
    const second = pairAt(output, 1);
    const third = pairAt(output, 2);

    // Circular: each forward tail is the previous part's 3' end, wrapping from
    // the last part for the first, and each reverse tail is the reverse
    // complement of the next part's 5' start, wrapping to the first.
    expect(first.forward.tail).toBe(THIRD.slice(-25));
    expect(second.forward.tail).toBe(VECTOR.slice(-25));
    expect(third.forward.tail).toBe(INSERT.slice(-25));
    expect(first.reverse.tail).toBe(reverseComplement(INSERT.slice(0, 25)));
    expect(second.reverse.tail).toBe(reverseComplement(THIRD.slice(0, 25)));
    expect(third.reverse.tail).toBe(reverseComplement(VECTOR.slice(0, 25)));
  });

  it("leaves only the two ends of a linear three-fragment assembly untailed", async () => {
    const output = await design({ circularAssembly: false }, THREE);
    expect(output.primers.map((pair) => pair.index)).toEqual([0, 1, 2]);
    const first = pairAt(output, 0);
    const second = pairAt(output, 1);
    const third = pairAt(output, 2);

    expect(first.forward.tail).toBe("");
    expect(third.reverse.tail).toBe("");
    // Both interior parts keep both tails: the middle part's forward arm is the
    // first part's 3' end and its reverse arm the last part's 5' start.
    expect(second.forward.tail).toBe(VECTOR.slice(-25));
    expect(second.reverse.tail).toBe(reverseComplement(THIRD.slice(0, 25)));
    expect(first.reverse.tail).toBe(reverseComplement(INSERT.slice(0, 25)));
    expect(third.forward.tail).toBe(INSERT.slice(-25));
  });
});

describe("overlapping-primer-design orientation and overlap choice", () => {
  it("designs an input supplied in the reverse orientation exactly as given", async () => {
    const reverseInsert = reverseComplement(INSERT);
    const output = await design({ circularAssembly: false }, [dna(VECTOR), dna(reverseInsert)]);
    const second = pairAt(output, 1);

    // The forward binding is the reverse-complemented insert's own 5' prefix,
    // not a prefix of the original orientation.
    expect(second.forward.bindingRegion).toBe(reverseInsert.slice(0, 22));
    expect(second.forward.bindingRegion).not.toBe(INSERT.slice(0, 22));
    expect(second.reverse.bindingRegion).toBe(reverseComplement(reverseInsert.slice(-22)));
    expect(second.forward.sequence).toBe("AGTCACCGGTTAGCACGATCCGTTAGTGACCTGTAACGGATCCGATG");
  });

  it("chooses a different overlap length per fragment when matchOverlapTm is set", async () => {
    const output = await design({ matchOverlapTm: true }, [dna(VECTOR), dna(INSERT)]);
    const first = pairAt(output, 0);
    const second = pairAt(output, 1);

    // The legacy search picks the arm whose Tm is nearest the binding Tm:
    // 22 bp at the vector junction and 20 bp at the insert junction, both
    // different from the 25 bp target.
    expect(first.forward.overlapLength).toBe(22);
    expect(first.reverse.overlapLength).toBe(22);
    expect(second.forward.overlapLength).toBe(20);
    expect(second.reverse.overlapLength).toBe(20);
    expect(first.forward.tail).toBe(INSERT.slice(-22));
    expect(second.forward.tail).toBe(VECTOR.slice(-20));
  });

  it("keeps the matchOverlapTm choice when the window extends past the neighbour", async () => {
    const bounded = await design({ matchOverlapTm: true, overlapLengthMax: VECTOR.length }, [
      dna(VECTOR),
      dna(INSERT),
    ]);
    const extended = await design({ matchOverlapTm: true, overlapLengthMax: 1_000_000 }, [
      dna(VECTOR),
      dna(INSERT),
    ]);
    expect(extended).toEqual(bounded);
  });

  it("marks both primers of every fragment phosphorylated when asked", async () => {
    const output = await design({ phosphorylate5Prime: true }, [dna(VECTOR), dna(INSERT)]);
    for (const pair of output.primers) {
      expect(pair.forward.phosphorylated5Prime).toBe(true);
      expect(pair.reverse.phosphorylated5Prime).toBe(true);
    }
  });

  it("publishes each 5' tail's own annealing-duplex Tm", async () => {
    const output = await design({}, [dna(VECTOR), dna(INSERT)]);
    for (const pair of output.primers) {
      for (const primer of [pair.forward, pair.reverse]) {
        const { celsius } = runMeltingTemperature({ naMillimolar: 50, oligoNanomolar: 250 }, [
          dna(primer.tail),
        ]);
        expect(primer.overlapTmCelsius).toBe(celsius);
      }
    }
  });

  it("keeps a measured two-base tail's Tm even when it is below zero", async () => {
    // The operation accepts a two-base overlap window without a Tm target, and
    // the nearest-neighbour model's minimum-length tail has a negative Tm; the
    // output contract must report that measured value, not refuse the answer.
    const output = await design(
      { overlapLengthMin: 2, overlapLengthMax: 2, overlapLengthTarget: 2 },
      [dna(VECTOR), dna(INSERT)],
    );
    const forward = pairAt(output, 0).forward;
    expect(forward.overlapLength).toBe(2);
    const { celsius } = runMeltingTemperature({ naMillimolar: 50, oligoNanomolar: 250 }, [
      dna(forward.tail),
    ]);
    expect(celsius).toBeLessThan(0);
    expect(forward.overlapTmCelsius).toBe(celsius);
  });

  it("honours a custom binding window", async () => {
    const output = await design(
      { bindingLengthMin: 20, bindingLengthMax: 20, circularAssembly: false },
      [dna(VECTOR), dna(INSERT)],
    );
    for (const pair of output.primers) {
      expect(pair.forward.bindingEnd - pair.forward.bindingStart).toBe(20);
      expect(pair.reverse.bindingEnd - pair.reverse.bindingStart).toBe(20);
    }
  });
});

describe("overlapping-primer-design rejections", () => {
  it("names a request with fewer than two fragments", async () => {
    const result = await rejection({}, [dna(VECTOR)]);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.too-few-fragments",
      );
    }
  });

  it("names a fragment shorter than the minimum binding length", async () => {
    const result = await rejection({}, [dna(VECTOR), dna(INSERT.slice(0, 17))]);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.fragment-too-short",
      );
    }
  });

  it("names an ambiguous residue instead of degrading through tm() 0.0", async () => {
    const result = await rejection({}, [
      dna(VECTOR),
      dna(INSERT.slice(0, 40) + "N" + INSERT.slice(41)),
    ]);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.non-acgt",
      );
    }
  });

  it("names a parameter window that cannot contain its target", async () => {
    const result = await rejection({ overlapLengthTarget: 45 }, [dna(VECTOR), dna(INSERT)]);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.invalid-parameters",
      );
    }
  });

  it("names a binding window below the melting-temperature model's two-base floor", async () => {
    const result = await rejection({ bindingLengthMin: 1 }, [dna(VECTOR), dna(INSERT)]);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.invalid-parameters",
      );
    }
  });

  it("names a matched overlap window below the melting-temperature model's two-base floor", async () => {
    const result = await rejection({ overlapLengthMin: 1, matchOverlapTm: true }, [
      dna(VECTOR),
      dna(INSERT),
    ]);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.invalid-parameters",
      );
    }
  });

  it("names a non-DNA fragment", async () => {
    const result = await rejection({}, [dna(VECTOR), dna("ACGUACGUACGUACGUACGUA", "rna")]);
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(issueCodes(result.diagnostics)).toContain(
        "science.overlapping-primer-design.unsupported-molecule",
      );
    }
  });
});
