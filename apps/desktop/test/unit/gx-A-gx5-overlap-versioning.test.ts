/**
 * GX5 — overlap semantics are versioned. An old saved 40 bp arm keeps its
 * v1-arm meaning; a two-times-40 actual join is reported as 80, never as a
 * 40 bp shared target.
 */
import { describe, expect, it } from "vitest";

import { readAssemblySettings, overlapSemanticsOf } from "../../src/shared/assembly-settings";
import {
  achievedOverlapReport,
  resolveOverlapDesign,
} from "../../src/renderer/src/assembly-overlap";
import { planSharedOverlapArms } from "@slapgene/science";

const OLD_GROUP = Object.freeze({
  targetTmCelsius: 60,
  overlapTmTarget: 50,
  overlapMode: "length",
  keepOpenAfterAssemble: false,
  fixedOverlapLength: 40,
  overlapLengthMin: 15,
  overlapLengthMax: 25,
  overlapLengthTarget: 20,
  phosphorylate5Prime: false,
});

describe("GX5 versioned overlap settings", () => {
  it("keeps an old saved 40 bp setting as v1-arm with unchanged History meaning", () => {
    const read = readAssemblySettings(OLD_GROUP);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.assembly).toEqual(OLD_GROUP);
    expect(overlapSemanticsOf(read.assembly)).toBe("v1-arm");
    expect(resolveOverlapDesign(read.assembly)).toEqual({
      semantics: "v1-arm",
      perPrimerArm: 40,
    });
  });

  it("accepts an explicit v2-shared saved setting without reinterpretation", () => {
    const read = readAssemblySettings({ ...OLD_GROUP, overlapSemantics: "v2-shared" });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.assembly.overlapSemantics).toBe("v2-shared");
    expect(overlapSemanticsOf(read.assembly)).toBe("v2-shared");
    expect(resolveOverlapDesign(read.assembly)).toEqual({
      semantics: "v2-shared",
      requestedShared: 40,
    });
  });

  it("reports an 80 bp actual junction as 80 even when two 40 bp arms were added", () => {
    const report = achievedOverlapReport({
      semantics: "v1-arm",
      perPrimerArm: 40,
      actualShared: 80,
    });
    expect(report).toEqual({
      semantics: "v1-arm",
      requestedShared: null,
      perPrimerArm: 40,
      achievedShared: 80,
    });
  });

  it("allocates a requested 40 bp shared overlap across two required PCR neighbours", () => {
    const allocation = planSharedOverlapArms({
      fragments: ["A".repeat(200), "C".repeat(200)],
      requiredIndices: [0, 1],
      requestedShared: 40,
    });
    expect(allocation.length).toBe(2);
    const sum = (allocation[0]?.reverseArm ?? 0) + (allocation[1]?.forwardArm ?? 0);
    expect(sum).toBe(40);
    expect(allocation[0]?.achievedShared).toBe(40);
  });
});
