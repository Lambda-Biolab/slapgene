/**
 * Trace decoder evidence against the generated synthetic AB1/SCF fixtures.
 *
 * `tests/science/fixtures/traces/expectations.json` and the binary traces are
 * emitted by the public standard-library generator; no external trace bytes
 * are stored. The hashes below are recomputed by the test, so a changed fixture
 * or a changed decoder fails loudly. Malformed inputs are built in-test and
 * must produce named codes.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseAb1, parseScf, parseTrace, TraceParseError, type Trace } from "../src/trace.js";

interface ArrayExpectation {
  readonly length: number;
  readonly sha256: string;
  readonly min: number;
  readonly max: number;
  readonly head: readonly number[];
}

interface TraceExpectation {
  readonly file: string;
  readonly format: "abi" | "scf";
  readonly sha256: string;
  readonly name: string;
  readonly baseCalls: string;
  readonly sampleCount: number;
  readonly positions: ArrayExpectation & { readonly tail: readonly number[] };
  readonly quality: ArrayExpectation;
  readonly channels: Readonly<Record<"A" | "C" | "G" | "T", ArrayExpectation>>;
  readonly metadata: Readonly<Record<string, string>>;
}

interface TraceManifest {
  readonly schemaVersion: number;
  readonly fixtures: readonly TraceExpectation[];
}

const TRACE_DIR = fileURLToPath(
  new URL("../../../tests/science/fixtures/traces/", import.meta.url),
);
const PINNED_SOURCE_SHA256: Readonly<Record<string, string>> = {
  "synthetic-ab1.ab1": "25662c7e513e2379c7df074ff543e4b05cae4b8d2393cc6a661d8b4546907427",
  "synthetic-scf.scf": "0c76db7ea246eef5432340671d48ed076c18e93d637111aba91c3caf2d1751b0",
};
const MANIFEST = JSON.parse(
  readFileSync(join(TRACE_DIR, "expectations.json"), "utf8"),
) as TraceManifest;

function bytesOf(file: string): Uint8Array {
  return new Uint8Array(readFileSync(join(TRACE_DIR, file)));
}

function sha256Bytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function sha256Ints(values: readonly number[]): string {
  return createHash("sha256")
    .update([...values].map((value) => String(value)).join(","), "utf8")
    .digest("hex");
}

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(TraceParseError);
    expect((error as TraceParseError).code).toBe(code);
    return;
  }
  throw new Error(`Expected TraceParseError ${code}`);
}

function expectArray(values: readonly number[], expected: ArrayExpectation): void {
  expect(values.length).toBe(expected.length);
  expect(sha256Ints(values)).toBe(expected.sha256);
  if (values.length > 0) {
    expect(Math.min(...values)).toBe(expected.min);
    expect(Math.max(...values)).toBe(expected.max);
  }
  expect(values.slice(0, expected.head.length)).toEqual(expected.head);
}

function assertFixture(trace: Trace, expected: TraceExpectation): void {
  expect(trace.format).toBe(expected.format);
  expect(trace.name).toBe(expected.name);
  expect(trace.baseCalls).toBe(expected.baseCalls);
  expect(trace.sampleCount).toBe(expected.sampleCount);
  expect(trace.metadata).toEqual(expected.metadata);
  expectArray(trace.positions, expected.positions);
  expect(trace.positions.slice(-expected.positions.tail.length)).toEqual(expected.positions.tail);
  expectArray(trace.quality, expected.quality);
  for (const base of ["A", "C", "G", "T"] as const) {
    expectArray(trace.channels[base], expected.channels[base]);
  }
}

describe("trace fixture provenance", () => {
  it("uses the pinned generated fixtures and hashes them", () => {
    expect(MANIFEST.schemaVersion).toBe(1);
    expect(MANIFEST.fixtures).toHaveLength(2);
    for (const expected of MANIFEST.fixtures) {
      expect(sha256Bytes(bytesOf(expected.file))).toBe(expected.sha256);
      expect(expected.sha256).toBe(PINNED_SOURCE_SHA256[expected.file]);
    }
  });
});

describe("AB1 and SCF decoding against the pinned fixtures", () => {
  for (const expected of MANIFEST.fixtures) {
    it(`decodes ${expected.file}`, () => {
      const bytes = bytesOf(expected.file);
      const trace = parseTrace(bytes, { name: expected.name });
      assertFixture(trace, expected);
    });

    it(`decodes ${expected.file} through its direct reader`, () => {
      const bytes = bytesOf(expected.file);
      const trace =
        expected.format === "abi"
          ? parseAb1(bytes, { name: expected.name })
          : parseScf(bytes, { name: expected.name });
      assertFixture(trace, expected);
    });
  }

  it("derives the AB1 name from the sample name when no label is supplied", () => {
    const trace = parseAb1(bytesOf("synthetic-ab1.ab1"));
    expect(trace.name).toBe("synthetic-ab1");
    expect(trace.metadata.sampleName).toBe("synthetic-ab1");
  });
});

describe("named trace diagnostics", () => {
  it("rejects empty input", () => {
    expectCode(() => parseTrace(new Uint8Array()), "science.trace.empty-input");
  });

  it("rejects a magic too short to identify the format", () => {
    expectCode(
      () => parseTrace(Uint8Array.from([0x41, 0x42, 0x49])),
      "science.trace.truncated-header",
    );
  });

  it("rejects an unknown magic", () => {
    expectCode(
      () => parseTrace(Uint8Array.from([0x4e, 0x4f, 0x50, 0x45])),
      "science.trace.unknown-format",
    );
  });

  it("rejects a truncated ABIF header", () => {
    expectCode(
      () => parseAb1(Uint8Array.from([0x41, 0x42, 0x49, 0x46, 0x00])),
      "science.trace.truncated-header",
    );
  });

  it("rejects an ABIF directory outside the file", () => {
    expectCode(
      () => parseAb1(bytesOf("synthetic-ab1.ab1").slice(0, 100_000)),
      "science.trace.truncated-body",
    );
  });

  it("rejects an ABIF directory count above the cap", () => {
    const bytes = bytesOf("synthetic-ab1.ab1");
    const copy = new Uint8Array(bytes);
    new DataView(copy.buffer).setUint32(18, 100_001, false);
    expectCode(() => parseAb1(copy), "science.trace.size-limit");
  });

  it("rejects an ABIF file with no base-call tag", () => {
    const synthetic = new Uint8Array(59);
    const view = new DataView(synthetic.buffer);
    synthetic.set([0x41, 0x42, 0x49, 0x46], 0);
    view.setUint16(4, 101, false);
    synthetic.set([0x74, 0x64, 0x69, 0x72], 6);
    view.setUint32(10, 1, false);
    view.setUint16(14, 1023, false);
    view.setUint16(16, 28, false);
    view.setUint32(18, 1, false);
    view.setUint32(22, 28, false);
    view.setUint32(26, 30, false);
    synthetic.set([0x44, 0x55, 0x4d, 0x4d], 30);
    view.setUint32(34, 1, false);
    view.setUint16(38, 2, false);
    view.setUint16(40, 1, false);
    view.setUint32(42, 1, false);
    view.setUint32(46, 1, false);
    view.setUint32(50, 58, false);
    view.setUint32(54, 0, false);
    synthetic[58] = 0x41;
    expectCode(() => parseAb1(synthetic), "science.trace.missing-tag");
  });

  it("rejects ABIF peak positions that disagree with the base calls", () => {
    const bytes = bytesOf("synthetic-ab1.ab1");
    const copy = new Uint8Array(bytes);
    const view = new DataView(copy.buffer);
    const directoryCount = view.getUint32(18, false);
    const directoryOffset = view.getUint32(26, false);
    let plocOffset = -1;
    for (let index = 0; index < directoryCount; index += 1) {
      const entry = directoryOffset + index * 28;
      const tag = String.fromCharCode(
        copy[entry] as number,
        copy[entry + 1] as number,
        copy[entry + 2] as number,
        copy[entry + 3] as number,
      );
      const number = view.getUint32(entry + 4, false);
      if (tag === "PLOC" && number === 1) {
        plocOffset = entry;
        break;
      }
    }
    expect(plocOffset).toBeGreaterThanOrEqual(0);
    view.setUint32(plocOffset + 12, 1344, false);
    expectCode(() => parseAb1(copy), "science.trace.inconsistent-lengths");
  });

  it("rejects an SCF header shorter than 128 bytes", () => {
    const synthetic = new Uint8Array(64);
    synthetic.set([0x2e, 0x73, 0x63, 0x66], 0);
    expectCode(() => parseScf(synthetic), "science.trace.truncated-header");
  });

  it("rejects an SCF body outside the file", () => {
    expectCode(
      () => parseScf(bytesOf("synthetic-scf.scf").slice(0, 1_000)),
      "science.trace.truncated-body",
    );
  });

  it("rejects an SCF sample count above the cap", () => {
    const bytes = bytesOf("synthetic-scf.scf");
    const copy = new Uint8Array(bytes);
    new DataView(copy.buffer).setUint32(4, 5_000_001, false);
    expectCode(() => parseScf(copy), "science.trace.size-limit");
  });

  it("rejects an unsupported SCF version", () => {
    const bytes = bytesOf("synthetic-scf.scf");
    const copy = new Uint8Array(bytes);
    copy.set([0x31, 0x2e, 0x30, 0x30], 36);
    expectCode(() => parseScf(copy), "science.trace.unsupported-version");
  });
});
