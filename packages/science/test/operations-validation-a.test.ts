/**
 * Parameter and expected-output guards of `operations.ts`, first half
 * (lines 1-1900): the envelope, restriction, PCR, cloning, assembly, Golden
 * Gate, ORF, CRISPR, codon, silent-site and gel contracts.
 *
 * Every guard is exercised through the exported operation spec that wires it,
 * as a caller sees it: one minimal accepted value, one accepted value per
 * optional branch, and a refusal for each boundary just outside the contract.
 */
import type { JsonValue } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  cloningDigestSpec,
  cloningLigationSpec,
  codonOptimisationSpec,
  codonUsageSpec,
  crisprGuideFindingSpec,
  crisprOffTargetScanSpec,
  enzymeSiteSearchSpec,
  GOLDEN_GATE_ENZYME_NAMES,
  gelSimulationSpec,
  gibsonAssemblySpec,
  goldenGateAssemblySpec,
  inFusionAssemblySpec,
  meltingTemperatureSpec,
  oligoHairpinSpec,
  oligoHomodimerSpec,
  orfFindingSpec,
  pcrAmplificationSpec,
  pcrInverseSpec,
  pcrOverlapExtensionSpec,
  restrictionDigestSpec,
  reverseComplementSpec,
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

const ENZYME = {
  name: "EcoRI",
  site: "GAATTC",
  cutFwd: 1,
  cutRev: 5,
  overhang: "5'",
} as const;

const SITE = { enzyme: "EcoRI", position: 0, strand: 1, cut: 0 } as const;
const FRAGMENT = { start: 0, end: 5, length: 5, residues: "ACGTA" } as const;
const BLUNT = { kind: "blunt", sequence: "" } as const;
const FIVE_PRIME = { kind: "5'", sequence: "ACGT" } as const;
const THREE_PRIME = { kind: "3'", sequence: "A" } as const;
const DIGEST_FRAGMENT = {
  start: 0,
  end: 5,
  length: 5,
  residues: "ACGTA",
  leftEnd: BLUNT,
  rightEnd: BLUNT,
} as const;
const PCR = { forwardPrimer: "ACGT", reversePrimer: "TGCA", circular: false } as const;
const ANNEALING = {
  primerLength: 20,
  annealedLength: 18,
  tailLength: 2,
  bindingStart: 0,
  bindingEnd: 18,
} as const;
const POLYMERASE = { id: "taq", name: "Taq", left: THREE_PRIME, right: BLUNT } as const;
const LIGATION_FRAGMENT = {
  residues: "ACGT",
  leftEnd: FIVE_PRIME,
  rightEnd: THREE_PRIME,
} as const;
const GIBSON_FRAGMENT = { residues: "ACGT" } as const;
const COMPOSITION = { fragment: 0, orientation: 1 } as const;
const GIBSON_CONTRIBUTION = {
  fragment: 0,
  orientation: 1,
  sourceStart: 0,
  sourceEnd: 4,
  productStart: 0,
  productEnd: 4,
} as const;
const GIBSON_PRODUCT = {
  residues: "ACGT",
  circular: true,
  composition: [COMPOSITION],
  contributions: [GIBSON_CONTRIBUTION],
} as const;
const GG_SEQUENCE = { residues: "ACGT", topology: "circular" } as const;
const GG_FRAGMENT = { residues: "ACGT", topology: "linear", orientation: "forward" } as const;
const GG_JUNCTION = { position: 0, overhang: "ACGT" } as const;
const EFFICACY = {
  gcScore: 0.5,
  polyTPenalty: 1,
  seedScore: 0.5,
  pamProximalScore: 0.5,
  selfComplementPenalty: 0,
  homopolymerPenalty: 0,
  total: 0.6,
} as const;
const GUIDE = {
  spacer: "ACGTACGTACGTACGTACGT",
  pam: "TGG",
  pamStart: 20,
  spacerStart: 0,
  strand: "+",
  gcContent: 0.5,
  polyT: false,
  efficacy: EFFICACY,
} as const;
const EFFICACY_FIELDS = [
  "gcScore",
  "polyTPenalty",
  "seedScore",
  "pamProximalScore",
  "selfComplementPenalty",
  "homopolymerPenalty",
  "total",
] as const;

/** One guide whose efficacy block overrides exactly the named terms. */
function guideWithEfficacy(overrides: Record<string, JsonValue>): JsonValue {
  return {
    pam: "TGG",
    guideLength: 20,
    guides: [{ ...GUIDE, efficacy: { ...EFFICACY, ...overrides } }],
  };
}

const HIT = {
  chrom: "chr1",
  position: 0,
  strand: "+",
  sequence: "ACGT",
  mismatches: 0,
  guide: "ACGT",
} as const;
const SILENT_CHANGE = { position: 0, from: "A", to: "G" } as const;
const SILENT_CANDIDATE = {
  changes: [SILENT_CHANGE],
  residues: "AAA",
  createdSites: [],
  removedSites: [],
} as const;
const LADDER = { name: "1 kb", sizes: [1000, 2000] } as const;

describe("sequence envelope", () => {
  it("accepts exactly one residues string and refuses any other shape", () => {
    check(reverseComplementSpec.validateExpected, [
      ["empty residues", { residues: "" }, true],
      ["dna residues", { residues: "ACGT" }, true],
      ["missing residues", {}, false],
      ["residues not a string", { residues: 1 }, false],
      ["extra key", { residues: "ACGT", extra: 1 }, false],
      ["array", ["ACGT"], false],
      ["null", null, false],
    ]);
  });

  it("accepts only the empty parameter object", () => {
    check(reverseComplementSpec.validateParameters, [
      ["empty", {}, true],
      ["one key", { x: 1 }, false],
      ["array", [], false],
      ["string", "x", false],
    ]);
  });

  it("validates translation as an integer frame 0-2 and codon table 1-33", () => {
    check(translationSpec.validateParameters, [
      ["frame 0, table 1", { frame: 0, codonTable: 1 }, true],
      ["frame 2, table 33", { frame: 2, codonTable: 33 }, true],
      ["frame 1, table 11", { frame: 1, codonTable: 11 }, true],
      ["frame 3", { frame: 3, codonTable: 1 }, false],
      ["frame -1", { frame: -1, codonTable: 1 }, false],
      ["fractional frame", { frame: 0.5, codonTable: 1 }, false],
      ["table 0", { frame: 0, codonTable: 0 }, false],
      ["table 34", { frame: 0, codonTable: 34 }, false],
      ["fractional table", { frame: 0, codonTable: 1.5 }, false],
      ["missing frame", { codonTable: 1 }, false],
      ["missing table", { frame: 0 }, false],
      ["extra key", { frame: 0, codonTable: 1, x: 1 }, false],
    ]);
    check(translationSpec.validateExpected, [["protein residues", { residues: "M" }, true]]);
  });
});

describe("melting temperature contract", () => {
  it("accepts positive concentrations only", () => {
    check(meltingTemperatureSpec.validateParameters, [
      ["nominal", { naMillimolar: 50, oligoNanomolar: 250 }, true],
      ["smallest positive", { naMillimolar: 1e-9, oligoNanomolar: 1e-9 }, true],
      ["zero sodium", { naMillimolar: 0, oligoNanomolar: 250 }, false],
      ["zero oligo", { naMillimolar: 50, oligoNanomolar: 0 }, false],
      ["negative sodium", { naMillimolar: -1, oligoNanomolar: 250 }, false],
      ["negative oligo", { naMillimolar: 50, oligoNanomolar: -1 }, false],
      ["sodium string", { naMillimolar: "50", oligoNanomolar: 250 }, false],
      ["sodium infinite", { naMillimolar: Number.POSITIVE_INFINITY, oligoNanomolar: 250 }, false],
      ["oligo missing", { naMillimolar: 50 }, false],
      ["extra key", { naMillimolar: 50, oligoNanomolar: 250, x: 1 }, false],
    ]);
  });

  it("accepts any finite celsius and refuses a non-number", () => {
    check(meltingTemperatureSpec.validateExpected, [
      ["positive", { celsius: 62.5 }, true],
      ["negative", { celsius: -1 }, true],
      ["string", { celsius: "62.5" }, false],
      ["missing", {}, false],
      ["extra key", { celsius: 1, x: 1 }, false],
    ]);
  });
});

describe("oligo structure output", () => {
  it("publishes dG only for a found hairpin and null/null otherwise", () => {
    check(oligoHairpinSpec.validateExpected, [
      ["found with dG and null Tm", { structureFound: true, dgKcal: -3.2, tmCelsius: null }, true],
      ["not found", { structureFound: false, dgKcal: null, tmCelsius: null }, true],
      [
        "found with a numeric hairpin Tm",
        { structureFound: true, dgKcal: -3.2, tmCelsius: 55 },
        false,
      ],
      ["found without dG", { structureFound: true, dgKcal: null, tmCelsius: null }, false],
      ["not found but with dG", { structureFound: false, dgKcal: -3.2, tmCelsius: null }, false],
      ["not found but with Tm", { structureFound: false, dgKcal: null, tmCelsius: 55 }, false],
      [
        "structureFound not boolean",
        { structureFound: "yes", dgKcal: null, tmCelsius: null },
        false,
      ],
      [
        "numeric structureFound on a found hairpin",
        { structureFound: 1, dgKcal: -3.2, tmCelsius: null },
        false,
      ],
      [
        "zero structureFound without a structure",
        { structureFound: 0, dgKcal: null, tmCelsius: null },
        false,
      ],
      ["missing key", { structureFound: false, dgKcal: null }, false],
      ["extra key", { structureFound: false, dgKcal: null, tmCelsius: null, x: 1 }, false],
    ]);
  });

  it("publishes dG and Tm for a found dimer and null/null otherwise", () => {
    check(oligoHomodimerSpec.validateExpected, [
      ["found", { structureFound: true, dgKcal: -8.1, tmCelsius: 52.5 }, true],
      ["not found", { structureFound: false, dgKcal: null, tmCelsius: null }, true],
      ["found with null Tm", { structureFound: true, dgKcal: -8.1, tmCelsius: null }, false],
      ["found with null dG", { structureFound: true, dgKcal: null, tmCelsius: 52.5 }, false],
      ["not found with numbers", { structureFound: false, dgKcal: -1, tmCelsius: 1 }, false],
      [
        "not found with a null dG and a numeric Tm",
        { structureFound: false, dgKcal: null, tmCelsius: 52.5 },
        false,
      ],
      [
        "not found with a numeric dG and a null Tm",
        { structureFound: false, dgKcal: -8.1, tmCelsius: null },
        false,
      ],
      [
        "structureFound not boolean",
        { structureFound: "yes", dgKcal: null, tmCelsius: null },
        false,
      ],
      ["missing keys", {}, false],
      ["extra key", { structureFound: false, dgKcal: null, tmCelsius: null, x: 1 }, false],
      [
        "numeric structureFound on a found dimer",
        { structureFound: 1, dgKcal: -8.1, tmCelsius: 52.5 },
        false,
      ],
      [
        "zero structureFound on a dimer",
        { structureFound: 0, dgKcal: null, tmCelsius: null },
        false,
      ],
    ]);
  });
});

describe("restriction digest contract", () => {
  it("accepts every overhang kind and refuses an unknown one", () => {
    check(restrictionDigestSpec.validateParameters, [
      ["one enzyme", { enzymes: [ENZYME] }, true],
      [
        "three overhang kinds",
        { enzymes: [ENZYME, { ...ENZYME, overhang: "3'" }, { ...ENZYME, overhang: "blunt" }] },
        true,
      ],
      ["no enzymes", { enzymes: [] }, false],
      ["enzymes not an array", { enzymes: ENZYME }, false],
      ["missing enzymes", {}, false],
      ["extra key", { enzymes: [ENZYME], x: 1 }, false],
      ["empty name", { enzymes: [{ ...ENZYME, name: "" }] }, false],
      ["empty site", { enzymes: [{ ...ENZYME, site: "" }] }, false],
      ["fractional cutFwd", { enzymes: [{ ...ENZYME, cutFwd: 1.5 }] }, false],
      ["string cutRev", { enzymes: [{ ...ENZYME, cutRev: "5" }] }, false],
      ["unknown overhang", { enzymes: [{ ...ENZYME, overhang: "overlap" }] }, false],
      [
        "missing overhang",
        { enzymes: [{ name: "EcoRI", site: "GAATTC", cutFwd: 1, cutRev: 5 }] },
        false,
      ],
    ]);
  });

  it("validates a restriction site on either strand", () => {
    check(restrictionDigestSpec.validateExpected, [
      ["top strand", { sites: [SITE], fragments: [] }, true],
      ["bottom strand", { sites: [{ ...SITE, strand: -1 }], fragments: [FRAGMENT] }, true],
      ["strand zero", { sites: [{ ...SITE, strand: 0 }], fragments: [] }, false],
      ["strand two", { sites: [{ ...SITE, strand: 2 }], fragments: [] }, false],
      ["empty enzyme", { sites: [{ ...SITE, enzyme: "" }], fragments: [] }, false],
      ["fractional position", { sites: [{ ...SITE, position: 0.5 }], fragments: [] }, false],
      ["fractional cut", { sites: [{ ...SITE, cut: 0.5 }], fragments: [] }, false],
      ["missing fragments", { sites: [] }, false],
      ["missing sites", { fragments: [] }, false],
      ["extra key", { sites: [], fragments: [], x: 1 }, false],
      ["fractional start", { sites: [], fragments: [{ ...FRAGMENT, start: 0.5 }] }, false],
      ["string end", { sites: [], fragments: [{ ...FRAGMENT, end: "5" }] }, false],
      ["missing length", { sites: [], fragments: [{ start: 0, end: 5, residues: "A" }] }, false],
      ["numeric residues", { sites: [], fragments: [{ ...FRAGMENT, residues: 5 }] }, false],
    ]);
  });

  it("validates enzyme site search parameters and blocked cuts", () => {
    check(enzymeSiteSearchSpec.validateParameters, [
      ["no methylation source", { enzymes: [ENZYME], methylationSources: [] }, true],
      ["every source", { enzymes: [ENZYME], methylationSources: ["dam", "dcm", "ecoki"] }, true],
      ["no enzymes", { enzymes: [], methylationSources: [] }, false],
      ["unknown source", { enzymes: [ENZYME], methylationSources: ["damr"] }, false],
      ["upper-case source", { enzymes: [ENZYME], methylationSources: ["DAM"] }, false],
      ["sources not an array", { enzymes: [ENZYME], methylationSources: "dam" }, false],
      ["missing sources", { enzymes: [ENZYME] }, false],
    ]);
    check(enzymeSiteSearchSpec.validateExpected, [
      [
        "sites and blocked cuts",
        { sites: [SITE], blockedCuts: [{ enzyme: "EcoRI", cut: 3 }] },
        true,
      ],
      ["empty", { sites: [], blockedCuts: [] }, true],
      [
        "empty enzyme in a blocked cut",
        { sites: [], blockedCuts: [{ enzyme: "", cut: 3 }] },
        false,
      ],
      [
        "fractional blocked cut",
        { sites: [], blockedCuts: [{ enzyme: "EcoRI", cut: 3.5 }] },
        false,
      ],
      [
        "blocked cut extra key",
        { sites: [], blockedCuts: [{ enzyme: "EcoRI", cut: 3, x: 1 }] },
        false,
      ],
      ["missing blocked cuts", { sites: [] }, false],
    ]);
  });
});

describe("PCR contract", () => {
  it("validates a primer pair, its product and its annealing footprint", () => {
    check(pcrAmplificationSpec.validateParameters, [
      ["linear pair", PCR, true],
      ["circular pair", { ...PCR, circular: true }, true],
      ["with polymerase", { ...PCR, polymerase: "Q5" }, true],
      ["empty forward primer", { ...PCR, forwardPrimer: "" }, false],
      ["empty reverse primer", { ...PCR, reversePrimer: "" }, false],
      ["circular not boolean", { ...PCR, circular: "no" }, false],
      ["empty polymerase", { ...PCR, polymerase: "" }, false],
      ["non-string polymerase", { ...PCR, polymerase: 5 }, false],
      ["missing reverse primer", { forwardPrimer: "A", circular: false }, false],
      ["extra key", { ...PCR, extra: 1 }, false],
    ]);
  });

  it("accepts the minimal product, with annealing, with polymerase and with both", () => {
    const output: Guard = pcrAmplificationSpec.validateExpected;
    check(output, [
      ["minimal", { product: "ACGT", length: 4 }, true],
      [
        "annealing only",
        { product: "ACGT", length: 4, annealing: { forward: ANNEALING, reverse: ANNEALING } },
        true,
      ],
      ["polymerase only", { product: "ACGT", length: 4, polymerase: POLYMERASE }, true],
      [
        "both",
        {
          product: "ACGT",
          length: 4,
          annealing: { forward: ANNEALING, reverse: ANNEALING },
          polymerase: POLYMERASE,
        },
        true,
      ],
      ["product not a string", { product: 4, length: 4 }, false],
      ["fractional length", { product: "ACGT", length: 4.5 }, false],
      ["unknown key", { product: "ACGT", length: 4, extra: 1 }, false],
      [
        "annealing missing reverse",
        { product: "A", length: 1, annealing: { forward: ANNEALING } },
        false,
      ],
      [
        "annealing forward missing keys",
        { product: "A", length: 1, annealing: { forward: {}, reverse: ANNEALING } },
        false,
      ],
      [
        "annealing forward not an object",
        { product: "A", length: 1, annealing: { forward: 5, reverse: ANNEALING } },
        false,
      ],
      [
        "annealing fractional primer length",
        {
          product: "A",
          length: 1,
          annealing: { forward: { ...ANNEALING, primerLength: 20.5 }, reverse: ANNEALING },
        },
        false,
      ],
      [
        "polymerase id empty",
        { product: "A", length: 1, polymerase: { ...POLYMERASE, id: "" } },
        false,
      ],
      [
        "polymerase blunt left with a sequence",
        {
          product: "A",
          length: 1,
          polymerase: { ...POLYMERASE, left: { kind: "blunt", sequence: "A" }, right: BLUNT },
        },
        false,
      ],
      [
        "polymerase missing right",
        { product: "A", length: 1, polymerase: { id: "taq", name: "Taq", left: BLUNT } },
        false,
      ],
    ]);
  });

  it("accepts negative and fractional annealing coordinates as integers only", () => {
    const guard: Guard = pcrOverlapExtensionSpec.validateExpected;
    check(guard, [
      [
        "zero tail",
        {
          product: "A",
          length: 1,
          annealing: {
            forward: { ...ANNEALING, tailLength: 0 },
            reverse: { ...ANNEALING, tailLength: 0, bindingStart: 5, bindingEnd: 23 },
          },
        },
        true,
      ],
      [
        "negative binding start is an integer",
        {
          product: "A",
          length: 1,
          annealing: { forward: { ...ANNEALING, bindingStart: -1 }, reverse: ANNEALING },
        },
        true,
      ],
      [
        "fractional tail",
        {
          product: "A",
          length: 1,
          annealing: { forward: { ...ANNEALING, tailLength: 0.5 }, reverse: ANNEALING },
        },
        false,
      ],
      [
        "string annealed length",
        {
          product: "A",
          length: 1,
          annealing: { forward: { ...ANNEALING, annealedLength: "18" }, reverse: ANNEALING },
        },
        false,
      ],
    ]);
  });

  it("fuses only a non-empty fragment list", () => {
    check(pcrOverlapExtensionSpec.validateParameters, [
      ["one fragment", { fragments: [PCR] }, true],
      ["two fragments", { fragments: [PCR, { ...PCR, circular: true }] }, true],
      ["no fragments", { fragments: [] }, false],
      ["fragments not an array", { fragments: PCR }, false],
      ["bad fragment", { fragments: [{ ...PCR, forwardPrimer: "" }] }, false],
      ["fragment missing keys", { fragments: [{}] }, false],
      ["fragment not an object", { fragments: [5] }, false],
      ["missing fragments", {}, false],
    ]);
  });

  it("validates inverse PCR as two non-empty primers", () => {
    check(pcrInverseSpec.validateParameters, [
      ["pair", { forwardPrimer: "ACGT", reversePrimer: "TGCA" }, true],
      ["empty forward", { forwardPrimer: "", reversePrimer: "TGCA" }, false],
      ["empty reverse", { forwardPrimer: "ACGT", reversePrimer: "" }, false],
      ["missing reverse", { forwardPrimer: "ACGT" }, false],
      ["extra key", { forwardPrimer: "A", reversePrimer: "T", circular: false }, false],
    ]);
  });
});

describe("cloning contract", () => {
  it("validates dna ends by kind", () => {
    check(cloningLigationSpec.validateExpected, [
      ["blunt junction", { product: "ACGT", length: 4, topology: "linear", junctions: [0] }, true],
      [
        "circular product",
        { product: "ACGT", length: 4, topology: "circular", junctions: [] },
        true,
      ],
      ["unknown topology", { product: "ACGT", length: 4, topology: "open", junctions: [] }, false],
      ["numeric product", { product: 4, length: 4, topology: "linear", junctions: [] }, false],
      [
        "fractional length",
        { product: "A", length: 1.5, topology: "linear", junctions: [] },
        false,
      ],
      [
        "fractional junction",
        { product: "A", length: 1, topology: "linear", junctions: [0.5] },
        false,
      ],
      ["missing junctions", { product: "A", length: 1, topology: "linear" }, false],
      ["extra key", { product: "A", length: 1, topology: "linear", junctions: [], x: 1 }, false],
    ]);
  });

  it("accepts cohesive ends with ACGT overhangs and blunt ends with no sequence", () => {
    check(cloningDigestSpec.validateExpected, [
      [
        "one fragment with blunt ends",
        {
          topology: "circular",
          cuts: [SITE],
          fragments: [DIGEST_FRAGMENT],
        },
        true,
      ],
      [
        "cohesive ends",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, leftEnd: FIVE_PRIME, rightEnd: THREE_PRIME }],
        },
        true,
      ],
      ["unknown topology", { topology: "open", cuts: [], fragments: [] }, false],
      ["missing cuts", { topology: "linear", fragments: [] }, false],
      [
        "blunt end carrying bases",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, leftEnd: { kind: "blunt", sequence: "A" } }],
        },
        false,
      ],
      [
        "5-prime end with an IUPAC code",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, rightEnd: { kind: "5'", sequence: "ACGN" } }],
        },
        false,
      ],
      [
        "5-prime end with a leading IUPAC code",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, rightEnd: { kind: "5'", sequence: "NACGT" } }],
        },
        false,
      ],
      [
        "3-prime end with a leading lower-case base",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, leftEnd: { kind: "3'", sequence: "nACGT" } }],
        },
        false,
      ],
      [
        "5-prime end with an empty sequence",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, leftEnd: { kind: "5'", sequence: "" } }],
        },
        false,
      ],
      [
        "unknown end kind",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, leftEnd: { kind: "sticky", sequence: "A" } }],
        },
        false,
      ],
      [
        "fractional fragment start",
        { topology: "linear", cuts: [], fragments: [{ ...DIGEST_FRAGMENT, start: 0.5 }] },
        false,
      ],
      [
        "numeric fragment residues",
        { topology: "linear", cuts: [], fragments: [{ ...DIGEST_FRAGMENT, residues: 1 }] },
        false,
      ],
      [
        "missing right end",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ start: 0, end: 5, length: 5, residues: "A", leftEnd: BLUNT }],
        },
        false,
      ],
      [
        "end not an object",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, leftEnd: null }],
        },
        false,
      ],
      [
        "end missing its sequence",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, rightEnd: { kind: "blunt" } }],
        },
        false,
      ],
      [
        "end extra key",
        {
          topology: "linear",
          cuts: [],
          fragments: [{ ...DIGEST_FRAGMENT, leftEnd: { ...BLUNT, x: 1 } }],
        },
        false,
      ],
    ]);
  });

  it("ligates a non-empty list of fragments with declared ends", () => {
    check(cloningLigationSpec.validateParameters, [
      ["one fragment", { fragments: [LIGATION_FRAGMENT], circular: true }, true],
      [
        "linear, two fragments",
        { fragments: [LIGATION_FRAGMENT, LIGATION_FRAGMENT], circular: false },
        true,
      ],
      ["no fragments", { fragments: [], circular: true }, false],
      [
        "empty residues",
        { fragments: [{ ...LIGATION_FRAGMENT, residues: "" }], circular: true },
        false,
      ],
      [
        "bad left end",
        {
          fragments: [{ ...LIGATION_FRAGMENT, leftEnd: { kind: "blunt", sequence: "A" } }],
          circular: true,
        },
        false,
      ],
      [
        "missing right end",
        { fragments: [{ residues: "ACGT", leftEnd: BLUNT }], circular: true },
        false,
      ],
      ["circular not boolean", { fragments: [LIGATION_FRAGMENT], circular: "yes" }, false],
      ["missing circular", { fragments: [LIGATION_FRAGMENT] }, false],
      ["extra key", { fragments: [LIGATION_FRAGMENT], circular: false, x: 1 }, false],
      [
        "extra fragment key",
        { fragments: [{ ...LIGATION_FRAGMENT, extra: 1 }], circular: false },
        false,
      ],
    ]);
  });
});

describe("assembly contract", () => {
  it("accepts a Gibson fragment with or without its circular flag", () => {
    check(gibsonAssemblySpec.validateParameters, [
      ["no options", { fragments: [GIBSON_FRAGMENT] }, true],
      ["circular fragment", { fragments: [{ ...GIBSON_FRAGMENT, circular: true }] }, true],
      ["no fragments", { fragments: [] }, true],
      ["overlap", { fragments: [GIBSON_FRAGMENT], overlap: 20 }, true],
      ["circular product", { fragments: [GIBSON_FRAGMENT], circular: false }, true],
      ["fractional overlap", { fragments: [GIBSON_FRAGMENT], overlap: 20.5 }, false],
      ["circular not boolean", { fragments: [GIBSON_FRAGMENT], circular: "yes" }, false],
      ["numeric residues", { fragments: [{ residues: 1 }] }, false],
      [
        "fragment circular not boolean",
        { fragments: [{ ...GIBSON_FRAGMENT, circular: "yes" }] },
        false,
      ],
      ["fragment extra key", { fragments: [{ ...GIBSON_FRAGMENT, overlap: 20 }] }, false],
      ["unknown parameter", { fragments: [GIBSON_FRAGMENT], extra: 1 }, false],
      ["missing fragments", { overlap: 20 }, false],
    ]);
    check(inFusionAssemblySpec.validateParameters, [
      ["same shape", { fragments: [GIBSON_FRAGMENT], overlap: 15 }, true],
      ["bad overlap", { fragments: [GIBSON_FRAGMENT], overlap: 15.5 }, false],
    ]);
  });

  it("validates a Gibson product composition and orientation", () => {
    check(gibsonAssemblySpec.validateExpected, [
      ["one product", { products: [GIBSON_PRODUCT] }, true],
      [
        "reverse complement",
        { products: [{ ...GIBSON_PRODUCT, composition: [{ fragment: 1, orientation: -1 }] }] },
        true,
      ],
      ["no products", { products: [] }, true],
      [
        "orientation zero",
        { products: [{ ...GIBSON_PRODUCT, composition: [{ fragment: 0, orientation: 0 }] }] },
        false,
      ],
      [
        "orientation two",
        { products: [{ ...GIBSON_PRODUCT, composition: [{ fragment: 0, orientation: 2 }] }] },
        false,
      ],
      [
        "fractional fragment index",
        { products: [{ ...GIBSON_PRODUCT, composition: [{ fragment: 0.5, orientation: 1 }] }] },
        false,
      ],
      [
        "composition entry extra key",
        { products: [{ ...GIBSON_PRODUCT, composition: [{ fragment: 0, orientation: 1, x: 1 }] }] },
        false,
      ],
      ["circular not boolean", { products: [{ ...GIBSON_PRODUCT, circular: "yes" }] }, false],
      ["numeric residues", { products: [{ ...GIBSON_PRODUCT, residues: 1 }] }, false],
      ["missing composition", { products: [{ residues: "A", circular: true }] }, false],
      ["missing products", {}, false],
      ["products not an array", { products: GIBSON_PRODUCT }, false],
    ]);
  });

  it("validates Golden Gate substrates, options and junctions", () => {
    check(goldenGateAssemblySpec.validateParameters, [
      ["vector only", { vector: GG_SEQUENCE }, true],
      ["linear vector", { vector: { residues: "ACGT", topology: "linear" } }, true],
      [
        "single insert",
        { vector: GG_SEQUENCE, insert: { residues: "A", topology: "linear" } },
        true,
      ],
      ["insert orientation", { vector: GG_SEQUENCE, insertOrientation: "reverse" }, true],
      ["fragment list", { vector: GG_SEQUENCE, fragments: [GG_FRAGMENT] }, true],
      [
        "reverse fragment",
        { vector: GG_SEQUENCE, fragments: [{ ...GG_FRAGMENT, orientation: "reverse" }] },
        true,
      ],
      ["empty fragment list", { vector: GG_SEQUENCE, fragments: [] }, true],
      ["linear product request", { vector: GG_SEQUENCE, circular: false }, true],
      ...GOLDEN_GATE_ENZYME_NAMES.map(
        (enzyme) => [`enzyme ${enzyme}`, { vector: GG_SEQUENCE, enzyme }, true] as const,
      ),
      ["unknown enzyme", { vector: GG_SEQUENCE, enzyme: "BsaAI" }, false],
      ["empty enzyme", { vector: GG_SEQUENCE, enzyme: "" }, false],
      ["missing vector", { enzyme: "BsaI" }, false],
      ["unknown vector topology", { vector: { residues: "A", topology: "open" } }, false],
      ["numeric vector residues", { vector: { residues: 1, topology: "linear" } }, false],
      ["null insert", { vector: GG_SEQUENCE, insert: null }, false],
      [
        "bad fragment topology",
        { vector: GG_SEQUENCE, fragments: [{ residues: "A", topology: "open" }] },
        false,
      ],
      [
        "bad fragment orientation",
        { vector: GG_SEQUENCE, fragments: [{ ...GG_FRAGMENT, orientation: "sideways" }] },
        false,
      ],
      ["fragments not an array", { vector: GG_SEQUENCE, fragments: GG_FRAGMENT }, false],
      ["bad insert orientation", { vector: GG_SEQUENCE, insertOrientation: "sideways" }, false],
      ["circular not boolean", { vector: GG_SEQUENCE, circular: "yes" }, false],
      ["unknown key", { vector: GG_SEQUENCE, extra: 1 }, false],
      [
        "fragment unknown key",
        { vector: GG_SEQUENCE, fragments: [{ ...GG_FRAGMENT, extra: 1 }] },
        false,
      ],
      ["vector unknown key", { vector: { ...GG_SEQUENCE, extra: 1 } }, false],
    ]);
  });

  it("validates Golden Gate products, junction positions and overhangs", () => {
    check(goldenGateAssemblySpec.validateExpected, [
      [
        "one product",
        {
          products: [
            {
              residues: "ACGT",
              circular: true,
              composition: [COMPOSITION],
              junctions: [GG_JUNCTION],
            },
          ],
        },
        true,
      ],
      ["no products", { products: [] }, true],
      [
        "unknown junction topology",
        {
          products: [
            {
              residues: "A",
              circular: true,
              composition: [],
              junctions: [{ position: 0.5, overhang: "ACGT" }],
            },
          ],
        },
        false,
      ],
      [
        "numeric residues",
        { products: [{ residues: 1, circular: true, composition: [], junctions: [] }] },
        false,
      ],
      [
        "circular not boolean",
        { products: [{ residues: "A", circular: "yes", composition: [], junctions: [] }] },
        false,
      ],
      [
        "composition not an array",
        { products: [{ residues: "A", circular: true, composition: 1, junctions: [] }] },
        false,
      ],
      [
        "composition entry invalid",
        {
          products: [
            {
              residues: "A",
              circular: true,
              composition: [{ fragment: 0, orientation: 0 }],
              junctions: [],
            },
          ],
        },
        false,
      ],
      [
        "numeric junction overhang",
        {
          products: [
            {
              residues: "A",
              circular: true,
              composition: [],
              junctions: [{ position: 0, overhang: 4 }],
            },
          ],
        },
        false,
      ],
      [
        "missing junctions",
        { products: [{ residues: "A", circular: true, composition: [] }] },
        false,
      ],
      [
        "junction extra key",
        {
          products: [
            {
              residues: "A",
              circular: true,
              composition: [],
              junctions: [{ position: 0, overhang: "A", x: 1 }],
            },
          ],
        },
        false,
      ],
      ["missing products", {}, false],
    ]);
  });
});

describe("ORF contract", () => {
  it("accepts one or more amino acids and a known codon table", () => {
    check(orfFindingSpec.validateParameters, [
      ["minimum", { minAminoAcids: 1, codonTable: 1, requireStart: false }, true],
      ["maximum table", { minAminoAcids: 50, codonTable: 33, requireStart: true }, true],
      ["zero amino acids", { minAminoAcids: 0, codonTable: 1, requireStart: false }, false],
      ["fractional amino acids", { minAminoAcids: 1.5, codonTable: 1, requireStart: false }, false],
      ["table zero", { minAminoAcids: 1, codonTable: 0, requireStart: false }, false],
      ["table thirty-four", { minAminoAcids: 1, codonTable: 34, requireStart: false }, false],
      ["requireStart not boolean", { minAminoAcids: 1, codonTable: 1, requireStart: "yes" }, false],
      ["missing requireStart", { minAminoAcids: 1, codonTable: 1 }, false],
      ["extra key", { minAminoAcids: 1, codonTable: 1, requireStart: false, x: 1 }, false],
    ]);
  });

  it("validates ORF coordinates on both strands", () => {
    check(orfFindingSpec.validateExpected, [
      ["forward", { orfs: [{ start: 0, end: 3, strand: 1 }] }, true],
      ["reverse", { orfs: [{ start: 0, end: 3, strand: -1 }] }, true],
      ["no orfs", { orfs: [] }, true],
      ["strand zero", { orfs: [{ start: 0, end: 3, strand: 0 }] }, false],
      ["fractional start", { orfs: [{ start: 0.5, end: 3, strand: 1 }] }, false],
      ["missing end", { orfs: [{ start: 0, strand: 1 }] }, false],
      ["orf extra key", { orfs: [{ start: 0, end: 3, strand: 1, x: 1 }] }, false],
      ["missing orfs", {}, false],
    ]);
  });
});

describe("CRISPR contract", () => {
  it("defaults the PAM and guide length and bounds them when given", () => {
    check(crisprGuideFindingSpec.validateParameters, [
      ["no options", {}, true],
      ["pam", { pam: "NGG" }, true],
      ["guide length minimum", { guideLength: 1 }, true],
      ["guide length maximum", { guideLength: 100 }, true],
      ["both", { pam: "TTTV", guideLength: 20 }, true],
      ["empty pam", { pam: "" }, false],
      ["guide length zero", { guideLength: 0 }, false],
      ["guide length 101", { guideLength: 101 }, false],
      ["fractional guide length", { guideLength: 20.5 }, false],
      ["unknown key", { spacer: "ACGT" }, false],
    ]);
  });

  it("validates a guide's identity, strand, GC fraction and efficacy block", () => {
    check(crisprGuideFindingSpec.validateExpected, [
      ["one guide", { pam: "TGG", guideLength: 20, guides: [GUIDE] }, true],
      [
        "reverse strand",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, strand: "-" }] },
        true,
      ],
      ["no guides", { pam: "TGG", guideLength: 20, guides: [] }, true],
      ["GC zero", { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, gcContent: 0 }] }, true],
      ["GC one", { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, gcContent: 1 }] }, true],
      [
        "GC above one",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, gcContent: 1.1 }] },
        false,
      ],
      [
        "GC below zero",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, gcContent: -0.1 }] },
        false,
      ],
      [
        "empty spacer is a string",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, spacer: "" }] },
        true,
      ],
      [
        "numeric spacer",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, spacer: 20 }] },
        false,
      ],
      ["empty pam", { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, pam: "" }] }, false],
      [
        "fractional pam start",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, pamStart: 20.5 }] },
        false,
      ],
      [
        "string spacer start",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, spacerStart: "0" }] },
        false,
      ],
      [
        "unknown strand",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, strand: "*" }] },
        false,
      ],
      [
        "polyT not boolean",
        { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, polyT: "no" }] },
        false,
      ],
      ...EFFICACY_FIELDS.map(
        (field) =>
          [`efficacy ${field} is a string`, guideWithEfficacy({ [field]: "0.5" }), false] as const,
      ),
      [
        "efficacy missing a term",
        {
          pam: "TGG",
          guideLength: 20,
          guides: [
            {
              ...GUIDE,
              efficacy: {
                gcScore: 0.5,
                polyTPenalty: 1,
                seedScore: 0.5,
                pamProximalScore: 0.5,
                selfComplementPenalty: 0,
                homopolymerPenalty: 0,
              },
            },
          ],
        },
        false,
      ],
      [
        "missing efficacy",
        {
          pam: "TGG",
          guideLength: 20,
          guides: [
            {
              spacer: GUIDE.spacer,
              pam: GUIDE.pam,
              pamStart: GUIDE.pamStart,
              spacerStart: GUIDE.spacerStart,
              strand: GUIDE.strand,
              gcContent: GUIDE.gcContent,
              polyT: GUIDE.polyT,
            },
          ],
        },
        false,
      ],
      ["guide extra key", { pam: "TGG", guideLength: 20, guides: [{ ...GUIDE, extra: 1 }] }, false],
      ["empty output pam", { pam: "", guideLength: 20, guides: [] }, false],
      ["missing guide length", { pam: "TGG", guides: [] }, false],
      ["guide output extra key", { pam: "TGG", guideLength: 20, guides: [], x: 1 }, false],
      ["fractional guide length", { pam: "TGG", guideLength: 20.5, guides: [] }, false],
    ]);
  });

  it("scans a non-empty guide list with bounded mismatches", () => {
    check(crisprOffTargetScanSpec.validateParameters, [
      ["one guide", { guides: ["ACGT"] }, true],
      ["zero mismatches", { guides: ["ACGT"], maxMismatches: 0 }, true],
      ["ten mismatches", { guides: ["ACGT"], maxMismatches: 10 }, true],
      ["with PAM and length", { guides: ["ACGT"], pam: "NGG", guideLength: 20 }, true],
      ["empty guide list", { guides: [] }, false],
      ["empty guide", { guides: [""] }, false],
      ["numeric guide", { guides: [5] }, false],
      ["eleven mismatches", { guides: ["ACGT"], maxMismatches: 11 }, false],
      ["fractional mismatches", { guides: ["ACGT"], maxMismatches: 1.5 }, false],
      ["bad guide length", { guides: ["ACGT"], guideLength: 0 }, false],
      ["unknown key", { guides: ["ACGT"], genome: "hg38" }, false],
    ]);
    check(crisprOffTargetScanSpec.validateExpected, [
      ["one hit", { hits: [HIT] }, true],
      ["bottom strand", { hits: [{ ...HIT, strand: "-" }] }, true],
      ["no hits", { hits: [] }, true],
      ["empty chrom", { hits: [{ ...HIT, chrom: "" }] }, false],
      ["fractional position", { hits: [{ ...HIT, position: 0.5 }] }, false],
      ["unknown strand", { hits: [{ ...HIT, strand: "*" }] }, false],
      ["numeric sequence", { hits: [{ ...HIT, sequence: 1 }] }, false],
      ["fractional mismatches", { hits: [{ ...HIT, mismatches: 0.5 }] }, false],
      ["empty guide", { hits: [{ ...HIT, guide: "" }] }, false],
      ["hit extra key", { hits: [{ ...HIT, x: 1 }] }, false],
      ["hit not an object", { hits: [5] }, false],
      ["missing hits", {}, false],
    ]);
  });
});

describe("codon contract", () => {
  it("accepts a named table of non-negative fractions", () => {
    check(codonUsageSpec.validateParameters, [
      ["empty fractions", { table: { name: "sharp", fractions: {} } }, true],
      ["one fraction", { table: { name: "sharp", fractions: { TTT: 1 } } }, true],
      ["zero fraction", { table: { name: "sharp", fractions: { TTT: 0 } } }, true],
      ["empty name", { table: { name: "", fractions: {} } }, false],
      ["negative fraction", { table: { name: "sharp", fractions: { TTT: -0.1 } } }, false],
      ["string fraction", { table: { name: "sharp", fractions: { TTT: "1" } } }, false],
      ["fractions not an object", { table: { name: "sharp", fractions: [] } }, false],
      ["missing fractions", { table: { name: "sharp" } }, false],
      ["missing table", {}, false],
      ["table extra key", { table: { name: "sharp", fractions: {}, x: 1 } }, false],
    ]);
  });

  it("bounds a published CAI inside [0, 1]", () => {
    check(codonUsageSpec.validateExpected, [
      ["zero", { cai: 0 }, true],
      ["one", { cai: 1 }, true],
      ["above one", { cai: 1.0001 }, false],
      ["below zero", { cai: -0.0001 }, false],
      ["string", { cai: "0.5" }, false],
      ["missing", {}, false],
      ["extra key", { cai: 0.5, x: 1 }, false],
    ]);
    check(codonOptimisationSpec.validateExpected, [
      ["recoding", { residues: "ATG", cai: 0.5 }, true],
      ["empty residues", { residues: "", cai: 0.5 }, false],
      ["CAI zero", { residues: "ATG", cai: 0 }, true],
      ["CAI below zero", { residues: "ATG", cai: -0.1 }, false],
      ["CAI above one", { residues: "ATG", cai: 1.5 }, false],
      ["missing CAI", { residues: "ATG" }, false],
    ]);
    check(codonOptimisationSpec.validateParameters, [
      ["same table shape", { table: { name: "sharp", fractions: { ATG: 1 } } }, true],
      ["negative fraction", { table: { name: "sharp", fractions: { ATG: -1 } } }, false],
    ]);
  });
});

describe("silent site contract", () => {
  it("accepts a region with an optional change budget and codon table", () => {
    const REGION = { start: 0, end: 3, frameStart: 0, enzyme: "EcoRI", mode: "create" } as const;
    check(silentSiteEditSpec.validateParameters, [
      ["minimal", REGION, true],
      ["destroy", { ...REGION, mode: "destroy" }, true],
      ["frame 2", { ...REGION, frameStart: 2 }, true],
      ["one change", { ...REGION, maxChanges: 1 }, true],
      ["four changes", { ...REGION, maxChanges: 4 }, true],
      ["codon table 1", { ...REGION, codonTable: 1 }, true],
      ["codon table 33", { ...REGION, codonTable: 33 }, true],
      ["negative start", { ...REGION, start: -1 }, false],
      ["fractional end", { ...REGION, end: 3.5 }, false],
      ["frame 3", { ...REGION, frameStart: 3 }, false],
      ["empty enzyme", { ...REGION, enzyme: "" }, false],
      ["unknown mode", { ...REGION, mode: "both" }, false],
      ["zero changes", { ...REGION, maxChanges: 0 }, false],
      ["five changes", { ...REGION, maxChanges: 5 }, false],
      ["codon table zero", { ...REGION, codonTable: 0 }, false],
      ["codon table thirty-four", { ...REGION, codonTable: 34 }, false],
      ["unknown key", { ...REGION, extra: 1 }, false],
      ["missing enzyme", { start: 0, end: 3, frameStart: 0, mode: "create" }, false],
    ]);
  });

  it("validates the output's enzyme, mode and non-empty candidate list", () => {
    const OUTPUT = {
      protein: "MK",
      enzyme: { name: "EcoRI", site: "GAATTC" },
      mode: "create",
      candidates: [SILENT_CANDIDATE],
    } as const;
    check(silentSiteEditSpec.validateExpected, [
      ["one candidate", OUTPUT, true],
      ["destroy", { ...OUTPUT, mode: "destroy" }, true],
      ["numeric protein", { ...OUTPUT, protein: 1 }, false],
      ["empty enzyme name", { ...OUTPUT, enzyme: { name: "", site: "GAATTC" } }, false],
      ["empty enzyme site", { ...OUTPUT, enzyme: { name: "EcoRI", site: "" } }, false],
      ["enzyme missing its site", { ...OUTPUT, enzyme: { name: "EcoRI" } }, false],
      ["enzyme extra key", { ...OUTPUT, enzyme: { name: "EcoRI", site: "GAATTC", x: 1 } }, false],
      ["unknown mode", { ...OUTPUT, mode: "both" }, false],
      ["no candidates", { ...OUTPUT, candidates: [] }, false],
      [
        "missing candidates",
        { protein: "MK", enzyme: { name: "EcoRI", site: "GAATTC" }, mode: "create" },
        false,
      ],
      [
        "fractional change position",
        {
          ...OUTPUT,
          candidates: [{ ...SILENT_CANDIDATE, changes: [{ ...SILENT_CHANGE, position: 0.5 }] }],
        },
        false,
      ],
      [
        "empty from base",
        {
          ...OUTPUT,
          candidates: [{ ...SILENT_CANDIDATE, changes: [{ ...SILENT_CHANGE, from: "" }] }],
        },
        false,
      ],
      [
        "two-base to",
        {
          ...OUTPUT,
          candidates: [{ ...SILENT_CANDIDATE, changes: [{ ...SILENT_CHANGE, to: "GG" }] }],
        },
        false,
      ],
      [
        "change missing its to",
        {
          ...OUTPUT,
          candidates: [{ ...SILENT_CANDIDATE, changes: [{ position: 0, from: "A" }] }],
        },
        false,
      ],
      [
        "change extra key",
        {
          ...OUTPUT,
          candidates: [{ ...SILENT_CANDIDATE, changes: [{ ...SILENT_CHANGE, x: 1 }] }],
        },
        false,
      ],
      ["no changes", { ...OUTPUT, candidates: [{ ...SILENT_CANDIDATE, changes: [] }] }, false],
      [
        "numeric residues",
        { ...OUTPUT, candidates: [{ ...SILENT_CANDIDATE, residues: 1 }] },
        false,
      ],
      [
        "bad created site",
        {
          ...OUTPUT,
          candidates: [{ ...SILENT_CANDIDATE, createdSites: [{ position: 0, strand: 0 }] }],
        },
        false,
      ],
      [
        "bad removed site",
        {
          ...OUTPUT,
          candidates: [{ ...SILENT_CANDIDATE, removedSites: [{ position: 0.5, strand: 1 }] }],
        },
        false,
      ],
      [
        "occurrence missing its strand",
        {
          ...OUTPUT,
          candidates: [{ ...SILENT_CANDIDATE, createdSites: [{ position: 0 }] }],
        },
        false,
      ],
      [
        "candidate extra key",
        { ...OUTPUT, candidates: [{ ...SILENT_CANDIDATE, extra: 1 }] },
        false,
      ],
      ["output extra key", { ...OUTPUT, extra: 1 }, false],
    ]);
  });
});

describe("gel contract", () => {
  it("accepts a simulation request with optional buffer and ladder", () => {
    const BASE = { fragmentSizes: [1000, 500], agarosePercent: 1, topology: "linear" } as const;
    check(gelSimulationSpec.validateParameters, [
      ["minimal", BASE, true],
      ["with buffer", { ...BASE, buffer: "TBE" }, true],
      ["with ladder", { ...BASE, ladder: LADDER }, true],
      ["empty fragment sizes", { ...BASE, fragmentSizes: [] }, true],
      ["string fragment size", { ...BASE, fragmentSizes: ["1000"] }, false],
      ["fragment sizes not an array", { ...BASE, fragmentSizes: 1000 }, false],
      ["string agarose percent", { ...BASE, agarosePercent: "1" }, false],
      ["numeric topology", { ...BASE, topology: 1 }, false],
      ["numeric buffer", { ...BASE, buffer: 1 }, false],
      ["empty ladder name", { ...BASE, ladder: { name: "", sizes: [100] } }, false],
      ["bad ladder sizes", { ...BASE, ladder: { name: "L", sizes: ["100"] } }, false],
      ["ladder missing sizes", { ...BASE, ladder: { name: "L" } }, false],
      ["unknown key", { ...BASE, extra: 1 }, false],
    ]);
  });
});
