import { describe, expect, it } from "vitest";

import {
  parseRepeats,
  recordedMedianBudget,
  round,
  summarize,
  type RecordedMedianEntry,
} from "../perf/measurements";

describe("benchmark measurements", () => {
  describe("parseRepeats", () => {
    it("defaults to five when the variable is unset", () => {
      expect(parseRepeats(undefined)).toBe(5);
    });

    it.each([
      ["1", 1],
      ["5", 5],
      ["42", 42],
      ["9007199254740991", 9007199254740991],
    ] as const)("accepts the positive safe decimal count %s", (raw, expected) => {
      expect(parseRepeats(raw)).toBe(expected);
    });

    it.each([
      "2oops",
      "1.5",
      "",
      " ",
      " 5",
      "5 ",
      "+5",
      "0x10",
      "0",
      "-1",
      "Infinity",
      "9007199254740992",
      "999999999999999999999999",
    ])("rejects the malformed repeat count %j", (raw) => {
      expect(() => parseRepeats(raw)).toThrow(/SLAPGENE_PERF_REPEATS/u);
    });
  });

  describe("round", () => {
    it.each([
      [1.24, 1.2],
      [1.25, 1.3],
      [12.34, 12.3],
      [12.36, 12.4],
    ])("rounds %s to one decimal place as %s", (value, expected) => {
      expect(round(value)).toBe(expected);
    });
  });

  describe("summarize", () => {
    it("keeps rounded sample input order while summarizing sorted samples", () => {
      const summary = summarize([5.44, 1.26, 3.15, 4.55, 2.25]);

      expect(summary).toEqual({
        samples: [5.4, 1.3, 3.2, 4.6, 2.3],
        median: 3.2,
        p95: 5.4,
        min: 1.3,
        max: 5.4,
      });
    });

    it("averages and rounds the two middle samples for an even count", () => {
      expect(summarize([10.06, 9.94])).toEqual({
        samples: [10.1, 9.9],
        median: 10,
        p95: 10.1,
        min: 9.9,
        max: 10.1,
      });
    });

    it("uses nearest-rank p95 for twenty samples", () => {
      const descending = Array.from({ length: 20 }, (_, index) => 20 - index);

      expect(summarize(descending)).toEqual({
        samples: descending,
        median: 10.5,
        p95: 19,
        min: 1,
        max: 20,
      });
    });

    it("is invariant to sample permutation for the sorted statistics", () => {
      const base = [5.44, 1.26, 3.15, 4.55, 2.25];
      const expected = summarize(base).median;
      const permutations = [
        base,
        [...base].reverse(),
        [...base.slice(2), ...base.slice(0, 2)],
        [...base].sort((left, right) => left - right),
      ];

      for (const samples of permutations) {
        const summary = summarize(samples);
        expect(summary.median).toBe(expected);
        expect(summary.p95).toBe(5.4);
        expect(summary.min).toBe(1.3);
        expect(summary.max).toBe(5.4);
        expect(summary.samples).toEqual(samples.map(round));
      }
    });

    it("rejects an empty sample set", () => {
      expect(() => summarize([])).toThrow("no samples for a metric");
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
      "rejects the non-finite sample %s",
      (sample) => {
        expect(() => summarize([1, sample, 3])).toThrow(/finite/u);
      },
    );
  });

  describe("recordedMedianBudget", () => {
    it("scales and rounds a valid recorded median", () => {
      expect(recordedMedianBudget({ median: 12.34 }, 2, "tier large")).toBe(24.7);
      expect(recordedMedianBudget({ median: 0 }, 2, "tier large")).toBe(0);
    });

    it("rejects a missing tier entry or missing recorded median", () => {
      expect(() => recordedMedianBudget(undefined, 2, "tier large")).toThrow(
        /tier large recorded median must be a finite non-negative number/u,
      );
      expect(() => recordedMedianBudget({}, 2, "tier large")).toThrow(
        /tier large recorded median must be a finite non-negative number/u,
      );
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.1, -100])(
      "rejects the invalid recorded median %s",
      (median) => {
        const entry: RecordedMedianEntry = { median };

        expect(() => recordedMedianBudget(entry, 2, "tier large")).toThrow(
          /tier large recorded median must be a finite non-negative number/u,
        );
      },
    );

    it("rejects a recorded median whose budget overflows to infinity", () => {
      expect(() => recordedMedianBudget({ median: Number.MAX_VALUE }, 2, "tier large")).toThrow(
        /tier large budget must be a finite number/u,
      );
    });
  });
});
