/**
 * The wizard's keyboard and labelling rules.
 *
 * The dialog is not mounted here: the tablist's arrow/Home/End rule and the
 * primer fields' accessible names are pure functions, so the ARIA tabs pattern
 * and label-in-name can be pinned without a DOM harness.
 */
import { describe, expect, it } from "vitest";

import {
  nextStepIndex,
  primerControlName,
} from "../../src/renderer/src/components/wizard/wizard-a11y-model";
import { wizardTabs } from "../../src/renderer/src/wizard-steps";

describe("Gibson tabs > keyboard order", () => {
  it("moves right and wraps to the first step", () => {
    expect(nextStepIndex("ArrowRight", 0, 3)).toBe(1);
    expect(nextStepIndex("ArrowRight", 2, 3)).toBe(0);
  });

  it("moves left and wraps to the last step", () => {
    expect(nextStepIndex("ArrowLeft", 2, 3)).toBe(1);
    expect(nextStepIndex("ArrowLeft", 0, 3)).toBe(2);
  });

  it("jumps to the first and last step", () => {
    expect(nextStepIndex("Home", 2, 3)).toBe(0);
    expect(nextStepIndex("End", 0, 3)).toBe(2);
  });

  it("leaves other keys to the browser", () => {
    expect(nextStepIndex("Tab", 1, 3)).toBeNull();
    expect(nextStepIndex("Enter", 1, 3)).toBeNull();
    expect(nextStepIndex("ArrowRight", 0, 0)).toBeNull();
  });

  it("keeps the one-insert flow on Vector, Fragment, Product", () => {
    expect(wizardTabs("single").map((step) => step.id)).toEqual(["vector", "fragments", "product"]);
  });
});

describe("Gibson primers > accessible names", () => {
  it("puts the visible label first and names the side", () => {
    expect(primerControlName("name", 0)).toBe("Name, forward primer 1");
    expect(primerControlName("sequence", 1)).toBe("Sequence, reverse primer 2");
  });

  it("contains the visible field label (label in name)", () => {
    expect(primerControlName("name", 1)).toContain("Name");
    expect(primerControlName("sequence", 0)).toContain("Sequence");
  });

  it("gives the two pair members distinct position labels", () => {
    expect(primerControlName("name", 0)).toContain("forward primer 1");
    expect(primerControlName("name", 1)).toContain("reverse primer 2");
  });
});
