import { readFileSync } from "node:fs";

import { expect } from "vitest";

import type { Diagnostic, ValidationResult } from "../src/index.js";

export function loadFixture(name: string): unknown {
  const text = readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
  const value: unknown = JSON.parse(text);
  return value;
}

/** Test-only clone for mutating a known-valid JSON fixture. */
export function cloneJson<T>(value: T): T {
  const copy: unknown = JSON.parse(JSON.stringify(value));
  return copy as T;
}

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

export function fixtureRecord(name: string): Record<string, unknown> {
  return record(loadFixture(name));
}

export function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new RangeError(`No item at index ${String(index)}`);
  }
  return value;
}

export function expectIssue(diagnostics: readonly Diagnostic[], code: string): Diagnostic {
  const found = diagnostics.find((entry) => entry.code === code);
  if (found === undefined) {
    throw new Error(
      `Expected diagnostic ${code}, got: ${diagnostics
        .map((entry) => `${entry.code} at ${entry.path}`)
        .join(" | ")}`,
    );
  }
  return found;
}

export function minimalDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    documentId: "doc-minimal",
    revision: 0,
    name: "minimal",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: "ACGT",
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: {},
    provenance: [],
    ...overrides,
  };
}
