/**
 * VF06L: two distinct fragment rows may share a display name.
 *
 * Occurrence identity already keys annotations, primers, junctions and
 * provenance; these pure model assertions pin the minimal display-only
 * disambiguator (`Name (#1)`, `Name (#2)`) that keeps History, junction,
 * callout and annotation labels readable when names collide, while preserving
 * unique-name output.
 */
import { describe, expect, it } from "vitest";

import {
  defaultAssemblyProductName,
  disambiguatedDisplayNames,
  gibsonCreation,
  gibsonJunctionCallouts,
  type AssemblyPrimerPairView,
} from "../../src/renderer/src/assembly-model";
import { compositionText } from "../../src/renderer/src/components/assembly/assembly-helpers";

function pair(forwardTail: string, reverseTail: string): AssemblyPrimerPairView {
  return {
    forward: {
      name: "f",
      sequence: forwardTail,
      bindingRegion: "",
      tail: forwardTail,
      siteExtension: "",
      overlapLength: forwardTail.length,
      tmCelsius: 60,
      overlapTmCelsius: 70,
      gcPercent: 50,
      bindingStart: 0,
      bindingEnd: 0,
    },
    reverse: {
      name: "r",
      sequence: reverseTail,
      bindingRegion: "",
      tail: reverseTail,
      siteExtension: "",
      overlapLength: reverseTail.length,
      tmCelsius: 60,
      overlapTmCelsius: 70,
      gcPercent: 50,
      bindingStart: 0,
      bindingEnd: 0,
    },
  };
}

describe("duplicate fragment display names", () => {
  it("suffixes only colliding names with a 1-based occurrence", () => {
    expect(disambiguatedDisplayNames(["Vector", "Insert", "Insert"])).toEqual([
      "Vector",
      "Insert (#1)",
      "Insert (#2)",
    ]);
    expect(disambiguatedDisplayNames(["A", "B", "C"])).toEqual(["A", "B", "C"]);
  });

  it("disambiguates the default product name only when names collide", () => {
    expect(defaultAssemblyProductName("gibson", ["Insert", "Insert"])).toBe(
      "Gibson Assembly of Insert (#1) + Insert (#2)",
    );
    expect(defaultAssemblyProductName("gibson", ["Backbone", "Insert"])).toBe(
      "Gibson Assembly of Backbone + Insert",
    );
  });

  it("disambiguates junction callout part names when names collide", () => {
    const callouts = gibsonJunctionCallouts([
      { name: "Vector", pair: null },
      { name: "Insert", pair: pair("A".repeat(40), "C".repeat(40)) },
      { name: "Insert", pair: pair("A".repeat(40), "C".repeat(40)) },
    ]);
    expect(callouts.map((callout) => `${callout.partName}:${callout.side}`)).toEqual([
      "Insert (#1):forward",
      "Insert (#2):forward",
      "Insert (#2):reverse",
    ]);
    expect(
      gibsonJunctionCallouts([
        { name: "Vector", pair: null },
        { name: "Insert", pair: pair("A".repeat(40), "C".repeat(40)) },
      ]).map((callout) => `${callout.partName}:${callout.side}`),
    ).toEqual(["Insert:forward", "Insert:reverse"]);
  });

  it("disambiguates composition text only when names collide", () => {
    expect(
      compositionText([
        { name: "Vector", orientation: "+" },
        { name: "Insert", orientation: "+" },
        { name: "Insert", orientation: "+" },
      ]),
    ).toBe("Vector (forward) then Insert (#1) (forward) then Insert (#2) (forward)");
    expect(compositionText([{ name: "Insert", orientation: "-" }])).toBe(
      "Insert (reverse complement)",
    );
  });

  it("disambiguates History fragment and source parameters for colliding names", () => {
    const fragment = (name: string) => ({
      name,
      orientation: "forward" as const,
      region: { start: 0, end: 20, length: 20 },
      ampliconLength: null,
      primers: null,
      overlaps: [],
    });
    const creation = gibsonCreation({
      vectorName: "Vector",
      vectorLinearization: "direct",
      enzyme: null,
      site: null,
      vectorRegion: null,
      vectorPrimers: null,
      fragments: [fragment("Insert"), fragment("Insert")],
      productLength: 300,
      sources: [
        {
          name: "Vector",
          role: "vector",
          documentId: "doc-vector",
          length: 20,
          productSpan: { start: 0, end: 20 },
        },
        {
          name: "Insert",
          role: "insert",
          documentId: "doc-a",
          length: 20,
          productSpan: { start: 20, end: 40 },
        },
        {
          name: "Insert",
          role: "insert",
          documentId: "doc-b",
          length: 20,
          productSpan: { start: 40, end: 60 },
        },
      ],
    });
    expect(
      (creation.parameters["fragments"] as readonly { readonly name: string }[]).map(
        (entry) => entry.name,
      ),
    ).toEqual(["Insert (#1)", "Insert (#2)"]);
    expect(
      (creation.parameters["sources"] as readonly { readonly name: string }[]).map(
        (entry) => entry.name,
      ),
    ).toEqual(["Vector", "Insert (#1)", "Insert (#2)"]);
  });
});
