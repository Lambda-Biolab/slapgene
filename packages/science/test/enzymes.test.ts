/**
 * The default open enzyme catalog is small, sourced and legacy-checked.
 *
 * These tests guard the curated default: every entry must carry provenance, the
 * default must stay a small hand-audited set, and every shipped definition must
 * appear in a legacy-derived golden fixture with identical fields.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { OPEN_ENZYME_CATALOG, openEnzymeDefinitions } from "../src/enzymes.js";
import { readGoldenCorpus } from "../src/node.js";
import { SCIENCE_OPERATION_SPECS } from "../src/operations.js";
import { array, expectValid, record } from "./helpers.js";

const FIXTURE_DIR = fileURLToPath(
  new URL("../../../tests/science/fixtures/golden", import.meta.url),
);

function loadCorpus() {
  return expectValid(readGoldenCorpus(FIXTURE_DIR, SCIENCE_OPERATION_SPECS));
}

function enzymesOf(operation: string, caseId: string): readonly unknown[] {
  const fixture = loadCorpus().find((entry) => entry.operation === operation);
  if (fixture === undefined) {
    throw new Error(`no ${operation} fixture`);
  }
  const goldenCase = fixture.cases.find((entry) => entry.id === caseId);
  if (goldenCase === undefined) {
    throw new Error(`no ${operation}/${caseId} case`);
  }
  return array(record(goldenCase.parameters)["enzymes"]);
}

describe("open enzyme catalog", () => {
  it("ships a small set with per-entry provenance", () => {
    expect(OPEN_ENZYME_CATALOG.length).toBeGreaterThan(0);
    expect(OPEN_ENZYME_CATALOG.length).toBeLessThan(32);

    const names = OPEN_ENZYME_CATALOG.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);

    for (const entry of OPEN_ENZYME_CATALOG) {
      expect(entry.provenance.source.length).toBeGreaterThan(0);
      expect(entry.provenance.license.length).toBeGreaterThan(0);
      expect(entry.provenance.reference.length).toBeGreaterThan(0);
      expect(entry.site).toMatch(/^[ACGTRYSWKMBDHVN]+$/);
      expect(entry.cutFwd).toBeGreaterThanOrEqual(0);
      expect(entry.cutRev).toBeGreaterThanOrEqual(0);
      expect(["5'", "3'", "blunt"]).toContain(entry.overhang);
    }
  });

  it("keeps the curated default separate from the full generated catalogue", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../src/enzymes.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toMatch(/AllEnzymes/);
    expect(source).not.toMatch(/load_rebase_enzymes/);
    expect(source).not.toMatch(/rebase_bridge/);
    expect(OPEN_ENZYME_CATALOG.length).toBeLessThan(32);
  });

  it("pins every shipped definition to a legacy-derived fixture", () => {
    const common = enzymesOf("restriction-digest", "annotated-fixture-common-enzyme-set");
    const mixed = enzymesOf("enzyme-site-search", "linear-mixed-enzymes-only-dam-blocked-cuts");
    const dcm = enzymesOf("enzyme-site-search", "linear-dcm-blocked-ecorii-site");

    expect(common).toEqual(openEnzymeDefinitions().slice(0, 14));
    const definitions = openEnzymeDefinitions();
    expect(mixed).toEqual([
      definitions.find((entry) => entry.name === "MboI"),
      definitions.find((entry) => entry.name === "EcoRI"),
    ]);
    expect(dcm).toEqual([definitions.find((entry) => entry.name === "EcoRII")]);

    const fixtureNames = new Set<unknown>([
      ...common.map((entry) => record(entry)["name"]),
      ...mixed.map((entry) => record(entry)["name"]),
      ...dcm.map((entry) => record(entry)["name"]),
    ]);
    for (const entry of OPEN_ENZYME_CATALOG) {
      expect(fixtureNames.has(entry.name), `${entry.name} has no legacy fixture`).toBe(true);
    }
  });
});
