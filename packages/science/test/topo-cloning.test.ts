/**
 * TOPO cloning science lane: contracts, handlers and engine path.
 *
 * Every expected product and junction is derived independently from the
 * labelled synthetic fixtures in `fixtures/topo-cloning/synthetic.ts` and the
 * public chemistry recorded in `fixtures/topo-cloning-chemistry.md`. The tests
 * never call the legacy Python `topo_cloning` and never rely on terminal-letter
 * inference.
 */
import { describe, expect, it } from "vitest";

import {
  parseScienceResult,
  type JsonValue,
  type ScienceRequest,
  type ScienceSequenceInput,
} from "@slapgene/core";

import type { ScienceOperationSpec } from "../src/contract.js";
import {
  ScienceHandlerRejection,
  createScienceEngine,
  defineScienceHandler,
} from "../src/engine.js";
import type { DnaEnd } from "../src/operations/primitives.js";
import {
  topoBluntCloningSpec,
  topoDirectionalCloningSpec,
  topoTaCloningSpec,
  type TopoTaCloningOutput as TopoCloningOutput,
  type TopoTaCloningParameters as TopoCloningParameters,
  type TopoPreparedFragment,
} from "../src/operations/topo-cloning-contract.js";
import {
  runTopoBluntCloning,
  runTopoDirectionalCloning,
  runTopoTaCloning,
} from "../src/topo-cloning.js";
import {
  BLUNT_END,
  BLUNT_FORWARD_PRODUCT,
  BLUNT_REVERSE_PRODUCT,
  CACC_END,
  DIRECTIONAL_INSERT_PAYLOAD,
  DIRECTIONAL_PRODUCT,
  INSERT_BLUNT,
  INSERT_DIRECTIONAL,
  INSERT_TA,
  TA_FORWARD_PRODUCT,
  TA_INSERT_END,
  TA_REVERSE_PRODUCT,
  TA_VECTOR_END,
  VECTOR_BLUNT,
  VECTOR_DIRECTIONAL,
  VECTOR_OVERHANG_END,
  VECTOR_TA,
  revcomp,
} from "./fixtures/topo-cloning/synthetic.js";
import { at } from "./helpers.js";

const TA = "science.topo-ta-cloning";
const BLUNT = "science.topo-blunt-cloning";
const DIRECTIONAL = "science.topo-directional-cloning";

const INPUTS: readonly ScienceSequenceInput[] = [
  {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: "ACGT",
  },
];

const RNA_INPUT: ScienceSequenceInput = {
  kind: "sequence",
  molecule: "rna",
  topology: "linear",
  strandedness: "single",
  residues: "ACGU",
};

function fragment(
  residues: string,
  leftEnd: DnaEnd,
  rightEnd: DnaEnd,
  topology: "linear" | "circular" = "linear",
): TopoPreparedFragment {
  return { residues, topology, leftEnd, rightEnd };
}

const taVector = fragment(VECTOR_TA, TA_VECTOR_END, TA_VECTOR_END);
const taInsert = fragment(INSERT_TA, TA_INSERT_END, TA_INSERT_END);
const bluntVector = fragment(VECTOR_BLUNT, BLUNT_END, BLUNT_END);
const bluntInsert = fragment(INSERT_BLUNT, BLUNT_END, BLUNT_END);
const directionalVector = fragment(VECTOR_DIRECTIONAL, BLUNT_END, VECTOR_OVERHANG_END);
const directionalInsert = fragment(INSERT_DIRECTIONAL, CACC_END, BLUNT_END);

const taParameters: TopoCloningParameters = { vector: taVector, insert: taInsert };
const bluntParameters: TopoCloningParameters = { vector: bluntVector, insert: bluntInsert };
const directionalParameters: TopoCloningParameters = {
  vector: directionalVector,
  insert: directionalInsert,
};

function expectsRefusal(action: () => unknown, code: string, path?: string): void {
  let caught: unknown;
  try {
    action();
  } catch (error: unknown) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ScienceHandlerRejection);
  if (!(caught instanceof ScienceHandlerRejection)) {
    throw new Error(`expected ScienceHandlerRejection, got ${String(caught)}`);
  }
  expect(caught.code).toBe(code);
  if (path !== undefined) {
    expect(caught.path).toBe(path);
  }
}

function accepts<P extends JsonValue, E extends JsonValue>(
  spec: ScienceOperationSpec<P, E>,
  value: unknown,
): boolean {
  return spec.validateParameters(value as JsonValue);
}

function expects<P extends JsonValue, E extends JsonValue>(
  spec: ScienceOperationSpec<P, E>,
  value: unknown,
): boolean {
  return spec.validateExpected(value as JsonValue);
}

function buildEngine() {
  return createScienceEngine({
    id: "topo-lane-test",
    version: "0.1.0",
    handlers: [
      defineScienceHandler(topoTaCloningSpec, runTopoTaCloning),
      defineScienceHandler(topoBluntCloningSpec, runTopoBluntCloning),
      defineScienceHandler(topoDirectionalCloningSpec, runTopoDirectionalCloning),
    ],
  });
}

function engineRequest(operation: string, parameters: unknown): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: `req-${operation}`,
    operation,
    capabilityVersion: "1.0",
    parameters,
    inputs: INPUTS,
  } as unknown as ScienceRequest;
}

const sampleProduct = {
  residues: "ACGTACGT",
  length: 8,
  topology: "circular",
  circular: true,
  composition: [
    { fragment: 0, orientation: 1 },
    { fragment: 1, orientation: 1 },
  ],
  junctions: [
    { position: 0, leftEnd: BLUNT_END, rightEnd: BLUNT_END },
    { position: 4, leftEnd: BLUNT_END, rightEnd: BLUNT_END },
  ],
} as const;

function withProduct(overrides: Record<string, unknown>): unknown {
  return { products: [{ ...sampleProduct, ...overrides }] };
}

describe("TOPO cloning contracts", () => {
  it("declares the three distinct operation ids, schemas and output kinds", () => {
    expect(topoTaCloningSpec.operation).toBe("topo-ta-cloning");
    expect(topoBluntCloningSpec.operation).toBe("topo-blunt-cloning");
    expect(topoDirectionalCloningSpec.operation).toBe("topo-directional-cloning");
    expect(topoTaCloningSpec.outputKind).toBe("topo-ta-cloning");
    expect(topoBluntCloningSpec.outputKind).toBe("topo-blunt-cloning");
    expect(topoDirectionalCloningSpec.outputKind).toBe("topo-directional-cloning");
    expect(topoDirectionalCloningSpec.outputSchema).toBe("science-topo-directional-cloning-v1");
    expect(topoBluntCloningSpec.outputSchema).toBe("science-topo-blunt-cloning-v1");
    expect(topoDirectionalCloningSpec.version).toBe("1.0");
    expect(topoDirectionalCloningSpec.inputSchema).toBe("science-sequence-v1");
  });

  it("accepts valid prepared parameters for every mode", () => {
    expect(accepts(topoTaCloningSpec, taParameters)).toBe(true);
    expect(accepts(topoBluntCloningSpec, bluntParameters)).toBe(true);
    expect(accepts(topoDirectionalCloningSpec, directionalParameters)).toBe(true);
  });

  it("accepts a circular topology shape in the guard so the handler can refuse it by name", () => {
    const circular = {
      vector: fragment(VECTOR_TA, TA_VECTOR_END, TA_VECTOR_END, "circular"),
      insert: taInsert,
    };
    expect(accepts(topoTaCloningSpec, circular)).toBe(true);
  });

  const invalidParameters: readonly { readonly name: string; readonly value: unknown }[] = [
    { name: "empty object", value: {} },
    { name: "missing insert", value: { vector: taVector } },
    { name: "extra top-level key", value: { ...taParameters, extra: true } },
    {
      name: "vector missing rightEnd",
      value: {
        vector: { residues: VECTOR_TA, topology: "linear", leftEnd: TA_VECTOR_END },
        insert: taInsert,
      },
    },
    { name: "vector extra key", value: { vector: { ...taVector, name: "v" }, insert: taInsert } },
    {
      name: "unknown vector topology",
      value: { vector: { ...taVector, topology: "open" }, insert: taInsert },
    },
    {
      name: "non-string residues",
      value: { vector: { ...taVector, residues: 42 }, insert: taInsert },
    },
    {
      name: "empty 5-prime overhang sequence",
      value: {
        vector: { ...taVector, leftEnd: { kind: "5'", sequence: "" } },
        insert: taInsert,
      },
    },
    {
      name: "blunt end carrying bases",
      value: {
        vector: { ...taVector, leftEnd: { kind: "blunt", sequence: "A" } },
        insert: taInsert,
      },
    },
    {
      name: "invalid end kind",
      value: {
        insert: { ...taInsert, rightEnd: { kind: "4'", sequence: "A" } },
      },
    },
  ];

  it.each(invalidParameters)("rejects malformed parameters: $name", ({ value }) => {
    expect(accepts(topoTaCloningSpec, value)).toBe(false);
  });

  it("accepts a valid output for the matching mode arity", () => {
    const oneProduct = { products: [sampleProduct] };
    const twoProducts = { products: [sampleProduct, sampleProduct] };
    expect(expects(topoTaCloningSpec, twoProducts)).toBe(true);
    expect(expects(topoBluntCloningSpec, twoProducts)).toBe(true);
    expect(expects(topoDirectionalCloningSpec, twoProducts)).toBe(false);
    expect(expects(topoTaCloningSpec, oneProduct)).toBe(false);
    expect(expects(topoBluntCloningSpec, oneProduct)).toBe(false);
    expect(expects(topoDirectionalCloningSpec, oneProduct)).toBe(true);
  });

  const invalidOutputs: readonly { readonly name: string; readonly value: unknown }[] = [
    { name: "missing products", value: {} },
    { name: "products not an array", value: { products: "no" } },
    { name: "empty products", value: { products: [] } },
    { name: "product extra key", value: withProduct({ extra: 1 }) },
    { name: "residues not a string", value: withProduct({ residues: 7 }) },
    { name: "length not a number", value: withProduct({ length: "8" }) },
    { name: "negative length", value: withProduct({ length: -1 }) },
    { name: "linear topology", value: withProduct({ topology: "linear" }) },
    { name: "circular false", value: withProduct({ circular: false }) },
    { name: "missing composition", value: withProduct({ composition: undefined }) },
    {
      name: "orientation zero",
      value: withProduct({ composition: [{ fragment: 0, orientation: 0 }] }),
    },
    {
      name: "negative fragment index",
      value: withProduct({ composition: [{ fragment: -1, orientation: 1 }] }),
    },
    {
      name: "fragment index out of range",
      value: withProduct({ composition: [{ fragment: 2, orientation: 1 }] }),
    },
    { name: "missing junctions", value: withProduct({ junctions: undefined }) },
    {
      name: "negative junction position",
      value: withProduct({
        junctions: [{ position: -1, leftEnd: BLUNT_END, rightEnd: BLUNT_END }],
      }),
    },
    {
      name: "invalid junction end",
      value: withProduct({
        junctions: [
          { position: 0, leftEnd: { kind: "blunt", sequence: "A" }, rightEnd: BLUNT_END },
        ],
      }),
    },
  ];

  it.each(invalidOutputs)("rejects malformed outputs: $name", ({ value }) => {
    expect(expects(topoDirectionalCloningSpec, value)).toBe(false);
  });
});

describe("TOPO TA cloning handler", () => {
  it("returns exact forward and reverse circular products with junction ends", () => {
    const output = runTopoTaCloning(taParameters, INPUTS);
    expect(expects(topoTaCloningSpec, output)).toBe(true);
    expect(output.products).toHaveLength(2);
    const forward = at(output.products, 0);
    const reverse = at(output.products, 1);
    expect(forward.residues).toBe(TA_FORWARD_PRODUCT);
    expect(forward.length).toBe(TA_FORWARD_PRODUCT.length);
    expect(forward.length).toBe(VECTOR_TA.length + INSERT_TA.length);
    expect(forward.topology).toBe("circular");
    expect(forward.circular).toBe(true);
    expect(forward.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
    expect(forward.junctions).toEqual([
      { position: 0, leftEnd: TA_INSERT_END, rightEnd: TA_VECTOR_END },
      { position: VECTOR_TA.length, leftEnd: TA_VECTOR_END, rightEnd: TA_INSERT_END },
    ]);
    expect(reverse.residues).toBe(TA_REVERSE_PRODUCT);
    expect(reverse.length).toBe(TA_REVERSE_PRODUCT.length);
    expect(reverse.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: -1 },
    ]);
    expect(reverse.junctions).toEqual([
      { position: 0, leftEnd: TA_INSERT_END, rightEnd: TA_VECTOR_END },
      { position: VECTOR_TA.length, leftEnd: TA_VECTOR_END, rightEnd: TA_INSERT_END },
    ]);
  });

  it("returns both orientations deterministically for a palindromic insert", () => {
    const palindrome = "AAGCTTA";
    expect(revcomp(palindrome.slice(0, -1))).toBe(palindrome.slice(0, -1));
    const insert = fragment(palindrome, TA_INSERT_END, TA_INSERT_END);
    const output = runTopoTaCloning({ vector: taVector, insert }, INPUTS);
    expect(output.products.map((product) => product.composition[1]?.orientation)).toEqual([1, -1]);
    expect(at(output.products, 0).residues).toBe(`${VECTOR_TA}${palindrome}`);
    expect(at(output.products, 1).residues).toBe(`${VECTOR_TA}${palindrome}`);
  });

  it("requires the declared TA overhangs and rejects inconsistent terminal residues", () => {
    expect(VECTOR_TA.endsWith("T")).toBe(true);
    expect(INSERT_TA.endsWith("A")).toBe(true);
    const output = runTopoTaCloning(taParameters, INPUTS);
    expect(at(output.products, 0).residues).toBe(TA_FORWARD_PRODUCT);
    const bluntLooking = {
      vector: fragment("GCTAGCTAGT", BLUNT_END, BLUNT_END),
      insert: fragment("CGTACGTACA", BLUNT_END, BLUNT_END),
    };
    expectsRefusal(
      () => runTopoTaCloning(bluntLooking, INPUTS),
      `${TA}.vector-end-kind`,
      "$.parameters.vector.leftEnd",
    );
    expectsRefusal(
      () =>
        runTopoTaCloning(
          {
            vector: fragment(
              "GCTAAGCCGTATCGATCGTAGCGTTAACCGGATCCGTAG",
              TA_VECTOR_END,
              TA_VECTOR_END,
            ),
            insert: taInsert,
          },
          INPUTS,
        ),
      `${TA}.terminal-end-mismatch`,
      "$.parameters.vector.residues",
    );
    expectsRefusal(
      () =>
        runTopoTaCloning(
          {
            vector: taVector,
            insert: fragment("GCCTTAGGCAATGCGTACAGTTGCCATGCTAC", TA_INSERT_END, TA_INSERT_END),
          },
          INPUTS,
        ),
      `${TA}.terminal-end-mismatch`,
      "$.parameters.insert.residues",
    );
  });

  const refusalCases: readonly {
    readonly name: string;
    readonly parameters: TopoCloningParameters;
    readonly code: string;
    readonly path: string;
  }[] = [
    {
      name: "circular vector",
      parameters: {
        vector: fragment(VECTOR_TA, TA_VECTOR_END, TA_VECTOR_END, "circular"),
        insert: taInsert,
      },
      code: `${TA}.circular-vector`,
      path: "$.parameters.vector.topology",
    },
    {
      name: "circular insert",
      parameters: {
        vector: taVector,
        insert: fragment(INSERT_TA, TA_INSERT_END, TA_INSERT_END, "circular"),
      },
      code: `${TA}.circular-insert`,
      path: "$.parameters.insert.topology",
    },
    {
      name: "empty vector",
      parameters: { vector: fragment("", TA_VECTOR_END, TA_VECTOR_END), insert: taInsert },
      code: `${TA}.empty-residues`,
      path: "$.parameters.vector.residues",
    },
    {
      name: "non-ACGT insert",
      parameters: {
        vector: taVector,
        insert: fragment("GCCTTAGGCN", TA_INSERT_END, TA_INSERT_END),
      },
      code: `${TA}.non-acgt-residue`,
      path: "$.parameters.insert.residues",
    },
    {
      name: "blunt vector end",
      parameters: {
        vector: fragment(VECTOR_TA, BLUNT_END, TA_VECTOR_END),
        insert: taInsert,
      },
      code: `${TA}.vector-end-kind`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "5-prime vector end",
      parameters: {
        vector: fragment(VECTOR_TA, { kind: "5'", sequence: "T" }, TA_VECTOR_END),
        insert: taInsert,
      },
      code: `${TA}.vector-end-kind`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "vector carrying insert 3-prime A",
      parameters: {
        vector: fragment(VECTOR_TA, TA_INSERT_END, TA_VECTOR_END),
        insert: taInsert,
      },
      code: `${TA}.vector-end-sequence`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "vector right 3-prime G",
      parameters: {
        vector: fragment(VECTOR_TA, TA_VECTOR_END, { kind: "3'", sequence: "G" }),
        insert: taInsert,
      },
      code: `${TA}.vector-end-sequence`,
      path: "$.parameters.vector.rightEnd",
    },
    {
      name: "blunt insert end",
      parameters: {
        vector: taVector,
        insert: fragment(INSERT_TA, BLUNT_END, TA_INSERT_END),
      },
      code: `${TA}.insert-end-kind`,
      path: "$.parameters.insert.leftEnd",
    },
    {
      name: "5-prime insert end",
      parameters: {
        vector: taVector,
        insert: fragment(INSERT_TA, { kind: "5'", sequence: "A" }, TA_INSERT_END),
      },
      code: `${TA}.insert-end-kind`,
      path: "$.parameters.insert.leftEnd",
    },
    {
      name: "insert carrying vector 3-prime T",
      parameters: {
        vector: taVector,
        insert: fragment(INSERT_TA, TA_VECTOR_END, TA_INSERT_END),
      },
      code: `${TA}.insert-end-sequence`,
      path: "$.parameters.insert.leftEnd",
    },
    {
      name: "cross-chemistry GC insert 3-prime G",
      parameters: {
        vector: taVector,
        insert: fragment(INSERT_TA, { kind: "3'", sequence: "G" }, TA_INSERT_END),
      },
      code: `${TA}.insert-end-sequence`,
      path: "$.parameters.insert.leftEnd",
    },
    {
      name: "swapped vector/insert roles",
      parameters: {
        vector: fragment(VECTOR_TA, TA_INSERT_END, TA_INSERT_END),
        insert: fragment(INSERT_TA, TA_VECTOR_END, TA_VECTOR_END),
      },
      code: `${TA}.vector-end-sequence`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "undeclared blunt preparation",
      parameters: {
        vector: fragment(VECTOR_TA, BLUNT_END, BLUNT_END),
        insert: fragment(INSERT_TA, BLUNT_END, BLUNT_END),
      },
      code: `${TA}.vector-end-kind`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "directional CACC insert end",
      parameters: {
        vector: taVector,
        insert: fragment(INSERT_TA, CACC_END, BLUNT_END),
      },
      code: `${TA}.insert-end-kind`,
      path: "$.parameters.insert.leftEnd",
    },
  ];

  it.each(refusalCases)("refuses $name with a named refusal", ({ parameters, code, path }) => {
    expectsRefusal(() => runTopoTaCloning(parameters, INPUTS), code, path);
  });
});

describe("TOPO blunt cloning handler", () => {
  it("returns exact forward and reverse circular products with blunt junctions", () => {
    const output = runTopoBluntCloning(bluntParameters, INPUTS);
    expect(expects(topoBluntCloningSpec, output)).toBe(true);
    expect(output.products).toHaveLength(2);
    const forward = at(output.products, 0);
    const reverse = at(output.products, 1);
    expect(forward.residues).toBe(BLUNT_FORWARD_PRODUCT);
    expect(forward.length).toBe(BLUNT_FORWARD_PRODUCT.length);
    expect(forward.topology).toBe("circular");
    expect(forward.circular).toBe(true);
    expect(forward.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
    expect(forward.junctions).toEqual([
      { position: 0, leftEnd: BLUNT_END, rightEnd: BLUNT_END },
      { position: VECTOR_BLUNT.length, leftEnd: BLUNT_END, rightEnd: BLUNT_END },
    ]);
    expect(reverse.residues).toBe(BLUNT_REVERSE_PRODUCT);
    expect(reverse.length).toBe(BLUNT_REVERSE_PRODUCT.length);
    expect(reverse.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: -1 },
    ]);
  });

  it("keeps both candidates for a palindromic blunt insert", () => {
    const palindrome = "GAATTC";
    expect(revcomp(palindrome)).toBe(palindrome);
    const output = runTopoBluntCloning(
      { vector: bluntVector, insert: fragment(palindrome, BLUNT_END, BLUNT_END) },
      INPUTS,
    );
    expect(output.products.map((product) => product.composition[1]?.orientation)).toEqual([1, -1]);
  });

  it("accepts T/T terminal letters when ends are declared blunt and refuses cohesive TA ends", () => {
    expect(VECTOR_BLUNT.endsWith("A")).toBe(true);
    expect(INSERT_BLUNT.endsWith("T")).toBe(true);
    const output = runTopoBluntCloning(bluntParameters, INPUTS);
    expect(at(output.products, 0).residues).toBe(BLUNT_FORWARD_PRODUCT);
    const taLooking = {
      vector: fragment(VECTOR_BLUNT, TA_VECTOR_END, TA_VECTOR_END),
      insert: fragment(INSERT_BLUNT, TA_INSERT_END, TA_INSERT_END),
    };
    expectsRefusal(
      () => runTopoBluntCloning(taLooking, INPUTS),
      `${BLUNT}.vector-cohesive-end`,
      "$.parameters.vector.leftEnd",
    );
  });

  const refusalCases: readonly {
    readonly name: string;
    readonly parameters: TopoCloningParameters;
    readonly code: string;
    readonly path: string;
  }[] = [
    {
      name: "circular vector",
      parameters: {
        vector: fragment(VECTOR_BLUNT, BLUNT_END, BLUNT_END, "circular"),
        insert: bluntInsert,
      },
      code: `${BLUNT}.circular-vector`,
      path: "$.parameters.vector.topology",
    },
    {
      name: "circular insert",
      parameters: {
        vector: bluntVector,
        insert: fragment(INSERT_BLUNT, BLUNT_END, BLUNT_END, "circular"),
      },
      code: `${BLUNT}.circular-insert`,
      path: "$.parameters.insert.topology",
    },
    {
      name: "empty insert",
      parameters: {
        vector: bluntVector,
        insert: fragment("", BLUNT_END, BLUNT_END),
      },
      code: `${BLUNT}.empty-residues`,
      path: "$.parameters.insert.residues",
    },
    {
      name: "non-ACGT vector",
      parameters: {
        vector: fragment("AACCGGTTNC", BLUNT_END, BLUNT_END),
        insert: bluntInsert,
      },
      code: `${BLUNT}.non-acgt-residue`,
      path: "$.parameters.vector.residues",
    },
    {
      name: "vector 3-prime T overhang",
      parameters: {
        vector: fragment(VECTOR_BLUNT, TA_VECTOR_END, BLUNT_END),
        insert: bluntInsert,
      },
      code: `${BLUNT}.vector-cohesive-end`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "insert 3-prime A overhang",
      parameters: {
        vector: bluntVector,
        insert: fragment(INSERT_BLUNT, BLUNT_END, TA_INSERT_END),
      },
      code: `${BLUNT}.insert-cohesive-end`,
      path: "$.parameters.insert.rightEnd",
    },
    {
      name: "vector 5-prime CACC end",
      parameters: {
        vector: fragment(VECTOR_BLUNT, CACC_END, BLUNT_END),
        insert: bluntInsert,
      },
      code: `${BLUNT}.vector-cohesive-end`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "insert 5-prime GGTG end",
      parameters: {
        vector: bluntVector,
        insert: fragment(INSERT_BLUNT, BLUNT_END, { kind: "5'", sequence: "GGTG" }),
      },
      code: `${BLUNT}.insert-cohesive-end`,
      path: "$.parameters.insert.rightEnd",
    },
    {
      name: "cross-chemistry GC vector end",
      parameters: {
        vector: fragment(VECTOR_BLUNT, { kind: "3'", sequence: "C" }, BLUNT_END),
        insert: bluntInsert,
      },
      code: `${BLUNT}.vector-cohesive-end`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "directional CACC insert end",
      parameters: {
        vector: bluntVector,
        insert: directionalInsert,
      },
      code: `${BLUNT}.insert-cohesive-end`,
      path: "$.parameters.insert.leftEnd",
    },
  ];

  it.each(refusalCases)("refuses $name with a named refusal", ({ parameters, code, path }) => {
    expectsRefusal(() => runTopoBluntCloning(parameters, INPUTS), code, path);
  });
});

describe("TOPO directional cloning handler", () => {
  it("returns only the forward product with CACC retained once at the boundary", () => {
    expect(revcomp(VECTOR_OVERHANG_END.sequence)).toBe(CACC_END.sequence);
    expect(revcomp("GTGG")).toBe("CCAC");
    const output = runTopoDirectionalCloning(directionalParameters, INPUTS);
    expect(expects(topoDirectionalCloningSpec, output)).toBe(true);
    expect(output.products).toHaveLength(1);
    const product = at(output.products, 0);
    expect(product.residues).toBe(DIRECTIONAL_PRODUCT);
    expect(product.length).toBe(DIRECTIONAL_PRODUCT.length);
    expect(product.length).toBe(VECTOR_DIRECTIONAL.length + INSERT_DIRECTIONAL.length);
    expect(product.topology).toBe("circular");
    expect(product.circular).toBe(true);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
    expect(product.junctions).toEqual([
      { position: 0, leftEnd: BLUNT_END, rightEnd: BLUNT_END },
      {
        position: VECTOR_DIRECTIONAL.length,
        leftEnd: VECTOR_OVERHANG_END,
        rightEnd: CACC_END,
      },
    ]);
    expect(product.residues.slice(VECTOR_DIRECTIONAL.length - 6)).toBe(
      `${VECTOR_DIRECTIONAL.slice(-6)}${INSERT_DIRECTIONAL}`,
    );
    expect(product.residues.slice(VECTOR_DIRECTIONAL.length, VECTOR_DIRECTIONAL.length + 8)).toBe(
      "CACCATGC",
    );
    expect(product.residues.split("CACC").length - 1).toBe(1);
    expect(product.residues.includes("GTGG")).toBe(false);
    expect(product.residues.includes("GGTG")).toBe(false);
  });

  it("refuses reversed orientation even when terminal letters could look compatible", () => {
    const reversed = {
      vector: directionalVector,
      insert: fragment(INSERT_DIRECTIONAL, BLUNT_END, CACC_END),
    };
    expectsRefusal(
      () => runTopoDirectionalCloning(reversed, INPUTS),
      `${DIRECTIONAL}.reversed-orientation`,
      "$.parameters.insert.rightEnd",
    );
    const flipped = {
      vector: directionalVector,
      insert: fragment(revcomp(INSERT_DIRECTIONAL), BLUNT_END, CACC_END),
    };
    expectsRefusal(
      () => runTopoDirectionalCloning(flipped, INPUTS),
      `${DIRECTIONAL}.reversed-orientation`,
      "$.parameters.insert.rightEnd",
    );
  });

  const refusalCases: readonly {
    readonly name: string;
    readonly parameters: TopoCloningParameters;
    readonly code: string;
    readonly path: string;
  }[] = [
    {
      name: "circular vector",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, BLUNT_END, VECTOR_OVERHANG_END, "circular"),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.circular-vector`,
      path: "$.parameters.vector.topology",
    },
    {
      name: "circular insert",
      parameters: {
        vector: directionalVector,
        insert: fragment(INSERT_DIRECTIONAL, CACC_END, BLUNT_END, "circular"),
      },
      code: `${DIRECTIONAL}.circular-insert`,
      path: "$.parameters.insert.topology",
    },
    {
      name: "empty vector",
      parameters: {
        vector: fragment("", BLUNT_END, VECTOR_OVERHANG_END),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.empty-residues`,
      path: "$.parameters.vector.residues",
    },
    {
      name: "non-ACGT insert",
      parameters: {
        vector: directionalVector,
        insert: fragment("CACCATGCNA", CACC_END, BLUNT_END),
      },
      code: `${DIRECTIONAL}.non-acgt-residue`,
      path: "$.parameters.insert.residues",
    },
    {
      name: "missing CACC on blunt insert",
      parameters: {
        vector: directionalVector,
        insert: fragment(INSERT_DIRECTIONAL, BLUNT_END, BLUNT_END),
      },
      code: `${DIRECTIONAL}.missing-cacc`,
      path: "$.parameters.insert.leftEnd",
    },
    {
      name: "wrong CACC sequence",
      parameters: {
        vector: directionalVector,
        insert: fragment(INSERT_DIRECTIONAL, { kind: "5'", sequence: "CACA" }, BLUNT_END),
      },
      code: `${DIRECTIONAL}.insert-cacc-end`,
      path: "$.parameters.insert.leftEnd",
    },
    {
      name: "wrong CACC polarity",
      parameters: {
        vector: directionalVector,
        insert: fragment(INSERT_DIRECTIONAL, { kind: "3'", sequence: "CACC" }, BLUNT_END),
      },
      code: `${DIRECTIONAL}.insert-cacc-end`,
      path: "$.parameters.insert.leftEnd",
    },
    {
      name: "insert with CACC on the wrong end",
      parameters: {
        vector: directionalVector,
        insert: fragment(INSERT_DIRECTIONAL, BLUNT_END, CACC_END),
      },
      code: `${DIRECTIONAL}.reversed-orientation`,
      path: "$.parameters.insert.rightEnd",
    },
    {
      name: "insert with cohesive right end",
      parameters: {
        vector: directionalVector,
        insert: fragment(INSERT_DIRECTIONAL, CACC_END, TA_INSERT_END),
      },
      code: `${DIRECTIONAL}.insert-other-end`,
      path: "$.parameters.insert.rightEnd",
    },
    {
      name: "directional insert without CACC prefix in its residues",
      parameters: {
        vector: directionalVector,
        insert: fragment(DIRECTIONAL_INSERT_PAYLOAD, CACC_END, BLUNT_END),
      },
      code: `${DIRECTIONAL}.terminal-end-mismatch`,
      path: "$.parameters.insert.residues",
    },
    {
      name: "insert with two CACC overhangs",
      parameters: {
        vector: directionalVector,
        insert: fragment(INSERT_DIRECTIONAL, CACC_END, CACC_END),
      },
      code: `${DIRECTIONAL}.insert-other-end`,
      path: "$.parameters.insert.rightEnd",
    },
    {
      name: "vector overhang on the left end",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, VECTOR_OVERHANG_END, BLUNT_END),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.vector-overhang-end`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "vector GTGG literal overhang on the left end",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, { kind: "5'", sequence: "GTGG" }, BLUNT_END),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.vector-overhang-end`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "vector GTGG literal overhang on the right end",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, BLUNT_END, { kind: "5'", sequence: "GTGG" }),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.vector-overhang`,
      path: "$.parameters.vector.rightEnd",
    },
    {
      name: "vector wrong 3-prime GGTG polarity",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, BLUNT_END, { kind: "3'", sequence: "GGTG" }),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.vector-overhang`,
      path: "$.parameters.vector.rightEnd",
    },
    {
      name: "vector right CACC wrong overhang",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, BLUNT_END, CACC_END),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.vector-overhang`,
      path: "$.parameters.vector.rightEnd",
    },
    {
      name: "undeclared all-blunt vector preparation",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, BLUNT_END, BLUNT_END),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.undeclared-prep`,
      path: "$.parameters.vector.rightEnd",
    },
    {
      name: "vector cohesive other end",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, TA_VECTOR_END, VECTOR_OVERHANG_END),
        insert: directionalInsert,
      },
      code: `${DIRECTIONAL}.vector-overhang-end`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "cross-mode TA end preparation",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, TA_VECTOR_END, TA_VECTOR_END),
        insert: fragment(INSERT_DIRECTIONAL, TA_INSERT_END, TA_INSERT_END),
      },
      code: `${DIRECTIONAL}.vector-overhang-end`,
      path: "$.parameters.vector.leftEnd",
    },
    {
      name: "cross-mode blunt end preparation",
      parameters: {
        vector: fragment(VECTOR_DIRECTIONAL, BLUNT_END, BLUNT_END),
        insert: fragment(INSERT_DIRECTIONAL, BLUNT_END, BLUNT_END),
      },
      code: `${DIRECTIONAL}.undeclared-prep`,
      path: "$.parameters.vector.rightEnd",
    },
  ];

  it.each(refusalCases)("refuses $name with a named refusal", ({ parameters, code, path }) => {
    expectsRefusal(() => runTopoDirectionalCloning(parameters, INPUTS), code, path);
  });
});

describe("TOPO cloning source input validation", () => {
  const runners: readonly {
    readonly operation: string;
    readonly parameters: TopoCloningParameters;
    readonly productCount: number;
    readonly run: (
      parameters: TopoCloningParameters,
      inputs: readonly ScienceSequenceInput[],
    ) => TopoCloningOutput;
  }[] = [
    {
      operation: "topo-ta-cloning",
      parameters: taParameters,
      productCount: 2,
      run: runTopoTaCloning,
    },
    {
      operation: "topo-blunt-cloning",
      parameters: bluntParameters,
      productCount: 2,
      run: runTopoBluntCloning,
    },
    {
      operation: "topo-directional-cloning",
      parameters: directionalParameters,
      productCount: 1,
      run: runTopoDirectionalCloning,
    },
  ];

  it.each(runners)(
    "$operation requires exactly one DNA source input",
    ({ operation, parameters, productCount, run }) => {
      const prefix = `science.${operation}`;
      expectsRefusal(() => run(parameters, []), `${prefix}.input-count`, "$.inputs");
      const source = at(INPUTS, 0);
      expectsRefusal(() => run(parameters, [source, source]), `${prefix}.input-count`, "$.inputs");
      expectsRefusal(
        () => run(parameters, [RNA_INPUT]),
        `${prefix}.unsupported-molecule`,
        "$.inputs[0].molecule",
      );
      const output = run(parameters, INPUTS);
      expect(output.products).toHaveLength(productCount);
    },
  );
});

describe("TOPO cloning engine path", () => {
  it.each([
    ["topo-ta-cloning", taParameters, 2],
    ["topo-blunt-cloning", bluntParameters, 2],
    ["topo-directional-cloning", directionalParameters, 1],
  ] as const)(
    "serializes %s success through the engine",
    async (operation, parameters, productCount) => {
      const result = await buildEngine().run(engineRequest(operation, parameters));
      expect(result.status).toBe("ok");
      if (result.status !== "ok") {
        throw new Error(`expected ok for ${operation}`);
      }
      expect(parseScienceResult(result).ok).toBe(true);
      expect(result.outputs).toHaveLength(1);
      expect(result.outputs[0]?.kind).toBe(operation);
      const value = result.outputs[0]?.value as unknown as TopoCloningOutput;
      expect(value.products).toHaveLength(productCount);
    },
  );

  it.each(["topo-ta-cloning", "topo-blunt-cloning", "topo-directional-cloning"])(
    "maps %s malformed parameters to invalid-request",
    async (operation) => {
      const result = await buildEngine().run(engineRequest(operation, {}));
      expect(result.status).toBe("error");
      if (result.status !== "error") {
        throw new Error(`expected error for ${operation}`);
      }
      expect(result.reason).toBe("invalid-request");
      expect(result.diagnostics[0]?.code).toBe("science.invalid-parameters");
    },
  );

  it.each([
    [
      "topo-ta-cloning",
      {
        vector: fragment(VECTOR_TA, TA_VECTOR_END, TA_VECTOR_END, "circular"),
        insert: taInsert,
      },
      `${TA}.circular-vector`,
      "$.parameters.vector.topology",
    ],
    [
      "topo-blunt-cloning",
      {
        vector: fragment(VECTOR_BLUNT, TA_VECTOR_END, BLUNT_END),
        insert: bluntInsert,
      },
      `${BLUNT}.vector-cohesive-end`,
      "$.parameters.vector.leftEnd",
    ],
    [
      "topo-directional-cloning",
      {
        vector: fragment(VECTOR_DIRECTIONAL, BLUNT_END, { kind: "5'", sequence: "GTGG" }),
        insert: directionalInsert,
      },
      `${DIRECTIONAL}.vector-overhang`,
      "$.parameters.vector.rightEnd",
    ],
  ] as const)(
    "maps %s handler refusal to its contract diagnostic",
    async (operation, parameters, code, path) => {
      const result = await buildEngine().run(engineRequest(operation, parameters));
      expect(result.status).toBe("error");
      if (result.status !== "error") {
        throw new Error(`expected error for ${operation}`);
      }
      expect(result.reason).toBe("failed");
      expect(result.diagnostics[0]).toMatchObject({ code, path, severity: "error" });
      expect(parseScienceResult(result).ok).toBe(true);
    },
  );
});
