import { describe, expect, it } from "vitest";

import {
  parseScienceCapability,
  parseScienceRequest,
  parseScienceResult,
  validateScienceRequest,
  validateScienceResult,
} from "../src/index.js";
import { cloneJson, expectIssue, expectValid, record } from "./helpers.js";

function sequenceRequest(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    requestId: "req-1",
    operation: "reverse-complement",
    capabilityVersion: "1.0",
    parameters: { preserveCase: false },
    inputs: [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "double",
        residues: "ACGT",
      },
    ],
  };
}

function okResult(): Record<string, unknown> {
  return {
    status: "ok",
    schemaVersion: 1,
    requestId: "req-1",
    outputs: [
      {
        kind: "sequence",
        value: {
          residues: "ACGT",
          topology: "linear",
        },
      },
    ],
    diagnostics: [],
  };
}

describe("ScienceEngine contract", () => {
  it("parses a typed, versioned capability descriptor", () => {
    const capability = expectValid(
      parseScienceCapability({
        operation: "reverse-complement",
        version: "1.0",
        inputSchema: "science-sequence-v1",
        outputSchema: "science-sequence-v1",
        description: "Reverse complement a sequence input",
      }),
    );
    expect(capability.operation).toBe("reverse-complement");
  });

  it("parses a request with value-only sequence inputs", () => {
    const request = expectValid(parseScienceRequest(sequenceRequest()));
    expect(request.inputs[0]?.residues).toBe("ACGT");
    expect(request.operation).toBe("reverse-complement");
  });

  it("rejects any attempt to smuggle document authority into a science request", () => {
    const request = sequenceRequest();
    request["documentId"] = "doc-annotated-linear";
    request["revision"] = 5;
    expectIssue(validateScienceRequest(request), "schema.unrecognized_keys");
  });

  it("validates the input molecule, topology and alphabet", () => {
    const rnaWithT = sequenceRequest();
    rnaWithT["inputs"] = [
      {
        kind: "sequence",
        molecule: "rna",
        topology: "linear",
        strandedness: "single",
        residues: "ACGT",
      },
    ];
    expectIssue(validateScienceRequest(rnaWithT), "science.invalid-residues");

    const proteinDouble = sequenceRequest();
    proteinDouble["inputs"] = [
      {
        kind: "sequence",
        molecule: "protein",
        topology: "linear",
        strandedness: "double",
        residues: "MKT",
      },
    ];
    expectIssue(validateScienceRequest(proteinDouble), "science.protein-strandedness");

    const emptyCircular = sequenceRequest();
    emptyCircular["inputs"] = [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "circular",
        strandedness: "double",
        residues: "",
      },
    ];
    expectIssue(validateScienceRequest(emptyCircular), "science.empty-circular");
  });

  it("parses serializable science outputs", () => {
    const result = expectValid(parseScienceResult(okResult()));
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.outputs[0]?.value).toEqual({
        residues: "ACGT",
        topology: "linear",
      });
    }
  });

  it("rejects non-JSON and missing outputs", () => {
    const nonFinite = okResult();
    record(atOutput(nonFinite))["value"] = Number.POSITIVE_INFINITY;
    expectIssue(validateScienceResult(nonFinite), "json.non-finite-number");

    const empty = okResult();
    empty["outputs"] = [];
    expect(validateScienceResult(empty)).not.toHaveLength(0);
  });

  it("requires error results to carry an error diagnostic", () => {
    const errorResult = {
      status: "error",
      schemaVersion: 1,
      requestId: "req-1",
      reason: "unsupported-operation",
      diagnostics: [
        {
          code: "science.unsupported-operation",
          path: "$.operation",
          message: "No algorithm is registered for this operation",
          severity: "error",
        },
      ],
    };
    expect(expectValid(parseScienceResult(errorResult)).status).toBe("error");

    const warningOnly = cloneJson(errorResult);
    record(warningOnly)["diagnostics"] = [
      {
        code: "science.notice",
        path: "$",
        message: "Only a warning",
        severity: "warning",
      },
    ];
    expectIssue(validateScienceResult(warningOnly), "science.error-without-diagnostic");
  });

  it("rejects a future request schema version", () => {
    const future = sequenceRequest();
    future["schemaVersion"] = 2;
    expectIssue(validateScienceRequest(future), "schema.unsupported-version");
  });
});

function atOutput(result: Record<string, unknown>): Record<string, unknown> {
  const outputs = result["outputs"];
  if (!Array.isArray(outputs)) {
    throw new TypeError("Expected outputs array");
  }
  const first: unknown = outputs[0];
  if (typeof first !== "object" || first === null || Array.isArray(first)) {
    throw new TypeError("Expected output object");
  }
  return first as Record<string, unknown>;
}
