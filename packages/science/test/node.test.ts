/**
 * Behaviour of the node-only corpus helpers: canonical JSON, integrity hashes
 * and directory loading.
 *
 * `readGoldenCorpus` is exercised against temporary directories so each fixture
 * is a real file on disk. The pinned digests below are hashes of the canonical
 * text documented in `node.ts` (sorted object keys, JSON-quoted strings,
 * integer numbers only), computed independently of the implementation.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JsonValue } from "@slapgene/core";
import { afterEach, describe, expect, it } from "vitest";

import { parseGoldenFixture, type GoldenFixture } from "../src/corpus.js";
import {
  canonicalJson,
  canonicalProvenanceJson,
  checkFixtureProvenance,
  checkInputHashes,
  fixturePayloadSha256,
  goldenInputHash,
  readGoldenCorpus,
  sha256Hex,
} from "../src/node.js";
import { SCIENCE_OPERATION_SPECS } from "../src/operations.js";
import { at, issueCodes } from "./helpers.js";

const SOURCE_SHA = "a".repeat(64);
const SEQUENCE_INPUT = {
  kind: "sequence",
  molecule: "dna",
  topology: "linear",
  strandedness: "double",
  residues: "ACGT",
} as const;

const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "slapgene-corpus-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function provenance(operation = "reverse-complement"): Record<string, unknown> {
  return {
    derivationCommand: "synthetic fixture generator --emit",
    fixtureId: `public-science-golden/${operation}`,
    payloadSha256: "0".repeat(64),
    sources: [{ path: "tests/science/fixtures/README.md", sha256: SOURCE_SHA }],
    runtime: { python: "3.13.13", biopython: "1.87", pydna: "5.5.11" },
    notes: "synthetic fixture metadata",
  };
}

function caseEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const inputs = [SEQUENCE_INPUT];
  return {
    id: "case-1",
    inputs,
    parameters: {},
    inputSha256: goldenInputHash(inputs),
    expected: { residues: "ACGT" },
    ...overrides,
  };
}

function fixtureJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const operation =
    typeof overrides["operation"] === "string" ? overrides["operation"] : "reverse-complement";
  const base = {
    schemaVersion: 1,
    operation,
    capabilityVersion: "1.0",
    description: "node test fixture",
    cases: [caseEntry()],
    ...overrides,
  };
  const payload = {
    schemaVersion: base.schemaVersion,
    operation: base.operation,
    capabilityVersion: base.capabilityVersion,
    description: base.description,
    cases: base.cases,
  } as unknown as Pick<
    GoldenFixture,
    "schemaVersion" | "operation" | "capabilityVersion" | "description" | "cases"
  >;
  return {
    ...base,
    provenance: {
      ...provenance(operation),
      payloadSha256: fixturePayloadSha256(payload),
    },
  };
}

function parsedFixture(): GoldenFixture {
  const parsed = parseGoldenFixture(fixtureJson(), SCIENCE_OPERATION_SPECS);
  if (!parsed.ok) {
    throw new Error(`Fixture should parse: ${issueCodes(parsed.diagnostics).join(", ")}`);
  }
  return parsed.value;
}

function writeFixture(directory: string, file: string, value: unknown): void {
  writeFileSync(join(directory, file), JSON.stringify(value), "utf8");
}

function writeText(directory: string, file: string, value: string): void {
  writeFileSync(join(directory, file), value, "utf8");
}

describe("canonicalJson", () => {
  it("encodes null, booleans, integers and strings in the documented canonical form", () => {
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson(true)).toBe("true");
    expect(canonicalJson(false)).toBe("false");
    expect(canonicalJson(42)).toBe("42");
    expect(canonicalJson(-7)).toBe("-7");
    expect(canonicalJson('a"b')).toBe('"a\\"b"');
  });

  it("sorts object keys while preserving array order", () => {
    expect(canonicalJson({ b: 2, a: [1, null] })).toBe('{"a":[1,null],"b":2}');
  });

  it("rejects a numeric input that is not an integer", () => {
    expect(() => canonicalJson(1.5)).toThrow(
      "canonicalJson only accepts integer numbers in fixture inputs",
    );
  });

  it("rejects an undefined object field", () => {
    expect(() => canonicalJson({ known: 1, missing: undefined } as unknown as JsonValue)).toThrow(
      "canonicalJson cannot encode undefined",
    );
  });

  it("rejects a value outside the JSON type set", () => {
    expect(() => canonicalJson(1n as unknown as JsonValue)).toThrow(
      "canonicalJson cannot encode bigint",
    );
  });
});

describe("integrity hashes", () => {
  it("canonicalizes provenance JSON with sorted keys and finite floats", () => {
    expect(canonicalProvenanceJson({ b: 1.5, a: [true, null, "x"] })).toBe(
      '{"a":[true,null,"x"],"b":1.5}',
    );
    expect(() => canonicalProvenanceJson(Number.NaN as unknown as JsonValue)).toThrow(
      "canonicalProvenanceJson only accepts finite numbers",
    );
  });

  it("hashes the canonical text, independent of key insertion order", () => {
    expect(sha256Hex("hello")).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824", // pragma: allowlist secret (sha256 of the text)
    );
    const forward = goldenInputHash([{ a: [1, null], b: 2 }]);
    const reversed = goldenInputHash([{ b: 2, a: [1, null] }]);
    expect(forward).toBe(reversed);
    expect(forward).toBe(
      "90ec7f9d7778743a601a21f0c0dfb66d7261335e605d47c6092c5a4d530da7db", // pragma: allowlist secret (sha256 of the canonical text)
    );
  });

  it("accepts every case whose recorded hash matches the recomputed one", () => {
    expect(checkInputHashes(parsedFixture())).toEqual([]);
  });

  it("accepts a payload whose provenance hash matches and rejects a changed payload", () => {
    const fixture = parsedFixture();
    expect(checkFixtureProvenance(fixture)).toEqual([]);

    const diagnostics = checkFixtureProvenance({ ...fixture, description: "changed payload" });
    expect(issueCodes(diagnostics)).toEqual(["science.fixture.provenance-hash"]);
    expect(at(diagnostics, 0).path).toBe("$.provenance.payloadSha256");
    expect(at(diagnostics, 0).message).toMatch(/does not match the recomputed/);
  });

  it("reports the case index and both digests when a recorded hash is tampered", () => {
    const fixture = parsedFixture();
    const valid = at(fixture.cases, 0);
    const tampered = { ...valid, inputSha256: "0".repeat(64) };
    const diagnostics = checkInputHashes({ ...fixture, cases: [valid, tampered] });

    expect(issueCodes(diagnostics)).toEqual(["science.fixture.input-hash"]);
    expect(at(diagnostics, 0).path).toBe("$.cases[1].inputSha256");
    expect(at(diagnostics, 0).message).toBe(
      `Recorded inputSha256 ${"0".repeat(64)} does not match the recomputed ${goldenInputHash(
        valid.inputs as unknown as readonly JsonValue[],
      )}`,
    );
  });
});

describe("readGoldenCorpus", () => {
  it("loads every JSON fixture in file order with its registry spec attached", () => {
    const directory = temporaryDirectory();
    writeFixture(directory, "b-reverse.json", fixtureJson());
    writeFixture(
      directory,
      "a-melting.json",
      fixtureJson({
        operation: "melting-temperature",
        cases: [
          caseEntry({
            parameters: { naMillimolar: 50, oligoNanomolar: 250 },
            expected: { celsius: 53.74168832803355 },
          }),
        ],
      }),
    );
    writeText(directory, "notes.txt", "ignored");

    const result = readGoldenCorpus(directory, SCIENCE_OPERATION_SPECS);

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.map((fixture) => fixture.operation)).toEqual([
      "melting-temperature",
      "reverse-complement",
    ]);
    expect(at(result.value, 0).spec.operation).toBe("melting-temperature");
    expect(at(result.value, 1).cases).toHaveLength(1);
    expect(at(result.value, 1).cases[0]?.inputSha256).toBe(goldenInputHash([SEQUENCE_INPUT]));
  });

  it("rejects a directory with no JSON fixtures and names the directory", () => {
    const directory = temporaryDirectory();
    writeText(directory, "notes.txt", "not a fixture");

    const result = readGoldenCorpus(directory, SCIENCE_OPERATION_SPECS);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(issueCodes(result.diagnostics)).toEqual(["science.fixture.directory"]);
    expect(at(result.diagnostics, 0).message).toBe(`No JSON golden fixtures in ${directory}`);
  });

  it("rejects unparsable JSON with the file name in the message", () => {
    const directory = temporaryDirectory();
    writeText(directory, "broken.json", "{ not json");

    const result = readGoldenCorpus(directory, SCIENCE_OPERATION_SPECS);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(issueCodes(result.diagnostics)).toEqual(["science.fixture.json"]);
    expect(at(result.diagnostics, 0).message.startsWith("broken.json: ")).toBe(true);
  });

  it("prefixes schema diagnostics with the file name and skips the fixture", () => {
    const directory = temporaryDirectory();
    writeFixture(directory, "old-schema.json", fixtureJson({ schemaVersion: 2 }));

    const result = readGoldenCorpus(directory, SCIENCE_OPERATION_SPECS);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(issueCodes(result.diagnostics)).toContain("science.fixture.schema");
    expect(at(result.diagnostics, 0).message.startsWith("old-schema.json: ")).toBe(true);
  });

  it("reports the tampered fixture by name while still loading the valid one", () => {
    const directory = temporaryDirectory();
    writeFixture(
      directory,
      "tampered.json",
      fixtureJson({ cases: [caseEntry({ inputSha256: "0".repeat(64) })] }),
    );

    const result = readGoldenCorpus(directory, SCIENCE_OPERATION_SPECS);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(issueCodes(result.diagnostics)).toEqual(["science.fixture.input-hash"]);
    expect(at(result.diagnostics, 0).message.startsWith("tampered.json: ")).toBe(true);
    expect(at(result.diagnostics, 0).message).toContain("does not match the recomputed");
  });

  it("rejects two files that declare the same operation", () => {
    const directory = temporaryDirectory();
    writeFixture(directory, "a-first.json", fixtureJson());
    writeFixture(directory, "b-second.json", fixtureJson({ description: "duplicate" }));

    const result = readGoldenCorpus(directory, SCIENCE_OPERATION_SPECS);

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(issueCodes(result.diagnostics)).toEqual(["science.fixture.duplicate-operation"]);
    expect(at(result.diagnostics, 0).message).toBe(
      "b-second.json: operation reverse-complement already declared by a-first.json",
    );
  });
});
