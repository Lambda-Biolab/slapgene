import { expect } from "vitest";

import type {
  Diagnostic,
  JsonValue,
  ScienceCapability,
  ScienceEngine,
  ScienceResult,
  ValidationResult,
} from "@slapgene/core";

import type { GoldenFixture } from "../src/corpus.js";
import { SCIENCE_OPERATION_SPECS } from "../src/operations.js";

export function expectValid<T>(result: ValidationResult<T>): T {
  if (!result.ok) {
    throw new Error(
      `Expected valid contract, got: ${result.diagnostics
        .map((entry) => `${entry.code} at ${entry.path}: ${entry.message}`)
        .join(" | ")}`,
    );
  }
  expect(result.ok).toBe(true);
  return result.value;
}

export function issueCodes(diagnostics: readonly Diagnostic[]): readonly string[] {
  return diagnostics.map((entry) => entry.code);
}

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Expected a JSON object");
  }
  return value as Record<string, unknown>;
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected a JSON array");
  }
  return value;
}

export function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new RangeError(`No item at index ${String(index)}`);
  }
  return value;
}

export function capabilities(): readonly ScienceCapability[] {
  return SCIENCE_OPERATION_SPECS.map((spec) => ({
    operation: spec.operation,
    version: spec.version,
    inputSchema: spec.inputSchema,
    outputSchema: spec.outputSchema,
    description: spec.description,
  }));
}

/**
 * Test double only: an engine that replays the corpus expectations.
 *
 * It exists to prove the golden harness and the request envelope are wired
 * end-to-end. It is never exported from the package and never shipped; no
 * scientific algorithm is implemented by returning fixture data.
 */
export function engineFromCorpus(
  corpus: readonly GoldenFixture[],
  transform?: (operation: string, caseId: string, expected: JsonValue) => JsonValue,
): ScienceEngine {
  const byRequest = new Map<
    string,
    {
      readonly kind: string;
      readonly value: JsonValue;
      readonly expectedError?: { readonly reason: string; readonly code: string };
    }
  >();
  for (const fixture of corpus) {
    for (const goldenCase of fixture.cases) {
      if (goldenCase.expectedError !== undefined) {
        byRequest.set(`${fixture.operation}/${goldenCase.id}`, {
          kind: fixture.spec.outputKind,
          value: {},
          expectedError: goldenCase.expectedError,
        });
        continue;
      }
      const expected = goldenCase.expected;
      if (expected === undefined) {
        continue;
      }
      byRequest.set(`${fixture.operation}/${goldenCase.id}`, {
        kind: fixture.spec.outputKind,
        value:
          transform === undefined
            ? expected
            : transform(fixture.operation, goldenCase.id, expected),
      });
    }
  }
  return {
    id: "golden-echo",
    version: "test-only",
    capabilities,
    async run(request): Promise<ScienceResult> {
      const entry = byRequest.get(request.requestId);
      if (entry === undefined) {
        return {
          status: "error",
          schemaVersion: 1,
          requestId: request.requestId,
          reason: "unsupported-operation",
          diagnostics: [
            {
              code: "science.unsupported-operation",
              path: "$.operation",
              message: "Test double has no expectation for this request",
              severity: "error",
            },
          ],
        };
      }
      if (entry.expectedError !== undefined) {
        return {
          status: "error",
          schemaVersion: 1,
          requestId: request.requestId,
          reason: entry.expectedError.reason as "failed" | "invalid-request",
          diagnostics: [
            {
              code: entry.expectedError.code,
              path: "$",
              message: "Replayed rejection from the golden corpus",
              severity: "error",
            },
          ],
        };
      }
      return {
        status: "ok",
        schemaVersion: 1,
        requestId: request.requestId,
        outputs: [{ kind: entry.kind, value: entry.value }],
        diagnostics: [],
      };
    },
  };
}
