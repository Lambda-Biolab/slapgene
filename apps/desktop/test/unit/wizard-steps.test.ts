import { describe, expect, it } from "vitest";

import { assemblyStartTab, wizardTabs } from "../../src/renderer/src/wizard-steps";

describe("wizard step table", () => {
  it("labels the one-insert entry's middle step Fragment", () => {
    expect(wizardTabs("single").map((step) => step.label)).toEqual([
      "Vector",
      "Fragment",
      "Product",
    ]);
  });

  it("keeps the plural label for the multi-fragment entry", () => {
    expect(wizardTabs("multi").map((step) => step.label)).toEqual([
      "Vector",
      "Fragments",
      "Product",
    ]);
  });

  it("shows the multi entry's row count in its tab label", () => {
    expect(wizardTabs("multi", 3).map((step) => step.label)).toEqual([
      "Vector",
      "Fragments (3)",
      "Product",
    ]);
  });

  it("keeps the single entry's label singular even when a count is passed", () => {
    expect(wizardTabs("single", 3).map((step) => step.label)).toEqual([
      "Vector",
      "Fragment",
      "Product",
    ]);
  });

  it("keeps the step ids stable for both entries", () => {
    for (const entry of ["single", "multi"] as const) {
      expect(wizardTabs(entry).map((step) => step.id)).toEqual(["vector", "fragments", "product"]);
    }
  });

  it("omits the Vector step for the vector-free entry", () => {
    expect(wizardTabs("assemble").map((step) => step.id)).toEqual(["fragments", "product"]);
    expect(wizardTabs("assemble").map((step) => step.label)).toEqual(["Fragments", "Product"]);
  });

  it("shows the vector-free entry's row count, like the multi entry", () => {
    expect(wizardTabs("assemble", 2).map((step) => step.label)).toEqual([
      "Fragments (2)",
      "Product",
    ]);
  });

  it("opens the single entry on Vector and the multi entry on Fragments", () => {
    expect(assemblyStartTab("single")).toBe("vector");
    expect(assemblyStartTab("multi")).toBe("fragments");
  });

  it("opens the vector-free entry on Fragments", () => {
    expect(assemblyStartTab("assemble")).toBe("fragments");
  });
});
