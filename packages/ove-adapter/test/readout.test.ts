import type { MoleculeDocument } from "@slapgene/core";
import { parseMoleculeDocument } from "@slapgene/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { selectionReadout } from "../src/readout.js";

function loadFixture(): MoleculeDocument {
  const raw: unknown = JSON.parse(
    readFileSync(
      new URL("../../core/test/fixtures/annotated-circular.document.json", import.meta.url),
      "utf8",
    ),
  );
  const parsed = parseMoleculeDocument(raw);
  if (!parsed.ok) {
    throw new Error(`fixture failed core validation: ${JSON.stringify(parsed.diagnostics)}`);
  }
  return parsed.value;
}

describe("core selection read-out", () => {
  it("reports no selection without inventing a caret", () => {
    const readout = selectionReadout(loadFixture(), { spans: [], caret: null });
    expect(readout).toMatchObject({
      kind: "none",
      start: null,
      end: null,
      length: 0,
      gcPercent: null,
      tmCelsius: null,
      caret: null,
      label: "No Selection",
    });
  });

  it("reports a caret in 1-based display coordinates", () => {
    const readout = selectionReadout(loadFixture(), { spans: [], caret: 4 });
    expect(readout.kind).toBe("caret");
    expect(readout.caret).toBe(4);
    expect(readout.length).toBe(0);
    expect(readout.gcPercent).toBeNull();
    expect(readout.tmCelsius).toBeNull();
    expect(readout.label).toBe("Caret 5 = 0 bp");
  });

  it("derives a range, length and GC percentage from core residues", () => {
    const readout = selectionReadout(loadFixture(), {
      spans: [{ kind: "range", start: 10, end: 20 }],
      caret: null,
    });
    expect(readout).toEqual({
      kind: "range",
      start: 10,
      end: 20,
      length: 10,
      gcPercent: 50,
      tmCelsius: 30.61740314368285,
      caret: null,
      spans: [{ start: 10, end: 20 }],
      label: "11..20 = 10 bp [50.0% GC] · Tm = 30.6 °C",
    });
  });

  it("labels a wrapped selection by its explicit members", () => {
    const readout = selectionReadout(loadFixture(), {
      spans: [
        { kind: "range", start: 181, end: 240 },
        { kind: "range", start: 0, end: 59 },
      ],
      caret: null,
    });
    expect(readout.kind).toBe("wrapped");
    expect(readout.start).toBe(181);
    expect(readout.end).toBe(59);
    expect(readout.length).toBe(118);
    expect(readout.tmCelsius).toBeNull();
    expect(readout.spans).toEqual([
      { start: 181, end: 240 },
      { start: 0, end: 59 },
    ]);
    expect(readout.label).toMatch(/^Wrapped 182\.\.240 \+ 1\.\.59 = 118 bp \[\d+\.\d% GC\]$/u);
  });

  it("renders one residue without a range dash", () => {
    const readout = selectionReadout(loadFixture(), {
      spans: [{ kind: "range", start: 0, end: 1 }],
      caret: null,
    });
    expect(readout.length).toBe(1);
    expect(readout.label).toMatch(/^1 = 1 bp \[\d+\.\d% GC\]$/u);
  });
});
