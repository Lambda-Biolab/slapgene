/**
 * Node-only helpers for the golden corpus: file loading and hash integrity.
 *
 * Kept out of `index.ts` so a renderer/Electron consumer can import the contract
 * and verifier without pulling `node:fs` or `node:crypto` into its bundle.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  appendDiagnostic,
  type Diagnostic,
  type JsonValue,
  type ValidationResult,
} from "@slapgene/core";

import { parseGoldenFixture, type GoldenFixture, type GoldenSpecRegistry } from "./corpus.js";

/** Canonical JSON used for the committed `inputSha256` values. */
export function canonicalJson(value: JsonValue): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number": {
      if (!Number.isInteger(value)) {
        throw new Error("canonicalJson only accepts integer numbers in fixture inputs");
      }
      return String(value);
    }
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((entry) => canonicalJson(entry as JsonValue)).join(",")}]`;
      }
      const fields = Object.keys(value)
        .sort()
        .map((key) => {
          const entry = (value as { readonly [key: string]: JsonValue })[key];
          if (entry === undefined) {
            throw new Error("canonicalJson cannot encode undefined");
          }
          return `${JSON.stringify(key)}:${canonicalJson(entry)}`;
        });
      return `{${fields.join(",")}}`;
    }
    default:
      throw new Error(`canonicalJson cannot encode ${typeof value}`);
  }
}

/** Canonical JSON for provenance payloads, allowing finite non-integer numbers. */
export function canonicalProvenanceJson(value: JsonValue): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number": {
      if (!Number.isFinite(value)) {
        throw new Error("canonicalProvenanceJson only accepts finite numbers");
      }
      return JSON.stringify(value);
    }
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((entry) => canonicalProvenanceJson(entry as JsonValue)).join(",")}]`;
      }
      const fields = Object.keys(value)
        .sort()
        .map((key) => {
          const entry = (value as { readonly [key: string]: JsonValue | undefined })[key];
          if (entry === undefined) {
            throw new Error("canonicalProvenanceJson cannot encode undefined");
          }
          return `${JSON.stringify(key)}:${canonicalProvenanceJson(entry)}`;
        });
      return `{${fields.join(",")}}`;
    }
    default:
      throw new Error(`canonicalProvenanceJson cannot encode ${typeof value}`);
  }
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function fixturePayloadSha256(
  fixture: Pick<
    GoldenFixture,
    "schemaVersion" | "operation" | "capabilityVersion" | "description" | "cases"
  >,
): string {
  const payload = {
    schemaVersion: fixture.schemaVersion,
    operation: fixture.operation,
    capabilityVersion: fixture.capabilityVersion,
    description: fixture.description,
    cases: fixture.cases,
  };
  return sha256Hex(canonicalProvenanceJson(payload as unknown as JsonValue));
}

/** Recompute the payload digest and reject provenance that no longer matches it. */
export function checkFixtureProvenance(fixture: GoldenFixture): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const actual = fixturePayloadSha256(fixture);
  if (actual !== fixture.provenance.payloadSha256) {
    appendDiagnostic(
      diagnostics,
      "science.fixture.provenance-hash",
      "$.provenance.payloadSha256",
      `Recorded payloadSha256 ${fixture.provenance.payloadSha256} does not match the recomputed ${actual}`,
    );
  }
  return diagnostics;
}

export function goldenInputHash(inputs: readonly JsonValue[]): string {
  return sha256Hex(canonicalJson(inputs));
}

/** Recompute each case's input hash and reject tampered fixtures. */
export function checkInputHashes(fixture: GoldenFixture): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  fixture.cases.forEach((entry, index) => {
    const actual = goldenInputHash(entry.inputs);
    if (actual !== entry.inputSha256) {
      appendDiagnostic(
        diagnostics,
        "science.fixture.input-hash",
        `$.cases[${String(index)}].inputSha256`,
        `Recorded inputSha256 ${entry.inputSha256} does not match the recomputed ${actual}`,
      );
    }
  });
  return diagnostics;
}

function withFile(diagnostics: readonly Diagnostic[], file: string): readonly Diagnostic[] {
  return diagnostics.map((entry) => ({ ...entry, message: `${file}: ${entry.message}` }));
}

/**
 * Read every `*.json` fixture in `directory`, validate it, and verify hashes.
 * The directory is explicit so tests can point at temporary copies.
 */
export function readGoldenCorpus(
  directory: string,
  registry: GoldenSpecRegistry,
): ValidationResult<readonly GoldenFixture[]> {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort();
  const diagnostics: Diagnostic[] = [];
  if (files.length === 0) {
    appendDiagnostic(
      diagnostics,
      "science.fixture.directory",
      "$",
      `No JSON golden fixtures in ${directory}`,
    );
    return { ok: false, diagnostics };
  }

  const fixtures: GoldenFixture[] = [];
  const operations = new Map<string, string>();
  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(directory, file), "utf8")) as unknown;
    } catch (error: unknown) {
      appendDiagnostic(
        diagnostics,
        "science.fixture.json",
        "$",
        `${file}: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    const parsed = parseGoldenFixture(raw, registry);
    if (!parsed.ok) {
      diagnostics.push(...withFile(parsed.diagnostics, file));
      continue;
    }
    const previous = operations.get(parsed.value.operation);
    if (previous !== undefined) {
      appendDiagnostic(
        diagnostics,
        "science.fixture.duplicate-operation",
        "$.operation",
        `${file}: operation ${parsed.value.operation} already declared by ${previous}`,
      );
      continue;
    }
    operations.set(parsed.value.operation, file);
    diagnostics.push(...withFile(checkInputHashes(parsed.value), file));
    diagnostics.push(...withFile(checkFixtureProvenance(parsed.value), file));
    fixtures.push(parsed.value);
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }
  return { ok: true, value: fixtures };
}
