/**
 * Full-catalogue performance contract for a 5 kb plasmid.
 *
 * This budget measures production code without coverage instrumentation. V8
 * precise coverage adds roughly 4x wall-clock overhead to the same call, so
 * `test:coverage` excludes this file; the uninstrumented `npm test` run (and
 * the comprehensive gate's `make check`) enforces the 400 ms budget.
 */
import type { ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  FULL_ENZYME_CATALOG,
  fullEnzymeDefinitions,
  openEnzymeDefinitions,
} from "../src/enzymes.js";
import { runEnzymeSiteSearch, runRestrictionDigest } from "../src/restriction.js";

function dna(residues: string, topology: "linear" | "circular" = "linear"): ScienceSequenceInput {
  return { kind: "sequence", molecule: "dna", topology, strandedness: "double", residues };
}

function medianMilliseconds(run: () => void, iterations = 5): number {
  run();
  const samples: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now();
    run();
    samples.push(performance.now() - started);
  }
  samples.sort((left, right) => left - right);
  return samples[Math.floor(samples.length / 2)] ?? 0;
}

function fiveKilobasePlasmid(): ScienceSequenceInput {
  const unit = "GATTACAGTCACGTAGGCTTACGATCGATCGTAGCTAGGCATCGTACCGATCGTAGCTA";
  return dna(unit.repeat(Math.ceil(5000 / unit.length)).slice(0, 5000), "circular");
}

describe("full enzyme catalogue performance", () => {
  it("digests and searches a 5 kb plasmid within the stated budget", () => {
    const plasmid = fiveKilobasePlasmid();
    const curated = openEnzymeDefinitions();
    const full = fullEnzymeDefinitions();
    const siteSearch = FULL_ENZYME_CATALOG;

    const curatedDigest = medianMilliseconds(() =>
      runRestrictionDigest({ enzymes: curated }, [plasmid]),
    );
    const fullDigest = medianMilliseconds(() => runRestrictionDigest({ enzymes: full }, [plasmid]));
    const fullSearch = medianMilliseconds(() =>
      runEnzymeSiteSearch({ enzymes: siteSearch, methylationSources: [] }, [plasmid]),
    );

    // Stated budget: one full-catalogue call on a 5 kb plasmid. The measured
    // medians are reported below and recorded in the science contract.
    expect(fullDigest, `full digest ${fullDigest.toFixed(1)} ms`).toBeLessThan(400);
    expect(fullSearch, `full search ${fullSearch.toFixed(1)} ms`).toBeLessThan(400);
    expect(fullDigest).toBeGreaterThan(curatedDigest);

    console.log(
      `5 kb plasmid: curated digest ${curatedDigest.toFixed(1)} ms, ` +
        `full digest ${fullDigest.toFixed(1)} ms, ` +
        `full site search ${fullSearch.toFixed(1)} ms`,
    );
  });
});
