/**
 * Golden conformance harness.
 *
 * Given any `ScienceEngine` and a validated corpus, issue one core
 * `ScienceRequest` per golden case and compare the single returned output with
 * the legacy-derived expectation, applying the operation's declared tolerance
 * per numeric quantity. A mismatch is reported, not repaired: the harness never
 * invents a value or falls back to the legacy implementation.
 */
import type { JsonValue, ScienceEngine } from "@slapgene/core";

import type { ToleranceSpec } from "./contract.js";
import type { GoldenFixture } from "./corpus.js";
import { isJsonObject } from "./guards.js";

export interface GoldenFailure {
  readonly operation: string;
  readonly caseId: string;
  readonly path: string;
  readonly message: string;
}

export interface GoldenReport {
  readonly ok: boolean;
  readonly checked: number;
  readonly failures: readonly GoldenFailure[];
}

interface CompareContext {
  readonly operation: string;
  readonly caseId: string;
  readonly tolerances: readonly ToleranceSpec[];
  readonly failures: GoldenFailure[];
}

function fail(context: CompareContext, path: string, message: string): void {
  context.failures.push({
    operation: context.operation,
    caseId: context.caseId,
    path,
    message,
  });
}

function describe(value: JsonValue): string {
  return JSON.stringify(value);
}

/** A numeric expectation is compared exactly or within its declared tolerance. */
function compareNumber(
  expected: number,
  actual: JsonValue,
  path: string,
  context: CompareContext,
): void {
  const tolerance = context.tolerances.find((entry) => entry.path === path);
  if (tolerance === undefined) {
    fail(
      context,
      path,
      `No tolerance rule exists for numeric expectation at ${path}; refusing to compare`,
    );
    return;
  }
  if (typeof actual !== "number" || !Number.isFinite(actual)) {
    fail(context, path, `Expected a finite number, received ${describe(actual)}`);
    return;
  }
  if (tolerance.mode === "exact") {
    if (expected !== actual) {
      fail(context, path, `Expected exactly ${String(expected)}, received ${String(actual)}`);
    }
    return;
  }
  const delta = Math.abs(expected - actual);
  if (delta > tolerance.value) {
    fail(
      context,
      path,
      `Expected ${String(expected)} ${tolerance.unit} within ±${String(tolerance.value)}, received ${String(actual)} (delta ${String(delta)})`,
    );
  }
}

/** A string, boolean or null expectation is compared exactly. */
function comparePrimitive(
  expected: string | boolean | null,
  actual: JsonValue,
  path: string,
  context: CompareContext,
): void {
  if (actual !== expected) {
    fail(context, path, `Expected ${describe(expected)}, received ${describe(actual)}`);
  }
}

/** An array expectation needs the same length before element-wise comparison. */
function compareArray(
  expected: readonly JsonValue[],
  actual: JsonValue,
  path: string,
  context: CompareContext,
): void {
  if (!Array.isArray(actual)) {
    fail(context, path, `Expected an array, received ${describe(actual)}`);
    return;
  }
  if (actual.length !== expected.length) {
    fail(
      context,
      path,
      `Expected ${String(expected.length)} elements, received ${String(actual.length)}`,
    );
    return;
  }
  expected.forEach((entry, index) => {
    compareValue(entry, actual[index] as JsonValue, `${path}[]`, context);
  });
}

/** A JSON array expectation, narrowed so the object branch is a plain object. */
function isJsonArrayValue(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

/** An object expectation needs the same key set before key-wise comparison. */
function compareObject(
  expected: { readonly [key: string]: JsonValue },
  actual: JsonValue,
  path: string,
  context: CompareContext,
): void {
  if (!isJsonObject(actual)) {
    fail(context, path, `Expected an object, received ${describe(actual)}`);
    return;
  }
  const expectedKeys = Object.keys(expected).sort();
  const actualKeys = Object.keys(actual).sort();
  if (
    expectedKeys.length !== actualKeys.length ||
    expectedKeys.some((key, index) => key !== actualKeys[index])
  ) {
    fail(
      context,
      path,
      `Expected keys ${expectedKeys.join(",")}, received ${actualKeys.join(",")}`,
    );
    return;
  }
  for (const key of expectedKeys) {
    const expectedEntry = expected[key];
    const actualEntry = actual[key];
    if (expectedEntry === undefined || actualEntry === undefined) {
      fail(context, `${path}.${key}`, "Missing key after structural comparison");
      continue;
    }
    compareValue(expectedEntry, actualEntry, `${path}.${key}`, context);
  }
}

function compareValue(
  expected: JsonValue,
  actual: JsonValue,
  path: string,
  context: CompareContext,
): void {
  if (typeof expected === "number") {
    compareNumber(expected, actual, path, context);
    return;
  }
  if (expected === null || typeof expected === "string" || typeof expected === "boolean") {
    comparePrimitive(expected, actual, path, context);
    return;
  }
  if (isJsonArrayValue(expected)) {
    compareArray(expected, actual, path, context);
    return;
  }
  compareObject(expected, actual, path, context);
}

/** One golden case's engine run, with the case's declared request. */
async function runGoldenCase(
  engine: ScienceEngine,
  fixture: GoldenFixture,
  goldenCase: GoldenFixture["cases"][number],
): Promise<Awaited<ReturnType<ScienceEngine["run"]>>> {
  return engine.run({
    schemaVersion: 1,
    requestId: `${fixture.operation}/${goldenCase.id}`,
    operation: fixture.operation,
    capabilityVersion: fixture.capabilityVersion,
    parameters: goldenCase.parameters,
    inputs: goldenCase.inputs,
  });
}

/** A case that expects a rejection: the reason and the diagnostic code must match. */
function verifyExpectedError(
  fixture: GoldenFixture,
  goldenCase: GoldenFixture["cases"][number],
  result: Awaited<ReturnType<ScienceEngine["run"]>>,
  failures: GoldenFailure[],
): void {
  const expectedError = goldenCase.expectedError;
  if (expectedError === undefined) {
    return;
  }
  if (result.status !== "error") {
    failures.push({
      operation: fixture.operation,
      caseId: goldenCase.id,
      path: "$",
      message: `Expected a ${expectedError.reason} rejection (${expectedError.code}), received a successful result`,
    });
    return;
  }
  if (result.reason !== expectedError.reason) {
    failures.push({
      operation: fixture.operation,
      caseId: goldenCase.id,
      path: "$.reason",
      message: `Expected reason ${expectedError.reason}, received ${result.reason}`,
    });
  }
  if (!result.diagnostics.some((entry) => entry.code === expectedError.code)) {
    failures.push({
      operation: fixture.operation,
      caseId: goldenCase.id,
      path: "$.diagnostics",
      message: `Expected diagnostic code ${expectedError.code}, received ${result.diagnostics
        .map((entry) => entry.code)
        .join(", ")}`,
    });
  }
}

/** A case that expects a value: the output shape must match, then the value. */
function verifyExpectedValue(
  fixture: GoldenFixture,
  goldenCase: GoldenFixture["cases"][number],
  result: Awaited<ReturnType<ScienceEngine["run"]>>,
  failures: GoldenFailure[],
): void {
  if (goldenCase.expected === undefined) {
    failures.push({
      operation: fixture.operation,
      caseId: goldenCase.id,
      path: "$",
      message: "Golden case has neither expected nor expectedError",
    });
    return;
  }
  if (result.status === "error") {
    failures.push({
      operation: fixture.operation,
      caseId: goldenCase.id,
      path: "$",
      message: `Engine returned ${result.reason}: ${result.diagnostics
        .map((entry) => `${entry.code} ${entry.message}`)
        .join("; ")}`,
    });
    return;
  }
  if (result.outputs.length !== 1) {
    failures.push({
      operation: fixture.operation,
      caseId: goldenCase.id,
      path: "$.outputs",
      message: `Expected exactly one output, received ${String(result.outputs.length)}`,
    });
    return;
  }
  const output = result.outputs[0];
  if (output === undefined) {
    failures.push({
      operation: fixture.operation,
      caseId: goldenCase.id,
      path: "$.outputs",
      message: "Output list is empty",
    });
    return;
  }
  if (output.kind !== fixture.spec.outputKind) {
    failures.push({
      operation: fixture.operation,
      caseId: goldenCase.id,
      path: "$.outputs[0].kind",
      message: `Expected output kind ${fixture.spec.outputKind}, received ${output.kind}`,
    });
    return;
  }
  compareValue(goldenCase.expected, output.value, "$", {
    operation: fixture.operation,
    caseId: goldenCase.id,
    tolerances: fixture.spec.tolerances,
    failures,
  });
}

export async function verifyGoldenCorpus(
  engine: ScienceEngine,
  corpus: readonly GoldenFixture[],
): Promise<GoldenReport> {
  const failures: GoldenFailure[] = [];
  let checked = 0;

  for (const fixture of corpus) {
    for (const goldenCase of fixture.cases) {
      checked += 1;
      const result = await runGoldenCase(engine, fixture, goldenCase);
      if (goldenCase.expectedError !== undefined) {
        verifyExpectedError(fixture, goldenCase, result, failures);
        continue;
      }
      verifyExpectedValue(fixture, goldenCase, result, failures);
    }
  }

  return { ok: failures.length === 0, checked, failures };
}
