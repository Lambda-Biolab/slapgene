/**
 * TA cloning against hand-derived asymmetric fixtures.
 *
 * The vector and insert residues, their explicit prepared ends, the expected
 * products and the junction offsets are derived independently in
 * `test/fixtures/ta-cloning-chemistry.md` from public TA cloning chemistry.
 * No expectation here reads terminal bases to infer overhang identity.
 */
import type { JsonValue, ScienceRequest, ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createScienceEngine,
  defineScienceHandler,
  ScienceHandlerRejection,
} from "../src/engine.js";
import {
  taCloningSpec,
  type TaCloningParameters,
  type TaCloningSubstrate,
} from "../src/operations/ta-cloning-contract.js";
import type { DnaEnd } from "../src/operations/primitives.js";
import { runTaCloning } from "../src/ta-cloning.js";

const VECTOR_END: DnaEnd = { kind: "3'", sequence: "T" };
const INSERT_END: DnaEnd = { kind: "3'", sequence: "A" };
const BLUNT_END: DnaEnd = { kind: "blunt", sequence: "" };
const FIVE_PRIME_T: DnaEnd = { kind: "5'", sequence: "T" };
const FIVE_PRIME_A: DnaEnd = { kind: "5'", sequence: "A" };
const WRONG_VECTOR_END: DnaEnd = { kind: "3'", sequence: "A" };
const WRONG_INSERT_END: DnaEnd = { kind: "3'", sequence: "T" };
const GC_VECTOR_END: DnaEnd = { kind: "3'", sequence: "C" };
const GC_INSERT_END: DnaEnd = { kind: "3'", sequence: "G" };

/** 12 nt, starts A and ends T: the declared right 3'-T overhang base is included. */
const VECTOR_RESIDUES = "AACCGGTTAGCT";
/** 10 nt, starts G and ends A: includes the declared right 3'-A overhang base. */
const INSERT_RESIDUES = "GATTACAGTA";
const FORWARD_PRODUCT = "AACCGGTTAGCTGATTACAGTA";
const REVERSE_PRODUCT = "AACCGGTTAGCTACTGTAATCA";

function vector(
  residues: string = VECTOR_RESIDUES,
  overrides: Partial<TaCloningSubstrate> = {},
): TaCloningSubstrate {
  return {
    residues,
    topology: "linear",
    leftEnd: VECTOR_END,
    rightEnd: VECTOR_END,
    ...overrides,
  };
}

function insert(
  residues: string = INSERT_RESIDUES,
  overrides: Partial<TaCloningSubstrate> = {},
): TaCloningSubstrate {
  return {
    residues,
    topology: "linear",
    leftEnd: INSERT_END,
    rightEnd: INSERT_END,
    ...overrides,
  };
}

function parameters(
  vectorValue: TaCloningSubstrate = vector(),
  insertValue: TaCloningSubstrate = insert(),
): TaCloningParameters {
  return { vector: vectorValue, insert: insertValue };
}

function dna(residues = "ACGT", molecule: "dna" | "rna" = "dna"): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule,
    topology: "linear",
    strandedness: molecule === "rna" ? "single" : "double",
    residues,
  };
}

const SOURCE: readonly ScienceSequenceInput[] = [dna()];

function rejectionOf(run: () => unknown): ScienceHandlerRejection {
  try {
    run();
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a ScienceHandlerRejection");
}

function expectRefusal(
  parametersValue: TaCloningParameters,
  code: string,
  path: string,
  inputs: readonly ScienceSequenceInput[] = SOURCE,
): void {
  const error = rejectionOf(() => runTaCloning(parametersValue, inputs));
  expect(error.code).toBe(code);
  expect(error.path).toBe(path);
}

type GuardCase = readonly [label: string, value: JsonValue, accepted: boolean];

function checkGuard(guard: (value: JsonValue) => boolean, cases: readonly GuardCase[]): void {
  for (const [label, value, accepted] of cases) {
    expect(guard(value), label).toBe(accepted);
  }
}

describe("TA cloning products", () => {
  it("returns forward then reverse circular products on asymmetric flanks", () => {
    const output = runTaCloning(parameters(), SOURCE);
    const junctions = [
      {
        offset: 12,
        leftFragment: 0,
        rightFragment: 1,
        leftEnd: VECTOR_END,
        rightEnd: INSERT_END,
        closing: false,
      },
      {
        offset: 0,
        leftFragment: 1,
        rightFragment: 0,
        leftEnd: INSERT_END,
        rightEnd: VECTOR_END,
        closing: true,
      },
    ];
    expect(output).toEqual({
      products: [
        {
          residues: FORWARD_PRODUCT,
          length: 22,
          topology: "circular",
          circular: true,
          composition: [
            { fragment: 0, orientation: 1 },
            { fragment: 1, orientation: 1 },
          ],
          junctions,
        },
        {
          residues: REVERSE_PRODUCT,
          length: 22,
          topology: "circular",
          circular: true,
          composition: [
            { fragment: 0, orientation: 1 },
            { fragment: 1, orientation: -1 },
          ],
          junctions,
        },
      ],
    });
    const [forward, reverse] = output.products;
    expect(forward?.residues.slice(0, VECTOR_RESIDUES.length)).toBe(VECTOR_RESIDUES);
    expect(forward?.residues.slice(VECTOR_RESIDUES.length)).toBe(INSERT_RESIDUES);
    expect(reverse?.residues.slice(VECTOR_RESIDUES.length)).toBe("ACTGTAATCA");
    expect(forward?.junctions[0]?.offset).toBe(VECTOR_RESIDUES.length);
    expect(forward?.junctions[1]?.offset).toBe(0);
  });

  it("returns both deterministic candidates for a palindromic insert", () => {
    const palindrome = "GAATTCA";
    const output = runTaCloning(parameters(vector(), insert(palindrome)), SOURCE);
    expect(output.products.map((product) => product.residues)).toEqual([
      VECTOR_RESIDUES + palindrome,
      VECTOR_RESIDUES + palindrome,
    ]);
    expect(output.products.map((product) => product.composition[1])).toEqual([
      { fragment: 1, orientation: 1 },
      { fragment: 1, orientation: -1 },
    ]);
    expect(output.products[0]?.junctions.map((join) => join.offset)).toEqual([12, 0]);
    expect(output.products[1]?.junctions.map((join) => join.offset)).toEqual([12, 0]);
  });
});

describe("TA cloning terminal-letter independence", () => {
  it("uses declared ends rather than terminal residues", () => {
    const terminalInsert = "TACGA";
    const output = runTaCloning(parameters(vector(), insert(terminalInsert)), SOURCE);
    expect(output.products.map((product) => product.residues)).toEqual([
      `${VECTOR_RESIDUES}TACGA`,
      `${VECTOR_RESIDUES}CGTAA`,
    ]);
    expectRefusal(
      parameters(
        vector(),
        insert(terminalInsert, { leftEnd: WRONG_INSERT_END, rightEnd: WRONG_INSERT_END }),
      ),
      "science.ta-cloning.insert-end-letter",
      "$.parameters.insert.leftEnd",
    );
    // A vector whose residues end in T is still refused when its declared ends are 3'-A.
    expectRefusal(
      parameters(
        vector(VECTOR_RESIDUES, { leftEnd: WRONG_VECTOR_END, rightEnd: WRONG_VECTOR_END }),
        insert(),
      ),
      "science.ta-cloning.vector-end-letter",
      "$.parameters.vector.leftEnd",
    );
  });

  it("refuses residues whose right 3' suffix disagrees with the declared overhang", () => {
    expectRefusal(
      parameters(vector("AACCGGTTAGCG"), insert()),
      "science.ta-cloning.terminal-end-mismatch",
      "$.parameters.vector.residues",
    );
    expectRefusal(
      parameters(vector(), insert("GATTACAGTC")),
      "science.ta-cloning.terminal-end-mismatch",
      "$.parameters.insert.residues",
    );
  });
});

describe("TA cloning named refusals", () => {
  const bogusTopologyVector = {
    ...vector(),
    topology: "fragment",
  } as unknown as TaCloningSubstrate;

  const refusalCases: readonly {
    readonly label: string;
    readonly parameters: TaCloningParameters;
    readonly code: string;
    readonly path: string;
  }[] = [
    {
      label: "circular raw vector",
      parameters: parameters(vector(VECTOR_RESIDUES, { topology: "circular" }), insert()),
      code: "science.ta-cloning.circular-vector",
      path: "$.parameters.vector.topology",
    },
    {
      label: "circular insert",
      parameters: parameters(vector(), insert(INSERT_RESIDUES, { topology: "circular" })),
      code: "science.ta-cloning.circular-insert",
      path: "$.parameters.insert.topology",
    },
    {
      label: "unknown vector topology",
      parameters: parameters(bogusTopologyVector, insert()),
      code: "science.ta-cloning.invalid-topology",
      path: "$.parameters.vector.topology",
    },
    {
      label: "empty vector",
      parameters: parameters(vector(""), insert()),
      code: "science.ta-cloning.empty-vector",
      path: "$.parameters.vector.residues",
    },
    {
      label: "empty insert",
      parameters: parameters(vector(), insert("")),
      code: "science.ta-cloning.empty-insert",
      path: "$.parameters.insert.residues",
    },
    {
      label: "non-ACGT vector",
      parameters: parameters(vector("AACGN"), insert()),
      code: "science.ta-cloning.invalid-residues-vector",
      path: "$.parameters.vector.residues",
    },
    {
      label: "non-ACGT insert",
      parameters: parameters(vector(), insert("AACGU")),
      code: "science.ta-cloning.invalid-residues-insert",
      path: "$.parameters.insert.residues",
    },
    {
      label: "blunt vector left end",
      parameters: parameters(vector(VECTOR_RESIDUES, { leftEnd: BLUNT_END }), insert()),
      code: "science.ta-cloning.blunt-vector-end",
      path: "$.parameters.vector.leftEnd",
    },
    {
      label: "blunt vector right end",
      parameters: parameters(vector(VECTOR_RESIDUES, { rightEnd: BLUNT_END }), insert()),
      code: "science.ta-cloning.blunt-vector-end",
      path: "$.parameters.vector.rightEnd",
    },
    {
      label: "blunt insert left end",
      parameters: parameters(vector(), insert(INSERT_RESIDUES, { leftEnd: BLUNT_END })),
      code: "science.ta-cloning.blunt-insert-end",
      path: "$.parameters.insert.leftEnd",
    },
    {
      label: "blunt insert right end",
      parameters: parameters(vector(), insert(INSERT_RESIDUES, { rightEnd: BLUNT_END })),
      code: "science.ta-cloning.blunt-insert-end",
      path: "$.parameters.insert.rightEnd",
    },
    {
      label: "5-prime vector end",
      parameters: parameters(vector(VECTOR_RESIDUES, { leftEnd: FIVE_PRIME_T }), insert()),
      code: "science.ta-cloning.vector-end-polarity",
      path: "$.parameters.vector.leftEnd",
    },
    {
      label: "5-prime insert end",
      parameters: parameters(vector(), insert(INSERT_RESIDUES, { rightEnd: FIVE_PRIME_A })),
      code: "science.ta-cloning.insert-end-polarity",
      path: "$.parameters.insert.rightEnd",
    },
    {
      label: "mixed/ambiguous vector ends",
      parameters: parameters(
        vector(VECTOR_RESIDUES, { leftEnd: VECTOR_END, rightEnd: INSERT_END }),
        insert(),
      ),
      code: "science.ta-cloning.mixed-vector-ends",
      path: "$.parameters.vector",
    },
    {
      label: "mixed/ambiguous insert ends",
      parameters: parameters(
        vector(),
        insert(INSERT_RESIDUES, { leftEnd: INSERT_END, rightEnd: VECTOR_END }),
      ),
      code: "science.ta-cloning.mixed-insert-ends",
      path: "$.parameters.insert",
    },
    {
      label: "swapped vector and insert roles",
      parameters: parameters(
        vector(VECTOR_RESIDUES, { leftEnd: WRONG_VECTOR_END, rightEnd: WRONG_VECTOR_END }),
        insert(INSERT_RESIDUES, { leftEnd: WRONG_INSERT_END, rightEnd: WRONG_INSERT_END }),
      ),
      code: "science.ta-cloning.roles-swapped",
      path: "$.parameters",
    },
    {
      label: "wrong vector end letter",
      parameters: parameters(
        vector(VECTOR_RESIDUES, { leftEnd: WRONG_VECTOR_END, rightEnd: WRONG_VECTOR_END }),
        insert(),
      ),
      code: "science.ta-cloning.vector-end-letter",
      path: "$.parameters.vector.leftEnd",
    },
    {
      label: "wrong insert end letter",
      parameters: parameters(
        vector(),
        insert(INSERT_RESIDUES, { leftEnd: WRONG_INSERT_END, rightEnd: WRONG_INSERT_END }),
      ),
      code: "science.ta-cloning.insert-end-letter",
      path: "$.parameters.insert.leftEnd",
    },
    {
      label: "cross chemistry vector C insert G",
      parameters: parameters(
        vector(VECTOR_RESIDUES, { leftEnd: GC_VECTOR_END, rightEnd: GC_VECTOR_END }),
        insert(INSERT_RESIDUES, { leftEnd: GC_INSERT_END, rightEnd: GC_INSERT_END }),
      ),
      code: "science.ta-cloning.cross-chemistry",
      path: "$.parameters",
    },
    {
      label: "cross chemistry vector G insert C",
      parameters: parameters(
        vector(VECTOR_RESIDUES, {
          leftEnd: { kind: "3'", sequence: "G" },
          rightEnd: { kind: "3'", sequence: "G" },
        }),
        insert(INSERT_RESIDUES, {
          leftEnd: { kind: "3'", sequence: "C" },
          rightEnd: { kind: "3'", sequence: "C" },
        }),
      ),
      code: "science.ta-cloning.cross-chemistry",
      path: "$.parameters",
    },
  ];

  it.each(refusalCases)("refuses $label with $code", ({ parameters: value, code, path }) => {
    expectRefusal(value, code, path);
  });

  it("refuses wrong input count and molecule kind", () => {
    expectRefusal(parameters(), "science.ta-cloning.input-count", "$.inputs", []);
    expectRefusal(parameters(), "science.ta-cloning.input-count", "$.inputs", [dna(), dna()]);
    expectRefusal(parameters(), "science.ta-cloning.unsupported-molecule", "$.inputs[0].molecule", [
      dna("ACGU", "rna"),
    ]);
  });
});

describe("ta-cloning contract guards", () => {
  it("exposes the operation metadata and exact coordinates", () => {
    expect(taCloningSpec.operation).toBe("ta-cloning");
    expect(taCloningSpec.outputKind).toBe("ta-cloning");
    expect(taCloningSpec.outputSchema).toBe("science-ta-cloning-v1");
    expect(taCloningSpec.inputSchema).toBe("science-sequence-v1");
    expect(taCloningSpec.version).toBe("1.0");
    expect(taCloningSpec.tolerances.map((tolerance) => tolerance.path)).toEqual([
      "$.products[].length",
      "$.products[].composition[].fragment",
      "$.products[].composition[].orientation",
      "$.products[].junctions[].offset",
      "$.products[].junctions[].leftFragment",
      "$.products[].junctions[].rightFragment",
    ]);
  });

  it("accepts structurally valid parameters and refuses malformed shapes", () => {
    checkGuard(taCloningSpec.validateParameters, [
      ["valid linear", parameters(), true],
      [
        "circular raw is admitted for handler refusal",
        parameters(vector(VECTOR_RESIDUES, { topology: "circular" })),
        true,
      ],
      [
        "blunt end is admitted for handler refusal",
        parameters(vector(VECTOR_RESIDUES, { leftEnd: BLUNT_END })),
        true,
      ],
      ["missing insert", { vector: vector() }, false],
      ["extra parameter key", { ...parameters(), extra: 1 }, false],
      ["not an object", "vector", false],
      ["vector not an object", { vector: VECTOR_RESIDUES, insert: insert() }, false],
      ["residues not a string", { vector: { ...vector(), residues: 1 }, insert: insert() }, false],
      [
        "unknown topology",
        {
          vector: { ...vector(), topology: "fragment" },
          insert: insert(),
        },
        false,
      ],
      [
        "missing right end",
        {
          vector: { residues: VECTOR_RESIDUES, topology: "linear", leftEnd: VECTOR_END },
          insert: insert(),
        },
        false,
      ],
      [
        "end extra key",
        {
          vector: { ...vector(), leftEnd: { ...VECTOR_END, extra: 1 } },
          insert: insert(),
        },
        false,
      ],
      [
        "end invalid kind",
        {
          vector: { ...vector(), leftEnd: { kind: "sideways", sequence: "T" } },
          insert: insert(),
        },
        false,
      ],
      [
        "3-prime end non-ACGT",
        {
          vector: { ...vector(), leftEnd: { kind: "3'", sequence: "N" } },
          insert: insert(),
        },
        false,
      ],
      [
        "blunt end with sequence",
        {
          vector: { ...vector(), leftEnd: { kind: "blunt", sequence: "T" } },
          insert: insert(),
        },
        false,
      ],
    ]);
  });

  it("accepts produced output and refuses malformed output values", () => {
    const output = runTaCloning(parameters(), SOURCE);
    const firstProduct = output.products[0];
    const firstJunction = firstProduct?.junctions[0];
    if (firstProduct === undefined || firstJunction === undefined) {
      throw new Error("expected one product with junctions");
    }
    const wrap = (productValue: unknown): JsonValue =>
      ({ products: [productValue, productValue] }) as unknown as JsonValue;
    checkGuard(taCloningSpec.validateExpected, [
      ["produced output", output, true],
      ["missing products", {}, false],
      ["extra output key", { products: output.products, extra: 1 }, false],
      ["products not an array", { products: "two" }, false],
      ["one product", { products: [firstProduct] }, false],
      ["three products", { products: [firstProduct, firstProduct, firstProduct] }, false],
      ["product extra key", wrap({ ...firstProduct, extra: 1 }), false],
      ["negative length", wrap({ ...firstProduct, length: -1 }), false],
      ["linear topology", wrap({ ...firstProduct, topology: "linear" }), false],
      ["circular not boolean", wrap({ ...firstProduct, circular: "yes" }), false],
      ["circular false", wrap({ ...firstProduct, circular: false }), false],
      [
        "composition fragment out of range",
        wrap({ ...firstProduct, composition: [{ fragment: 2, orientation: 1 }] }),
        false,
      ],
      [
        "composition orientation 0",
        wrap({ ...firstProduct, composition: [{ fragment: 1, orientation: 0 }] }),
        false,
      ],
      [
        "junction negative offset",
        wrap({ ...firstProduct, junctions: [{ ...firstJunction, offset: -1 }] }),
        false,
      ],
      [
        "junction fragment out of range",
        wrap({ ...firstProduct, junctions: [{ ...firstJunction, leftFragment: 2 }] }),
        false,
      ],
      [
        "junction end invalid",
        wrap({
          ...firstProduct,
          junctions: [{ ...firstJunction, leftEnd: { kind: "3'", sequence: "N" } }],
        }),
        false,
      ],
      [
        "junction closing not boolean",
        wrap({ ...firstProduct, junctions: [{ ...firstJunction, closing: "no" }] }),
        false,
      ],
      [
        "junction extra key",
        wrap({ ...firstProduct, junctions: [{ ...firstJunction, extra: 1 }] }),
        false,
      ],
    ]);
  });
});

describe("ta-cloning engine path", () => {
  const engine = createScienceEngine({
    id: "ta-cloning-lane",
    version: "0.1.0",
    handlers: [defineScienceHandler(taCloningSpec, runTaCloning)],
  });

  function request(
    parametersValue: unknown,
    inputs: readonly ScienceSequenceInput[] = SOURCE,
  ): ScienceRequest {
    return {
      schemaVersion: 1,
      requestId: "ta-cloning-test",
      operation: "ta-cloning",
      capabilityVersion: "1.0",
      parameters: parametersValue as ScienceRequest["parameters"],
      inputs,
    };
  }

  it("serializes a successful result through the engine", async () => {
    const output = runTaCloning(parameters(), SOURCE);
    const result = await engine.run(request(parameters()));
    expect(result).toEqual({
      status: "ok",
      schemaVersion: 1,
      requestId: "ta-cloning-test",
      outputs: [{ kind: "ta-cloning", value: output }],
      diagnostics: [],
    });
  });

  it("returns validation diagnostics for malformed parameters", async () => {
    const result = await engine.run(
      request({ vector: vector(), insert: { ...insert(), extra: true } }),
    );
    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected an error result");
    }
    expect(result.reason).toBe("invalid-request");
    expect(result.diagnostics.map((entry) => ({ code: entry.code, path: entry.path }))).toEqual([
      { code: "science.invalid-parameters", path: "$.parameters" },
    ]);
  });

  it("surfaces a named handler refusal through the engine", async () => {
    const result = await engine.run(
      request(parameters(vector(VECTOR_RESIDUES, { topology: "circular" }), insert())),
    );
    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected an error result");
    }
    expect(result.reason).toBe("failed");
    expect(result.diagnostics[0]?.code).toBe("science.ta-cloning.circular-vector");
    expect(result.diagnostics[0]?.path).toBe("$.parameters.vector.topology");
    expect(result.diagnostics[0]?.message).toContain("linear");
  });
});
