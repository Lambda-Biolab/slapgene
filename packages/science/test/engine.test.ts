import { describe, expect, it } from "vitest";

import type { ScienceRequest } from "@slapgene/core";

import { createScienceEngine, defineScienceHandler, type ScienceHandler } from "../src/engine.js";
import type { EmptyParameters, SequenceOutput } from "../src/operations.js";
import { reverseComplementSpec, translationSpec } from "../src/operations.js";
import { at, expectValid, issueCodes } from "./helpers.js";
import { parseScienceResult } from "@slapgene/core";

function request(overrides: Record<string, unknown> = {}): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "req-1",
    operation: "reverse-complement",
    capabilityVersion: "1.0",
    parameters: {},
    inputs: [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "double",
        residues: "ACGT",
      },
    ],
    ...overrides,
  } as unknown as ScienceRequest;
}

function reverseComplementHandler(): ScienceHandler {
  return defineScienceHandler(reverseComplementSpec, (_parameters, inputs) => {
    const input = inputs[0];
    if (input === undefined) {
      throw new Error("no sequence input");
    }
    return { residues: input.residues };
  });
}

describe("science engine boundary", () => {
  it("advertises the typed capability of every registered handler", () => {
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [reverseComplementHandler()],
    });

    expect(engine.id).toBe("test-engine");
    expect(engine.version).toBe("0.0.1");
    expect(engine.capabilities()).toEqual([
      {
        operation: "reverse-complement",
        version: "1.0",
        inputSchema: "science-sequence-v1",
        outputSchema: "science-sequence-v1",
        description: "IUPAC-aware reverse complement of one DNA sequence input",
      },
    ]);
  });

  it("runs a handler and returns a core-valid ok result", async () => {
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [reverseComplementHandler()],
    });

    const result = await engine.run(request());

    expect(result.status).toBe("ok");
    if (result.status !== "ok") {
      throw new Error("expected ok");
    }
    const parsed = expectValid(parseScienceResult(result));
    if (parsed.status !== "ok") {
      throw new Error("expected ok envelope");
    }
    expect(parsed.outputs).toEqual([{ kind: "sequence", value: { residues: "ACGT" } }]);
  });

  it("passes validated parameters and sequence inputs to the handler", async () => {
    const seen: unknown[] = [];
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [
        defineScienceHandler(translationSpec, (parameters, inputs) => {
          seen.push(
            parameters,
            inputs.map((input) => input.residues),
          );
          return { residues: "M" };
        }),
      ],
    });

    const result = await engine.run(
      request({
        operation: "translation",
        parameters: { frame: 0, codonTable: 1 },
      }),
    );

    expect(result.status).toBe("ok");
    expect(seen).toEqual([{ frame: 0, codonTable: 1 }, ["ACGT"]]);
  });

  it("rejects an unknown operation instead of fabricating a value", async () => {
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [reverseComplementHandler()],
    });

    const result = await engine.run(request({ operation: "splice-plasmid" }));

    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected error");
    }
    expect(result.reason).toBe("unsupported-operation");
    expect(issueCodes(result.diagnostics)).toContain("science.unsupported-operation");
  });

  it("rejects a capability version that the operation does not implement", async () => {
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [reverseComplementHandler()],
    });

    const result = await engine.run(request({ capabilityVersion: "2.0" }));

    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected error");
    }
    expect(result.reason).toBe("invalid-request");
    expect(issueCodes(result.diagnostics)).toContain("science.capability-version-mismatch");
  });

  it("rejects a malformed core envelope before reaching a handler", async () => {
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [reverseComplementHandler()],
    });

    const result = await engine.run(request({ schemaVersion: 2 }));

    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected error");
    }
    expect(result.reason).toBe("invalid-request");
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });

  it("rejects parameters that fail the operation guard", async () => {
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [reverseComplementHandler()],
    });

    const result = await engine.run(request({ parameters: { frames: 0 } }));

    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected error");
    }
    expect(result.reason).toBe("invalid-request");
    expect(issueCodes(result.diagnostics)).toContain("science.invalid-parameters");
  });

  it("converts a handler exception into an explicit failed result", async () => {
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [
        defineScienceHandler<EmptyParameters, SequenceOutput>(reverseComplementSpec, () => {
          throw new Error("kaboom");
        }),
      ],
    });

    const result = await engine.run(request());

    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected error");
    }
    expect(result.reason).toBe("failed");
    expect(issueCodes(result.diagnostics)).toContain("science.handler-failed");
    expect(at(result.diagnostics, 0).message).toContain("kaboom");
  });

  it("rejects a handler output outside the operation contract", async () => {
    const engine = createScienceEngine({
      id: "test-engine",
      version: "0.0.1",
      handlers: [
        defineScienceHandler<EmptyParameters, SequenceOutput>(
          reverseComplementSpec,
          () => ({ residues: 7 }) as unknown as SequenceOutput,
        ),
      ],
    });

    const result = await engine.run(request());

    expect(result.status).toBe("error");
    if (result.status !== "error") {
      throw new Error("expected error");
    }
    expect(result.reason).toBe("failed");
    expect(issueCodes(result.diagnostics)).toContain("science.invalid-output");
  });

  it("refuses duplicate operation registrations at construction time", () => {
    expect(() =>
      createScienceEngine({
        id: "test-engine",
        version: "0.0.1",
        handlers: [reverseComplementHandler(), reverseComplementHandler()],
      }),
    ).toThrow(/duplicate science operation: reverse-complement/);
  });
});
