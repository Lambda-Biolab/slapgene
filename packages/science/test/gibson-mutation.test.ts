/**
 * Mutation-hardening for the Gibson assembly port.
 *
 * `gibson.test.ts` and the parity corpus pin the headline products. This file
 * pins what the mutation baseline found accepted-but-unasserted: the full
 * diagnostic of every named refusal (code, path and message, not just a code
 * substring), the linear-validity rules that drop a product, the
 * circular-fragment exemptions and blocks, the linear-subassembly filter, the
 * canonical order when products differ only in composition or orientation, the
 * junction-length rule when one fragment is embedded in the other, and the two
 * size guards with their exact counts.
 *
 * Every expected value here is the documented rule applied by hand, not a
 * snapshot of the current implementation: a product string is
 * `f1 + f2[overlap:] + ...`, a composition entry is the request fragment index
 * and its strand, and the presentation order is residues, then linear before
 * circular, then composition fragment, then orientation.
 */
import type { Diagnostic, ScienceRequest, ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { createSlapGeneScienceEngine, type GibsonAssemblyOutput } from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

/** 20 bp junctions, matching the legacy default overlap. */
const OVERLAP_A = "TTGGCCAATTGGCCGTAACC";
const OVERLAP_B = "AACCGGTTAACCAAGGCCTT";

const LINEAR_LEFT = `AAAACCCC${OVERLAP_A}`;
const LINEAR_RIGHT = `${OVERLAP_A}GGGGTTTT`;

/** Three fragments that only ever join as `LEFT -> MID -> RIGHT`. */
const CHAIN_LEFT = `CCCC${OVERLAP_A}`;
const CHAIN_MID = `${OVERLAP_A}AAAACCCC${OVERLAP_B}`;
const CHAIN_RIGHT = `${OVERLAP_B}GGGG`;
const CHAIN_PRODUCT = `CCCC${OVERLAP_A}AAAACCCC${OVERLAP_B}GGGG`;

/** A three-fragment forward ring: every linear order is a rotation of the circle. */
const RING_C = "GCTTAGCGATCCGTAAGGCA";
const RING_1 = `${OVERLAP_A}AAAA${OVERLAP_B}`;
const RING_2 = `${OVERLAP_B}TTTT${RING_C}`;
const RING_3 = `${RING_C}GGGG${OVERLAP_A}`;
const RING_PRODUCT = `${OVERLAP_A}AAAA${OVERLAP_B}TTTT${RING_C}GGGG`;

/** A 24 bp palindrome: fragment 1 read forward and reverse is the same string. */
const PALINDROME = "ACGT".repeat(6);

/** 16 bp repeated junction used to build an over-guard request. */
const REPEAT = "AACCGGTTAACCGGTT";
const REPEAT_FRAGMENT = `${REPEAT}GGGGCC${REPEAT}`;

/**
 * Five fragments chained in request order. Each junction is a period-2
 * palindrome, so both 12 and 14 bases of it match and the graph is acyclic: no
 * circle exists, while the linear search finds 96 assemblies.
 */
const CHAIN_CORES = ["GGTACCG", "TAAGGCCT", "GGCATGCC", "CATGGTAC", "ACGTTGCA"];
const CHAIN_JUNCTIONS = ["AT".repeat(7), "CG".repeat(7), "AT".repeat(7), "CG".repeat(7)];
const GUARD_CHAIN = CHAIN_CORES.map((core, index) => ({
  residues: `${index === 0 ? core : CHAIN_JUNCTIONS[index - 1]}${core}${
    index === CHAIN_CORES.length - 1 ? "" : CHAIN_JUNCTIONS[index]
  }`,
}));

/**
 * Eight fragments whose terminal region is the same period-2 palindrome. Every
 * oriented pair joins, so the node search cannot finish enumerating within the
 * exploration bound.
 */
const DENSE_CORES = [
  "GGTACCG",
  "TAAGGCCT",
  "GGCATGCC",
  "CATGGTAC",
  "ACGTTGCA",
  "TTGACCGT",
  "CCAAGGT",
  "TGGACCA",
];
const DENSE_FRAGMENTS = DENSE_CORES.map((core) => ({
  residues: `${"AT".repeat(7)}${core}${"AT".repeat(7)}`,
}));

/**
 * The same dense set with fragment 0 reduced to its core, so it has no outgoing
 * overlap: no circle can close and the cycle walk finishes immediately. The
 * seven remaining fragments still join on both strands, so the linear walk alone
 * exceeds the exploration bound.
 */
const ACYCLIC_CORES = [
  "GGTACCGTTAAGGCCAT",
  "TAAGGCCTGGTACCGTA",
  "GGCATGCCCATGGTACA",
  "CATGGTACACGTTGCAG",
  "ACGTTGCATGGACCAGT",
  "TTGACCGTCCAAGGTCA",
  "CCAAGGTTGGACCAAT",
  "TGGACCAAGGTACCAG",
];
const ACYCLIC_FRAGMENTS = [
  { residues: ACYCLIC_CORES[0] },
  ...ACYCLIC_CORES.slice(1).map((core) => ({
    residues: `${"AT".repeat(7)}${core}${"AT".repeat(7)}`,
  })),
];

/**
 * Two mutually compatible fragments plus an unrelated one: every product must
 * use all three fragments, so no product exists. A search that may revisit a
 * fragment would assemble the pair twice and report one.
 */
const MUTUAL_LEFT = `${OVERLAP_A}CCCC${OVERLAP_A}`;
const MUTUAL_RIGHT = `${OVERLAP_A}GGGG${OVERLAP_A}`;
const UNRELATED = "GCACTGACCTAGGCTAACCGT";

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
  inputs: readonly ScienceSequenceInput[] = [dna("ACGT")],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "gibson-mutation-test",
    operation: "gibson-assembly",
    capabilityVersion: "1.0",
    parameters: parameters as ScienceRequest["parameters"],
    inputs,
  };
}

async function run(parameters: Record<string, unknown>): Promise<GibsonAssemblyOutput> {
  const result = await ENGINE.run(request(parameters));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as GibsonAssemblyOutput;
}

/**
 * The residues/circular/composition readout these tests pin. Contribution spans
 * are asserted exactly in `gibson2-contribution.test.ts`, so this projection
 * keeps the older product expectations focused instead of duplicating them.
 */
function withoutContributions(products: GibsonAssemblyOutput["products"]): readonly {
  readonly residues: string;
  readonly circular: boolean;
  readonly composition: GibsonAssemblyOutput["products"][number]["composition"];
}[] {
  return products.map(({ residues, circular, composition }) => ({
    residues,
    circular,
    composition,
  }));
}

async function refusal(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[] = [dna("ACGT")],
): Promise<readonly Diagnostic[]> {
  const result = await ENGINE.run(request(parameters, inputs));
  expect(result.status).toBe("error");
  if (result.status !== "error") {
    throw new Error("expected an error result");
  }
  return result.diagnostics;
}

function expectRefusal(
  diagnostics: readonly Diagnostic[],
  code: string,
  path: string,
  message: string,
): void {
  expect(diagnostics).toEqual([{ code, path, message, severity: "error" }]);
}

describe("gibson-assembly refusal contract", () => {
  it("refuses fewer than two fragments and reports the received count", async () => {
    expectRefusal(
      await refusal({ fragments: [] }),
      "science.gibson-assembly.too-few-fragments",
      "$.parameters.fragments",
      "Gibson assembly needs at least two fragments, received 0; the legacy wrapper returns a single fragment unchanged instead of assembling it",
    );
    expectRefusal(
      await refusal({ fragments: [{ residues: OVERLAP_A }] }),
      "science.gibson-assembly.too-few-fragments",
      "$.parameters.fragments",
      "Gibson assembly needs at least two fragments, received 1; the legacy wrapper returns a single fragment unchanged instead of assembling it",
    );
  });

  it("names the empty fragment by its request index", async () => {
    expectRefusal(
      await refusal({
        fragments: [{ residues: OVERLAP_A }, { residues: "" }],
      }),
      "science.gibson-assembly.empty-fragment",
      "$.parameters.fragments[1].residues",
      "Fragment 1 has no residues; the legacy wrapper silently drops an empty fragment instead of reporting it",
    );
  });

  it("reports the offending non-ACGT base and its position, including a trailing one", async () => {
    // Reason: a trailing non-ACGT base is the case a prefix-only regex accepts.
    expectRefusal(
      await refusal({
        fragments: [{ residues: OVERLAP_A }, { residues: `${OVERLAP_A.slice(0, 19)}N` }],
      }),
      "science.gibson-assembly.non-acgt-residue",
      "$.parameters.fragments[1].residues",
      'Fragment 1 contains "N" at position 19; overlap detection is defined only over A/C/G/T',
    );
    // Reason: the position is reported against the upper-cased residues.
    expectRefusal(
      await refusal({
        fragments: [{ residues: OVERLAP_A }, { residues: "acgtnacgtacgtacgtacgt" }],
      }),
      "science.gibson-assembly.non-acgt-residue",
      "$.parameters.fragments[1].residues",
      'Fragment 1 contains "N" at position 4; overlap detection is defined only over A/C/G/T',
    );
  });

  it("refuses a source input count other than one and reports the count", async () => {
    expectRefusal(
      await refusal({ fragments: [{ residues: OVERLAP_A }, { residues: OVERLAP_B }] }, [
        dna(OVERLAP_A),
        dna(OVERLAP_B),
      ]),
      "science.gibson-assembly.input-count",
      "$.inputs",
      "Gibson assembly expects exactly one source sequence input, received 2; the fragments themselves are request parameters",
    );
  });

  it("refuses a non-DNA source input and names the molecule", async () => {
    expectRefusal(
      await refusal({ fragments: [{ residues: OVERLAP_A }, { residues: OVERLAP_B }] }, [
        dna("ACGUACGUACGUACGU", "rna"),
      ]),
      "science.gibson-assembly.unsupported-molecule",
      "$.inputs[0].molecule",
      "Gibson assembly requires a DNA source input, received rna; the legacy wrapper has no molecule field and would treat any residue string as DNA",
    );
  });

  it("refuses a non-positive overlap and reports the value", async () => {
    for (const overlap of [0, -3]) {
      expectRefusal(
        await refusal({
          fragments: [{ residues: LINEAR_LEFT }, { residues: LINEAR_RIGHT }],
          overlap,
          circular: false,
        }),
        "science.gibson-assembly.non-positive-overlap",
        "$.parameters.overlap",
        `Gibson assembly requires a positive overlap, received ${String(
          overlap,
        )}; the legacy wrapper clamps a non-positive value to 1 before calling pydna`,
      );
    }
  });

  it("distinguishes no linear product from no circular product in code and message", async () => {
    const unrelated = [
      { residues: "GCACTGACCTAGGCTAACCGT" },
      { residues: "TTACGTACGTAAGGCCATTAG" },
    ];
    expectRefusal(
      await refusal({ fragments: unrelated, overlap: 20, circular: false }),
      "science.gibson-assembly.no-product",
      "$.parameters.fragments",
      "No Gibson assembly exists for 2 fragments with terminal homology of at least 20 bases",
    );
    // Reason: no `circular` key means the legacy default of circular only.
    expectRefusal(
      await refusal({ fragments: unrelated, overlap: 20 }),
      "science.gibson-assembly.no-circular-product",
      "$.parameters.fragments",
      "No circular Gibson assembly exists for 2 fragments with terminal homology of at least 20 bases; the legacy wrapper reports the same case as a failed circular assembly",
    );
  });

  it("reports the circular assembly count at the pre-validation guard", async () => {
    const fragments = Array.from({ length: 4 }, () => ({ residues: REPEAT_FRAGMENT }));
    expectRefusal(
      await refusal({ fragments, overlap: REPEAT.length, circular: true }),
      "science.gibson-assembly.too-many-assemblies",
      "$.parameters.fragments",
      "Too many assemblies (246 pre-validation) to assemble; pydna refuses more than 50 and the legacy wrapper reports that as a failed Gibson assembly",
    );
  });

  it("reports the linear assembly count at the pre-validation guard", async () => {
    expectRefusal(
      await refusal({ fragments: GUARD_CHAIN, overlap: 12, circular: false }),
      "science.gibson-assembly.too-many-assemblies",
      "$.parameters.fragments",
      "Too many assemblies (96 pre-validation) to assemble; pydna refuses more than 50 and the legacy wrapper reports that as a failed Gibson assembly",
    );
  });

  it("refuses an unenumerable search with the guard code and the exploration bound", async () => {
    expectRefusal(
      await refusal({ fragments: DENSE_FRAGMENTS, overlap: 12, circular: true }),
      "science.gibson-assembly.too-many-assemblies",
      "$.parameters.fragments",
      "Gibson assembly search exceeded 200000 explored nodes; the request is too large to enumerate safely and is refused with the same code as pydna's 50-assembly pre-validation guard",
    );
  });

  it("applies the same exploration bound to a request with no possible circle", async () => {
    expectRefusal(
      await refusal({ fragments: ACYCLIC_FRAGMENTS, overlap: 12, circular: false }),
      "science.gibson-assembly.too-many-assemblies",
      "$.parameters.fragments",
      "Gibson assembly search exceeded 200000 explored nodes; the request is too large to enumerate safely and is refused with the same code as pydna's 50-assembly pre-validation guard",
    );
  });

  it("does not assemble the same fragment twice to fill the fragment count", async () => {
    expectRefusal(
      await refusal({
        fragments: [{ residues: MUTUAL_LEFT }, { residues: MUTUAL_RIGHT }, { residues: UNRELATED }],
        overlap: 20,
        circular: false,
      }),
      "science.gibson-assembly.no-product",
      "$.parameters.fragments",
      "No Gibson assembly exists for 3 fragments with terminal homology of at least 20 bases",
    );
  });

  it("accepts exactly the pre-validation limit of candidate circles", async () => {
    // Reason: a fragment whose terminal region is a period-4 palindrome has one
    // admissible junction length per multiple of four. With limit 8 the lengths
    // are 8, 12, 16 and 20 (24 covers the whole middle fragment and is invalid).
    // Two orientations times 16 junction pairs is exactly the 50-assembly limit,
    // which is refused only above the limit.
    const palindromic = "ACGT".repeat(6);
    const output = await run({
      fragments: [{ residues: palindromic }, { residues: palindromic }],
      overlap: 8,
      circular: true,
    });

    const lengths = output.products.map((product) => product.residues.length).sort((a, b) => a - b);
    expect(lengths).toEqual([
      8, 8, 12, 12, 12, 12, 16, 16, 16, 16, 16, 16, 20, 20, 20, 20, 20, 20, 20, 20, 24, 24, 24, 24,
      24, 24, 28, 28, 28, 28, 32, 32,
    ]);
    expect(output.products.every((product) => product.circular)).toBe(true);
    expect(
      output.products.every(
        (product) => product.residues === "ACGT".repeat(product.residues.length / 4),
      ),
    ).toBe(true);
    // Reason: residues first, then composition. Products that share residues
    // differ only in the strand of fragment 1, so -1 must precede +1.
    const ascending = output.products.map((product) => product.residues.length);
    expect(ascending).toEqual([...ascending].sort((a, b) => a - b));
    const lengthTwenty = output.products.filter((product) => product.residues.length === 20);
    expect(lengthTwenty.map((product) => product.composition[1]?.orientation)).toEqual([
      -1, -1, -1, -1, 1, 1, 1, 1,
    ]);
  });
});

describe("gibson-assembly linear validity", () => {
  it("keeps a three-fragment linear product in request order", async () => {
    const output = await run({
      fragments: [{ residues: CHAIN_LEFT }, { residues: CHAIN_MID }, { residues: CHAIN_RIGHT }],
      overlap: 20,
      circular: false,
    });

    expect(withoutContributions(output.products)).toEqual([
      {
        residues: CHAIN_PRODUCT,
        circular: false,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
          { fragment: 2, orientation: 1 },
        ],
      },
    ]);
  });

  it("drops a linear product whose middle fragment is covered whole by its incoming overlap", async () => {
    // Reason: MID is exactly one overlap long, so pydna's `assembly_is_valid`
    // rejects the only path and no other assembly exists.
    expectRefusal(
      await refusal({
        fragments: [
          { residues: CHAIN_LEFT },
          { residues: OVERLAP_A },
          { residues: `${OVERLAP_A}GGGG` },
        ],
        overlap: 20,
        circular: false,
      }),
      "science.gibson-assembly.no-product",
      "$.parameters.fragments",
      "No Gibson assembly exists for 3 fragments with terminal homology of at least 20 bases",
    );
  });

  it("keeps a covered middle fragment when it was supplied as a closed molecule", async () => {
    const output = await run({
      fragments: [
        { residues: CHAIN_LEFT },
        { residues: OVERLAP_A, circular: true },
        { residues: `${OVERLAP_A}GGGG` },
      ],
      overlap: 20,
      circular: false,
    });

    expect(withoutContributions(output.products)).toEqual([
      {
        residues: `CCCC${OVERLAP_A}GGGG`,
        circular: false,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
          { fragment: 2, orientation: 1 },
        ],
      },
    ]);
  });

  it("drops a linear product that begins with a circular input", async () => {
    expectRefusal(
      await refusal({
        fragments: [
          { residues: CHAIN_LEFT, circular: true },
          { residues: CHAIN_MID },
          { residues: CHAIN_RIGHT },
        ],
        overlap: 20,
        circular: false,
      }),
      "science.gibson-assembly.no-product",
      "$.parameters.fragments",
      "No Gibson assembly exists for 3 fragments with terminal homology of at least 20 bases",
    );
  });

  it("drops a linear product that ends with a circular input", async () => {
    expectRefusal(
      await refusal({
        fragments: [
          { residues: CHAIN_LEFT },
          { residues: CHAIN_MID },
          { residues: CHAIN_RIGHT, circular: true },
        ],
        overlap: 20,
        circular: false,
      }),
      "science.gibson-assembly.no-product",
      "$.parameters.fragments",
      "No Gibson assembly exists for 3 fragments with terminal homology of at least 20 bases",
    );
  });

  it("treats a circular fragment exactly one overlap long as a full cycle", async () => {
    // Reason: fragment 0 is entirely its outgoing overlap. A circular input is
    // exempt from the linear covered-middle rule, and a circle whose first node
    // is circular keeps its origin at the fragment start.
    const output = await run({
      fragments: [
        { residues: OVERLAP_A, circular: true },
        { residues: `${OVERLAP_A}GGGG${OVERLAP_A}` },
      ],
      overlap: 20,
      circular: true,
    });

    expect(withoutContributions(output.products)).toEqual([
      {
        residues: `${OVERLAP_A}GGGG`,
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
      },
    ]);
  });
});

describe("gibson-assembly product set", () => {
  it("keeps only the closed circle when every linear order is a rotation of it", async () => {
    const parameters = {
      fragments: [{ residues: RING_1 }, { residues: RING_2 }, { residues: RING_3 }],
      overlap: 20,
    };
    const circularOnly = await run({ ...parameters, circular: true });
    const withLinear = await run({ ...parameters, circular: false });

    expect(withoutContributions(circularOnly.products)).toEqual([
      {
        residues: RING_PRODUCT,
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
          { fragment: 2, orientation: 1 },
        ],
      },
    ]);
    expect(withLinear).toEqual(circularOnly);
  });

  it("reports antiparallel duplicates as separate products in canonical order", async () => {
    const output = await run({
      fragments: [{ residues: PALINDROME }, { residues: PALINDROME }],
      overlap: 20,
      circular: false,
    });

    // Reason: both strands of a palindromic fragment join the same partner, so
    // the products share residues and differ only in composition orientation.
    // A junction of 20 bases closes a circle of 8, and the longest junction (the
    // whole fragment) leaves a 24 base linear product.
    expect(withoutContributions(output.products)).toEqual([
      {
        residues: "ACGTACGT",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: -1 },
        ],
      },
      {
        residues: "ACGTACGT",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
      },
      {
        residues: PALINDROME,
        circular: false,
        composition: [
          { fragment: 0, orientation: -1 },
          { fragment: 1, orientation: 1 },
        ],
      },
      {
        residues: PALINDROME,
        circular: false,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: -1 },
        ],
      },
      {
        residues: PALINDROME,
        circular: false,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
      },
      {
        residues: PALINDROME,
        circular: false,
        composition: [
          { fragment: 1, orientation: 1 },
          { fragment: 0, orientation: 1 },
        ],
      },
    ]);
  });

  it("reports one junction length when one fragment is embedded in the other", async () => {
    // Reason: the shorter fragment matches the longer one's whole terminal
    // sequence, and only the shorter length is admissible. A search bound taken
    // from either length would report several products, not one.
    const output = await run({
      fragments: [{ residues: "GGGGACGTTGCA" }, { residues: "ACGTTGCA" }],
      overlap: 8,
      circular: false,
    });

    expect(withoutContributions(output.products)).toEqual([
      {
        residues: "GGGGACGTTGCA",
        circular: false,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: 1 },
        ],
      },
    ]);
  });
});
