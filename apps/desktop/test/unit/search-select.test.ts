import { describe, expect, it } from "vitest";
import {
  filterSearchOptions,
  firstEnabledOptionIndex,
  normalizeSearchText,
  stepEnabledOptionIndex,
  type SearchSelectOption,
} from "../../src/renderer/src/components/search-select-model";

const OPTIONS: readonly SearchSelectOption[] = [
  { value: "EcoRI", label: "EcoRI", description: "cuts GAATTC" },
  { value: "BamHI", label: "BamHI", description: "cuts GGATCC" },
  { value: "HindIII", label: "HindIII", description: "cuts AAGCTT" },
  {
    value: "marker",
    label: "MW Marker",
    description: "Only one marker lane is drawn",
    disabled: true,
  },
];

describe("search select filtering", () => {
  it("normalizes case and surrounding whitespace", () => {
    expect(normalizeSearchText("  EcoRI ")).toBe("ecori");
  });

  it("returns every option for an empty query", () => {
    expect(filterSearchOptions(OPTIONS, "  ")).toBe(OPTIONS);
  });

  it("matches the label case-insensitively", () => {
    expect(filterSearchOptions(OPTIONS, "eco").map((option) => option.value)).toEqual(["EcoRI"]);
  });

  it("matches the description, so an enzyme can be found by its site", () => {
    expect(filterSearchOptions(OPTIONS, "ggatcc").map((option) => option.value)).toEqual(["BamHI"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterSearchOptions(OPTIONS, "SmaI")).toEqual([]);
  });
});

describe("search select keyboard index", () => {
  it("starts at the first choosable option and skips a disabled entry", () => {
    const options = [OPTIONS[3] as SearchSelectOption, ...OPTIONS.slice(0, 3)];
    expect(firstEnabledOptionIndex(options)).toBe(1);
  });

  it("wraps down and up over the option list", () => {
    expect(stepEnabledOptionIndex(OPTIONS, 2, 1)).toBe(0);
    expect(stepEnabledOptionIndex(OPTIONS, 0, -1)).toBe(2);
  });

  it("skips disabled entries in both directions", () => {
    const options = [...OPTIONS.slice(0, 3), OPTIONS[3] as SearchSelectOption];
    expect(stepEnabledOptionIndex(options, 2, 1)).toBe(0);
    expect(stepEnabledOptionIndex(options, 0, -1)).toBe(2);
  });

  it("reports no active index when every option is disabled", () => {
    const disabled = OPTIONS.map((option) => ({ ...option, disabled: true }));
    expect(firstEnabledOptionIndex(disabled)).toBe(-1);
    expect(stepEnabledOptionIndex(disabled, -1, 1)).toBe(-1);
  });
});
