/**
 * Independent acceptance unit checks for the one-insert flow's form contracts.
 *
 * The overlap control is a base-pair count. The acceptance review records that
 * `overlapIsValid` only rejects non-finite text, so `0`, a negative and a
 * fraction pass the form and reach a later scientific refusal. The assertions
 * below are the contract (a positive safe integer); on the reviewed base the
 * zero/negative/fraction/unsafe cases fail, which is the pinned finding.
 *
 * The tab labels are included because the one-insert flow is singular by
 * identity, not by row count: even a stale multi-row state must not rename the
 * step `Fragments`.
 */
import { describe, expect, it } from "vitest";

import { overlapIsValid } from "../../src/renderer/src/components/assembly/assembly-derivations";
import { wizardTabs } from "../../src/renderer/src/wizard-steps";

describe("Gibson overlap minimum > form validation", () => {
  it("accepts a positive safe integer base-pair count", () => {
    for (const text of ["1", "20", "40", "1000000"]) {
      expect(overlapIsValid(text), `${JSON.stringify(text)} is a positive base-pair count`).toBe(
        true,
      );
    }
  });

  it("rejects blank and whitespace-only text", () => {
    for (const text of ["", "   ", "\t\n"]) {
      expect(overlapIsValid(text), `${JSON.stringify(text)} names no count`).toBe(false);
    }
  });

  it("rejects zero (expected-to-flip at the reviewed base)", () => {
    expect(overlapIsValid("0"), "a zero-base overlap is not a junction").toBe(false);
    expect(overlapIsValid("00"), "a zero-base overlap is not a junction").toBe(false);
  });

  it("rejects negative values (expected-to-flip at the reviewed base)", () => {
    expect(overlapIsValid("-20"), "a negative count cannot be a base-pair overlap").toBe(false);
  });

  it("rejects fractional values (expected-to-flip at the reviewed base)", () => {
    for (const text of ["2.5", "20.0001"]) {
      expect(overlapIsValid(text), `${JSON.stringify(text)} is not a whole base`).toBe(false);
    }
  });

  it("rejects text that is not a number", () => {
    for (const text of ["twenty", "20 bp", "0x14", "NaN", "Infinity", "-Infinity"]) {
      expect(overlapIsValid(text), `${JSON.stringify(text)} is not a count`).toBe(false);
    }
  });

  it("rejects a value above the safe-integer range (expected-to-flip at the reviewed base)", () => {
    expect(overlapIsValid("9007199254740992"), "unsafe integers cannot index bases").toBe(false);
  });
});

describe("Gibson one-insert steps > labels", () => {
  it("keeps the single entry singular regardless of the row count", () => {
    for (const count of [0, 1, 2, 7]) {
      expect(wizardTabs("single", count).map((step) => step.label)).toEqual([
        "Vector",
        "Fragment",
        "Product",
      ]);
    }
  });

  it("keeps the multi entry plural and shows its count", () => {
    expect(wizardTabs("multi", 2).map((step) => step.label)).toEqual([
      "Vector",
      "Fragments (2)",
      "Product",
    ]);
  });
});
