import { describe, expect, it } from "vitest";

import type { JsonValue } from "@slapgene/core";

import { parseGoldenFixture } from "../src/corpus.js";
import { goldenInputHash } from "../src/node.js";
import { SCIENCE_OPERATION_SPECS } from "../src/operations.js";
import { at, array, expectValid, issueCodes, record } from "./helpers.js";

const SOURCE_SHA = "a".repeat(64);
const PAYLOAD_SHA = "b".repeat(64);

function provenance(): Record<string, unknown> {
  return {
    derivationCommand: "synthetic-fixture --emit",
    fixtureId: "public-science-golden/reverse-complement",
    payloadSha256: PAYLOAD_SHA,
    sources: [{ path: "synthetic/fixture-source.txt", sha256: SOURCE_SHA }],
    runtime: {
      python: "0.0.0-synthetic",
      biopython: "0.0.0-synthetic",
      pydna: "0.0.0-synthetic",
    },
    notes: "synthetic fixture metadata",
  };
}

function sequenceInput(residues = "ACGT"): Record<string, unknown> {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function caseEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const inputs = [sequenceInput()];
  return {
    id: "case-1",
    inputs,
    parameters: {},
    inputSha256: goldenInputHash(inputs as unknown as readonly JsonValue[]),
    expected: { residues: "ACGT" },
    ...overrides,
  };
}

function fixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    operation: "reverse-complement",
    capabilityVersion: "1.0",
    description: "test fixture",
    provenance: provenance(),
    cases: [caseEntry()],
    ...overrides,
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function diagnosticsOf(value: unknown): readonly string[] {
  const parsed = parseGoldenFixture(value, SCIENCE_OPERATION_SPECS);
  return parsed.ok ? [] : issueCodes(parsed.diagnostics);
}

describe("golden fixture schema", () => {
  it("accepts a well-formed fixture and attaches the registry spec", () => {
    const parsed = expectValid(parseGoldenFixture(fixture(), SCIENCE_OPERATION_SPECS));

    expect(parsed.operation).toBe("reverse-complement");
    expect(parsed.capabilityVersion).toBe("1.0");
    expect(parsed.spec).toBe(at(SCIENCE_OPERATION_SPECS, 0));
    expect(parsed.cases).toHaveLength(1);
    expect(at(parsed.cases, 0).inputSha256).toBe(
      goldenInputHash([sequenceInput()] as unknown as readonly JsonValue[]),
    );
  });

  it("rejects a schema version other than 1", () => {
    expect(diagnosticsOf(fixture({ schemaVersion: 2 }))).toContain("science.fixture.schema");
  });

  it("rejects an unknown operation", () => {
    expect(diagnosticsOf(fixture({ operation: "splice-plasmid" }))).toContain(
      "science.fixture.operation",
    );
  });

  it("rejects a capability version that differs from the registry", () => {
    expect(diagnosticsOf(fixture({ capabilityVersion: "2.0" }))).toContain(
      "science.fixture.capability-version",
    );
  });

  it("rejects incomplete provenance", () => {
    const broken = fixture();
    const provenanceValue = record(broken["provenance"]);
    delete provenanceValue["payloadSha256"];
    expect(diagnosticsOf(broken)).toContain("science.fixture.provenance");
  });

  it("rejects a fixture id that does not match the operation", () => {
    const broken = fixture();
    record(broken["provenance"])["fixtureId"] = "public-science-golden/other-operation";
    expect(diagnosticsOf(broken)).toContain("science.fixture.provenance");
  });

  it("rejects a provenance payload hash that is not a sha256", () => {
    const broken = fixture();
    record(broken["provenance"])["payloadSha256"] = "not-a-hash";
    expect(diagnosticsOf(broken)).toContain("science.fixture.provenance");
  });

  it("rejects a provenance source hash that is not a sha256", () => {
    const broken = fixture();
    const provenanceValue = record(broken["provenance"]);
    record(array(provenanceValue["sources"])[0])["sha256"] = "not-a-hash";
    expect(diagnosticsOf(broken)).toContain("science.fixture.provenance");
  });

  it("rejects an unknown top-level key", () => {
    expect(diagnosticsOf(fixture({ tolerance: "universal-1e-9" }))).toContain(
      "science.fixture.schema",
    );
  });

  it("rejects an empty case list", () => {
    expect(diagnosticsOf(fixture({ cases: [] }))).toContain("science.fixture.case");
  });

  it("rejects duplicate case ids", () => {
    const broken = fixture();
    const cases = array(broken["cases"]);
    cases.push(clone(at(cases, 0)));
    expect(diagnosticsOf(broken)).toContain("science.fixture.case");
  });

  it("rejects a malformed input hash", () => {
    const broken = fixture({ cases: [caseEntry({ inputSha256: "deadbeef" })] });
    expect(diagnosticsOf(broken)).toContain("science.fixture.case");
  });

  it("rejects residues outside the core IUPAC alphabet", () => {
    const broken = fixture({
      cases: [caseEntry({ inputs: [sequenceInput("ACGTX")] })],
    });
    expect(diagnosticsOf(broken)).toContain("science.invalid-residues");
  });

  it("rejects parameters outside the operation contract", () => {
    const broken = fixture({
      cases: [caseEntry({ parameters: { frame: 0 } })],
    });
    expect(diagnosticsOf(broken)).toContain("science.fixture.case");
  });

  it("rejects a numeric expectation without a declared tolerance", () => {
    const broken = fixture({
      operation: "restriction-digest",
      cases: [
        caseEntry({
          inputs: [sequenceInput("GAATTC")],
          parameters: {
            enzymes: [{ name: "EcoRI", site: "GAATTC", cutFwd: 1, cutRev: 5, overhang: "5'" }],
          },
          expected: {
            sites: [{ enzyme: "EcoRI", position: 0, strand: 1, cut: 1, offset: 2 }],
            fragments: [],
          },
        }),
      ],
    });
    const codes = diagnosticsOf(broken);
    expect(codes).toContain("science.fixture.tolerance-missing");
    expect(codes).toContain("science.fixture.case");
  });

  it("rejects a non-JSON expected value", () => {
    const broken = fixture();
    const cases = array(broken["cases"]);
    record(at(cases, 0))["expected"] = { residues: Number.NaN };
    expect(diagnosticsOf(broken)).toContain("science.fixture.json");
  });

  it("rejects an operation whose expected shape belongs to another operation", () => {
    const broken = fixture({ cases: [caseEntry({ expected: { product: "ACGT" } })] });
    expect(diagnosticsOf(broken)).toContain("science.fixture.case");
  });
});
