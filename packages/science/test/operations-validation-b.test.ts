/**
 * Parameter and expected-output guards of `operations.ts`, second half
 * (lines 1900-3800): RNA folding, primer binding and design, overlapping
 * primers, mutagenesis, DNA/protein calculations, alignment and contig overlap,
 * plus the contract text of every operation spec.
 */
import type { JsonValue } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { ScienceOperationSpec, ToleranceSpec } from "../src/contract.js";
import {
  codonOptimisationSpec,
  codonUsageSpec,
  cloningDigestSpec,
  cloningLigationSpec,
  contigOverlapSpec,
  crisprGuideFindingSpec,
  crisprOffTargetScanSpec,
  dnaCalculationsSpec,
  gelSimulationSpec,
  enzymeSiteSearchSpec,
  gibsonAssemblySpec,
  goldenGateAssemblySpec,
  inFusionAssemblySpec,
  meltingTemperatureSpec,
  mutagenesisApplySpec,
  mutagenesisPrimerDesignSpec,
  oligoHairpinSpec,
  oligoHomodimerSpec,
  oligoHeterodimerSpec,
  orfFindingSpec,
  overlappingPrimerDesignSpec,
  pairwiseAlignmentSpec,
  pcrAmplificationSpec,
  pcrInverseSpec,
  pcrOverlapExtensionSpec,
  pcrPrimerDesignSpec,
  primerBindingSitesSpec,
  proteinPropertiesSpec,
  restrictionDigestSpec,
  reverseComplementSpec,
  rnaFoldSpec,
  silentSiteEditSpec,
  translationSpec,
} from "../src/operations.js";

type Guard = (value: JsonValue) => boolean;
type Case = readonly [label: string, value: JsonValue, accepted: boolean];

function check(guard: Guard, cases: readonly Case[]): void {
  for (const [label, value, accepted] of cases) {
    expect(guard(value), `${label}: ${JSON.stringify(value)}`).toBe(accepted);
  }
}

const RESIDUES = [
  "A",
  "C",
  "D",
  "E",
  "F",
  "G",
  "H",
  "I",
  "K",
  "L",
  "M",
  "N",
  "P",
  "Q",
  "R",
  "S",
  "T",
  "V",
  "W",
  "Y",
] as const;

const COMPOSITION = RESIDUES.map((residue) => ({ residue, number: 1, percent: 5 }));

const PROTEIN_BLOCK = {
  length: 20,
  molecularWeight: 2000,
  monoisotopicMolecularWeight: 1990,
  extinctionCoefficient: { reduced: 1, oxidized: 1 },
  absorbance: { reduced: 1, oxidized: 1 },
  isoelectricPoint: 7,
  charge: 0,
  composition: COMPOSITION,
} as const;

const DNA_BASE_COUNTS = { A: 1, C: 1, G: 1, T: 1, other: 0 } as const;

const DNA_CALCULATIONS = {
  length: 4,
  baseCounts: DNA_BASE_COUNTS,
  gcFraction: 0.5,
  molecularWeight: 1234.5,
  pmolPerUg: 1.5,
  ugPerPmol: 0.66,
  ugPerMlPerA260: 50,
} as const;

describe("RNA fold contract", () => {
  it("bounds the folding length at 1-150", () => {
    check(rnaFoldSpec.validateParameters, [
      ["one", { maxLength: 1 }, true],
      ["maximum", { maxLength: 150 }, true],
      ["zero", { maxLength: 0 }, false],
      ["above maximum", { maxLength: 151 }, false],
      ["fractional", { maxLength: 1.5 }, false],
      ["string", { maxLength: "150" }, false],
      ["missing", {}, false],
      ["extra key", { maxLength: 150, x: 1 }, false],
    ]);
  });

  it("accepts only a balanced dot-bracket structure and ordered pairs", () => {
    const OUTPUT = { structure: "....", pairs: [], energy: 0 } as const;
    check(rnaFoldSpec.validateExpected, [
      ["unpaired", OUTPUT, true],
      ["empty structure", { structure: "", pairs: [], energy: 0 }, true],
      ["one pair", { structure: "(..)", pairs: [{ i: 0, j: 3 }], energy: -1.5 }, true],
      [
        "nested pairs",
        {
          structure: "((..))",
          pairs: [
            { i: 0, j: 5 },
            { i: 1, j: 4 },
          ],
          energy: -3,
        },
        true,
      ],
      ["unclosed pair", { structure: "((..)", pairs: [], energy: 0 }, false],
      ["closing before opening", { structure: ")(..", pairs: [], energy: 0 }, false],
      ["invalid character", { structure: "(x)", pairs: [], energy: 0 }, false],
      ["space is not a dot", { structure: "( )", pairs: [], energy: 0 }, false],
      ["numeric structure", { structure: 5, pairs: [], energy: 0 }, false],
      ["pair with j equal to i", { structure: "..", pairs: [{ i: 1, j: 1 }], energy: 0 }, false],
      ["pair with j before i", { structure: "..", pairs: [{ i: 2, j: 1 }], energy: 0 }, false],
      ["pair with negative i", { structure: "..", pairs: [{ i: -1, j: 1 }], energy: 0 }, false],
      ["fractional pair index", { structure: "..", pairs: [{ i: 0, j: 1.5 }], energy: 0 }, false],
      ["pair missing keys", { structure: "..", pairs: [{}], energy: 0 }, false],
      ["pair not an object", { structure: "..", pairs: [7], energy: 0 }, false],
      ["energy not a number", { structure: "....", pairs: [], energy: "0" }, false],
      ["missing pairs", { structure: "....", energy: 0 }, false],
      ["missing energy", { structure: "....", pairs: [] }, false],
      ["extra key", { ...OUTPUT, x: 1 }, false],
    ]);
  });
});

describe("primer binding sites contract", () => {
  it("accepts any primer string, including the empty one", () => {
    check(primerBindingSitesSpec.validateParameters, [
      ["primer", { primer: "ACGT" }, true],
      ["empty primer is a string", { primer: "" }, true],
      ["numeric primer", { primer: 4 }, false],
      ["missing primer", {}, false],
      ["extra key", { primer: "ACGT", circular: true }, false],
    ]);
  });

  it("validates a site's span, strand, GC percent and optional Tm", () => {
    const SITE = {
      start: 0,
      end: 4,
      strand: 1,
      sequence: "ACGT",
      gcPercent: 50,
      tm: 60.5,
    } as const;
    check(primerBindingSitesSpec.validateExpected, [
      ["one site", { sites: [SITE] }, true],
      ["bottom strand with null Tm", { sites: [{ ...SITE, strand: -1, tm: null }] }, true],
      ["no sites", { sites: [] }, true],
      ["GC zero", { sites: [{ ...SITE, gcPercent: 0 }] }, true],
      ["GC one hundred", { sites: [{ ...SITE, gcPercent: 100 }] }, true],
      ["GC above one hundred", { sites: [{ ...SITE, gcPercent: 101 }] }, false],
      ["GC below zero", { sites: [{ ...SITE, gcPercent: -1 }] }, false],
      ["GC as a string", { sites: [{ ...SITE, gcPercent: "50" }] }, false],
      ["fractional start", { sites: [{ ...SITE, start: 0.5 }] }, false],
      ["string end", { sites: [{ ...SITE, end: "4" }] }, false],
      ["strand zero", { sites: [{ ...SITE, strand: 0 }] }, false],
      ["empty sequence", { sites: [{ ...SITE, sequence: "" }] }, false],
      ["numeric sequence", { sites: [{ ...SITE, sequence: 4 }] }, false],
      ["string Tm", { sites: [{ ...SITE, tm: "60.5" }] }, false],
      [
        "missing Tm",
        { sites: [{ start: 0, end: 4, strand: 1, sequence: "ACGT", gcPercent: 50 }] },
        false,
      ],
      ["site extra key", { sites: [{ ...SITE, x: 1 }] }, false],
      ["missing sites", {}, false],
    ]);
  });
});

describe("PCR primer design contract", () => {
  it("accepts only the optional target Tm as a parameter", () => {
    check(pcrPrimerDesignSpec.validateParameters, [
      ["no target", {}, true],
      ["target", { targetTmCelsius: 60 }, true],
      ["string target", { targetTmCelsius: "60" }, false],
      ["unknown key", { targetTm: 60 }, false],
    ]);
  });

  it("validates each primer's span, Tm and GC percent", () => {
    const PRIMER = {
      sequence: "ACGTACGTACGTACGTACGT",
      bindingStart: 0,
      bindingEnd: 20,
      tmCelsius: 60,
      gcPercent: 50,
    } as const;
    const OUTPUT = { forward: PRIMER, reverse: PRIMER, ampliconLength: 100, bestEffort: false };
    check(pcrPrimerDesignSpec.validateExpected, [
      ["one pair", OUTPUT, true],
      ["best effort", { ...OUTPUT, bestEffort: true }, true],
      ["GC zero", { ...OUTPUT, forward: { ...PRIMER, gcPercent: 0 } }, true],
      ["GC one hundred", { ...OUTPUT, reverse: { ...PRIMER, gcPercent: 100 } }, true],
      ["GC above one hundred", { ...OUTPUT, forward: { ...PRIMER, gcPercent: 100.1 } }, false],
      ["GC below zero", { ...OUTPUT, forward: { ...PRIMER, gcPercent: -0.1 } }, false],
      ["empty sequence", { ...OUTPUT, forward: { ...PRIMER, sequence: "" } }, false],
      ["fractional binding start", { ...OUTPUT, forward: { ...PRIMER, bindingStart: 0.5 } }, false],
      ["string binding end", { ...OUTPUT, forward: { ...PRIMER, bindingEnd: "20" } }, false],
      ["string Tm", { ...OUTPUT, forward: { ...PRIMER, tmCelsius: "60" } }, false],
      ["missing reverse", { forward: PRIMER, ampliconLength: 100, bestEffort: false }, false],
      ["fractional amplicon length", { ...OUTPUT, ampliconLength: 100.5 }, false],
      ["bestEffort not boolean", { ...OUTPUT, bestEffort: "no" }, false],
      ["primer extra key", { ...OUTPUT, forward: { ...PRIMER, x: 1 } }, false],
      ["output extra key", { ...OUTPUT, x: 1 }, false],
    ]);
  });
});

describe("overlapping primer design contract", () => {
  const PRIMER = {
    name: "fragment-1-forward",
    sequence: "ACGTACGTACGTACGTACGT",
    bindingRegion: "ACGTACGTACGTACGT",
    bindingStart: 0,
    bindingEnd: 16,
    tail: "",
    overlapLength: 20,
    tmCelsius: 60,
    overlapTmCelsius: 58,
    gcPercent: 50,
    phosphorylated5Prime: false,
  } as const;
  const PAIR = { index: 0, forward: PRIMER, reverse: PRIMER } as const;

  it("accepts every optional scalar parameter with its own JSON type", () => {
    check(overlappingPrimerDesignSpec.validateParameters, [
      ["no parameters", {}, true],
      [
        "every key at a valid value",
        {
          bindingLengthMin: 18,
          bindingLengthMax: 30,
          bindingTmMin: 58,
          bindingTmMax: 62,
          bindingTmTarget: 60,
          gcMin: 40,
          gcMax: 60,
          overlapLengthMin: 15,
          overlapLengthMax: 40,
          overlapLengthTarget: 25,
          overlapTmTarget: 60,
          matchOverlapTm: true,
          avoid3pGcClamp: false,
          phosphorylate5Prime: true,
          circularAssembly: false,
          regenerateSites: [
            { fragmentIndex: 0, primer: "forward", recognition: "GAATTC", cutOffset: 1 },
          ],
        },
        true,
      ],
      ["fractional integer parameter", { bindingLengthMin: 18.5 }, false],
      ["integer parameter as a string", { overlapLengthTarget: "25" }, false],
      ["number parameter as a string", { bindingTmMin: "58" }, false],
      ["number parameter as a boolean", { gcMax: true }, false],
      ["boolean parameter as a string", { matchOverlapTm: "true" }, false],
      ["one bad family among good ones", { bindingLengthMin: 18, bindingTmMin: "58" }, false],
      ["one bad key among good ones", { bindingLengthMin: 18.5, bindingTmMax: 62 }, false],
      ["regenerateSites not an array", { regenerateSites: {} }, false],
      ["bad regenerateSites entry", { regenerateSites: [{ fragmentIndex: 0 }] }, false],
      [
        "regeneration primer sideways",
        {
          regenerateSites: [
            { fragmentIndex: 0, primer: "sideways", recognition: "GAATTC", cutOffset: 1 },
          ],
        },
        false,
      ],
      [
        "regeneration fractional cut offset",
        {
          regenerateSites: [
            { fragmentIndex: 0, primer: "reverse", recognition: "GAATTC", cutOffset: 1.5 },
          ],
        },
        false,
      ],
      [
        "regeneration numeric recognition",
        {
          regenerateSites: [{ fragmentIndex: 0, primer: "forward", recognition: 5, cutOffset: 1 }],
        },
        false,
      ],
      [
        "regeneration extra key",
        {
          regenerateSites: [
            { fragmentIndex: 0, primer: "forward", recognition: "GAATTC", cutOffset: 1, x: 1 },
          ],
        },
        false,
      ],
      ["unknown key", { bindingLength: 20 }, false],
    ]);
  });

  it("validates a designed primer's identity, geometry and thermodynamics", () => {
    check(overlappingPrimerDesignSpec.validateExpected, [
      ["empty primer list", { primers: [] }, true],
      ["one pair", { primers: [PAIR] }, true],
      [
        "site extension",
        { primers: [{ ...PAIR, forward: { ...PRIMER, siteExtension: "GAATTC" } }] },
        true,
      ],
      ["empty tail", { primers: [{ ...PAIR, forward: { ...PRIMER, tail: "" } }] }, true],
      ["empty name", { primers: [{ ...PAIR, forward: { ...PRIMER, name: "" } }] }, false],
      ["empty sequence", { primers: [{ ...PAIR, forward: { ...PRIMER, sequence: "" } }] }, false],
      [
        "empty binding region",
        { primers: [{ ...PAIR, forward: { ...PRIMER, bindingRegion: "" } }] },
        false,
      ],
      [
        "negative binding start",
        { primers: [{ ...PAIR, forward: { ...PRIMER, bindingStart: -1 } }] },
        false,
      ],
      [
        "fractional binding start",
        { primers: [{ ...PAIR, forward: { ...PRIMER, bindingStart: 0.5 } }] },
        false,
      ],
      [
        "binding end before start",
        { primers: [{ ...PAIR, forward: { ...PRIMER, bindingEnd: 0 } }] },
        false,
      ],
      ["numeric tail", { primers: [{ ...PAIR, forward: { ...PRIMER, tail: 5 } }] }, false],
      [
        "negative overlap length",
        { primers: [{ ...PAIR, forward: { ...PRIMER, overlapLength: -1 } }] },
        false,
      ],
      [
        "fractional overlap length",
        { primers: [{ ...PAIR, forward: { ...PRIMER, overlapLength: 20.5 } }] },
        false,
      ],
      ["string Tm", { primers: [{ ...PAIR, forward: { ...PRIMER, tmCelsius: "60" } }] }, false],
      [
        "GC above one hundred",
        { primers: [{ ...PAIR, forward: { ...PRIMER, gcPercent: 101 } }] },
        false,
      ],
      ["GC below zero", { primers: [{ ...PAIR, forward: { ...PRIMER, gcPercent: -1 } }] }, false],
      [
        "phosphorylation not boolean",
        { primers: [{ ...PAIR, forward: { ...PRIMER, phosphorylated5Prime: "no" } }] },
        false,
      ],
      [
        "numeric site extension",
        { primers: [{ ...PAIR, forward: { ...PRIMER, siteExtension: 5 } }] },
        false,
      ],
      [
        "missing binding region",
        {
          primers: [
            {
              ...PAIR,
              forward: {
                name: "f",
                sequence: "A",
                bindingStart: 0,
                bindingEnd: 1,
                tail: "",
                overlapLength: 1,
                tmCelsius: 60,
                overlapTmCelsius: 58,
                gcPercent: 50,
                phosphorylated5Prime: false,
              },
            },
          ],
        },
        false,
      ],
      ["index negative", { primers: [{ ...PAIR, index: -1 }] }, false],
      ["index fractional", { primers: [{ ...PAIR, index: 0.5 }] }, false],
      ["missing reverse", { primers: [{ index: 0, forward: PRIMER }] }, false],
      ["pair extra key", { primers: [{ ...PAIR, x: 1 }] }, false],
      ["primer extra key", { primers: [{ ...PAIR, forward: { ...PRIMER, x: 1 } }] }, false],
      ["missing primers", {}, false],
    ]);
  });
});

describe("mutagenesis contract", () => {
  it("accepts an empty mutation list but not a malformed edit", () => {
    check(mutagenesisApplySpec.validateParameters, [
      ["no mutations", { mutations: [] }, true],
      ["one mutation", { mutations: [{ position: 0, bases: "A" }] }, true],
      ["IUPAC bases", { mutations: [{ position: 3, bases: "ATGC" }] }, true],
      ["lower-case IUPAC bases", { mutations: [{ position: 0, bases: "acgt" }] }, true],
      ["degenerate base", { mutations: [{ position: 0, bases: "N" }] }, true],
      ["empty bases", { mutations: [{ position: 0, bases: "" }] }, false],
      ["leading invalid base", { mutations: [{ position: 0, bases: "XACGT" }] }, false],
      ["trailing invalid base", { mutations: [{ position: 0, bases: "ACGTX" }] }, false],
      ["fractional position", { mutations: [{ position: 0.5, bases: "A" }] }, false],
      ["mutation extra key", { mutations: [{ position: 0, bases: "A", x: 1 }] }, false],
      ["missing mutations", {}, false],
      ["mutations not an array", { mutations: "A" }, false],
      ["unknown key", { mutations: [], kit: "q5" }, false],
    ]);
  });

  it("accepts the optional kit, target length and flank width", () => {
    check(mutagenesisPrimerDesignSpec.validateParameters, [
      ["no options", { mutations: [] }, true],
      ["site directed", { mutations: [], kit: "site_directed" }, true],
      ["q5", { mutations: [], kit: "q5" }, true],
      ["integer target length", { mutations: [], targetLength: 25 }, true],
      ["zero flank", { mutations: [], minFlank: 0 }, true],
      ["negative target length is an integer", { mutations: [], targetLength: -1 }, true],
      ["unknown kit", { mutations: [], kit: "quikchange" }, false],
      ["fractional target length", { mutations: [], targetLength: 25.5 }, false],
      ["string target length", { mutations: [], targetLength: "25" }, false],
      ["negative flank", { mutations: [], minFlank: -1 }, false],
      ["fractional flank", { mutations: [], minFlank: 1.5 }, false],
      ["unknown option", { mutations: [], primerLength: 25 }, false],
      ["mutations not an array", { mutations: "A" }, false],
      ["malformed mutation", { mutations: [{ position: 0, bases: "X" }] }, false],
    ]);
  });

  it("validates a designed pair's offsets, Tm and GC percent", () => {
    const PAIR = {
      forward: "ACGT",
      reverse: "TGCA",
      mutationOffset: 2,
      tmCelsius: 60,
      gcPercent: 50,
    } as const;
    check(mutagenesisPrimerDesignSpec.validateExpected, [
      ["empty pairs", { pairs: [] }, true],
      ["one pair", { pairs: [PAIR] }, true],
      ["GC zero", { pairs: [{ ...PAIR, gcPercent: 0 }] }, true],
      ["GC one hundred", { pairs: [{ ...PAIR, gcPercent: 100 }] }, true],
      ["GC above one hundred", { pairs: [{ ...PAIR, gcPercent: 101 }] }, false],
      ["GC below zero", { pairs: [{ ...PAIR, gcPercent: -1 }] }, false],
      ["empty forward", { pairs: [{ ...PAIR, forward: "" }] }, false],
      ["empty reverse", { pairs: [{ ...PAIR, reverse: "" }] }, false],
      ["fractional offset", { pairs: [{ ...PAIR, mutationOffset: 2.5 }] }, false],
      ["string Tm", { pairs: [{ ...PAIR, tmCelsius: "60" }] }, false],
      ["pair extra key", { pairs: [{ ...PAIR, x: 1 }] }, false],
      ["missing pairs", {}, false],
    ]);
  });

  it("validates the apply bookkeeping", () => {
    check(mutagenesisApplySpec.validateExpected, [
      ["no change", { residues: "ACGT", length: 4, inserted: 0, deleted: 0 }, true],
      ["substitution", { residues: "ACGT", length: 4, inserted: 3, deleted: 3 }, true],
      ["numeric residues", { residues: 4, length: 4, inserted: 0, deleted: 0 }, false],
      ["fractional length", { residues: "ACGT", length: 4.5, inserted: 0, deleted: 0 }, false],
      ["string inserted", { residues: "ACGT", length: 4, inserted: "0", deleted: 0 }, false],
      ["missing deleted", { residues: "ACGT", length: 4, inserted: 0 }, false],
      ["extra key", { residues: "ACGT", length: 4, inserted: 0, deleted: 0, x: 1 }, false],
    ]);
  });
});

describe("DNA calculations contract", () => {
  it("accepts only the two optional boolean declarations", () => {
    check(dnaCalculationsSpec.validateParameters, [
      ["no options", {}, true],
      ["double stranded", { doubleStranded: true }, true],
      ["circular", { circular: false }, true],
      ["both", { doubleStranded: false, circular: true }, true],
      ["doubleStranded not boolean", { doubleStranded: "yes" }, false],
      ["circular not boolean", { circular: 1 }, false],
      ["unknown key", { molecule: "dna" }, false],
    ]);
  });

  it("requires exactly one canonical pyrimidine and non-negative counts", () => {
    check(dnaCalculationsSpec.validateExpected, [
      ["DNA counts", DNA_CALCULATIONS, true],
      [
        "RNA counts",
        { ...DNA_CALCULATIONS, baseCounts: { A: 1, C: 1, G: 1, U: 1, other: 0 } },
        true,
      ],
      [
        "both T and U",
        { ...DNA_CALCULATIONS, baseCounts: { A: 1, C: 1, G: 1, T: 1, U: 1 } },
        false,
      ],
      [
        "neither T nor U",
        { ...DNA_CALCULATIONS, baseCounts: { A: 1, C: 1, G: 1, other: 0 } },
        false,
      ],
      ["other is required", { ...DNA_CALCULATIONS, baseCounts: { A: 1, C: 1, G: 1, T: 1 } }, false],
      ["missing A", { ...DNA_CALCULATIONS, baseCounts: { C: 1, G: 1, T: 1 } }, false],
      ["negative count", { ...DNA_CALCULATIONS, baseCounts: { ...DNA_BASE_COUNTS, A: -1 } }, false],
      [
        "fractional count",
        { ...DNA_CALCULATIONS, baseCounts: { ...DNA_BASE_COUNTS, A: 0.5 } },
        false,
      ],
      [
        "negative C count",
        { ...DNA_CALCULATIONS, baseCounts: { ...DNA_BASE_COUNTS, C: -1 } },
        false,
      ],
      [
        "negative G count",
        { ...DNA_CALCULATIONS, baseCounts: { ...DNA_BASE_COUNTS, G: -1 } },
        false,
      ],
      [
        "negative T count",
        { ...DNA_CALCULATIONS, baseCounts: { ...DNA_BASE_COUNTS, T: -1 } },
        false,
      ],
      [
        "negative other count",
        { ...DNA_CALCULATIONS, baseCounts: { ...DNA_BASE_COUNTS, other: -1 } },
        false,
      ],
      [
        "negative U count",
        { ...DNA_CALCULATIONS, baseCounts: { A: 1, C: 1, G: 1, U: -1, other: 0 } },
        false,
      ],
      ["unknown base", { ...DNA_CALCULATIONS, baseCounts: { ...DNA_BASE_COUNTS, X: 1 } }, false],
      ["negative length", { ...DNA_CALCULATIONS, length: -1 }, false],
      ["fractional length", { ...DNA_CALCULATIONS, length: 4.5 }, false],
      ["GC fraction above one", { ...DNA_CALCULATIONS, gcFraction: 1.1 }, false],
      ["GC fraction below zero", { ...DNA_CALCULATIONS, gcFraction: -0.1 }, false],
      ["GC fraction as a string", { ...DNA_CALCULATIONS, gcFraction: "0.5" }, false],
      ["negative molecular weight", { ...DNA_CALCULATIONS, molecularWeight: -1 }, false],
      ["string pmol per microgram", { ...DNA_CALCULATIONS, pmolPerUg: "1.5" }, false],
      ["negative ug per ml per A260", { ...DNA_CALCULATIONS, ugPerMlPerA260: -50 }, false],
      [
        "missing ug per pmol",
        {
          length: 4,
          baseCounts: DNA_BASE_COUNTS,
          gcFraction: 0.5,
          molecularWeight: 1,
          pmolPerUg: 1,
          ugPerMlPerA260: 50,
        },
        false,
      ],
      [
        "missing base counts",
        {
          length: 4,
          gcFraction: 0.5,
          molecularWeight: 1,
          pmolPerUg: 1,
          ugPerPmol: 1,
          ugPerMlPerA260: 50,
        },
        false,
      ],
      ["extra key", { ...DNA_CALCULATIONS, x: 1 }, false],
    ]);
  });
});

describe("protein properties contract", () => {
  it("accepts an optional selection and a pH in [0, 14]", () => {
    check(proteinPropertiesSpec.validateParameters, [
      ["no options", {}, true],
      ["pH zero", { ph: 0 }, true],
      ["pH fourteen", { ph: 14 }, true],
      ["selection", { selection: { start: 0, end: 3 } }, true],
      ["empty selection", { selection: { start: 0, end: 0 } }, true],
      ["selection from zero", { selection: { start: 0, end: 1 } }, true],
      ["both", { ph: 7.4, selection: { start: 0, end: 3 } }, true],
      ["pH above fourteen", { ph: 14.1 }, false],
      ["pH below zero", { ph: -0.1 }, false],
      ["pH as a string", { ph: "7.4" }, false],
      ["valid selection with bad pH", { selection: { start: 0, end: 3 }, ph: 15 }, false],
      ["negative selection start", { selection: { start: -1, end: 3 } }, false],
      ["fractional selection end", { selection: { start: 0, end: 3.5 } }, false],
      ["negative selection end", { selection: { start: 0, end: -1 } }, false],
      ["selection missing end", { selection: { start: 0 } }, false],
      ["selection extra key", { selection: { start: 0, end: 3, x: 1 } }, false],
      ["unknown key", { residues: "MK" }, false],
    ]);
  });

  it("requires a 20-residue composition with unique one-letter residues", () => {
    const BLOCK = PROTEIN_BLOCK;
    const OUTPUT = { ph: 7.4, whole: BLOCK, selection: null };
    const withComposition = (composition: readonly JsonValue[]) => ({
      ...OUTPUT,
      whole: { ...BLOCK, composition },
    });
    check(proteinPropertiesSpec.validateExpected, [
      ["whole only", OUTPUT, true],
      ["selection block", { ...OUTPUT, selection: BLOCK }, true],
      ["negative pH", { ...OUTPUT, ph: -1 }, false],
      ["pH zero", { ...OUTPUT, ph: 0 }, true],
      ["pH fourteen", { ...OUTPUT, ph: 14 }, true],
      ["pH above fourteen", { ...OUTPUT, ph: 15 }, false],
      ["pH as a string", { ...OUTPUT, ph: "7.4" }, false],
      ["missing selection key", { ph: 7.4, whole: BLOCK }, false],
      ["selection is a number", { ...OUTPUT, selection: 1 }, false],
      ["zero length", { ...OUTPUT, whole: { ...BLOCK, length: 0 } }, false],
      ["fractional length", { ...OUTPUT, whole: { ...BLOCK, length: 20.5 } }, false],
      ["zero molecular weight", { ...OUTPUT, whole: { ...BLOCK, molecularWeight: 0 } }, false],
      [
        "molecular weight as a string",
        { ...OUTPUT, whole: { ...BLOCK, molecularWeight: "2000" } },
        false,
      ],
      [
        "valid average weight with a zero monoisotopic weight",
        { ...OUTPUT, whole: { ...BLOCK, monoisotopicMolecularWeight: 0 } },
        false,
      ],
      [
        "negative extinction coefficient",
        { ...OUTPUT, whole: { ...BLOCK, extinctionCoefficient: { reduced: -1, oxidized: 1 } } },
        false,
      ],
      [
        "zero extinction coefficients",
        { ...OUTPUT, whole: { ...BLOCK, extinctionCoefficient: { reduced: 0, oxidized: 0 } } },
        true,
      ],
      [
        "negative oxidized extinction coefficient",
        { ...OUTPUT, whole: { ...BLOCK, extinctionCoefficient: { reduced: 1, oxidized: -1 } } },
        false,
      ],
      [
        "negative oxidized absorbance",
        { ...OUTPUT, whole: { ...BLOCK, absorbance: { reduced: 1, oxidized: -1 } } },
        false,
      ],
      [
        "missing oxidized absorbance",
        { ...OUTPUT, whole: { ...BLOCK, absorbance: { reduced: 1 } } },
        false,
      ],
      [
        "absorbance extra key",
        { ...OUTPUT, whole: { ...BLOCK, absorbance: { reduced: 1, oxidized: 1, x: 1 } } },
        false,
      ],
      ["pI above fourteen", { ...OUTPUT, whole: { ...BLOCK, isoelectricPoint: 14.1 } }, false],
      ["pI zero", { ...OUTPUT, whole: { ...BLOCK, isoelectricPoint: 0 } }, true],
      ["pI fourteen", { ...OUTPUT, whole: { ...BLOCK, isoelectricPoint: 14 } }, true],
      ["pI below zero", { ...OUTPUT, whole: { ...BLOCK, isoelectricPoint: -0.1 } }, false],
      ["pI as a string", { ...OUTPUT, whole: { ...BLOCK, isoelectricPoint: "7" } }, false],
      ["charge as a string", { ...OUTPUT, whole: { ...BLOCK, charge: "0" } }, false],
      ["nineteen residues", withComposition(COMPOSITION.slice(0, 19)), false],
      [
        "twenty-one residues",
        withComposition([...COMPOSITION, { residue: "X", number: 1, percent: 5 }]),
        false,
      ],
      [
        "duplicate residue",
        withComposition([...COMPOSITION.slice(0, 19), { residue: "A", number: 1, percent: 5 }]),
        false,
      ],
      [
        "two-letter residue",
        withComposition([...COMPOSITION.slice(0, 19), { residue: "AA", number: 1, percent: 5 }]),
        false,
      ],
      [
        "negative residue number",
        withComposition([...COMPOSITION.slice(0, 19), { residue: "Z", number: -1, percent: 5 }]),
        false,
      ],
      [
        "percent above one hundred",
        withComposition([...COMPOSITION.slice(0, 19), { residue: "Z", number: 1, percent: 101 }]),
        false,
      ],
      [
        "tally extra key",
        withComposition([
          ...COMPOSITION.slice(0, 19),
          { residue: "Z", number: 1, percent: 5, x: 1 },
        ]),
        false,
      ],
      [
        "missing composition",
        {
          ...OUTPUT,
          whole: {
            length: 20,
            molecularWeight: 2000,
            monoisotopicMolecularWeight: 1990,
            extinctionCoefficient: { reduced: 1, oxidized: 1 },
            absorbance: { reduced: 1, oxidized: 1 },
            isoelectricPoint: 7,
            charge: 0,
          },
        },
        false,
      ],
      ["output extra key", { ...OUTPUT, x: 1 }, false],
    ]);
  });
});

describe("alignment contract", () => {
  const SCORING = { match: 1, mismatch: -1, gapOpen: -2, gapExtend: -0.5 } as const;

  it("accepts both alignment modes with a full scoring block", () => {
    check(pairwiseAlignmentSpec.validateParameters, [
      ["global", { mode: "global", ...SCORING }, true],
      ["local", { mode: "local", ...SCORING }, true],
      ["unknown mode", { mode: "semiglobal", ...SCORING }, false],
      ["missing mode", SCORING, false],
      ["string match", { mode: "global", ...SCORING, match: "1" }, false],
      ["missing gap extend", { mode: "global", match: 1, mismatch: -1, gapOpen: -2 }, false],
      ["unknown key", { mode: "global", ...SCORING, gap: 1 }, false],
    ]);
  });

  it("bounds identity inside [0, 1]", () => {
    const OUTPUT = { target: "ACGT", query: "ACGT", score: 4, identity: 0.5, gaps: 0 };
    check(pairwiseAlignmentSpec.validateExpected, [
      ["one alignment", OUTPUT, true],
      ["identity zero", { ...OUTPUT, identity: 0 }, true],
      ["identity one", { ...OUTPUT, identity: 1 }, true],
      ["identity above one", { ...OUTPUT, identity: 1.1 }, false],
      ["identity below zero", { ...OUTPUT, identity: -0.1 }, false],
      ["identity as a string", { ...OUTPUT, identity: "0.5" }, false],
      ["numeric target", { ...OUTPUT, target: 4 }, false],
      ["string score", { ...OUTPUT, score: "4" }, false],
      ["fractional gaps", { ...OUTPUT, gaps: 0.5 }, false],
      ["missing query", { target: "ACGT", score: 4, identity: 0.5, gaps: 0 }, false],
      ["extra key", { ...OUTPUT, x: 1 }, false],
    ]);
  });

  it("requires a positive overlap and an identity in [0, 1]", () => {
    const PARAMETERS = { minOverlap: 1, minIdentity: 0, ...SCORING };
    check(contigOverlapSpec.validateParameters, [
      ["minimum overlap", PARAMETERS, true],
      ["full identity", { ...PARAMETERS, minOverlap: 20, minIdentity: 1 }, true],
      ["zero overlap", { ...PARAMETERS, minOverlap: 0 }, false],
      ["fractional overlap", { ...PARAMETERS, minOverlap: 1.5 }, false],
      ["identity above one", { ...PARAMETERS, minIdentity: 1.1 }, false],
      ["identity below zero", { ...PARAMETERS, minIdentity: -0.1 }, false],
      ["identity as a string", { ...PARAMETERS, minIdentity: "0.5" }, false],
      ["bad scoring", { ...PARAMETERS, match: "1" }, false],
      ["missing min identity", { minOverlap: 1, ...SCORING }, false],
      ["extra key", { ...PARAMETERS, x: 1 }, false],
    ]);
  });

  it("validates the overlap orientation and integer geometry", () => {
    const OUTPUT = {
      orientation: "a-before-b",
      aStart: 0,
      aEnd: 10,
      bStart: 10,
      bEnd: 20,
      overlapLength: 10,
      matches: 9,
      mismatches: 1,
      gaps: 0,
      identity: 0.9,
      score: 8,
    };
    check(contigOverlapSpec.validateExpected, [
      ["a before b", OUTPUT, true],
      ["b before a", { ...OUTPUT, orientation: "b-before-a" }, true],
      ["unknown orientation", { ...OUTPUT, orientation: "a-before-c" }, false],
      ["fractional start", { ...OUTPUT, aStart: 0.5 }, false],
      ["string end", { ...OUTPUT, bEnd: "20" }, false],
      [
        "missing overlap length",
        {
          orientation: "a-before-b",
          aStart: 0,
          aEnd: 10,
          bStart: 10,
          bEnd: 20,
          matches: 9,
          mismatches: 1,
          gaps: 0,
          identity: 0.9,
          score: 8,
        },
        false,
      ],
      ["identity above one", { ...OUTPUT, identity: 1.5 }, false],
      ["score as a string", { ...OUTPUT, score: "8" }, false],
      ["extra key", { ...OUTPUT, x: 1 }, false],
    ]);
  });
});

/**
 * The published contract text of every operation spec: the capability fields an
 * engine advertises and the golden comparison rules a verifier applies. The text
 * is a refusal contract, so it is pinned verbatim rather than sampled.
 */
const TEXT = {
  MELTING_TEMPERATURE:
    "A nearest-neighbor Tm is a sum of at most ~39 stacking/initiation terms near 0.1-20 " +
    "kcal/mol. In IEEE-754 double (2^-53 ≈ 1.1e-16 relative) an implementation that reorders " +
    "those sums drifts by well under 1e-12 °C; 1e-6 °C is ~1e6× that bound yet ~1e-5 of the 0.1 " +
    "°C value legacy and certificates display. It therefore tolerates summation order without " +
    "hiding a wrong parameter table, salt correction or formula.",
  INTEGER_COORDINATE:
    "Integer coordinate or count. A one-base difference is a different biological answer, so " +
    "exact equality is required.",
  STRAND: "Strand is a +1/-1 discriminator, not a quantity.",
  TERMINAL_ASSEMBLY_FRAGMENT:
    "0-based request fragment index. A one-fragment difference is a different composition, so " +
    "exact equality is required.",
  GOLDEN_GATE_COMPOSITION:
    "0-based substrate index: 0 is the vector and 1 the insert. A different index is a different " +
    "composition.",
  GOLDEN_GATE_JUNCTION:
    "Junction position is a 0-based coordinate in the circular product string; a one-base shift " +
    "is a different junction.",
  ALIGNMENT_SCORE:
    "An affine-gap DP score is a sum of at most N match, mismatch and gap terms of magnitude " +
    "0.1-2. In IEEE-754 double (2^-53 ≈ 1.1e-16 relative) a different summation order over a few " +
    "thousand terms drifts by well under 1e-12; 1e-9 absorbs that without hiding a wrong scoring " +
    "model, mismatch count or gap penalty.",
  ALIGNMENT_IDENTITY:
    "Identity is an integer match count divided by an integer gapped length. The two candidate " +
    "evaluation orders differ only in the last bits of the IEEE-754 quotient; 1e-12 is far below " +
    "one base in any Sanger read yet absorbs that rounding.",
  CRISPR_GC_CONTENT:
    "GC content is an integer G+C count divided by an integer guide length. A different " +
    "evaluation order can only perturb the last bits of the IEEE-754 quotient, and 1e-12 is far " +
    "below one base in any guide.",
  CRISPR_EFFICACY:
    "The legacy on_target_score heuristic publishes four decimal places. The port computes the " +
    "same sums without rounding, so 1e-4 accepts the legacy's published precision without hiding " +
    "a different weight, penalty or clamp.",
  CODON_SCORE:
    "CAI is the geometric mean of per-codon ratios built from the caller's fractions. The legacy " +
    "and port paths use the same IEEE-754 log/exp operations over at most a few thousand codons; " +
    "1e-12 absorbs only last-bit drift and cannot hide a wrong fraction, group maximum or codon " +
    "count.",
  GEL_POSITION:
    "A position is a ratio of base-10 logarithms of integer sizes multiplied by a " +
    "piecewise-linear agarose factor. The legacy Python math.log10 and the port's Math.log10 can " +
    "differ only in the last bits, so 1e-12 absorbs library rounding while staying far below any " +
    "visible band shift.",
  RNA_FOLD_ENERGY:
    "The port reproduces seqfold's Turner-2004 sums and its one-then-two-decimal rounding. Only " +
    "IEEE-754 library drift in Math.log and the final additions can differ between the " +
    "Python/Rust oracle and the TypeScript port; 1e-9 kcal/mol absorbs that while remaining far " +
    "below the 0.01 kcal/mol the oracle reports.",
  PRIMER_GC:
    "GC percent is the integer G+C count divided by the integer primer length and multiplied by " +
    "100. The multiplication order can differ in the last bit of the IEEE-754 result; 1e-12 " +
    "absorbs only that drift and cannot hide a different count or denominator.",
  PRIMER_TM:
    "Binding-site Tm is the existing melting-temperature model (DNA_NN4, Na 50 mM, oligo 250 nM), " +
    "and the same 1e-6 °C tolerance the melting-temperature contract uses absorbs summation-order " +
    "drift without hiding a wrong parameter table or salt correction. A null Tm is compared " +
    "exactly and declares that the model cannot evaluate a degenerate or one-base primer.",
  OLIGO_HAIRPIN_DG:
    "Measured corpus maximum 1.144 kcal/mol and mean 0.717 (gc-rich-mixed-hairpin, where the " +
    "oracle's terminal-mismatch and tetraloop terms dominate). The hairpin Tm is not published: " +
    "the same model's internal Eq 11 Tm diverges from primer3 by up to 12.50 °C (mean 5.93) " +
    "because the omitted terminal-mismatch enthalpy dominates, so only dG is a contract quantity. " +
    "The clean-room model is published SantaLucia & Hicks (2004) stacking plus Table 4 loop " +
    "initiation, the 3-nt closing A-T penalty, the self-complementary symmetry correction and the " +
    "Eq 5 salt correction; it has no terminal-mismatch, tri/tetraloop-bonus, mismatch, bulge or " +
    "dangling-end parameter, so it is a documented approximation of the primer3 oracle rather " +
    "than primer3 parity. Per-case measurements are recorded with the science test suite.",
  OLIGO_HOMODIMER_DG:
    "Measured corpus maximum 0.476 kcal/mol and mean 0.445 (palindromic-homodimer, the " +
    "symmetry-correction case). Duplexes use the published Eq 1 duplex model (initiation, " +
    "terminal A-T penalty, stacking, symmetry) and Eq 5 salt correction over contiguous perfect " +
    "Watson-Crick stems only; primer3 additionally aligns mismatched base pairs and dangling " +
    "ends, which can be more stable. Structures outside that search space are named exceptions in " +
    "the contract, not absorbed by this bound.",
  OLIGO_HOMODIMER_TM:
    "Measured corpus maximum 3.30 °C and mean 2.24 (palindromic-homodimer). Duplexes use the " +
    "published Eq 1 duplex model (initiation, terminal A-T penalty, stacking, symmetry) and Eq 5 " +
    "salt correction over contiguous perfect Watson-Crick stems only; primer3 additionally aligns " +
    "mismatched base pairs and dangling ends, which can be more stable. Structures outside that " +
    "search space are named exceptions in the contract, not absorbed by this bound.",
  OLIGO_HETERODIMER_DG:
    "Measured corpus maximum 1.067 kcal/mol and mean 0.479 (gc-rich-duplex, a 20-pair alternating " +
    "stem whose unified-table orientation is canonically chosen). Duplexes use the published Eq 1 " +
    "duplex model (initiation, terminal A-T penalty, stacking, symmetry) and Eq 5 salt correction " +
    "over contiguous perfect Watson-Crick stems only; primer3 additionally aligns mismatched base " +
    "pairs and dangling ends, which can be more stable. Structures outside that search space are " +
    "named exceptions in the contract, not absorbed by this bound.",
  OLIGO_HETERODIMER_TM:
    "Measured corpus maximum 3.30 °C and mean 1.76 (palindromic-both-strands). Duplexes use the " +
    "published Eq 1 duplex model (initiation, terminal A-T penalty, stacking, symmetry) and Eq 5 " +
    "salt correction over contiguous perfect Watson-Crick stems only; primer3 additionally aligns " +
    "mismatched base pairs and dangling ends, which can be more stable. Structures outside that " +
    "search space are named exceptions in the contract, not absorbed by this bound.",
  PCR_PRIMER_GC:
    "GC percent is the integer G+C count divided by the integer primer length and multiplied by " +
    "100, the same convention as the primer-binding-sites contract. Complementing a " +
    "reverse-primer candidate preserves its G+C count, so the published primer and the top-strand " +
    "candidate give bit-identical values; 1e-12 absorbs only last-bit drift.",
  PCR_PRIMER_TM:
    "Primer Tm is the existing melting-temperature model (DNA_NN4, Na 50 mM, oligo 250 nM), and " +
    "the same 1e-6 °C tolerance the melting-temperature contract uses. The published value is " +
    "measured on the published primer; selection scores the top-strand candidate, and the two " +
    "differ only through Biopython's summation order over the stacked pairs (measured corpus " +
    "maximum 5.7e-14 °C), far below this bound and far above any parameter difference.",
  OVERLAPPING_PRIMER_GC:
    "GC percent is the integer G+C count divided by the integer published primer length (binding " +
    "region plus 5' overlap tail) and multiplied by 100, the primer-binding-sites convention. " +
    "Complementing a reverse candidate preserves its G+C count, so a published primer and its " +
    "top-strand representation give bit-identical values; 1e-12 absorbs only last-bit drift.",
  OVERLAPPING_PRIMER_TM:
    "The published Tm is the annealing-duplex Tm of the binding region, measured by the existing " +
    "melting-temperature model (DNA_NN4, Na 50 mM, oligo 250 nM) at the same conditions as " +
    "pcr-primer-design, and the 1e-6 °C tolerance is the melting-temperature contract's. The " +
    "legacy binding_region helper publishes the same quantity; a reverse binding region and its " +
    "top-strand candidate differ only through summation order, far below this bound and far above " +
    "any parameter-table or salt-correction error.",
  OVERLAPPING_PRIMER_OVERLAP_TM:
    "The 5' tail's annealing-duplex Tm is the existing melting-temperature model (DNA_NN4, Na 50 " +
    "mM, oligo 250 nM, dnac2 0) evaluated on the published tail, the same conditions and 1e-6 °C " +
    "bound the binding Tm uses. A tail too short for the model (empty or one base) publishes the " +
    "0 sentinel, which is exact rather than measured; every measured tail is read from the same " +
    "model, so only last-bit summation drift is absorbed.",
  DNA_CALCULATIONS_COUNT:
    "Integer count. A one-base difference is a different molecule, so exact equality is required.",
  DNA_GC_FRACTION:
    "GC fraction is an integer G plus C count divided by an integer length. The legacy service " +
    "and this port evaluate that one IEEE-754 division on identical integers, so a difference is " +
    "a different count, not a rounding order.",
  DNA_MOLECULAR_WEIGHT:
    "Residue masses are published 0.0001-Da constants and both implementations sum them with " +
    "Neumaier compensation, so the measured differential against Biopython 1.87 is exactly 0.0 Da " +
    "over 288 probes across all six strand/topology variants. One ulp at the largest probe (3000 " +
    "bp double-stranded, about 1.9 MDa) is 2.3e-10 Da; 1e-6 Da is about 4300 ulp, yet 1.8e7 times " +
    "smaller than the 18.0153 Da circular correction and 3e8 times smaller than the lightest " +
    "residue, so it cannot hide a wrong end-group rule, strand count or residue mass.",
  DNA_PMOL_PER_UG:
    "pmol/ug is 1e6 divided by the published molecular weight. With an identical weight the " +
    "quotient is the same IEEE-754 value; a difference is a different formula or mass.",
  DNA_UG_PER_PMOL:
    "ug/pmol is the published molecular weight divided by 1e6; the division by a power of ten is " +
    "exact in IEEE-754, so a difference is a different mass.",
  DNA_A260:
    "The A260 unit is a published integer constant: 50 for double-stranded DNA, 33 for " +
    "single-stranded DNA and 40 for RNA. A tolerance would hide a wrong strandedness or molecule.",
  MUTAGENESIS_GC:
    "GC percent is the integer G+C count of the published forward primer divided by its integer " +
    "length and multiplied by 100, the primer-binding-sites convention. The legacy oracle " +
    "publishes the same count as a 0-1 fraction; multiplying by 100 is the only difference, so " +
    "1e-12 absorbs last-bit drift and cannot hide a different count or denominator.",
  MUTAGENESIS_TM:
    "The annealed-duplex Tm is the existing melting-temperature model (DNA_NN4, Na 50 mM, oligo " +
    "250 nM, dnac2 0) evaluated on the same span the legacy design chose, and the same 1e-6 °C " +
    "tolerance the melting-temperature contract uses. Two independent implementations of one " +
    "published parameter set differ only by summation order, and the 224-probe differential " +
    "measured no difference at all (worst 0.0 °C), far below this bound and far above any " +
    "parameter-table or salt-correction error.",
  PROTEIN_COUNT:
    "An integer count. Amino-acid composition is an exact tally, so a one-residue difference is a " +
    "different protein and must fail rather than pass inside a tolerance.",
  PROTEIN_PERCENT:
    "Percent of the column's residue count. Both sides divide the same integer count by the same " +
    "integer length and multiply by 100, so the quotient is one IEEE-754 value; a difference is a " +
    "different count or denominator, not a rounding order.",
  PROTEIN_EXTINCTION:
    "Extinction is a published integer linear combination of the W, Y and paired C counts (5500, " +
    "1490 and 125 M-1 cm-1). A difference is a different count or coefficient.",
  PROTEIN_MOLECULAR_WEIGHT:
    "Both implementations sum the published Biopython amino-acid table with Neumaier compensation " +
    "and subtract the same water constant, so the measured differential is exactly 0.0 Da on " +
    "every probe. One ulp at ubiquitin (about 8.5 kDa) is 1.8e-12 Da; 1e-6 Da is far below the " +
    "0.0001-Da table resolution, so it cannot hide a wrong residue, end-group or " +
    "monoisotopic-table rule.",
  PROTEIN_MONOISOTOPIC_WEIGHT:
    "Same summation and water convention as the average weight, on the monoisotopic table (water " +
    "18.010565 Da). Both sides publish the same double; 1e-6 Da is below the 1e-6-Da table " +
    "resolution and cannot mask a table swap.",
  PROTEIN_ABSORBANCE_REDUCED:
    "A280 of a 0.1 % solution is the published extinction coefficient divided by the published " +
    "average weight. With identical operands the quotient is the same double; 1e-9 is three " +
    "orders below the three-decimal display and cannot hide a formula error.",
  PROTEIN_ABSORBANCE_OXIDIZED:
    "Same division as the reduced absorbance with the oxidized coefficient; 1e-9 is far below the " +
    "displayed precision.",
  PROTEIN_ISOELECTRIC_POINT:
    "The pI is the midpoint of a bisection that stops at a 1e-4-pH bracket, so the returned value " +
    "is only defined to that bracket width. 1e-3 pH is ten times the bracket, three times below " +
    "the two-decimal display, and cannot hide a wrong pKa set or a missing terminal charge (those " +
    "shift pI by tenths).",
  PROTEIN_CHARGE:
    "Net charge is a deterministic Henderson-Hasselbalch sum over the same seven pKa keys in the " +
    "same order, so the measured differential against Biopython is exactly 0.0 e; 1e-9 e is three " +
    "orders below the two-decimal display.",
  PROTEIN_PH:
    "The requested pH is echoed exactly. It selects the Charge value and is never rounded.",
};

interface ContractRow {
  readonly spec: ScienceOperationSpec;
  readonly operation: string;
  readonly inputSchema: string;
  readonly outputSchema: string;
  readonly outputKind: string;
  readonly description: string;
}

const CONTRACTS: readonly ContractRow[] = [
  {
    spec: reverseComplementSpec,
    operation: "reverse-complement",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-sequence-v1",
    outputKind: "sequence",
    description: "IUPAC-aware reverse complement of one DNA sequence input",
  },
  {
    spec: translationSpec,
    operation: "translation",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-protein-sequence-v1",
    outputKind: "protein-sequence",
    description:
      "NCBI codon-table translation of a DNA input at a 0/1/2 reading frame in any genetic code " +
      "NCBI defines (1-33)",
  },
  {
    spec: meltingTemperatureSpec,
    operation: "melting-temperature",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-melting-temperature-v1",
    outputKind: "melting-temperature",
    description: "Nearest-neighbor melting temperature of a DNA oligo input in degrees Celsius",
  },
  {
    spec: restrictionDigestSpec,
    operation: "restriction-digest",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-restriction-digest-v1",
    outputKind: "restriction-digest",
    description: "Restriction sites on both strands and top-strand digest fragments",
  },
  {
    spec: pcrAmplificationSpec,
    operation: "pcr-amplification",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-pcr-product-v1",
    outputKind: "pcr-product",
    description:
      "PCR product of a primer pair on a linear or circular template input, with an exact 3' " +
      "annealing footprint and an optional polymerase end change",
  },
  {
    spec: orfFindingSpec,
    operation: "orf-finding",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-orf-list-v1",
    outputKind: "orf-list",
    description:
      "Open reading frames on both strands in any genetic code NCBI defines (1-33), ordered as the " +
      "legacy finder returns them",
  },
  {
    spec: cloningDigestSpec,
    operation: "cloning-digest",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-cloning-digest-v1",
    outputKind: "cloning-digest",
    description:
      "Restriction digest with explicit 5-prime, 3-prime or blunt fragment ends and topology",
  },
  {
    spec: cloningLigationSpec,
    operation: "cloning-ligation",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-cloning-ligation-v1",
    outputKind: "cloning-ligation",
    description:
      "Ligation of fragments with declared cohesive ends, rejecting incompatible junctions",
  },
  {
    spec: gibsonAssemblySpec,
    operation: "gibson-assembly",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-gibson-assembly-v1",
    outputKind: "gibson-assembly",
    description:
      "Gibson/NEBuilder HiFi assembly as the whole pydna product set: searches every fragment order " +
      "and orientation for terminal homology of at least overlap bases, with each product's source " +
      "composition and no first-product guarantee",
  },
  {
    spec: inFusionAssemblySpec,
    operation: "in-fusion-assembly",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-in-fusion-assembly-v1",
    outputKind: "in-fusion-assembly",
    description:
      "In-Fusion assembly as the whole pydna product set: the same graph search as gibson-assembly " +
      'with pydna\'s terminal_overlap(trim_ends="3\'") junction rule instead of "5\'", with each ' +
      "product's source composition and no first-product guarantee",
  },
  {
    spec: goldenGateAssemblySpec,
    operation: "golden-gate-assembly",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-golden-gate-assembly-v1",
    outputKind: "golden-gate-assembly",
    description:
      "Golden Gate assembly: digests a vector and one or more inserted fragments, each at the two " +
      "Type IIS recognition sites of the selected enzyme, ligates the complementary cohesive ends " +
      "of every junction into one circular product in the declared fragment order, and reports the " +
      "composition and junction overhangs; it predicts no assembly fidelity and designs no primers",
  },
  {
    spec: pcrOverlapExtensionSpec,
    operation: "pcr-overlap-extension",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-pcr-product-v1",
    outputKind: "pcr-product",
    description: "Overlap-extension fusion of per-fragment PCR products by exact terminal overlap",
  },
  {
    spec: pcrInverseSpec,
    operation: "pcr-inverse",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-pcr-product-v1",
    outputKind: "pcr-product",
    description:
      "Inverse PCR on a circular template, with outward-facing primers across the origin",
  },
  {
    spec: enzymeSiteSearchSpec,
    operation: "enzyme-site-search",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-enzyme-site-search-v1",
    outputKind: "enzyme-site-search",
    description:
      "Restriction sites on both strands with Dam, Dcm and EcoKI methylation-blocked cuts",
  },
  {
    spec: pairwiseAlignmentSpec,
    operation: "pairwise-alignment",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-pairwise-alignment-v1",
    outputKind: "pairwise-alignment",
    description:
      "Global or local affine-gap pairwise alignment of two sequence inputs, with score and identity",
  },
  {
    spec: contigOverlapSpec,
    operation: "contig-overlap",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-contig-overlap-v1",
    outputKind: "contig-overlap",
    description:
      "End-anchored overlap check for two reads, rejecting pairs below a minimum overlap or identity",
  },
  {
    spec: crisprGuideFindingSpec,
    operation: "crispr-guide-finding",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-crispr-guides-v1",
    outputKind: "crispr-guides",
    description:
      "CRISPR guide enumeration on both strands with configurable IUPAC PAM, GC content and " +
      "efficacy breakdown",
  },
  {
    spec: crisprOffTargetScanSpec,
    operation: "crispr-off-target-scan",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-crispr-off-target-scan-v1",
    outputKind: "crispr-off-target-scan",
    description:
      "Reference-genome off-target search; explicitly unsupported because it requires the " +
      "Cas-OFFinder binary",
  },
  {
    spec: codonUsageSpec,
    operation: "codon-usage",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-codon-usage-v1",
    outputKind: "codon-usage",
    description:
      "Sharp and Li codon adaptation index for a coding sequence against a caller-supplied codon " +
      "table",
  },
  {
    spec: codonOptimisationSpec,
    operation: "codon-optimisation",
    inputSchema: "science-protein-sequence-v1",
    outputSchema: "science-codon-usage-v1",
    outputKind: "codon-optimisation",
    description:
      "Deterministic preferred-codon recoding of a protein sequence against a caller-supplied codon " +
      "table",
  },
  {
    spec: gelSimulationSpec,
    operation: "gel-simulation",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-gel-simulation-v1",
    outputKind: "gel-simulation",
    description:
      "Log-linear agarose-gel band positions for fragment sizes, with an optional ladder on the " +
      "same scale and an optional TBE or TAE buffer",
  },
  {
    spec: rnaFoldSpec,
    operation: "rna-fold",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-rna-fold-v1",
    outputKind: "rna-fold",
    description:
      "Turner-model minimum-free-energy RNA secondary structure as dot-bracket, pairs and kcal/mol",
  },
  {
    spec: primerBindingSitesSpec,
    operation: "primer-binding-sites",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-primer-binding-sites-v1",
    outputKind: "primer-binding-sites",
    description:
      "Exact IUPAC-aware primer binding sites on both strands, with circular origin wrapping, GC " +
      "and Tm",
  },
  {
    spec: oligoHairpinSpec,
    operation: "oligo-hairpin",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-oligo-structure-v1",
    outputKind: "oligo-hairpin",
    description:
      "Most stable intramolecular DNA hairpin: ΔG in kcal/mol at 50 mM Na+ and 37 °C; the two-state " +
      "Tm is withheld because the clean-room model does not validate it",
  },
  {
    spec: oligoHomodimerSpec,
    operation: "oligo-homodimer",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-oligo-structure-v1",
    outputKind: "oligo-homodimer",
    description:
      "Most stable DNA homodimer of an oligo with a second copy of itself: ΔG in kcal/mol and " +
      "two-state Tm in °C",
  },
  {
    spec: oligoHeterodimerSpec,
    operation: "oligo-heterodimer",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-oligo-structure-v1",
    outputKind: "oligo-heterodimer",
    description:
      "Most stable DNA heterodimer of two oligos in either order: ΔG in kcal/mol and two-state Tm " +
      "in °C",
  },
  {
    spec: pcrPrimerDesignSpec,
    operation: "pcr-primer-design",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-pcr-primer-design-v1",
    outputKind: "pcr-primer-design",
    description:
      "Edge-binding forward/reverse PCR primer pair whose amplicon is the template exactly: " +
      "shortest 18-30 bp edge region with Tm in a window of ±2 °C around the requested target " +
      "(default 60 °C), GC in [40, 60] % and no 3' single-base GC run over 5, with a best-effort " +
      "flag when only the Tm-nearest fallback qualifies",
  },
  {
    spec: overlappingPrimerDesignSpec,
    operation: "overlapping-primer-design",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-overlapping-primer-design-v1",
    outputKind: "overlapping-primer-design",
    description:
      "Gibson/In-Fusion/HiFi overlapping primer pairs for an ordered fragment set: each fragment's " +
      "shortest 18-30 bp edge region with Tm in [58, 62] °C, GC in [40, 60] % and no 3' single-base " +
      "GC run over 5, plus a 25 bp (15-40 bp window) 5' overlap copied from the adjacent fragment; " +
      "the overlap length follows an optional independent overlapTmTarget (30-80 °C) instead of the " +
      "binding Tm when given; an optional regenerateSites list appends the missing half of a split " +
      "restriction site between the tail and the binding region and publishes it as siteExtension; " +
      "each primer publishes its binding Tm and the 5' overlap's own Tm; circular assemblies wrap " +
      "the ends, linear assemblies leave the first forward and last reverse tails empty",
  },
  {
    spec: dnaCalculationsSpec,
    operation: "dna-calculations",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-dna-calculations-v1",
    outputKind: "dna-calculations",
    description:
      "Length, base counts, GC fraction, molecular weight and A260/mass conversions of one DNA or " +
      "RNA molecule",
  },
  {
    spec: mutagenesisPrimerDesignSpec,
    operation: "mutagenesis-primer-design",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-mutagenesis-primer-design-v1",
    outputKind: "mutagenesis-primer-design",
    description:
      "QuikChange-style mutagenic forward/reverse pair per codon row, centred on the mutation with " +
      "at least minFlank perfectly matching template bases on each side, a kit-dependent 25 or 35 " +
      "bp target length clamped to 25-45 bp, and the annealed-duplex Tm plus forward GC",
  },
  {
    spec: mutagenesisApplySpec,
    operation: "mutagenesis-apply",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-mutagenesis-apply-v1",
    outputKind: "mutagenesis-apply",
    description:
      "One simultaneous codon substitution per mutation row on the template, with the legacy " +
      "inserted/deleted length bookkeeping; non-codon rows and overlapping rows are refused by name",
  },
  {
    spec: silentSiteEditSpec,
    operation: "silent-site-edit",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-silent-site-edit-v1",
    outputKind: "silent-site-edit",
    description:
      "Synonymous codon substitutions inside a coding region that create at least one recognition " +
      "site or remove every occurrence of one, proven to reproduce the region's translation exactly " +
      "and sorted by substituted-base count then left-to-right position; an unknown enzyme, a " +
      "non-codon region, a stop introduction and an unattainable edit are refused by name",
  },
  {
    spec: proteinPropertiesSpec,
    operation: "protein-properties",
    inputSchema: "science-sequence-v1",
    outputSchema: "science-protein-properties-v1",
    outputKind: "protein-properties",
    description:
      "Length, average and monoisotopic molecular weight, extinction coefficient and A280, " +
      "isoelectric point, charge at a pH and amino-acid composition of one protein and of one " +
      "selected span",
  },
];

const TOLERANCES: readonly (readonly [ScienceOperationSpec, readonly ToleranceSpec[]])[] = [
  [reverseComplementSpec, []],
  [translationSpec, []],
  [
    meltingTemperatureSpec,
    [
      {
        path: "$.celsius",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.MELTING_TEMPERATURE,
      },
    ],
  ],
  [
    restrictionDigestSpec,
    [
      { path: "$.sites[].position", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.sites[].strand", mode: "exact", justification: TEXT.STRAND },
      { path: "$.sites[].cut", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.fragments[].start", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.fragments[].end", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.fragments[].length", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
    ],
  ],
  [
    pcrAmplificationSpec,
    [{ path: "$.length", mode: "exact", justification: TEXT.INTEGER_COORDINATE }],
  ],
  [
    orfFindingSpec,
    [
      { path: "$.orfs[].start", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.orfs[].end", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.orfs[].strand", mode: "exact", justification: TEXT.STRAND },
    ],
  ],
  [
    cloningDigestSpec,
    [
      { path: "$.cuts[].position", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.cuts[].strand", mode: "exact", justification: TEXT.STRAND },
      { path: "$.cuts[].cut", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.fragments[].start", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.fragments[].end", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.fragments[].length", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
    ],
  ],
  [
    cloningLigationSpec,
    [
      { path: "$.length", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.junctions[]", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
    ],
  ],
  [
    gibsonAssemblySpec,
    [
      {
        path: "$.products[].composition[].fragment",
        mode: "exact",
        justification: TEXT.TERMINAL_ASSEMBLY_FRAGMENT,
      },
      { path: "$.products[].composition[].orientation", mode: "exact", justification: TEXT.STRAND },
      {
        path: "$.products[].contributions[].fragment",
        mode: "exact",
        justification:
          "The contribution's fragment index must name the same request fragment as composition, so it is exact.",
      },
      {
        path: "$.products[].contributions[].orientation",
        mode: "exact",
        justification: TEXT.STRAND,
      },
      {
        path: "$.products[].contributions[].sourceStart",
        mode: "exact",
        justification:
          "0-based source coordinate; pydna trims by whole bases, so any difference is a different product.",
      },
      {
        path: "$.products[].contributions[].sourceEnd",
        mode: "exact",
        justification:
          "0-based half-open source coordinate; pydna trims by whole bases, so any difference is a different product.",
      },
      {
        path: "$.products[].contributions[].productStart",
        mode: "exact",
        justification:
          "0-based product coordinate; the contribution spans must tile the product exactly.",
      },
      {
        path: "$.products[].contributions[].productEnd",
        mode: "exact",
        justification:
          "0-based half-open product coordinate; the contribution spans must tile the product exactly.",
      },
      {
        path: "$.products[].terminalJunctions[].left.fragment",
        mode: "exact",
        justification:
          "The junction side names the request fragment the science matched, so it is exact.",
      },
      {
        path: "$.products[].terminalJunctions[].left.orientation",
        mode: "exact",
        justification: TEXT.STRAND,
      },
      {
        path: "$.products[].terminalJunctions[].left.start",
        mode: "exact",
        justification:
          "0-based coordinate on the oriented prepared fragment; a one-base difference is a different match.",
      },
      {
        path: "$.products[].terminalJunctions[].left.end",
        mode: "exact",
        justification:
          "0-based half-open coordinate on the oriented prepared fragment; a one-base difference is a different match.",
      },
      {
        path: "$.products[].terminalJunctions[].right.fragment",
        mode: "exact",
        justification:
          "The junction side names the request fragment the science matched, so it is exact.",
      },
      {
        path: "$.products[].terminalJunctions[].right.orientation",
        mode: "exact",
        justification: TEXT.STRAND,
      },
      {
        path: "$.products[].terminalJunctions[].right.start",
        mode: "exact",
        justification:
          "0-based coordinate on the oriented prepared fragment; a one-base difference is a different match.",
      },
      {
        path: "$.products[].terminalJunctions[].right.end",
        mode: "exact",
        justification:
          "0-based half-open coordinate on the oriented prepared fragment; a one-base difference is a different match.",
      },
      {
        path: "$.products[].terminalJunctions[].length",
        mode: "exact",
        justification: "The shared terminal length must equal the published sequence length.",
      },
      {
        path: "$.products[].terminalJunctions[].productWindows[].start",
        mode: "exact",
        justification:
          "0-based product coordinate; a window the closing trim pushes outside the product is an empty list.",
      },
      {
        path: "$.products[].terminalJunctions[].productWindows[].end",
        mode: "exact",
        justification:
          "0-based half-open product coordinate; a window the closing trim pushes outside the product is an empty list.",
      },
    ],
  ],
  [
    inFusionAssemblySpec,
    [
      {
        path: "$.products[].composition[].fragment",
        mode: "exact",
        justification: TEXT.TERMINAL_ASSEMBLY_FRAGMENT,
      },
      { path: "$.products[].composition[].orientation", mode: "exact", justification: TEXT.STRAND },
      {
        path: "$.products[].contributions[].fragment",
        mode: "exact",
        justification:
          "The contribution's fragment index must name the same request fragment as composition, so it is exact.",
      },
      {
        path: "$.products[].contributions[].orientation",
        mode: "exact",
        justification: TEXT.STRAND,
      },
      {
        path: "$.products[].contributions[].sourceStart",
        mode: "exact",
        justification:
          "0-based source coordinate; pydna trims by whole bases, so any difference is a different product.",
      },
      {
        path: "$.products[].contributions[].sourceEnd",
        mode: "exact",
        justification:
          "0-based half-open source coordinate; pydna trims by whole bases, so any difference is a different product.",
      },
      {
        path: "$.products[].contributions[].productStart",
        mode: "exact",
        justification:
          "0-based product coordinate; the contribution spans must tile the product exactly.",
      },
      {
        path: "$.products[].contributions[].productEnd",
        mode: "exact",
        justification:
          "0-based half-open product coordinate; the contribution spans must tile the product exactly.",
      },
      {
        path: "$.products[].terminalJunctions[].left.fragment",
        mode: "exact",
        justification:
          "The junction side names the request fragment the science matched, so it is exact.",
      },
      {
        path: "$.products[].terminalJunctions[].left.orientation",
        mode: "exact",
        justification: TEXT.STRAND,
      },
      {
        path: "$.products[].terminalJunctions[].left.start",
        mode: "exact",
        justification:
          "0-based coordinate on the oriented prepared fragment; a one-base difference is a different match.",
      },
      {
        path: "$.products[].terminalJunctions[].left.end",
        mode: "exact",
        justification:
          "0-based half-open coordinate on the oriented prepared fragment; a one-base difference is a different match.",
      },
      {
        path: "$.products[].terminalJunctions[].right.fragment",
        mode: "exact",
        justification:
          "The junction side names the request fragment the science matched, so it is exact.",
      },
      {
        path: "$.products[].terminalJunctions[].right.orientation",
        mode: "exact",
        justification: TEXT.STRAND,
      },
      {
        path: "$.products[].terminalJunctions[].right.start",
        mode: "exact",
        justification:
          "0-based coordinate on the oriented prepared fragment; a one-base difference is a different match.",
      },
      {
        path: "$.products[].terminalJunctions[].right.end",
        mode: "exact",
        justification:
          "0-based half-open coordinate on the oriented prepared fragment; a one-base difference is a different match.",
      },
      {
        path: "$.products[].terminalJunctions[].length",
        mode: "exact",
        justification: "The shared terminal length must equal the published sequence length.",
      },
      {
        path: "$.products[].terminalJunctions[].productWindows[].start",
        mode: "exact",
        justification:
          "0-based product coordinate; a window the closing trim pushes outside the product is an empty list.",
      },
      {
        path: "$.products[].terminalJunctions[].productWindows[].end",
        mode: "exact",
        justification:
          "0-based half-open product coordinate; a window the closing trim pushes outside the product is an empty list.",
      },
    ],
  ],
  [
    goldenGateAssemblySpec,
    [
      {
        path: "$.products[].composition[].fragment",
        mode: "exact",
        justification: TEXT.GOLDEN_GATE_COMPOSITION,
      },
      { path: "$.products[].composition[].orientation", mode: "exact", justification: TEXT.STRAND },
      {
        path: "$.products[].junctions[].position",
        mode: "exact",
        justification: TEXT.GOLDEN_GATE_JUNCTION,
      },
    ],
  ],
  [
    pcrOverlapExtensionSpec,
    [{ path: "$.length", mode: "exact", justification: TEXT.INTEGER_COORDINATE }],
  ],
  [pcrInverseSpec, [{ path: "$.length", mode: "exact", justification: TEXT.INTEGER_COORDINATE }]],
  [
    enzymeSiteSearchSpec,
    [
      { path: "$.sites[].position", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.sites[].strand", mode: "exact", justification: TEXT.STRAND },
      { path: "$.sites[].cut", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.blockedCuts[].cut", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
    ],
  ],
  [
    pairwiseAlignmentSpec,
    [
      {
        path: "$.score",
        mode: "absolute",
        value: 1e-9,
        unit: "score points",
        justification: TEXT.ALIGNMENT_SCORE,
      },
      {
        path: "$.identity",
        mode: "absolute",
        value: 1e-12,
        unit: "fraction",
        justification: TEXT.ALIGNMENT_IDENTITY,
      },
      { path: "$.gaps", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
    ],
  ],
  [
    contigOverlapSpec,
    [
      { path: "$.aStart", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.aEnd", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.bStart", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.bEnd", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.overlapLength", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.matches", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.mismatches", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.gaps", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      {
        path: "$.identity",
        mode: "absolute",
        value: 1e-12,
        unit: "fraction",
        justification: TEXT.ALIGNMENT_IDENTITY,
      },
      {
        path: "$.score",
        mode: "absolute",
        value: 1e-9,
        unit: "score points",
        justification: TEXT.ALIGNMENT_SCORE,
      },
    ],
  ],
  [
    crisprGuideFindingSpec,
    [
      { path: "$.guideLength", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.guides[].pamStart", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.guides[].spacerStart", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      {
        path: "$.guides[].gcContent",
        mode: "absolute",
        value: 1e-12,
        unit: "fraction",
        justification: TEXT.CRISPR_GC_CONTENT,
      },
      {
        path: "$.guides[].efficacy.gcScore",
        mode: "absolute",
        value: 0.0001,
        unit: "score points",
        justification: TEXT.CRISPR_EFFICACY,
      },
      {
        path: "$.guides[].efficacy.polyTPenalty",
        mode: "absolute",
        value: 0.0001,
        unit: "score points",
        justification: TEXT.CRISPR_EFFICACY,
      },
      {
        path: "$.guides[].efficacy.seedScore",
        mode: "absolute",
        value: 0.0001,
        unit: "score points",
        justification: TEXT.CRISPR_EFFICACY,
      },
      {
        path: "$.guides[].efficacy.pamProximalScore",
        mode: "absolute",
        value: 0.0001,
        unit: "score points",
        justification: TEXT.CRISPR_EFFICACY,
      },
      {
        path: "$.guides[].efficacy.selfComplementPenalty",
        mode: "absolute",
        value: 0.0001,
        unit: "score points",
        justification: TEXT.CRISPR_EFFICACY,
      },
      {
        path: "$.guides[].efficacy.homopolymerPenalty",
        mode: "absolute",
        value: 0.0001,
        unit: "score points",
        justification: TEXT.CRISPR_EFFICACY,
      },
      {
        path: "$.guides[].efficacy.total",
        mode: "absolute",
        value: 0.0001,
        unit: "score points",
        justification: TEXT.CRISPR_EFFICACY,
      },
    ],
  ],
  [
    crisprOffTargetScanSpec,
    [
      { path: "$.hits[].position", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.hits[].mismatches", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
    ],
  ],
  [
    codonUsageSpec,
    [
      {
        path: "$.cai",
        mode: "absolute",
        value: 1e-12,
        unit: "index",
        justification: TEXT.CODON_SCORE,
      },
    ],
  ],
  [
    codonOptimisationSpec,
    [
      {
        path: "$.cai",
        mode: "absolute",
        value: 1e-12,
        unit: "index",
        justification: TEXT.CODON_SCORE,
      },
    ],
  ],
  [
    gelSimulationSpec,
    [
      { path: "$.bands[].size", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.ladder.bands[].size", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      {
        path: "$.bands[].position",
        mode: "absolute",
        value: 1e-12,
        unit: "relative migration",
        justification: TEXT.GEL_POSITION,
      },
      {
        path: "$.ladder.bands[].position",
        mode: "absolute",
        value: 1e-12,
        unit: "relative migration",
        justification: TEXT.GEL_POSITION,
      },
    ],
  ],
  [
    rnaFoldSpec,
    [
      { path: "$.pairs[].i", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.pairs[].j", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      {
        path: "$.energy",
        mode: "absolute",
        value: 1e-9,
        unit: "kcal/mol",
        justification: TEXT.RNA_FOLD_ENERGY,
      },
    ],
  ],
  [
    primerBindingSitesSpec,
    [
      { path: "$.sites[].start", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.sites[].end", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.sites[].strand", mode: "exact", justification: TEXT.STRAND },
      {
        path: "$.sites[].gcPercent",
        mode: "absolute",
        value: 1e-12,
        unit: "%",
        justification: TEXT.PRIMER_GC,
      },
      {
        path: "$.sites[].tm",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.PRIMER_TM,
      },
    ],
  ],
  [
    oligoHairpinSpec,
    [
      {
        path: "$.dgKcal",
        mode: "absolute",
        value: 1.25,
        unit: "kcal/mol",
        justification: TEXT.OLIGO_HAIRPIN_DG,
      },
    ],
  ],
  [
    oligoHomodimerSpec,
    [
      {
        path: "$.dgKcal",
        mode: "absolute",
        value: 0.6,
        unit: "kcal/mol",
        justification: TEXT.OLIGO_HOMODIMER_DG,
      },
      {
        path: "$.tmCelsius",
        mode: "absolute",
        value: 3.5,
        unit: "°C",
        justification: TEXT.OLIGO_HOMODIMER_TM,
      },
    ],
  ],
  [
    oligoHeterodimerSpec,
    [
      {
        path: "$.dgKcal",
        mode: "absolute",
        value: 1.25,
        unit: "kcal/mol",
        justification: TEXT.OLIGO_HETERODIMER_DG,
      },
      {
        path: "$.tmCelsius",
        mode: "absolute",
        value: 3.5,
        unit: "°C",
        justification: TEXT.OLIGO_HETERODIMER_TM,
      },
    ],
  ],
  [
    pcrPrimerDesignSpec,
    [
      { path: "$.forward.bindingStart", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.forward.bindingEnd", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.reverse.bindingStart", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.reverse.bindingEnd", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.ampliconLength", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      {
        path: "$.forward.gcPercent",
        mode: "absolute",
        value: 1e-12,
        unit: "%",
        justification: TEXT.PCR_PRIMER_GC,
      },
      {
        path: "$.reverse.gcPercent",
        mode: "absolute",
        value: 1e-12,
        unit: "%",
        justification: TEXT.PCR_PRIMER_GC,
      },
      {
        path: "$.forward.tmCelsius",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.PCR_PRIMER_TM,
      },
      {
        path: "$.reverse.tmCelsius",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.PCR_PRIMER_TM,
      },
    ],
  ],
  [
    overlappingPrimerDesignSpec,
    [
      { path: "$.primers[].index", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      {
        path: "$.primers[].forward.bindingStart",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      {
        path: "$.primers[].forward.bindingEnd",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      {
        path: "$.primers[].forward.overlapLength",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      {
        path: "$.primers[].reverse.bindingStart",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      {
        path: "$.primers[].reverse.bindingEnd",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      {
        path: "$.primers[].reverse.overlapLength",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      {
        path: "$.primers[].forward.gcPercent",
        mode: "absolute",
        value: 1e-12,
        unit: "%",
        justification: TEXT.OVERLAPPING_PRIMER_GC,
      },
      {
        path: "$.primers[].reverse.gcPercent",
        mode: "absolute",
        value: 1e-12,
        unit: "%",
        justification: TEXT.OVERLAPPING_PRIMER_GC,
      },
      {
        path: "$.primers[].forward.tmCelsius",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.OVERLAPPING_PRIMER_TM,
      },
      {
        path: "$.primers[].reverse.tmCelsius",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.OVERLAPPING_PRIMER_TM,
      },
      {
        path: "$.primers[].forward.overlapTmCelsius",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.OVERLAPPING_PRIMER_OVERLAP_TM,
      },
      {
        path: "$.primers[].reverse.overlapTmCelsius",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.OVERLAPPING_PRIMER_OVERLAP_TM,
      },
    ],
  ],
  [
    dnaCalculationsSpec,
    [
      { path: "$.length", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.baseCounts.A", mode: "exact", justification: TEXT.DNA_CALCULATIONS_COUNT },
      { path: "$.baseCounts.C", mode: "exact", justification: TEXT.DNA_CALCULATIONS_COUNT },
      { path: "$.baseCounts.G", mode: "exact", justification: TEXT.DNA_CALCULATIONS_COUNT },
      { path: "$.baseCounts.T", mode: "exact", justification: TEXT.DNA_CALCULATIONS_COUNT },
      { path: "$.baseCounts.U", mode: "exact", justification: TEXT.DNA_CALCULATIONS_COUNT },
      { path: "$.baseCounts.other", mode: "exact", justification: TEXT.DNA_CALCULATIONS_COUNT },
      { path: "$.gcFraction", mode: "exact", justification: TEXT.DNA_GC_FRACTION },
      {
        path: "$.molecularWeight",
        mode: "absolute",
        value: 0.000001,
        unit: "Da",
        justification: TEXT.DNA_MOLECULAR_WEIGHT,
      },
      { path: "$.pmolPerUg", mode: "exact", justification: TEXT.DNA_PMOL_PER_UG },
      { path: "$.ugPerPmol", mode: "exact", justification: TEXT.DNA_UG_PER_PMOL },
      { path: "$.ugPerMlPerA260", mode: "exact", justification: TEXT.DNA_A260 },
    ],
  ],
  [
    mutagenesisPrimerDesignSpec,
    [
      { path: "$.pairs[].mutationOffset", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      {
        path: "$.pairs[].gcPercent",
        mode: "absolute",
        value: 1e-12,
        unit: "%",
        justification: TEXT.MUTAGENESIS_GC,
      },
      {
        path: "$.pairs[].tmCelsius",
        mode: "absolute",
        value: 0.000001,
        unit: "°C",
        justification: TEXT.MUTAGENESIS_TM,
      },
    ],
  ],
  [
    mutagenesisApplySpec,
    [
      { path: "$.length", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.inserted", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
      { path: "$.deleted", mode: "exact", justification: TEXT.INTEGER_COORDINATE },
    ],
  ],
  [
    silentSiteEditSpec,
    [
      {
        path: "$.candidates[].changes[].position",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      {
        path: "$.candidates[].createdSites[].position",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      { path: "$.candidates[].createdSites[].strand", mode: "exact", justification: TEXT.STRAND },
      {
        path: "$.candidates[].removedSites[].position",
        mode: "exact",
        justification: TEXT.INTEGER_COORDINATE,
      },
      { path: "$.candidates[].removedSites[].strand", mode: "exact", justification: TEXT.STRAND },
    ],
  ],
  [
    proteinPropertiesSpec,
    [
      { path: "$.ph", mode: "exact", justification: TEXT.PROTEIN_PH },
      { path: "$.whole.length", mode: "exact", justification: TEXT.PROTEIN_COUNT },
      {
        path: "$.whole.molecularWeight",
        mode: "absolute",
        value: 0.000001,
        unit: "Da",
        justification: TEXT.PROTEIN_MOLECULAR_WEIGHT,
      },
      {
        path: "$.whole.monoisotopicMolecularWeight",
        mode: "absolute",
        value: 0.000001,
        unit: "Da",
        justification: TEXT.PROTEIN_MONOISOTOPIC_WEIGHT,
      },
      {
        path: "$.whole.extinctionCoefficient.reduced",
        mode: "exact",
        justification: TEXT.PROTEIN_EXTINCTION,
      },
      {
        path: "$.whole.extinctionCoefficient.oxidized",
        mode: "exact",
        justification: TEXT.PROTEIN_EXTINCTION,
      },
      {
        path: "$.whole.absorbance.reduced",
        mode: "absolute",
        value: 1e-9,
        unit: "A280 per g/l",
        justification: TEXT.PROTEIN_ABSORBANCE_REDUCED,
      },
      {
        path: "$.whole.absorbance.oxidized",
        mode: "absolute",
        value: 1e-9,
        unit: "A280 per g/l",
        justification: TEXT.PROTEIN_ABSORBANCE_OXIDIZED,
      },
      {
        path: "$.whole.isoelectricPoint",
        mode: "absolute",
        value: 0.001,
        unit: "pH",
        justification: TEXT.PROTEIN_ISOELECTRIC_POINT,
      },
      {
        path: "$.whole.charge",
        mode: "absolute",
        value: 1e-9,
        unit: "e",
        justification: TEXT.PROTEIN_CHARGE,
      },
      { path: "$.whole.composition[].number", mode: "exact", justification: TEXT.PROTEIN_COUNT },
      {
        path: "$.whole.composition[].percent",
        mode: "absolute",
        value: 1e-9,
        unit: "%",
        justification: TEXT.PROTEIN_PERCENT,
      },
      { path: "$.selection.length", mode: "exact", justification: TEXT.PROTEIN_COUNT },
      {
        path: "$.selection.molecularWeight",
        mode: "absolute",
        value: 0.000001,
        unit: "Da",
        justification: TEXT.PROTEIN_MOLECULAR_WEIGHT,
      },
      {
        path: "$.selection.monoisotopicMolecularWeight",
        mode: "absolute",
        value: 0.000001,
        unit: "Da",
        justification: TEXT.PROTEIN_MONOISOTOPIC_WEIGHT,
      },
      {
        path: "$.selection.extinctionCoefficient.reduced",
        mode: "exact",
        justification: TEXT.PROTEIN_EXTINCTION,
      },
      {
        path: "$.selection.extinctionCoefficient.oxidized",
        mode: "exact",
        justification: TEXT.PROTEIN_EXTINCTION,
      },
      {
        path: "$.selection.absorbance.reduced",
        mode: "absolute",
        value: 1e-9,
        unit: "A280 per g/l",
        justification: TEXT.PROTEIN_ABSORBANCE_REDUCED,
      },
      {
        path: "$.selection.absorbance.oxidized",
        mode: "absolute",
        value: 1e-9,
        unit: "A280 per g/l",
        justification: TEXT.PROTEIN_ABSORBANCE_OXIDIZED,
      },
      {
        path: "$.selection.isoelectricPoint",
        mode: "absolute",
        value: 0.001,
        unit: "pH",
        justification: TEXT.PROTEIN_ISOELECTRIC_POINT,
      },
      {
        path: "$.selection.charge",
        mode: "absolute",
        value: 1e-9,
        unit: "e",
        justification: TEXT.PROTEIN_CHARGE,
      },
      {
        path: "$.selection.composition[].number",
        mode: "exact",
        justification: TEXT.PROTEIN_COUNT,
      },
      {
        path: "$.selection.composition[].percent",
        mode: "absolute",
        value: 1e-9,
        unit: "%",
        justification: TEXT.PROTEIN_PERCENT,
      },
    ],
  ],
];

describe("operation spec contracts", () => {
  it("publishes the versioned capability text of every operation", () => {
    for (const row of CONTRACTS) {
      expect(
        {
          operation: row.spec.operation,
          version: row.spec.version,
          inputSchema: row.spec.inputSchema,
          outputSchema: row.spec.outputSchema,
          outputKind: row.spec.outputKind,
          description: row.spec.description,
        },
        row.operation,
      ).toEqual({
        operation: row.operation,
        version: "1.0",
        inputSchema: row.inputSchema,
        outputSchema: row.outputSchema,
        outputKind: row.outputKind,
        description: row.description,
      });
    }
  });

  it("publishes every golden comparison rule with its justification", () => {
    for (const [spec, tolerances] of TOLERANCES) {
      expect(spec.tolerances, spec.operation).toEqual(tolerances);
    }
  });
});

describe("gel simulation expected output", () => {
  it("validates gel bands inside the unit position range", () => {
    const BAND = { size: 1000, position: 0.5, topology: "linear" } as const;
    check(gelSimulationSpec.validateExpected, [
      ["one band, no ladder", { topology: "linear", bands: [BAND], ladder: null }, true],
      [
        "supercoiled band",
        { topology: "supercoiled", bands: [{ ...BAND, topology: "supercoiled" }], ladder: null },
        true,
      ],
      [
        "position zero",
        { topology: "linear", bands: [{ ...BAND, position: 0 }], ladder: null },
        true,
      ],
      [
        "position one",
        { topology: "linear", bands: [{ ...BAND, position: 1 }], ladder: null },
        true,
      ],
      [
        "with ladder",
        { topology: "linear", bands: [BAND], ladder: { name: "L", bands: [BAND] } },
        true,
      ],
      ["unknown topology", { topology: "open", bands: [], ladder: null }, false],
      ["size zero", { topology: "linear", bands: [{ ...BAND, size: 0 }], ladder: null }, false],
      [
        "fractional size",
        { topology: "linear", bands: [{ ...BAND, size: 1.5 }], ladder: null },
        false,
      ],
      [
        "position above one",
        { topology: "linear", bands: [{ ...BAND, position: 1.1 }], ladder: null },
        false,
      ],
      [
        "negative position",
        { topology: "linear", bands: [{ ...BAND, position: -0.1 }], ladder: null },
        false,
      ],
      [
        "band topology unknown",
        { topology: "linear", bands: [{ ...BAND, topology: "open" }], ladder: null },
        false,
      ],
      [
        "band extra key",
        { topology: "linear", bands: [{ ...BAND, extra: 1 }], ladder: null },
        false,
      ],
      ["ladder missing", { topology: "linear", bands: [] }, false],
      ["ladder is a number", { topology: "linear", bands: [], ladder: 1 }, false],
      [
        "ladder band unknown topology",
        {
          topology: "linear",
          bands: [],
          ladder: { name: "L", bands: [{ ...BAND, topology: "open" }] },
        },
        false,
      ],
      [
        "empty ladder name",
        { topology: "linear", bands: [], ladder: { name: "", bands: [] } },
        false,
      ],
      ["bands not an array", { topology: "linear", bands: BAND, ladder: null }, false],
      ["extra key", { topology: "linear", bands: [], ladder: null, x: 1 }, false],
    ]);
  });
});
