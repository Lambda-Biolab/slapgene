import { describe, expect, it } from "vitest";

import type { JsonValue } from "@slapgene/core";

import type { GoldenFixture, GoldenFixtureCase } from "../src/corpus.js";
import type { ScienceOperationSpec } from "../src/contract.js";
import {
  meltingTemperatureSpec,
  restrictionDigestSpec,
  reverseComplementSpec,
} from "../src/operations.js";
import { verifyGoldenCorpus } from "../src/verify.js";
import { at, engineFromCorpus, record } from "./helpers.js";

function sequenceInput(residues: string): GoldenFixtureCase["inputs"] {
  return [
    {
      kind: "sequence",
      molecule: "dna",
      topology: "linear",
      strandedness: "double",
      residues,
    },
  ];
}

function caseOf(
  id: string,
  parameters: JsonValue,
  expected: JsonValue,
  residues = "GAATTC",
): GoldenFixtureCase {
  return {
    id,
    inputs: sequenceInput(residues),
    parameters: parameters as GoldenFixtureCase["parameters"],
    expected,
    inputSha256: "0".repeat(64),
  };
}

function fixtureOf(spec: ScienceOperationSpec, cases: readonly GoldenFixtureCase[]): GoldenFixture {
  return {
    schemaVersion: 1,
    operation: spec.operation,
    capabilityVersion: spec.version,
    description: "harness fixture",
    provenance: {
      derivationCommand: "test",
      fixtureId: `public-science-golden/${spec.operation}`,
      payloadSha256: "0".repeat(64),
      sources: [{ path: "test", sha256: "0".repeat(64) }],
      runtime: { python: "test", biopython: "test", pydna: "test" },
      notes: "test",
    },
    cases,
    spec,
  };
}

function tmCorpus(): readonly GoldenFixture[] {
  return [
    fixtureOf(meltingTemperatureSpec, [
      caseOf(
        "m13-forward",
        { naMillimolar: 50, oligoNanomolar: 250 },
        { celsius: 53.74168832803355 },
        "GTAAAACGACGGCCAGT",
      ),
    ]),
  ];
}

function restrictionCorpus(): readonly GoldenFixture[] {
  return [
    fixtureOf(restrictionDigestSpec, [
      caseOf(
        "ecori-only",
        {
          enzymes: [{ name: "EcoRI", site: "GAATTC", cutFwd: 1, cutRev: 5, overhang: "5'" }],
        },
        {
          sites: [{ enzyme: "EcoRI", position: 0, strand: 1, cut: 1 }],
          fragments: [{ start: 0, end: 6, length: 6, residues: "GAATTC" }],
        },
      ),
    ]),
  ];
}

function celsiusOf(expected: JsonValue): number {
  return record(expected)["celsius"] as number;
}

describe("golden verifier", () => {
  it("accepts an engine whose outputs match every golden case", async () => {
    const corpus = [...tmCorpus(), ...restrictionCorpus()];

    const report = await verifyGoldenCorpus(engineFromCorpus(corpus), corpus);

    expect(report.ok).toBe(true);
    expect(report.checked).toBe(2);
    expect(report.failures).toEqual([]);
  });

  it("accepts a floating-point difference inside the declared absolute tolerance", async () => {
    const corpus = tmCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, (_operation, _caseId, expected) => ({
        celsius: celsiusOf(expected) + 5e-7,
      })),
      corpus,
    );

    expect(report.ok).toBe(true);
  });

  it("rejects a floating-point difference beyond the declared tolerance", async () => {
    const corpus = tmCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, (_operation, _caseId, expected) => ({
        celsius: celsiusOf(expected) + 1e-3,
      })),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(report.failures).toHaveLength(1);
    expect(at(report.failures, 0).path).toBe("$.celsius");
  });

  it("requires exact equality for integer coordinates", async () => {
    const corpus = restrictionCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, (_operation, _caseId, expected) => {
        const value = record(expected);
        const fragment = record(at(value["fragments"] as readonly JsonValue[], 0));
        return {
          sites: value["sites"] as JsonValue,
          fragments: [{ ...fragment, length: (fragment["length"] as number) + 1 }],
        };
      }),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$.fragments[].length");
  });

  it("rejects a string mismatch and a missing object key", async () => {
    const corpus = restrictionCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, (_operation, _caseId, expected) => ({
        sites: record(expected)["sites"] as JsonValue,
        fragments: [{ start: 0, end: 6, length: 6 }],
      })),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(report.failures.some((failure) => failure.path === "$.fragments[]")).toBe(true);
  });

  it("refuses to compare a numeric expectation that has no tolerance rule", async () => {
    const corpus = [
      fixtureOf(reverseComplementSpec, [
        caseOf("no-tolerance", {}, { residues: "GAATTC", unexplained: 1 }),
      ]),
    ];

    const report = await verifyGoldenCorpus(engineFromCorpus(corpus), corpus);

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).message).toContain("No tolerance rule exists");
  });

  it("reports an engine error result instead of treating it as a pass", async () => {
    const corpus = tmCorpus();

    const report = await verifyGoldenCorpus(
      {
        id: "failing",
        version: "test",
        capabilities: () => [],
        run: async () => ({
          status: "error",
          schemaVersion: 1,
          requestId: "ignored",
          reason: "failed",
          diagnostics: [
            { code: "science.handler-failed", path: "$", message: "boom", severity: "error" },
          ],
        }),
      },
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).message).toContain("failed");
  });

  it("rejects a result whose output kind belongs to a different operation", async () => {
    const corpus = tmCorpus();

    const report = await verifyGoldenCorpus(
      {
        id: "wrong-kind",
        version: "test",
        capabilities: () => [],
        run: async (request) => ({
          status: "ok",
          schemaVersion: 1,
          requestId: request.requestId,
          outputs: [{ kind: "sequence", value: { celsius: 1 } }],
          diagnostics: [],
        }),
      },
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$.outputs[0].kind");
  });
});

function errorCase(
  id: string,
  reason: "invalid-request" | "failed",
  code: string,
): GoldenFixtureCase {
  return {
    id,
    inputs: sequenceInput("GAATTC"),
    parameters: {},
    expectedError: { reason, code, legacyDetail: "legacy rejection" },
    inputSha256: "0".repeat(64),
  };
}

function valueCase(id: string, expected: JsonValue): GoldenFixtureCase {
  return {
    id,
    inputs: sequenceInput("GAATTC"),
    parameters: {},
    expected,
    inputSha256: "0".repeat(64),
  };
}

describe("golden verifier shape refusals", () => {
  it("reports a non-numeric value where the contract declares a tolerance", async () => {
    const corpus = tmCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, () => ({ celsius: "hot" })),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$.celsius");
    expect(at(report.failures, 0).message).toBe('Expected a finite number, received "hot"');
  });

  it("reports a primitive value that differs from the expectation", async () => {
    const corpus = [
      fixtureOf(reverseComplementSpec, [valueCase("mismatch", { residues: "GAATTC" })]),
    ];

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, () => ({ residues: "TTTTTT" })),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$.residues");
    expect(at(report.failures, 0).message).toBe('Expected "GAATTC", received "TTTTTT"');
  });

  it("reports an array expectation that received a non-array", async () => {
    const corpus = restrictionCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, (_operation, _caseId, expected) => ({
        sites: 0,
        fragments: record(expected)["fragments"] as JsonValue,
      })),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$.sites");
    expect(at(report.failures, 0).message).toBe("Expected an array, received 0");
  });

  it("reports an array whose element count differs", async () => {
    const corpus = restrictionCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, (_operation, _caseId, expected) => ({
        sites: [],
        fragments: record(expected)["fragments"] as JsonValue,
      })),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$.sites");
    expect(at(report.failures, 0).message).toBe("Expected 1 elements, received 0");
  });

  it("reports an object expectation that received a primitive", async () => {
    const corpus = tmCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, () => 42),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$");
    expect(at(report.failures, 0).message).toBe("Expected an object, received 42");
  });

  it("reports a key that is present but undefined instead of crashing", async () => {
    const corpus = tmCorpus();

    const report = await verifyGoldenCorpus(
      engineFromCorpus(corpus, () => ({ celsius: undefined }) as unknown as JsonValue),
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$.celsius");
    expect(at(report.failures, 0).message).toBe("Missing key after structural comparison");
  });

  it("reports a case that declares neither an expected value nor an error", async () => {
    const corpus = [
      fixtureOf(reverseComplementSpec, [
        {
          id: "bare",
          inputs: sequenceInput("GAATTC"),
          parameters: {},
          inputSha256: "0".repeat(64),
        },
      ]),
    ];

    const report = await verifyGoldenCorpus(engineFromCorpus(corpus), corpus);

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$");
    expect(at(report.failures, 0).message).toBe(
      "Golden case has neither expected nor expectedError",
    );
  });

  it("reports a successful run that returned more than one output", async () => {
    const corpus = tmCorpus();

    const report = await verifyGoldenCorpus(
      {
        id: "many-outputs",
        version: "test",
        capabilities: () => [],
        run: async (request) => ({
          status: "ok",
          schemaVersion: 1,
          requestId: request.requestId,
          outputs: [
            { kind: "melting-temperature", value: { celsius: 1 } },
            { kind: "melting-temperature", value: { celsius: 2 } },
          ],
          diagnostics: [],
        }),
      },
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$.outputs");
    expect(at(report.failures, 0).message).toBe("Expected exactly one output, received 2");
  });
});

describe("golden verifier expected rejections", () => {
  it("accepts a rejection whose reason and diagnostic code match", async () => {
    const corpus = [
      fixtureOf(reverseComplementSpec, [
        errorCase("rejected", "invalid-request", "science.invalid-residues"),
      ]),
    ];

    const report = await verifyGoldenCorpus(engineFromCorpus(corpus), corpus);

    expect(report.ok).toBe(true);
    expect(report.checked).toBe(1);
    expect(report.failures).toEqual([]);
  });

  it("reports a successful result where the corpus expects a rejection", async () => {
    const corpus = [
      fixtureOf(reverseComplementSpec, [
        errorCase("needs-error", "invalid-request", "science.invalid-residues"),
      ]),
    ];

    const report = await verifyGoldenCorpus(
      {
        id: "unexpected-success",
        version: "test",
        capabilities: () => [],
        run: async (request) => ({
          status: "ok",
          schemaVersion: 1,
          requestId: request.requestId,
          outputs: [{ kind: "sequence", value: { residues: "GAATTC" } }],
          diagnostics: [],
        }),
      },
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(at(report.failures, 0).path).toBe("$");
    expect(at(report.failures, 0).message).toBe(
      "Expected a invalid-request rejection (science.invalid-residues), received a successful result",
    );
  });

  it("reports a differing rejection reason and a missing diagnostic code", async () => {
    const corpus = [
      fixtureOf(reverseComplementSpec, [
        errorCase("wrong-rejection", "invalid-request", "science.invalid-residues"),
      ]),
    ];

    const report = await verifyGoldenCorpus(
      {
        id: "wrong-rejection",
        version: "test",
        capabilities: () => [],
        run: async () => ({
          status: "error",
          schemaVersion: 1,
          requestId: "ignored",
          reason: "failed",
          diagnostics: [
            { code: "science.handler-failed", path: "$", message: "boom", severity: "error" },
          ],
        }),
      },
      corpus,
    );

    expect(report.ok).toBe(false);
    expect(report.failures.map((failure) => failure.path)).toEqual(["$.reason", "$.diagnostics"]);
    expect(at(report.failures, 0).message).toBe("Expected reason invalid-request, received failed");
    expect(at(report.failures, 1).message).toBe(
      "Expected diagnostic code science.invalid-residues, received science.handler-failed",
    );
  });
});
