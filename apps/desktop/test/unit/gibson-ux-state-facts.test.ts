/**
 * GU6: one preparation-facts projection for Vector, Fragment, Product and
 * dialog. Required inverse PCR stays required when the optional box is off,
 * direct rows are never listed as regions to amplify, and vector-free carries
 * no vector section or regeneration notice.
 */
import { describe, expect, it } from "vitest";
import type { VectorPreparationFacts } from "../../src/renderer/src/vector-preparation";
import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";
import { primerDialogSections } from "../../src/renderer/src/components/assembly/assembly-derivations";

const REGENERATION = {
  forward: {
    ok: true as const,
    target: {
      primer: "forward" as const,
      enzyme: "SmaI",
      label: "SmaI (1)",
      recognition: "CCCGGG",
      cutOffset: 3,
    },
  },
  reverse: {
    ok: true as const,
    target: {
      primer: "reverse" as const,
      enzyme: "SmaI",
      label: "SmaI (1)",
      recognition: "CCCGGG",
      cutOffset: 3,
    },
  },
};

function facts(overrides: Partial<VectorPreparationFacts> = {}): VectorPreparationFacts {
  return {
    preparation: { kind: "whole", topology: "circular" },
    mechanism: "none",
    removed: null,
    kept: [{ kind: "range", start: 0, end: 200 }],
    retainedLength: 200,
    junction: null,
    requiresPcr: false,
    cuts: [],
    digestEnds: [],
    sitePolicies: [],
    ...overrides,
  };
}

function row(key: string, name: string, sourceMode: "template" | "direct"): FragmentRow {
  return {
    rowKey: key,
    kind: "document",
    documentId: key,
    name,
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode,
    design: null,
  };
}

const ROWS = [row("r1", "Insert A", "template"), row("r2", "Insert B", "direct")];

const args = (overrides: Partial<Parameters<typeof primerDialogSections>[0]> = {}) => ({
  facts: facts(),
  vectorName: "pVector",
  amplifyVector: false,
  rows: ROWS,
  planned: [],
  selectionFor: () => null,
  regeneration: REGENERATION,
  ...overrides,
});

describe("GU6 dialog preparation sections", () => {
  it("names required inverse PCR even when extra amplification is unchecked", () => {
    // ARRANGE
    const input = args({
      facts: facts({
        preparation: { kind: "replace-region", removed: { kind: "range", start: 10, end: 30 } },
        mechanism: "pcr",
        requiresPcr: true,
        sitePolicies: [
          {
            enzyme: "SmaI",
            recognitionStart: 0,
            recognitionLength: 6,
            disposition: "regeneratable",
          },
        ],
      }),
      amplifyVector: false,
    });
    // ACT
    const sections = primerDialogSections(input);
    // ASSERT
    expect(sections.vectorAmplification).toBe("required");
    expect(sections.showVectorSection).toBe(true);
    expect(sections.amplificationRows.map((entry) => entry.name)).toEqual(["pVector", "Insert A"]);
    expect(sections.amplificationRows[0]?.region).toContain("inverse PCR");
    expect(sections.directRows.map((entry) => entry.name)).toEqual(["Insert B"]);
    expect(sections.showRegeneration).toBe(true);
  });

  it("keeps optional amplification optional and direct rows out of amplification", () => {
    // ARRANGE / ACT
    const unchecked = primerDialogSections(args());
    const checked = primerDialogSections(args({ amplifyVector: true }));
    // ASSERT
    expect(unchecked.vectorAmplification).toBe("optional");
    expect(checked.vectorAmplification).toBe("optional");
    expect(unchecked.directRows.map((entry) => entry.name)).toEqual(["pVector", "Insert B"]);
    expect(checked.amplificationRows.map((entry) => entry.name)).toEqual(["pVector", "Insert A"]);
    expect(checked.directRows.map((entry) => entry.name)).toEqual(["Insert B"]);
  });

  it("shows no vector section, vector row or regeneration notice for vector-free", () => {
    // ARRANGE / ACT
    const sections = primerDialogSections(args({ facts: null }));
    // ASSERT
    expect(sections.vectorAmplification).toBe("none");
    expect(sections.showVectorSection).toBe(false);
    expect(sections.showRegeneration).toBe(false);
    expect(sections.amplificationRows.map((entry) => entry.name)).toEqual(["Insert A"]);
    expect(sections.directRows.map((entry) => entry.name)).toEqual(["Insert B"]);
  });

  it("hides regeneration when no site policy can be regenerated", () => {
    // ARRANGE / ACT
    const sections = primerDialogSections(
      args({
        facts: facts({
          sitePolicies: [
            {
              enzyme: "EcoRI",
              recognitionStart: 4,
              recognitionLength: 6,
              disposition: "retained",
            },
          ],
        }),
      }),
    );
    // ASSERT
    expect(sections.showRegeneration).toBe(false);
  });
});
