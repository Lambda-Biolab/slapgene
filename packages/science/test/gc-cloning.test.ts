/**
 * GC cloning science tests: independent synthetic prepared linear vector and
 * insert ends, exact circular products in both orientations, junction/end
 * metadata, named refusals, no terminal-letter inference and the engine path.
 *
 * Expected residues and reverse complement below are frozen from the chemistry
 * note `fixtures/gc-cloning-chemistry.md`, not recomputed from the handler.
 */
import type { JsonValue, ScienceRequest, ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createScienceEngine,
  defineScienceHandler,
  ScienceHandlerRejection,
} from "../src/engine.js";
import { runGcCloning } from "../src/gc-cloning.js";
import {
  gcCloningSpec,
  type GcCloningFragment,
  type GcCloningParameters,
  type GcCloningProduct,
} from "../src/operations/gc-cloning-contract.js";
import type { DnaEnd } from "../src/operations/primitives.js";

const VECTOR_END: DnaEnd = { kind: "3'", sequence: "C" };
const INSERT_END: DnaEnd = { kind: "3'", sequence: "G" };

const VECTOR = "AACCGGTTACGTC";
const INSERT = "GGCATTACAGCG";
const VECTOR_LENGTH = 13;
const PRODUCT_LENGTH = 25;
const FORWARD_PRODUCT = "AACCGGTTACGTCGGCATTACAGCG";
const REVERSE_PRODUCT = "AACCGGTTACGTCGCTGTAATGCCG";

function fragment(
  residues: string,
  leftEnd: DnaEnd,
  rightEnd: DnaEnd,
  topology: GcCloningFragment["topology"] = "linear",
): GcCloningFragment {
  return { residues, topology, leftEnd, rightEnd };
}

function validParameters(
  overrides: { readonly vector?: GcCloningFragment; readonly insert?: GcCloningFragment } = {},
): GcCloningParameters {
  return {
    vector: overrides.vector ?? fragment(VECTOR, VECTOR_END, VECTOR_END),
    insert: overrides.insert ?? fragment(INSERT, INSERT_END, INSERT_END),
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

function protein(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "protein",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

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

function expectRejection(
  parameters: GcCloningParameters,
  code: string,
  path: string,
  inputs: readonly ScienceSequenceInput[] = [dna(VECTOR)],
): ScienceHandlerRejection {
  const error = rejectionOf(() => runGcCloning(parameters, inputs));
  expect(error.code).toBe(`science.gc-cloning.${code}`);
  expect(error.path).toBe(path);
  expect(error.message.length).toBeGreaterThan(0);
  return error;
}

const OUTPUT: GcCloningProduct = {
  residues: FORWARD_PRODUCT,
  length: PRODUCT_LENGTH,
  topology: "circular",
  circular: true,
  composition: [
    { fragment: 0, orientation: 1 },
    { fragment: 1, orientation: 1 },
  ],
  junctions: [
    { position: 0, leftEnd: INSERT_END, rightEnd: VECTOR_END, closing: true },
    {
      position: VECTOR_LENGTH,
      leftEnd: VECTOR_END,
      rightEnd: INSERT_END,
      closing: false,
    },
  ],
};

const ENGINE = createScienceEngine({
  id: "gc-cloning-lane-test",
  version: "0.1.0",
  handlers: [defineScienceHandler(gcCloningSpec, runGcCloning)],
});

function request(
  parameters: unknown,
  inputs: readonly ScienceSequenceInput[] = [dna(VECTOR)],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "gc-cloning-test",
    operation: "gc-cloning",
    capabilityVersion: "1.0",
    parameters: parameters as ScienceRequest["parameters"],
    inputs,
  };
}

describe("gc-cloning contract guards", () => {
  it("declares the gc-cloning operation contract", () => {
    expect(gcCloningSpec.operation).toBe("gc-cloning");
    expect(gcCloningSpec.version).toBe("1.0");
    expect(gcCloningSpec.inputSchema).toBe("science-sequence-v1");
    expect(gcCloningSpec.outputSchema).toBe("science-gc-cloning-v1");
    expect(gcCloningSpec.outputKind).toBe("gc-cloning");
    expect(gcCloningSpec.tolerances.map((entry) => entry.path)).toEqual([
      "$.products[].length",
      "$.products[].composition[].fragment",
      "$.products[].composition[].orientation",
      "$.products[].junctions[].position",
    ]);
  });

  it("accepts valid parameters and rejects malformed shapes", () => {
    const guard = (value: unknown): boolean => gcCloningSpec.validateParameters(value as JsonValue);
    expect(guard(validParameters())).toBe(true);
    expect(guard({ ...validParameters(), extra: true })).toBe(false);
    expect(guard({ vector: validParameters().vector })).toBe(false);
    expect(guard({ ...validParameters(), insert: fragment(INSERT, VECTOR_END, VECTOR_END) })).toBe(
      true,
    );
    expect(
      guard({
        vector: { ...validParameters().vector, residues: 42 },
        insert: validParameters().insert,
      }),
    ).toBe(false);
    expect(
      guard({
        vector: {
          residues: VECTOR,
          topology: "plasmid",
          leftEnd: VECTOR_END,
          rightEnd: VECTOR_END,
        },
        insert: validParameters().insert,
      }),
    ).toBe(false);
    expect(
      guard({
        vector: {
          residues: VECTOR,
          topology: "linear",
          leftEnd: VECTOR_END,
          rightEnd: VECTOR_END,
          role: "vector",
        },
        insert: validParameters().insert,
      }),
    ).toBe(false);
    expect(
      guard({
        vector: {
          residues: VECTOR,
          topology: "linear",
          leftEnd: { kind: "3'", sequence: "N" },
          rightEnd: VECTOR_END,
        },
        insert: validParameters().insert,
      }),
    ).toBe(false);
    expect(
      guard({
        vector: fragment(VECTOR, { kind: "blunt", sequence: "" }, VECTOR_END, "circular"),
        insert: validParameters().insert,
      }),
    ).toBe(true);
  });

  it("accepts produced output and rejects malformed output shapes", () => {
    const guard = (value: unknown): boolean => gcCloningSpec.validateExpected(value as JsonValue);
    expect(guard({ products: [OUTPUT, OUTPUT] })).toBe(true);
    expect(guard({ products: [] })).toBe(false);
    expect(guard({ products: [OUTPUT] })).toBe(false);
    expect(guard({ products: [OUTPUT, OUTPUT, OUTPUT] })).toBe(false);
    expect(guard({})).toBe(false);
    expect(guard({ products: [{ ...OUTPUT, length: "25" }] })).toBe(false);
    expect(guard({ products: [{ ...OUTPUT, length: -1 }] })).toBe(false);
    expect(guard({ products: [{ ...OUTPUT, topology: "linear" }] })).toBe(false);
    expect(guard({ products: [{ ...OUTPUT, circular: false }] })).toBe(false);
    expect(
      guard({
        products: [
          {
            ...OUTPUT,
            composition: [{ fragment: 2, orientation: 1 }],
          },
        ],
      }),
    ).toBe(false);
    expect(
      guard({
        products: [
          {
            ...OUTPUT,
            junctions: [{ ...OUTPUT.junctions[0], leftEnd: { kind: "3'", sequence: "N" } }],
          },
        ],
      }),
    ).toBe(false);
    expect(guard({ products: [{ ...OUTPUT, extra: true }] })).toBe(false);
  });
});

describe("gc-cloning products", () => {
  it("returns exact forward and reverse circular products with junction ends", () => {
    const output = runGcCloning(validParameters(), [dna(VECTOR)]);
    expect(output.products).toEqual([
      OUTPUT,
      {
        residues: REVERSE_PRODUCT,
        length: PRODUCT_LENGTH,
        topology: "circular",
        circular: true,
        composition: [
          { fragment: 0, orientation: 1 },
          { fragment: 1, orientation: -1 },
        ],
        junctions: [
          { position: 0, leftEnd: INSERT_END, rightEnd: VECTOR_END, closing: true },
          {
            position: VECTOR_LENGTH,
            leftEnd: VECTOR_END,
            rightEnd: INSERT_END,
            closing: false,
          },
        ],
      },
    ]);
    expect(output.products[0]?.residues).toBe(FORWARD_PRODUCT);
    expect(output.products[1]?.residues).toBe(REVERSE_PRODUCT);
    expect(output.products.every((product) => product.length === PRODUCT_LENGTH)).toBe(true);
    expect(output.products.every((product) => product.topology === "circular")).toBe(true);
    expect(output.products[0]?.residues.slice(0, VECTOR_LENGTH)).toBe(VECTOR);
    expect(output.products[1]?.residues.slice(0, VECTOR_LENGTH)).toBe(VECTOR);
  });

  it("returns both candidates deterministically for a symmetric insert", () => {
    const params = validParameters({ insert: fragment("GAATTCG", INSERT_END, INSERT_END) });
    const output = runGcCloning(params, [dna(VECTOR)]);
    const expectedResidues = "AACCGGTTACGTCGAATTCG";
    expect(output.products).toHaveLength(2);
    expect(output.products.map((product) => product.residues)).toEqual([
      expectedResidues,
      expectedResidues,
    ]);
    expect(output.products.map((product) => product.composition[1]?.orientation)).toEqual([1, -1]);
    expect(output.products.map((product) => product.length)).toEqual([20, 20]);
    expect(output.products[0]?.junctions).toEqual(output.products[1]?.junctions);
    expect(runGcCloning(params, [dna(VECTOR)])).toEqual(output);
  });

  it("uses declared ends rather than terminal residue letters and adds no bases", () => {
    const params: GcCloningParameters = {
      vector: fragment("TTACGTAC", VECTOR_END, VECTOR_END),
      insert: fragment("ATGCAG", INSERT_END, INSERT_END),
    };
    const output = runGcCloning(params, [dna("TTACGTAC")]);
    expect(output.products.map((product) => product.residues)).toEqual([
      "TTACGTACATGCAG",
      "TTACGTACTGCATG",
    ]);
    expect(output.products.map((product) => product.length)).toEqual([14, 14]);
    expect(output.products[0]?.junctions[1]).toEqual({
      position: 8,
      leftEnd: VECTOR_END,
      rightEnd: INSERT_END,
      closing: false,
    });
    // A terminal G does not turn declared 3'-G vector ends into valid 3'-C ends.
    const declaredWrong: GcCloningParameters = {
      vector: fragment("TTACGTAG", { kind: "3'", sequence: "G" }, { kind: "3'", sequence: "G" }),
      insert: fragment("ATGCAG", INSERT_END, INSERT_END),
    };
    expectRejection(declaredWrong, "wrong-vector-end", "$.parameters.vector.leftEnd");
    // Conversely, terminal C/G letters do not rescue declared TA ends.
    const declaredTa: GcCloningParameters = {
      vector: fragment("CCGG", { kind: "3'", sequence: "T" }, { kind: "3'", sequence: "T" }),
      insert: fragment("GGCC", { kind: "3'", sequence: "A" }, { kind: "3'", sequence: "A" }),
    };
    expectRejection(declaredTa, "cross-chemistry", "$.parameters");
  });
});

describe("gc-cloning refusals", () => {
  it("refuses wrong vector and insert letters", () => {
    expectRejection(
      validParameters({
        vector: fragment(VECTOR, INSERT_END, INSERT_END),
      }),
      "wrong-vector-end",
      "$.parameters.vector.leftEnd",
    );
    expectRejection(
      validParameters({
        insert: fragment(INSERT, VECTOR_END, VECTOR_END),
      }),
      "wrong-insert-end",
      "$.parameters.insert.leftEnd",
    );
  });

  it("refuses TA-style end chemistry and swapped vector/insert roles", () => {
    const tEnd: DnaEnd = { kind: "3'", sequence: "T" };
    const aEnd: DnaEnd = { kind: "3'", sequence: "A" };
    expectRejection(
      validParameters({
        vector: fragment(VECTOR, tEnd, tEnd),
        insert: fragment(INSERT, aEnd, aEnd),
      }),
      "cross-chemistry",
      "$.parameters",
    );
    expectRejection(
      validParameters({
        vector: fragment(VECTOR, aEnd, aEnd),
        insert: fragment(INSERT, tEnd, tEnd),
      }),
      "cross-chemistry",
      "$.parameters",
    );
    expectRejection(
      validParameters({
        vector: fragment(VECTOR, INSERT_END, INSERT_END),
        insert: fragment(INSERT, VECTOR_END, VECTOR_END),
      }),
      "swapped-roles",
      "$.parameters",
    );
  });

  it("refuses residues whose right 3' suffix disagrees with the declared overhang", () => {
    expectRejection(
      validParameters({ vector: fragment("AACCGGTTACGTA", VECTOR_END, VECTOR_END) }),
      "terminal-end-mismatch",
      "$.parameters.vector.residues",
    );
    expectRejection(
      validParameters({ insert: fragment("GGCATTACAGCT", INSERT_END, INSERT_END) }),
      "terminal-end-mismatch",
      "$.parameters.insert.residues",
    );
  });

  it("refuses mixed end chemistry on one fragment", () => {
    expectRejection(
      validParameters({
        vector: fragment(VECTOR, VECTOR_END, INSERT_END),
      }),
      "mixed-chemistry",
      "$.parameters.vector",
    );
    expectRejection(
      validParameters({
        insert: fragment(INSERT, INSERT_END, VECTOR_END),
      }),
      "mixed-chemistry",
      "$.parameters.insert",
    );
  });

  it("refuses wrong polarity and blunt ends", () => {
    const fivePrime: DnaEnd = { kind: "5'", sequence: "C" };
    const blunt: DnaEnd = { kind: "blunt", sequence: "" };
    expectRejection(
      validParameters({
        vector: fragment(VECTOR, fivePrime, VECTOR_END),
      }),
      "wrong-end-polarity",
      "$.parameters.vector.leftEnd",
    );
    expectRejection(
      validParameters({
        insert: fragment(INSERT, INSERT_END, fivePrime),
      }),
      "wrong-end-polarity",
      "$.parameters.insert.rightEnd",
    );
    expectRejection(
      validParameters({
        vector: fragment(VECTOR, blunt, VECTOR_END),
      }),
      "blunt-end",
      "$.parameters.vector.leftEnd",
    );
    expectRejection(
      validParameters({
        insert: fragment(INSERT, INSERT_END, blunt),
      }),
      "blunt-end",
      "$.parameters.insert.rightEnd",
    );
  });

  it("refuses circular raw fragments", () => {
    expectRejection(
      validParameters({
        vector: fragment(VECTOR, VECTOR_END, VECTOR_END, "circular"),
      }),
      "circular-input",
      "$.parameters.vector.topology",
    );
    expectRejection(
      validParameters({
        insert: fragment(INSERT, INSERT_END, INSERT_END, "circular"),
      }),
      "circular-input",
      "$.parameters.insert.topology",
    );
  });

  it("refuses empty and non-ACGT residues", () => {
    expectRejection(
      validParameters({ vector: fragment("", VECTOR_END, VECTOR_END) }),
      "empty-sequence",
      "$.parameters.vector.residues",
    );
    expectRejection(
      validParameters({ insert: fragment("", INSERT_END, INSERT_END) }),
      "empty-sequence",
      "$.parameters.insert.residues",
    );
    expectRejection(
      validParameters({ vector: fragment("AACGNT", VECTOR_END, VECTOR_END) }),
      "non-acgt-residue",
      "$.parameters.vector.residues",
    );
    expectRejection(
      validParameters({ insert: fragment("GGCATTACAGCU", INSERT_END, INSERT_END) }),
      "non-acgt-residue",
      "$.parameters.insert.residues",
    );
  });

  it("refuses multi-base overhangs", () => {
    const twoBase: DnaEnd = { kind: "3'", sequence: "CC" };
    expectRejection(
      validParameters({ vector: fragment(VECTOR, twoBase, twoBase) }),
      "wrong-overhang-length",
      "$.parameters.vector.leftEnd",
    );
  });

  it("refuses wrong source count and molecule kind", () => {
    expectRejection(validParameters(), "input-count", "$.inputs", []);
    expectRejection(validParameters(), "input-count", "$.inputs", [dna(VECTOR), dna(INSERT)]);
    expectRejection(validParameters(), "unsupported-molecule", "$.inputs[0].molecule", [
      protein("MKT"),
    ]);
  });
});

describe("gc-cloning engine path", () => {
  it("serializes a successful result through the science engine", async () => {
    const result = await ENGINE.run(request(validParameters()));
    expect(result.status).toBe("ok");
    if (result.status !== "ok") {
      throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
    }
    expect(result.outputs).toHaveLength(1);
    expect(result.outputs[0]?.kind).toBe("gc-cloning");
    expect(result.outputs[0]?.value).toEqual(runGcCloning(validParameters(), [dna(VECTOR)]));
    expect(result.diagnostics).toEqual([]);
  });

  it("reports parameter shape errors through the engine", async () => {
    const bad = {
      vector: {
        residues: VECTOR,
        topology: "linear",
        leftEnd: VECTOR_END,
      },
      insert: validParameters().insert,
    };
    const result = await ENGINE.run(request(bad));
    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected an error result");
    }
    expect(result.reason).toBe("invalid-request");
    expect(result.diagnostics.map((entry) => entry.code)).toEqual(["science.invalid-parameters"]);
    expect(result.diagnostics[0]?.path).toBe("$.parameters");
  });

  it("maps handler refusals to named engine diagnostics", async () => {
    const circular = validParameters({
      vector: fragment(VECTOR, VECTOR_END, VECTOR_END, "circular"),
    });
    const result = await ENGINE.run(request(circular));
    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected an error result");
    }
    expect(result.reason).toBe("failed");
    expect(result.diagnostics.map((entry) => entry.code)).toEqual([
      "science.gc-cloning.circular-input",
    ]);
    expect(result.diagnostics[0]?.path).toBe("$.parameters.vector.topology");
  });
});
