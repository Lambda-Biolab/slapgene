/**
 * GP1 creation metadata: the requested annealing target and the achieved
 * per-primer Tm are recorded additively.
 *
 * The new keys appear only when a caller supplies them, so a History node
 * written before this field existed keeps its exact previous JSON shape.
 */
import { describe, expect, it } from "vitest";

import {
  gibsonCreation,
  gibsonPcrCreation,
  type GibsonCreationInput,
} from "../../src/renderer/src/assembly-model";

function input(overrides: Partial<GibsonCreationInput> = {}): GibsonCreationInput {
  return {
    vectorName: "pIB2",
    vectorLinearization: "restriction",
    enzyme: "SmaI",
    site: { label: "SmaI (691)", cut: 690 },
    vectorRegion: null,
    vectorPrimers: null,
    fragments: [
      {
        name: "pEGFP-1",
        orientation: "forward",
        region: { start: 96, end: 816, length: 720 },
        ampliconLength: 752,
        primers: {
          forward: { name: "fragment_2_forward", sequence: "ACGTACGT" },
          reverse: { name: "fragment_2_reverse", sequence: "TGCATGCA" },
        },
        overlaps: [{ length: 15, tmCelsius: 52 }],
      },
    ],
    productLength: 6270,
    ...overrides,
  };
}

describe("gibsonCreation records the annealing design additively", () => {
  it("writes the requested target, the achieved per-primer Tm and the best-effort flag", () => {
    const creation = gibsonCreation(
      input({
        fragments: [
          {
            name: "pEGFP-1",
            orientation: "forward",
            region: { start: 96, end: 816, length: 720 },
            ampliconLength: 752,
            targetTmCelsius: 56,
            bestEffort: false,
            primers: {
              forward: {
                name: "fragment_2_forward",
                sequence: "ACGTACGT",
                annealingTmCelsius: 57.5,
              },
              reverse: {
                name: "fragment_2_reverse",
                sequence: "TGCATGCA",
                annealingTmCelsius: 54.5,
              },
            },
            overlaps: [{ length: 15, tmCelsius: 52 }],
          },
        ],
      }),
    );
    const fragment = (creation.parameters["fragments"] as Record<string, unknown>[])[0];
    expect(fragment).toMatchObject({
      targetTmCelsius: 56,
      bestEffort: false,
      primers: {
        forward: {
          name: "fragment_2_forward",
          sequence: "ACGTACGT",
          annealingTmCelsius: 57.5,
        },
        reverse: {
          name: "fragment_2_reverse",
          sequence: "TGCATGCA",
          annealingTmCelsius: 54.5,
        },
      },
    });
    expect(creation.parameters["pcr"]).toMatchObject({
      template: "pEGFP-1",
      targetTmCelsius: 56,
      bestEffort: false,
      primers: {
        forward: { annealingTmCelsius: 57.5 },
        reverse: { annealingTmCelsius: 54.5 },
      },
    });
  });

  it("keeps the pre-GP1 shape when no design facts are supplied", () => {
    const creation = gibsonCreation(input());
    const fragment = (creation.parameters["fragments"] as Record<string, unknown>[])[0];
    expect(fragment).not.toHaveProperty("targetTmCelsius");
    expect(fragment).not.toHaveProperty("bestEffort");
    expect(fragment?.["primers"]).toEqual({
      forward: { name: "fragment_2_forward", sequence: "ACGTACGT" },
      reverse: { name: "fragment_2_reverse", sequence: "TGCATGCA" },
    });
    expect(creation.parameters["pcr"]).not.toHaveProperty("targetTmCelsius");
    expect(creation.parameters["pcr"]).not.toHaveProperty("bestEffort");
  });

  it("records the vector PCR target and achieved Tm under the vector's pcr entry", () => {
    const creation = gibsonCreation(
      input({
        vectorPrimers: {
          forward: { name: "vector_forward", sequence: "AAAACCCC", annealingTmCelsius: 61 },
          reverse: { name: "vector_reverse", sequence: "GGGGTTTT", annealingTmCelsius: 63 },
          ampliconLength: 1737,
          targetTmCelsius: 64,
          bestEffort: true,
        },
      }),
    );
    expect(creation.parameters["vector"]).toMatchObject({
      pcr: {
        length: 1737,
        targetTmCelsius: 64,
        bestEffort: true,
        primers: {
          forward: { annealingTmCelsius: 61 },
          reverse: { annealingTmCelsius: 63 },
        },
      },
    });
  });
});

describe("gibsonPcrCreation records the annealing design additively", () => {
  it("writes the requested target, achieved Tm and best-effort flag", () => {
    const creation = gibsonPcrCreation({
      sourceDocumentId: "doc-insert",
      templateName: "CAGA12-Luc2 (synthetic stand-in)",
      region: { start: 300, end: 1950 },
      pair: {
        forward: { name: "insert_forward", sequence: "ACGTACGT", annealingTmCelsius: 57.5 },
        reverse: { name: "insert_reverse", sequence: "TGCATGCA", annealingTmCelsius: 54.5 },
      },
      ampliconLength: 1690,
      targetTmCelsius: 56,
      bestEffort: false,
    });
    expect(creation.parameters).toMatchObject({
      targetTmCelsius: 56,
      bestEffort: false,
      primers: {
        forward: { name: "insert_forward", annealingTmCelsius: 57.5 },
        reverse: { name: "insert_reverse", annealingTmCelsius: 54.5 },
      },
    });
  });

  it("keeps the pre-GP1 shape when no design facts are supplied", () => {
    const creation = gibsonPcrCreation({
      sourceDocumentId: "doc-insert",
      templateName: "CAGA12-Luc2 (synthetic stand-in)",
      region: { start: 300, end: 1950 },
      pair: {
        forward: { name: "insert_forward", sequence: "ACGTACGT" },
        reverse: { name: "insert_reverse", sequence: "TGCATGCA" },
      },
      ampliconLength: 1690,
    });
    expect(creation.parameters).not.toHaveProperty("targetTmCelsius");
    expect(creation.parameters).not.toHaveProperty("bestEffort");
    expect(creation.parameters["primers"]).toEqual({
      forward: { name: "insert_forward", sequence: "ACGTACGT" },
      reverse: { name: "insert_reverse", sequence: "TGCATGCA" },
    });
  });
});
