/**
 * Golden corpus schema and pure validation.
 *
 * A fixture is data, not code: it carries the request inputs, the operation
 * parameters, the expected value derived from the legacy Python oracle, the
 * input hash and the provenance of that derivation. This module validates the
 * shape and the contract rules without touching the filesystem, so it can run
 * in any JS runtime. Filesystem loading lives in `node.ts`.
 */
import {
  appendDiagnostic,
  parseScienceRequest,
  rebaseDiagnostics,
  type Diagnostic,
  type JsonObject,
  type JsonValue,
  type ScienceSequenceInput,
  type ValidationResult,
} from "@slapgene/core";

import type { ScienceOperationSpec, ToleranceSpec } from "./contract.js";
import {
  hasExactKeys,
  isJsonArray,
  isJsonObject,
  isJsonValue,
  isNonEmptyString,
  isString,
  readKey,
  type JsonObjectView,
} from "./guards.js";

const SHA256_HEX = /^[0-9a-f]{64}$/;
const FIXTURE_ID = /^public-science-golden\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const GOLDEN_FIXTURE_SCHEMA_VERSION = 1 as const;

export interface GoldenProvenanceSource {
  readonly path: string;
  readonly sha256: string;
}

export interface GoldenRuntime {
  readonly python: string;
  readonly biopython: string;
  readonly pydna: string;
}

export interface GoldenProvenance {
  readonly derivationCommand: string;
  /** Public fixture identifier, derived from the operation name. */
  readonly fixtureId: string;
  /** SHA-256 of the canonical fixture payload (everything except provenance). */
  readonly payloadSha256: string;
  readonly sources: readonly GoldenProvenanceSource[];
  readonly runtime: GoldenRuntime;
  readonly notes: string;
}

export interface GoldenFixtureCase {
  readonly id: string;
  readonly inputs: readonly ScienceSequenceInput[];
  readonly parameters: JsonObject;
  /** Present for a positive case. Exactly one of `expected`/`expectedError` is set. */
  readonly expected?: JsonValue;
  /**
   * Present for a request the legacy oracle rejects. The code is the new
   * engine's stable diagnostic code; `legacyDetail` records the legacy error
   * verbatim so a rejection is never confused with a fabricated product.
   */
  readonly expectedError?: GoldenExpectedError;
  readonly inputSha256: string;
}

export interface GoldenExpectedError {
  readonly reason: "invalid-request" | "failed";
  readonly code: string;
  readonly legacyDetail: string;
}

export interface GoldenFixture {
  readonly schemaVersion: typeof GOLDEN_FIXTURE_SCHEMA_VERSION;
  readonly operation: string;
  readonly capabilityVersion: string;
  readonly description: string;
  readonly provenance: GoldenProvenance;
  readonly cases: readonly GoldenFixtureCase[];
  /** Matched registry spec, attached so callers cannot lose the operation contract. */
  readonly spec: ScienceOperationSpec;
}

export type GoldenSpecRegistry = readonly ScienceOperationSpec[];

const FIXTURE_KEYS = [
  "schemaVersion",
  "operation",
  "capabilityVersion",
  "description",
  "provenance",
  "cases",
] as const;
const PROVENANCE_KEYS = [
  "derivationCommand",
  "fixtureId",
  "payloadSha256",
  "sources",
  "runtime",
  "notes",
] as const;
const SOURCE_KEYS = ["path", "sha256"] as const;
const RUNTIME_KEYS = ["python", "biopython", "pydna"] as const;
const CASE_KEYS = ["id", "inputs", "parameters", "expected", "inputSha256"] as const;
const CASE_KEYS_ERROR = ["id", "inputs", "parameters", "expectedError", "inputSha256"] as const;
const EXPECTED_ERROR_KEYS = ["reason", "code", "legacyDetail"] as const;

/**
 * Every numeric leaf of a JSON value as a canonical expectation path:
 * `$` root, `.key` for object members and `[]` per array element.
 */
export function numericLeafPaths(value: JsonValue, path = "$"): readonly string[] {
  if (typeof value === "number") {
    return [path];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => numericLeafPaths(entry as JsonValue, `${path}[]`));
  }
  if (isJsonObject(value)) {
    return Object.keys(value).flatMap((key) => {
      const entry = readKey(value, key);
      return entry === undefined ? [] : numericLeafPaths(entry, `${path}.${key}`);
    });
  }
  return [];
}

function toleranceFor(
  tolerances: readonly ToleranceSpec[],
  path: string,
): ToleranceSpec | undefined {
  return tolerances.find((entry) => entry.path === path);
}

export function fixtureToleranceIssues(
  expected: JsonValue,
  spec: ScienceOperationSpec,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  for (const leaf of numericLeafPaths(expected)) {
    if (toleranceFor(spec.tolerances, leaf) === undefined) {
      appendDiagnostic(
        issues,
        "science.fixture.tolerance-missing",
        `${path}.expected`,
        `Numeric expectation at ${leaf} has no tolerance rule in the ${spec.operation} contract`,
      );
    }
  }
  return issues;
}

/** Every named key must be a non-empty string. */
function requiredStringIssues(
  value: JsonObjectView,
  keys: readonly string[],
  path: string,
  message: (key: string) => string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  for (const key of keys) {
    if (!isNonEmptyString(readKey(value, key))) {
      appendDiagnostic(issues, "science.fixture.provenance", `${path}.${key}`, message(key));
    }
  }
  return issues;
}

/** Public fixture identity and payload hash, never a private repository ref. */
function fixtureIdentityIssues(
  value: JsonObjectView,
  path: string,
  operation: string | undefined,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const expectedId = operation === undefined ? undefined : `public-science-golden/${operation}`;
  const fixtureId = readKey(value, "fixtureId");
  if (
    !isNonEmptyString(fixtureId) ||
    !FIXTURE_ID.test(fixtureId) ||
    (expectedId !== undefined && fixtureId !== expectedId)
  ) {
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      `${path}.fixtureId`,
      expectedId === undefined
        ? "fixtureId must match public-science-golden/<operation>"
        : `fixtureId must be ${JSON.stringify(expectedId)}`,
    );
  }
  const payloadSha256 = readKey(value, "payloadSha256");
  if (!isString(payloadSha256) || !SHA256_HEX.test(payloadSha256)) {
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      `${path}.payloadSha256`,
      "payloadSha256 must be 64 lowercase hex characters",
    );
  }
  return issues;
}

/** The three runtime versions that make the derivation reproducible. */
function runtimeIssues(value: JsonValue | undefined, path: string): Diagnostic[] {
  if (!isJsonObject(value) || !hasExactKeys(value, RUNTIME_KEYS)) {
    const issues: Diagnostic[] = [];
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      path,
      `runtime must have exactly the keys ${RUNTIME_KEYS.join(", ")}`,
    );
    return issues;
  }
  return requiredStringIssues(
    value,
    RUNTIME_KEYS,
    path,
    (key) => `runtime.${key} must be a non-empty version string`,
  );
}

/** One source: a repository-relative path and its 64-hex digest. */
function sourceIssues(value: JsonValue, path: string): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (!isJsonObject(value) || !hasExactKeys(value, SOURCE_KEYS)) {
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      path,
      `each source must have exactly the keys ${SOURCE_KEYS.join(", ")}`,
    );
    return issues;
  }
  const hash = readKey(value, "sha256");
  if (!isNonEmptyString(readKey(value, "path"))) {
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      `${path}.path`,
      "source path must be a non-empty repository-relative path",
    );
  }
  if (!isString(hash) || !SHA256_HEX.test(hash)) {
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      `${path}.sha256`,
      "source sha256 must be 64 lowercase hex characters",
    );
  }
  return issues;
}

function provenanceIssues(
  value: JsonValue,
  path: string,
  operation: string | undefined,
): readonly Diagnostic[] {
  if (!isJsonObject(value) || !hasExactKeys(value, PROVENANCE_KEYS)) {
    const issues: Diagnostic[] = [];
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      `${path}`,
      `Provenance must have exactly the keys ${PROVENANCE_KEYS.join(", ")}`,
    );
    return issues;
  }
  const issues: Diagnostic[] = [
    ...requiredStringIssues(
      value,
      ["derivationCommand", "notes"],
      path,
      (key) => `${key} must be a non-empty string`,
    ),
    ...fixtureIdentityIssues(value, path, operation),
    ...runtimeIssues(readKey(value, "runtime"), `${path}.runtime`),
  ];

  const sources = readKey(value, "sources");
  if (sources === undefined || !isJsonArray(sources) || sources.length === 0) {
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      `${path}.sources`,
      "sources must be a non-empty array",
    );
    return issues;
  }
  sources.forEach((entry, index) => {
    issues.push(...sourceIssues(entry, `${path}.sources[${String(index)}]`));
  });
  return issues;
}

function expectedErrorIssues(value: JsonValue, path: string): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (!isJsonObject(value) || !hasExactKeys(value, EXPECTED_ERROR_KEYS)) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      path,
      `expectedError must have exactly the keys ${EXPECTED_ERROR_KEYS.join(", ")}`,
    );
    return issues;
  }
  const reason = readKey(value, "reason");
  if (reason !== "failed" && reason !== "invalid-request") {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      `${path}.reason`,
      `expectedError.reason must be "failed" or "invalid-request"`,
    );
  }
  for (const key of ["code", "legacyDetail"] as const) {
    if (!isNonEmptyString(readKey(value, key))) {
      appendDiagnostic(
        issues,
        "science.fixture.case",
        `${path}.${key}`,
        `expectedError.${key} must be a non-empty string`,
      );
    }
  }
  return issues;
}

/** The case id, which must be present, unique within the fixture and then claimed. */
function caseIdentifierIssues(
  value: JsonObjectView,
  path: string,
  seenIds: Set<string>,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const id = readKey(value, "id");
  if (!isNonEmptyString(id)) {
    appendDiagnostic(issues, "science.fixture.case", `${path}.id`, "case id must be non-empty");
  } else if (seenIds.has(id)) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      `${path}.id`,
      `duplicate case id ${JSON.stringify(id)}`,
    );
  } else {
    seenIds.add(id);
  }
  return issues;
}

/** Inputs, parameters and the exactly-one-of rule, before either expectation is read. */
function caseFieldIssues(value: JsonObjectView, path: string): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const inputs = readKey(value, "inputs");
  const parameters = readKey(value, "parameters");
  const expected = readKey(value, "expected");
  const expectedError = readKey(value, "expectedError");

  if (inputs === undefined || !isJsonArray(inputs) || inputs.length === 0) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      `${path}.inputs`,
      "inputs must be a non-empty array",
    );
  }
  if (parameters === undefined || !isJsonObject(parameters)) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      `${path}.parameters`,
      "parameters must be a JSON object",
    );
  }
  if ((expected === undefined) === (expectedError === undefined)) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      path,
      "each case must have exactly one of expected or expectedError",
    );
  }
  if (expected !== undefined && !isJsonValue(expected)) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      `${path}.expected`,
      "expected must be a JSON value",
    );
  }
  return issues;
}

/** The input digest that ties the case to the exact sequence it was recorded against. */
function caseDigestIssues(value: JsonObjectView, path: string): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const inputSha256 = readKey(value, "inputSha256");
  if (!isString(inputSha256) || !SHA256_HEX.test(inputSha256)) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      `${path}.inputSha256`,
      "inputSha256 must be 64 lowercase hex characters",
    );
  }
  return issues;
}

/** A positive case must satisfy both the tolerance rules and the output contract. */
function caseExpectedIssues(
  value: JsonObjectView,
  spec: ScienceOperationSpec,
  path: string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const expected = readKey(value, "expected");
  if (expected === undefined || !isJsonValue(expected)) {
    return issues;
  }
  issues.push(...fixtureToleranceIssues(expected, spec, path));
  if (!spec.validateExpected(expected)) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      `${path}.expected`,
      `expected does not match the ${spec.operation} output contract`,
    );
  }
  return issues;
}

/** A well-formed request must also parse and honour the operation's parameter contract. */
function caseRequestIssues(
  value: JsonObjectView,
  index: number,
  spec: ScienceOperationSpec,
  path: string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  const inputs = readKey(value, "inputs");
  const parameters = readKey(value, "parameters");
  if (
    inputs === undefined ||
    !isJsonArray(inputs) ||
    parameters === undefined ||
    !isJsonObject(parameters)
  ) {
    return issues;
  }
  const id = readKey(value, "id");
  const probe = parseScienceRequest({
    schemaVersion: 1,
    requestId: `fixture:${spec.operation}:${isNonEmptyString(id) ? id : String(index)}`,
    operation: spec.operation,
    capabilityVersion: spec.version,
    parameters,
    inputs,
  });
  if (!probe.ok) {
    issues.push(...rebaseDiagnostics(probe.diagnostics, path));
  }
  if (!spec.validateParameters(parameters)) {
    appendDiagnostic(
      issues,
      "science.fixture.case",
      `${path}.parameters`,
      `parameters do not match the ${spec.operation} contract`,
    );
  }
  return issues;
}

function caseIssues(
  value: JsonValue,
  index: number,
  spec: ScienceOperationSpec,
  seenIds: Set<string>,
): readonly Diagnostic[] {
  const path = `$.cases[${String(index)}]`;
  if (
    !isJsonObject(value) ||
    !(hasExactKeys(value, CASE_KEYS) || hasExactKeys(value, CASE_KEYS_ERROR))
  ) {
    const issues: Diagnostic[] = [];
    appendDiagnostic(
      issues,
      "science.fixture.case",
      path,
      "each case must have exactly the keys id, inputs, parameters, inputSha256 and one of expected or expectedError",
    );
    return issues;
  }

  const issues: Diagnostic[] = [
    ...caseIdentifierIssues(value, path, seenIds),
    ...caseFieldIssues(value, path),
  ];
  const expectedError = readKey(value, "expectedError");
  if (expectedError !== undefined) {
    issues.push(...expectedErrorIssues(expectedError, `${path}.expectedError`));
  }
  issues.push(...caseDigestIssues(value, path));
  issues.push(...caseExpectedIssues(value, spec, path));
  issues.push(...caseRequestIssues(value, index, spec, path));
  return issues;
}

/** The registered spec for the fixture's operation, if the operation is known. */
function resolveOperationSpec(
  value: JsonObjectView,
  registry: GoldenSpecRegistry,
): ScienceOperationSpec | undefined {
  const operation = readKey(value, "operation");
  return isNonEmptyString(operation)
    ? registry.find((entry) => entry.operation === operation)
    : undefined;
}

/** Schema version, operation, capability version and description. */
function fixtureHeaderIssues(
  value: JsonObjectView,
  spec: ScienceOperationSpec | undefined,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (readKey(value, "schemaVersion") !== GOLDEN_FIXTURE_SCHEMA_VERSION) {
    appendDiagnostic(
      issues,
      "science.fixture.schema",
      "$.schemaVersion",
      `schemaVersion must be ${String(GOLDEN_FIXTURE_SCHEMA_VERSION)}`,
    );
  }
  const operation = readKey(value, "operation");
  if (spec === undefined) {
    appendDiagnostic(
      issues,
      "science.fixture.operation",
      "$.operation",
      `Unknown science operation ${JSON.stringify(operation ?? null)}`,
    );
  }
  const capabilityVersion = readKey(value, "capabilityVersion");
  if (!isNonEmptyString(capabilityVersion)) {
    appendDiagnostic(
      issues,
      "science.fixture.schema",
      "$.capabilityVersion",
      "capabilityVersion must be a non-empty string",
    );
  } else if (spec !== undefined && capabilityVersion !== spec.version) {
    appendDiagnostic(
      issues,
      "science.fixture.capability-version",
      "$.capabilityVersion",
      `Fixture version ${JSON.stringify(capabilityVersion)} does not match the ${spec.operation} contract version ${JSON.stringify(spec.version)}`,
    );
  }
  if (!isNonEmptyString(readKey(value, "description"))) {
    appendDiagnostic(
      issues,
      "science.fixture.schema",
      "$.description",
      "description must be a non-empty string",
    );
  }
  return issues;
}

/** Provenance is required; its own shape rules live in `provenanceIssues`. */
function fixtureProvenanceIssues(
  provenance: JsonValue | undefined,
  operation: string | undefined,
): Diagnostic[] {
  if (provenance === undefined) {
    const issues: Diagnostic[] = [];
    appendDiagnostic(
      issues,
      "science.fixture.provenance",
      "$.provenance",
      "provenance is required",
    );
    return issues;
  }
  return [...provenanceIssues(provenance, "$.provenance", operation)];
}

/** The case list, each case validated against the resolved operation contract. */
function fixtureCaseIssues(
  cases: JsonValue | undefined,
  spec: ScienceOperationSpec | undefined,
): Diagnostic[] {
  if (cases === undefined || !isJsonArray(cases) || cases.length === 0) {
    const issues: Diagnostic[] = [];
    appendDiagnostic(issues, "science.fixture.case", "$.cases", "cases must be a non-empty array");
    return issues;
  }
  if (spec === undefined) {
    return [];
  }
  const seenIds = new Set<string>();
  const issues: Diagnostic[] = [];
  cases.forEach((entry, index) => {
    issues.push(...caseIssues(entry, index, spec, seenIds));
  });
  return issues;
}

/** The typed view of a validated case, keeping whichever expectation it carries. */
function fixtureCase(entry: JsonValue): GoldenFixtureCase {
  const record = entry as JsonObject;
  const goldenCase: GoldenFixtureCase = {
    id: readKey(record, "id") as string,
    inputs: readKey(record, "inputs") as unknown as readonly ScienceSequenceInput[],
    parameters: readKey(record, "parameters") as JsonObject,
    inputSha256: readKey(record, "inputSha256") as string,
  };
  const expected = readKey(record, "expected");
  const expectedError = readKey(record, "expectedError");
  return {
    ...goldenCase,
    ...(expected === undefined ? {} : { expected }),
    ...(expectedError === undefined
      ? {}
      : { expectedError: expectedError as unknown as GoldenExpectedError }),
  };
}

/** The typed fixture for a request that passed every rule. */
function buildFixture(
  value: JsonObjectView,
  spec: ScienceOperationSpec,
  cases: readonly JsonValue[],
): GoldenFixture {
  return {
    schemaVersion: GOLDEN_FIXTURE_SCHEMA_VERSION,
    operation: spec.operation,
    capabilityVersion: spec.version,
    description: readKey(value, "description") as string,
    provenance: readKey(value, "provenance") as unknown as GoldenProvenance,
    cases: cases.map(fixtureCase),
    spec,
  };
}

export function parseGoldenFixture(
  value: unknown,
  registry: GoldenSpecRegistry,
): ValidationResult<GoldenFixture> {
  if (!isJsonValue(value)) {
    return {
      ok: false,
      diagnostics: [
        {
          code: "science.fixture.json",
          path: "$",
          message: "Golden fixture must be a JSON value",
          severity: "error",
        },
      ],
    };
  }
  if (!isJsonObject(value) || !hasExactKeys(value, FIXTURE_KEYS)) {
    return {
      ok: false,
      diagnostics: [
        {
          code: "science.fixture.schema",
          path: "$",
          message: `Golden fixture must have exactly the keys ${FIXTURE_KEYS.join(", ")}`,
          severity: "error",
        },
      ],
    };
  }

  const spec = resolveOperationSpec(value, registry);
  const cases = readKey(value, "cases");
  const issues: Diagnostic[] = [
    ...fixtureHeaderIssues(value, spec),
    ...fixtureProvenanceIssues(readKey(value, "provenance"), spec?.operation),
    ...fixtureCaseIssues(cases, spec),
  ];

  if (issues.length > 0 || spec === undefined) {
    return { ok: false, diagnostics: issues };
  }

  return {
    ok: true,
    value: buildFixture(value, spec, cases as readonly JsonValue[]),
  };
}
