/**
 * The full LibreGene-derived enzyme catalogue: provenance, cut mapping, IUPAC
 * handling, refusals and performance.
 *
 * The mapping proof is empirical, not a restatement: for every usable record a
 * synthetic sequence is built around the concrete recognition site and the
 * digest handler must report the two nicks that the source `elucidate` drawing
 * marks. The 11 `is_cut_twice` records cannot be represented by a single
 * `{cutFwd, cutRev}` pair and are asserted as excluded by name.
 */
import type { ScienceRequest, ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { reverseComplement } from "../src/dna.js";
import {
  EXCLUDED_ENZYME_RECORDS,
  FULL_ENZYME_CATALOG,
  FULL_ENZYME_SOURCE_COMMIT,
  FULL_ENZYME_SOURCE_COUNTS,
  FULL_ENZYME_SOURCE_FILE,
  FULL_ENZYME_SOURCE_REPOSITORY_HEAD,
  FULL_ENZYME_SOURCE_SHA256,
  OPEN_ENZYME_CATALOG,
  fullEnzymeDefinitions,
  openEnzymeDefinitions,
  type FullEnzymeCatalogEntry,
} from "../src/enzymes.js";
import { ScienceHandlerRejection } from "../src/engine.js";
import { createSlapGeneScienceEngine } from "../src/handlers.js";
import { digestFragments, runEnzymeSiteSearch, runRestrictionDigest } from "../src/restriction.js";

/** First concrete base of each supported IUPAC code. */
const FIRST_BASE: Readonly<Record<string, string>> = {
  A: "A",
  C: "C",
  G: "G",
  T: "T",
  U: "T",
  R: "A",
  Y: "C",
  S: "C",
  W: "A",
  K: "G",
  M: "A",
  B: "C",
  D: "A",
  H: "A",
  V: "A",
  N: "A",
};

const PAD = 32;

function dna(residues: string, topology: "linear" | "circular" = "linear"): ScienceSequenceInput {
  return { kind: "sequence", molecule: "dna", topology, strandedness: "double", residues };
}

function concrete(pattern: string): string {
  return [...pattern].map((code) => FIRST_BASE[code] ?? code).join("");
}

/** The cuts the source drawing marks, relative to the site start. */
function drawnCuts(elucidate: string, site: string): { top: number; bottom: number } {
  const stripped = elucidate.replaceAll("^", "").replaceAll("_", "");
  const siteIndex = stripped.toUpperCase().indexOf(site.toUpperCase());
  expect(siteIndex, `${elucidate} draws ${site}`).toBeGreaterThanOrEqual(0);
  const caret = elucidate.indexOf("^");
  const topAbsolute = elucidate.slice(0, caret).replaceAll("_", "").length;
  const withoutCaret = elucidate.replace("^", "");
  const bottomAbsolute = withoutCaret.slice(0, withoutCaret.indexOf("_")).length;
  return { top: topAbsolute - siteIndex, bottom: bottomAbsolute - siteIndex };
}

function overhangOfCuts(top: number, bottom: number): "5'" | "3'" | "blunt" {
  if (top === bottom) {
    return "blunt";
  }
  return top < bottom ? "5'" : "3'";
}

/**
 * A sequence with the forward site at `PAD` and, for a non-palindromic enzyme,
 * its reverse-complement copy after the link.
 */
function syntheticSequence(entry: FullEnzymeCatalogEntry): {
  residues: string;
  forward: number;
  reverse: number | null;
} {
  const site = concrete(entry.site);
  const link = "T".repeat(12);
  const palindrome = reverseComplement(entry.site) === entry.site.toUpperCase();
  const residues = palindrome
    ? "T".repeat(PAD) + site + "T".repeat(PAD)
    : "T".repeat(PAD) + site + link + reverseComplement(site) + "T".repeat(PAD);
  return {
    residues,
    forward: PAD,
    reverse: palindrome ? null : PAD + site.length + link.length,
  };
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

function engineRequest(operation: string, parameters: unknown, residues: string): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: `enzyme-catalog-${operation}`,
    operation,
    capabilityVersion: "1.0",
    parameters: parameters as ScienceRequest["parameters"],
    inputs: [dna(residues)],
  };
}

describe("full enzyme catalogue provenance", () => {
  it("pins the LibreGene source in every entry", () => {
    expect(FULL_ENZYME_SOURCE_FILE).toBe("backend/libregene-core/data/comm_only_enzymes.json");
    expect(FULL_ENZYME_SOURCE_COMMIT).toMatch(/^[0-9a-f]{40}$/);
    expect(FULL_ENZYME_SOURCE_REPOSITORY_HEAD).toMatch(/^[0-9a-f]{40}$/);
    expect(FULL_ENZYME_SOURCE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(FULL_ENZYME_CATALOG.length).toBe(FULL_ENZYME_SOURCE_COUNTS.imported);
    for (const entry of FULL_ENZYME_CATALOG) {
      expect(entry.provenance.sourceFile).toBe(FULL_ENZYME_SOURCE_FILE);
      expect(entry.provenance.sourceCommit).toBe(FULL_ENZYME_SOURCE_COMMIT);
      expect(entry.provenance.sourceSha256).toBe(FULL_ENZYME_SOURCE_SHA256);
      expect(entry.provenance.elucidate.length).toBeGreaterThan(0);
    }
  });

  it("imports every single-cut record exactly once and lists the exclusions", () => {
    const names = FULL_ENZYME_CATALOG.map((entry) => entry.name);
    const excludedNames = EXCLUDED_ENZYME_RECORDS.map((record) => record.name);

    expect(names).toHaveLength(612);
    expect(new Set(names).size).toBe(612);
    expect(excludedNames).toHaveLength(11);
    expect(new Set(excludedNames).size).toBe(11);
    expect(names.filter((name) => excludedNames.includes(name))).toEqual([]);
    expect(names.length + excludedNames.length).toBe(623);
    expect(excludedNames.sort()).toEqual(
      [
        "AjuI",
        "AloI",
        "ArsI",
        "BaeI",
        "BarI",
        "BcgI",
        "BplI",
        "BsaXI",
        "CspCI",
        "FalI",
        "PsrI",
      ].sort(),
    );
    for (const entry of FULL_ENZYME_CATALOG) {
      expect(entry.site, entry.name).toMatch(/^[ACGTRYSWKMBDHVN]+$/);
    }
    expect(FULL_ENZYME_SOURCE_COUNTS).toMatchObject({
      sourceRecords: 623,
      imported: 612,
      excluded: 11,
      sourceBlunt: 121,
      sourceFivePrimeOverhangs: 343,
      sourceThreePrimeOverhangs: 159,
      sourceMethylationSensitive: 161,
      sourceHidden: 1,
      hidden: 1,
      methylationDependent: 6,
    });
  });

  it("exports the hidden record with its flag and no others", () => {
    const hidden = FULL_ENZYME_CATALOG.filter((entry) => entry.provenance.hidden);
    expect(hidden.map((entry) => entry.name)).toEqual(["FspEI"]);
  });

  it("keeps the curated default unchanged and agrees with it on shared enzymes", () => {
    expect(openEnzymeDefinitions()).toHaveLength(16);
    expect(OPEN_ENZYME_CATALOG).toHaveLength(16);

    const full = new Map(FULL_ENZYME_CATALOG.map((entry) => [entry.name, entry]));
    for (const curated of OPEN_ENZYME_CATALOG) {
      const entry = full.get(curated.name);
      expect(entry, `${curated.name} missing from the full catalogue`).toBeDefined();
      expect({
        name: entry?.name,
        site: entry?.site,
        cutFwd: entry?.cutFwd,
        cutRev: entry?.cutRev,
        overhang: entry?.overhang,
      }).toEqual({
        name: curated.name,
        site: curated.site,
        cutFwd: curated.cutFwd,
        cutRev: curated.cutRev,
        overhang: curated.overhang,
      });
    }
  });
});

describe("full enzyme catalogue cut mapping", () => {
  it("agrees with every source elucidate drawing", () => {
    for (const entry of FULL_ENZYME_CATALOG) {
      const drawn = drawnCuts(entry.provenance.elucidate, entry.site);
      expect(
        { cutFwd: entry.cutFwd, cutRev: entry.cutRev, overhang: entry.overhang },
        entry.name,
      ).toEqual({
        cutFwd: drawn.top,
        cutRev: drawn.bottom,
        overhang: overhangOfCuts(drawn.top, drawn.bottom),
      });
    }
  });

  it("cuts every usable enzyme at the drawn positions on both strands", () => {
    for (const entry of FULL_ENZYME_CATALOG) {
      const sequence = syntheticSequence(entry);
      const output = runRestrictionDigest({ enzymes: [entry] }, [dna(sequence.residues)]);
      const forward = output.sites.filter(
        (site) => site.strand === 1 && site.position === sequence.forward,
      );
      expect(forward, `${entry.name} forward site`).toHaveLength(1);
      expect(forward[0]?.cut, `${entry.name} top nick`).toBe(sequence.forward + entry.cutFwd);

      const drawn = drawnCuts(entry.provenance.elucidate, entry.site);
      const geometryTop = sequence.forward + drawn.top;
      const geometryBottom = sequence.forward + drawn.bottom;
      expect(geometryTop, `${entry.name} top`).toBe(sequence.forward + entry.cutFwd);
      expect(geometryBottom, `${entry.name} bottom`).toBe(sequence.forward + entry.cutRev);

      if (sequence.reverse === null) {
        continue;
      }
      const reverse = output.sites.filter(
        (site) => site.strand === -1 && site.position === sequence.reverse,
      );
      expect(reverse, `${entry.name} reverse site`).toHaveLength(1);
      const siteLength = entry.site.length;
      expect(reverse[0]?.cut, `${entry.name} mirrored top nick`).toBe(
        sequence.reverse + siteLength - entry.cutRev,
      );
    }
  });
});

describe("full enzyme catalogue circular digest", () => {
  it("covers the 5 kb plasmid exactly once with the full catalogue", () => {
    const output = runRestrictionDigest({ enzymes: fullEnzymeDefinitions() }, [
      fiveKilobasePlasmid(),
    ]);
    const total = output.fragments.reduce((sum, fragment) => sum + fragment.length, 0);
    expect(total, "fragment lengths must sum to one turn").toBe(5000);
    for (const fragment of output.fragments) {
      expect(fragment.length, "fragment length").toBeGreaterThan(0);
    }
    const positions = new Set(output.sites.map((site) => ((site.cut % 5000) + 5000) % 5000));
    expect(output.fragments).toHaveLength(positions.size);
  });

  it("treats a nick exactly on the origin as one cut", () => {
    const mluCI = FULL_ENZYME_CATALOG.find((entry) => entry.name === "MluCI");
    const nlaIII = FULL_ENZYME_CATALOG.find((entry) => entry.name === "NlaIII");
    expect(mluCI).toBeDefined();
    expect(nlaIII).toBeDefined();
    const output = runRestrictionDigest({ enzymes: [mluCI!, nlaIII!] }, [
      dna("AATTCCCCATG", "circular"),
    ]);
    expect(output.sites.map((site) => site.cut).sort((left, right) => left - right)).toEqual([
      0, 11,
    ]);
    expect(output.fragments).toEqual([{ start: 0, end: 0, length: 11, residues: "AATTCCCCATG" }]);
  });

  it("keeps a nick one full turn past the origin positive", () => {
    expect(digestFragments(200, [0, 210], "circular")).toEqual([
      { start: 0, end: 210, length: 10 },
      { start: 210, end: 0, length: 190 },
    ]);
  });
});

describe("full enzyme catalogue IUPAC and refusals", () => {
  it("finds and cuts a degenerate-site enzyme through the digest handler", () => {
    const ecoRII = FULL_ENZYME_CATALOG.find((entry) => entry.name === "EcoRII");
    expect(ecoRII).toBeDefined();
    const output = runRestrictionDigest({ enzymes: [ecoRII!] }, [dna("ACCAGGT")]);
    expect(output.sites).toEqual([{ enzyme: "EcoRII", position: 1, strand: 1, cut: 1 }]);
  });

  it("blocks a degenerate-site enzyme cut through enzyme-site-search", () => {
    const ecoRII = FULL_ENZYME_CATALOG.find((entry) => entry.name === "EcoRII");
    expect(ecoRII).toBeDefined();
    const output = runEnzymeSiteSearch({ enzymes: [ecoRII!], methylationSources: ["dcm"] }, [
      dna("ACCAGGT"),
    ]);
    expect(output.blockedCuts).toEqual([{ enzyme: "EcoRII", cut: 1 }]);
  });

  it("runs a degenerate site through the public engine envelope", async () => {
    const engine = createSlapGeneScienceEngine();
    const ecoRII = FULL_ENZYME_CATALOG.find((entry) => entry.name === "EcoRII");
    expect(ecoRII).toBeDefined();
    const result = await engine.run(
      engineRequest(
        "restriction-digest",
        {
          enzymes: [
            {
              name: ecoRII!.name,
              site: ecoRII!.site,
              cutFwd: ecoRII!.cutFwd,
              cutRev: ecoRII!.cutRev,
              overhang: ecoRII!.overhang,
            },
          ],
        },
        "ACCAGGT",
      ),
    );
    expect(result.status).toBe("ok");
    if (result.status !== "ok") {
      throw new Error("expected an ok result");
    }
    expect(result.outputs).toHaveLength(1);
    expect(result.outputs[0]?.kind).toBe("restriction-digest");
    expect(result.outputs[0]?.value).toMatchObject({
      sites: [{ enzyme: "EcoRII", position: 1, strand: 1, cut: 1 }],
    });
  });

  it("refuses a double cutter by name in both handlers", () => {
    const aloI = EXCLUDED_ENZYME_RECORDS.find((record) => record.name === "AloI");
    expect(aloI).toBeDefined();
    const definition = {
      name: "AloI",
      site: aloI!.site,
      cutFwd: -7,
      cutRev: aloI!.site.length - 25,
      overhang: "3'" as const,
    };
    expect(() => runRestrictionDigest({ enzymes: [definition] }, [dna("GAACAAAAAATCC")])).toThrow(
      ScienceHandlerRejection,
    );
    expect(() => runRestrictionDigest({ enzymes: [definition] }, [dna("GAACAAAAAATCC")])).toThrow(
      "AloI cuts twice",
    );
    try {
      runEnzymeSiteSearch({ enzymes: [definition], methylationSources: [] }, [
        dna("GAACAAAAAATCC"),
      ]);
      throw new Error("expected a rejection");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ScienceHandlerRejection);
      expect((error as ScienceHandlerRejection).code).toBe("science.enzyme-search.double-cut");
    }
  });

  it("refuses a site outside the IUPAC scanner alphabet", () => {
    const definition = {
      name: "Mystery",
      site: "GAA?TC",
      cutFwd: 1,
      cutRev: 5,
      overhang: "5'" as const,
    };
    try {
      runEnzymeSiteSearch({ enzymes: [definition], methylationSources: [] }, [dna("GAATTC")]);
      throw new Error("expected a rejection");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(ScienceHandlerRejection);
      expect((error as ScienceHandlerRejection).code).toBe(
        "science.enzyme-search.unsupported-site",
      );
    }
  });
});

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
