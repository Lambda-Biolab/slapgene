/**
 * Gateway BP, LR and BP-then-LR science tests against hand-built asymmetric
 * synthetic substrates. Expected residues and result-site coordinates come from
 * the independent literal oracle in `fixtures/gateway/chemistry.ts`, not from
 * `src/gateway.ts`.
 */
import type { JsonValue, ScienceRequest, ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createScienceEngine,
  defineScienceHandler,
  ScienceHandlerRejection,
} from "../src/engine.js";
import {
  gatewayAttSiteGeometry,
  gatewaySiteDeclaration,
  runGatewayBp,
  runGatewayBpLr,
  runGatewayLr,
} from "../src/gateway.js";
import {
  gatewayBpLrSpec,
  gatewayBpSpec,
  gatewayLrSpec,
  type GatewayAttKind,
  type GatewayAttVariant,
  type GatewayFragment,
  type GatewayProduct,
  type GatewaySiteDeclaration,
  type GatewayStrand,
} from "../src/operations/gateway-contract.js";
import {
  circularFragment,
  linearFragment,
  oracleProduct,
  siteGeometry as fixtureSiteGeometry,
  siteTop,
  type ResultSiteSpec,
} from "./fixtures/gateway/chemistry.js";

const SOURCE_INPUT: readonly ScienceSequenceInput[] = [
  {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues: "ACGT",
  },
];

const ENGINE = createScienceEngine({
  id: "gateway-lane-test",
  version: "0.1.0",
  handlers: [
    defineScienceHandler(gatewayBpSpec, runGatewayBp),
    defineScienceHandler(gatewayLrSpec, runGatewayLr),
    defineScienceHandler(gatewayBpLrSpec, runGatewayBpLr),
  ],
});

const DONOR_PREFIX = "GATTACAGT";
const DONOR_STUFFER = "CGTAGCTAAGCTTCCGGAATT";
const DONOR_SUFFIX = "TTGCAAGGTC";
const INSERT_PREFIX = "ACGTTA";
const INSERT_SUFFIX = "GGATCC";
const DEST_PREFIX = "TTGACAGG";
const DEST_SUFFIX = "CCTGAAGT";
const DEST_STUFFER = "GCTTACGGAATCCTAGGCTA";
const INSERT_BODIES = [
  "ACGTTGCAAGTCCTAGGA",
  "TTGACCGGATAAGCTTCG",
  "CAGTCGATACGGTTAACC",
  "GGCATTACGATCTAGGA",
] as const;
const ENTRY_BACKBONES = [
  "AACCGGTTAGCTAGGATCC",
  "TTGGCCAATCGGTACCTAG",
  "CCGGTTAACGGAATTCCTA",
  "GGAACCCTTAAGGTTCGAT",
] as const;

function pick<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new RangeError(`fixture item ${String(index)} is missing`);
  }
  return value;
}

function site(
  kind: GatewayAttKind,
  variant: GatewayAttVariant,
  strand: GatewayStrand,
): ResultSiteSpec {
  return { kind, variant, strand };
}

interface FragmentCase {
  readonly donor: GatewayFragment;
  readonly insert: GatewayFragment;
  readonly expectedSites: readonly ResultSiteSpec[];
  readonly oracle: ReturnType<typeof oracleProduct>;
}

function donorFragment(
  leftVariant: GatewayAttVariant,
  leftStrand: GatewayStrand,
  rightVariant: GatewayAttVariant,
  rightStrand: GatewayStrand,
): GatewayFragment {
  return circularFragment([
    DONOR_PREFIX,
    site("attP", leftVariant, leftStrand),
    DONOR_STUFFER,
    site("attP", rightVariant, rightStrand),
    DONOR_SUFFIX,
  ]);
}

function insertFragment(
  leftVariant: GatewayAttVariant,
  leftStrand: GatewayStrand,
  body: string,
  rightVariant: GatewayAttVariant,
  rightStrand: GatewayStrand,
): GatewayFragment {
  return linearFragment([
    INSERT_PREFIX,
    site("attB", leftVariant, leftStrand),
    body,
    site("attB", rightVariant, rightStrand),
    INSERT_SUFFIX,
  ]);
}

function destinationFragment(): GatewayFragment {
  return circularFragment([
    DEST_PREFIX,
    site("attR", 1, 1),
    DEST_STUFFER,
    site("attR", 2, -1),
    DEST_SUFFIX,
  ]);
}

function entryFragment(
  left: ResultSiteSpec,
  body: string,
  right: ResultSiteSpec,
  backbone: string,
): GatewayFragment {
  return circularFragment([left, body, right, backbone]);
}

function bpCase(
  leftVariant: GatewayAttVariant,
  rightVariant: GatewayAttVariant,
  body: string,
): FragmentCase {
  const donor = donorFragment(leftVariant, 1, rightVariant, -1);
  const insert = insertFragment(leftVariant, 1, body, rightVariant, -1);
  const expectedSites = [site("attL", leftVariant, 1), site("attL", rightVariant, -1)];
  return { donor, insert, expectedSites, oracle: oracleProduct(donor, [insert], expectedSites) };
}

function bpExpectedSites(descriptor: {
  readonly leftVariant: GatewayAttVariant;
  readonly leftStrand: GatewayStrand;
  readonly rightVariant: GatewayAttVariant;
  readonly rightStrand: GatewayStrand;
}): readonly ResultSiteSpec[] {
  return [
    site(
      descriptor.leftStrand === 1 ? "attL" : "attR",
      descriptor.leftVariant,
      descriptor.leftStrand,
    ),
    site(
      descriptor.rightStrand === 1 ? "attR" : "attL",
      descriptor.rightVariant,
      descriptor.rightStrand,
    ),
  ];
}

interface BpLrFragmentDescriptor {
  readonly leftVariant: GatewayAttVariant;
  readonly leftStrand: GatewayStrand;
  readonly rightVariant: GatewayAttVariant;
  readonly rightStrand: GatewayStrand;
  readonly body: string;
}

interface BpLrScheme {
  readonly fragments: readonly BpLrFragmentDescriptor[];
  readonly expectedSites: readonly ResultSiteSpec[];
}

const BPLR_SCHEMES: Readonly<Record<1 | 2 | 3 | 4, BpLrScheme>> = {
  1: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: pick(INSERT_BODIES, 0),
      },
    ],
    expectedSites: [site("attB", 1, 1), site("attB", 2, -1)],
  },
  2: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 5,
        rightStrand: 1,
        body: pick(INSERT_BODIES, 0),
      },
      {
        leftVariant: 5,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: pick(INSERT_BODIES, 1),
      },
    ],
    expectedSites: [site("attB", 1, 1), site("attB", 5, 1), site("attB", 2, -1)],
  },
  3: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 4,
        rightStrand: -1,
        body: pick(INSERT_BODIES, 0),
      },
      {
        leftVariant: 4,
        leftStrand: -1,
        rightVariant: 3,
        rightStrand: 1,
        body: pick(INSERT_BODIES, 1),
      },
      {
        leftVariant: 3,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: pick(INSERT_BODIES, 2),
      },
    ],
    expectedSites: [
      site("attB", 1, 1),
      site("attB", 4, -1),
      site("attB", 3, 1),
      site("attB", 2, -1),
    ],
  },
  4: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 5,
        rightStrand: 1,
        body: pick(INSERT_BODIES, 0),
      },
      {
        leftVariant: 5,
        leftStrand: 1,
        rightVariant: 4,
        rightStrand: -1,
        body: pick(INSERT_BODIES, 1),
      },
      {
        leftVariant: 4,
        leftStrand: -1,
        rightVariant: 3,
        rightStrand: 1,
        body: pick(INSERT_BODIES, 2),
      },
      {
        leftVariant: 3,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: pick(INSERT_BODIES, 3),
      },
    ],
    expectedSites: [
      site("attB", 1, 1),
      site("attB", 5, 1),
      site("attB", 4, -1),
      site("attB", 3, 1),
      site("attB", 2, -1),
    ],
  },
};

function productAsFragment(product: GatewayProduct): GatewayFragment {
  return {
    residues: product.residues,
    topology: product.topology,
    sites: product.sites.map((resultSite) => ({
      kind: resultSite.kind,
      variant: resultSite.variant,
      strand: resultSite.strand,
      start: resultSite.start,
      end: resultSite.end,
      coreStart: resultSite.coreStart,
      coreEnd: resultSite.coreEnd,
    })),
  };
}

function expectProductShape(product: GatewayProduct, siteCount: number): void {
  expect(product.residues).toHaveLength(product.length);
  expect(product.topology).toBe("circular");
  expect(product.circular).toBe(true);
  expect(product.sites).toHaveLength(siteCount);
  expect(product.junctions).toHaveLength(siteCount);
  expect(product.composition.length).toBeGreaterThan(0);
  let offset = 0;
  for (const contribution of product.composition) {
    expect(contribution.start).toBe(offset);
    expect(contribution.end).toBe(offset + contribution.length);
    expect(contribution.orientation).toBe(1);
    offset += contribution.length;
  }
  expect(offset).toBe(product.length);
  product.junctions.forEach((junction, index) => {
    const resultSite = product.sites[index];
    expect(resultSite).toBeDefined();
    if (resultSite !== undefined) {
      expect(junction.position).toBe(resultSite.coreEnd);
      expect(junction.kind).toBe(resultSite.kind);
      expect(junction.variant).toBe(resultSite.variant);
      expect(junction.strand).toBe(resultSite.strand);
    }
  });
}

function directRejection(run: () => unknown): ScienceHandlerRejection {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof ScienceHandlerRejection) {
      return error;
    }
    throw error;
  }
  throw new Error("expected ScienceHandlerRejection");
}

function request(
  operation: string,
  parameters: unknown,
  inputs: readonly ScienceSequenceInput[] = SOURCE_INPUT,
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: `${operation}-test`,
    operation,
    capabilityVersion: "1.0",
    parameters: parameters as ScienceRequest["parameters"],
    inputs,
  };
}

function siteOf(fragment: GatewayFragment, index: number): GatewaySiteDeclaration {
  const declaration = fragment.sites[index];
  if (declaration === undefined) {
    throw new RangeError(`fixture site ${String(index)} is missing`);
  }
  return declaration;
}

function withSites(
  fragment: GatewayFragment,
  first: GatewaySiteDeclaration,
  second: GatewaySiteDeclaration,
): GatewayFragment {
  return { ...fragment, sites: [first, second] };
}

function shiftSite(declaration: GatewaySiteDeclaration, delta: number): GatewaySiteDeclaration {
  return {
    ...declaration,
    start: declaration.start + delta,
    end: declaration.end + delta,
    coreStart: declaration.coreStart + delta,
    coreEnd: declaration.coreEnd + delta,
  };
}

function mutateBase(residues: string, position: number): string {
  const found = residues[position];
  if (found === undefined) {
    throw new RangeError("fixture position is missing");
  }
  const replacement = found === "A" ? "C" : "A";
  return `${residues.slice(0, position)}${replacement}${residues.slice(position + 1)}`;
}

describe("Gateway site geometry helpers", () => {
  const kinds: readonly GatewayAttKind[] = ["attB", "attP", "attL", "attR"];
  const variants: readonly GatewayAttVariant[] = [1, 2, 3, 4, 5];
  const strands: readonly GatewayStrand[] = [1, -1];

  it("returns canonical top-strand sequence and core geometry for every kind, variant and strand", () => {
    for (const kind of kinds) {
      for (const variant of variants) {
        for (const strand of strands) {
          const geometry = gatewayAttSiteGeometry(kind, variant, strand);
          const expectedSequence = siteTop(kind, variant, strand);
          const fixture = fixtureSiteGeometry(kind, variant);
          expect(geometry).toEqual({
            length: expectedSequence.length,
            coreOffset: strand === 1 ? fixture.leftLength : fixture.rightLength,
            coreLength: 15,
            sequence: expectedSequence,
          });
          expect(
            geometry.sequence.slice(geometry.coreOffset, geometry.coreOffset + geometry.coreLength),
          ).toHaveLength(15);
        }
      }
    }
  });

  it("builds complete GatewaySiteDeclaration spans at an arbitrary start for every kind, variant and strand", () => {
    const start = 11;
    for (const kind of kinds) {
      for (const variant of variants) {
        for (const strand of strands) {
          const declaration = gatewaySiteDeclaration(kind, variant, strand, start);
          const geometry = gatewayAttSiteGeometry(kind, variant, strand);
          expect(declaration).toEqual({
            kind,
            variant,
            strand,
            start,
            end: start + geometry.length,
            coreStart: start + geometry.coreOffset,
            coreEnd: start + geometry.coreOffset + geometry.coreLength,
          });
        }
      }
    }
  });

  it("names domain refusals for unsupported kind, variant, strand and invalid start", () => {
    const invalidKind = directRejection(() =>
      gatewayAttSiteGeometry("attX" as GatewayAttKind, 1, 1),
    );
    expect(invalidKind.code).toBe("science.gateway.unsupported-kind");
    expect(invalidKind.path).toBe("$.kind");

    const invalidVariant = directRejection(() =>
      gatewayAttSiteGeometry("attB", 6 as GatewayAttVariant, 1),
    );
    expect(invalidVariant.code).toBe("science.gateway.unsupported-variant");
    expect(invalidVariant.path).toBe("$.variant");

    const fractionalVariant = directRejection(() =>
      gatewayAttSiteGeometry("attB", 1.5 as GatewayAttVariant, 1),
    );
    expect(fractionalVariant.code).toBe("science.gateway.unsupported-variant");
    expect(fractionalVariant.path).toBe("$.variant");

    const stringVariant = directRejection(() =>
      gatewayAttSiteGeometry("attB", "1" as unknown as GatewayAttVariant, 1),
    );
    expect(stringVariant.code).toBe("science.gateway.unsupported-variant");
    expect(stringVariant.path).toBe("$.variant");

    const invalidStrand = directRejection(() =>
      gatewayAttSiteGeometry("attB", 1, 0 as GatewayStrand),
    );
    expect(invalidStrand.code).toBe("science.gateway.invalid-strand");
    expect(invalidStrand.path).toBe("$.strand");

    const invalidStart = directRejection(() => gatewaySiteDeclaration("attB", 1, 1, -1));
    expect(invalidStart.code).toBe("science.gateway.invalid-start");
    expect(invalidStart.path).toBe("$.start");

    const fractionalStart = directRejection(() => gatewaySiteDeclaration("attB", 1, 1, 1.5));
    expect(fractionalStart.code).toBe("science.gateway.invalid-start");

    const declarationInvalidKind = directRejection(() =>
      gatewaySiteDeclaration("attX" as GatewayAttKind, 1, 1, 0),
    );
    expect(declarationInvalidKind.code).toBe("science.gateway.unsupported-kind");
  });
});

describe("Gateway contract guards", () => {
  const fixture = bpCase(1, 2, pick(INSERT_BODIES, 0));
  const bpParameters = { donor: fixture.donor, insert: fixture.insert };
  const bpOutput = runGatewayBp(bpParameters, SOURCE_INPUT);

  it("accepts valid parameters and rejects malformed request shapes", () => {
    expect(gatewayBpSpec.validateParameters(bpParameters as unknown as JsonValue)).toBe(true);
    expect(gatewayBpSpec.validateParameters({ donor: fixture.donor })).toBe(false);
    expect(
      gatewayLrSpec.validateParameters({
        destination: destinationFragment(),
        entryClones: [],
      }),
    ).toBe(true);
    expect(
      gatewayBpLrSpec.validateParameters({
        destination: destinationFragment(),
        fragments: [],
      }),
    ).toBe(true);
    const badVariant = {
      ...bpParameters,
      donor: {
        ...fixture.donor,
        sites: [{ ...siteOf(fixture.donor, 0), variant: 6 }, siteOf(fixture.donor, 1)],
      },
    };
    expect(gatewayBpSpec.validateParameters(badVariant as unknown as JsonValue)).toBe(false);
    const missingCore = {
      ...bpParameters,
      insert: {
        ...fixture.insert,
        sites: [
          { kind: "attB", variant: 1, strand: 1, start: 0, end: 25 },
          siteOf(fixture.insert, 1),
        ],
      },
    };
    expect(gatewayBpSpec.validateParameters(missingCore as unknown as JsonValue)).toBe(false);
  });

  it("accepts valid products and rejects malformed output shapes", () => {
    expect(gatewayBpSpec.validateExpected(bpOutput as unknown as JsonValue)).toBe(true);
    expect(gatewayBpSpec.validateExpected(bpOutput as unknown as JsonValue)).toBe(true);
    expect(
      gatewayBpSpec.validateExpected({
        product: { ...bpOutput.product, circular: false },
      }),
    ).toBe(false);
    expect(gatewayBpSpec.validateExpected({})).toBe(false);
    const entry = entryFragment(
      site("attL", 1, 1),
      pick(INSERT_BODIES, 0),
      site("attL", 2, -1),
      pick(ENTRY_BACKBONES, 0),
    );
    const lrOutput = runGatewayLr(
      { destination: destinationFragment(), entryClones: [entry] },
      SOURCE_INPUT,
    );
    expect(gatewayLrSpec.validateExpected(lrOutput as unknown as JsonValue)).toBe(true);
    expect(gatewayLrSpec.validateExpected({ product: {} })).toBe(false);
    const bplrOutput = runGatewayBpLr(
      {
        fragments: [
          {
            insert: fixture.insert,
            donor: fixture.donor,
          },
        ],
        destination: destinationFragment(),
      },
      SOURCE_INPUT,
    );
    expect(gatewayBpLrSpec.validateExpected(bplrOutput as unknown as JsonValue)).toBe(true);
    expect(gatewayBpLrSpec.validateExpected(bplrOutput as unknown as JsonValue)).toBe(true);
    expect(gatewayBpLrSpec.validateExpected({})).toBe(false);
    expect(
      gatewayBpLrSpec.validateExpected({
        entryClones: [],
        product: bpOutput.product,
      }),
    ).toBe(false);
    expect(
      gatewayBpLrSpec.validateExpected({
        entryClones: [
          bpOutput.product,
          bpOutput.product,
          bpOutput.product,
          bpOutput.product,
          bpOutput.product,
        ],
        product: bpOutput.product,
      }),
    ).toBe(false);
  });
});

const BP_VARIANT_CASES = [
  { name: "attB1 left flank", left: 1, right: 2, bodyIndex: 0 },
  { name: "attB2 left flank", left: 2, right: 1, bodyIndex: 1 },
] as const;

describe("Gateway BP single-fragment products", () => {
  it.each(BP_VARIANT_CASES)(
    "recombines $name into the exact circular entry clone",
    ({ left, right, bodyIndex }) => {
      const body = pick(INSERT_BODIES, bodyIndex);
      const fixture = bpCase(left, right, body);
      const result = runGatewayBp({ donor: fixture.donor, insert: fixture.insert }, SOURCE_INPUT);
      const product = result.product;
      expect(product.residues).toBe(fixture.oracle.residues);
      expect(product.length).toBe(fixture.oracle.residues.length);
      expect(product.sites).toEqual(fixture.oracle.sites);
      expect(product.residues).not.toContain(DONOR_STUFFER);
      expect(product.residues).not.toContain(INSERT_SUFFIX);
      expectProductShape(product, 2);
      expect(product.sites[0]).toMatchObject({
        kind: "attL",
        variant: left,
        strand: 1,
        start: 0,
      });
      expect(product.sites[1]).toMatchObject({
        kind: "attL",
        variant: right,
        strand: -1,
      });
      expect(product.junctions[0]).toMatchObject({
        leftRole: "donor",
        leftIndex: 0,
        rightRole: "insert",
        rightIndex: 0,
      });
      expect(product.junctions[1]).toMatchObject({
        leftRole: "insert",
        leftIndex: 0,
        rightRole: "donor",
        rightIndex: 0,
      });
      expect(product.residues.startsWith(siteTop("attL", left, 1))).toBe(true);
      expect(product.residues).toContain(body);
      expect(
        product.composition.map((entry) => [entry.role, entry.index, entry.orientation]),
      ).toEqual([
        ["donor", 0, 1],
        ["insert", 0, 1],
        ["donor", 0, 1],
        ["donor", 0, 1],
      ]);
    },
  );

  it("keeps variant 1 and variant 2 core sequences distinct in the product", () => {
    const oneCase = bpCase(1, 2, pick(INSERT_BODIES, 0));
    const twoCase = bpCase(2, 1, pick(INSERT_BODIES, 1));
    const one = runGatewayBp(
      { donor: oneCase.donor, insert: oneCase.insert },
      SOURCE_INPUT,
    ).product;
    const two = runGatewayBp(
      { donor: twoCase.donor, insert: twoCase.insert },
      SOURCE_INPUT,
    ).product;
    expect(one.residues).not.toBe(two.residues);
    expect(one.residues).toContain(siteTop("attL", 1, 1).slice(0, 80));
    expect(two.residues).toContain(siteTop("attL", 2, 1).slice(0, 80));
  });
});

describe("Gateway LR products", () => {
  it.each([1, 2, 3, 4] as const)(
    "assembles %i ordered entry clone(s) with exact sequence, sites and orientation",
    (count) => {
      const scheme = BPLR_SCHEMES[count];
      const entries = scheme.fragments.map((fragment, index) => {
        const [left, right] = bpExpectedSites(fragment);
        if (left === undefined || right === undefined) {
          throw new Error("fixture entry sites are missing");
        }
        return entryFragment(left, fragment.body, right, pick(ENTRY_BACKBONES, index));
      });
      const destination = destinationFragment();
      const oracle = oracleProduct(destination, entries, scheme.expectedSites);
      const result = runGatewayLr({ destination, entryClones: entries }, SOURCE_INPUT);
      const product = result.product;
      expect(product.residues).toBe(oracle.residues);
      expect(product.length).toBe(oracle.residues.length);
      expect(product.sites).toEqual(oracle.sites);
      expect(product.residues).not.toContain(DEST_STUFFER);
      expect(
        product.sites.map((resultSite) => [resultSite.kind, resultSite.variant, resultSite.strand]),
      ).toEqual(
        scheme.expectedSites.map((expected) => [expected.kind, expected.variant, expected.strand]),
      );
      expectProductShape(product, count + 1);
      expect(product.junctions[0]).toMatchObject({
        leftRole: "destination",
        leftIndex: 0,
        rightRole: "entry",
        rightIndex: 0,
      });
      expect(product.junctions[count]).toMatchObject({
        leftRole: "entry",
        leftIndex: count - 1,
        rightRole: "destination",
        rightIndex: 0,
      });
      scheme.fragments.forEach((fragment) => {
        expect(product.residues).toContain(fragment.body);
      });
      expect(
        product.composition.map((entry) => [entry.role, entry.index, entry.orientation]),
      ).toEqual([
        ["destination", 0, 1],
        ...scheme.fragments.map((_fragment, index) => ["entry", index, 1] as const),
        ["destination", 0, 1],
        ["destination", 0, 1],
      ]);
    },
  );
});

describe("Gateway BP then LR and combined BP-LR equivalence", () => {
  it.each([1, 2, 3, 4] as const)(
    "matches sequential BP then LR and combined BP-LR for %i fragment(s)",
    (count) => {
      const scheme = BPLR_SCHEMES[count];
      const operands = scheme.fragments.map((fragment) => ({
        insert: insertFragment(
          fragment.leftVariant,
          fragment.leftStrand,
          fragment.body,
          fragment.rightVariant,
          fragment.rightStrand,
        ),
        donor: donorFragment(
          fragment.leftVariant,
          fragment.leftStrand,
          fragment.rightVariant,
          fragment.rightStrand,
        ),
      }));
      const destination = destinationFragment();
      const sequentialEntryProducts = operands.map((operand, index) => {
        const fragment = scheme.fragments[index];
        if (fragment === undefined) {
          throw new Error("fixture fragment is missing");
        }
        const bp = runGatewayBp({ donor: operand.donor, insert: operand.insert }, SOURCE_INPUT);
        const expectedBpSites = bpExpectedSites(fragment);
        const oracle = oracleProduct(operand.donor, [operand.insert], expectedBpSites);
        expect(bp.product.residues).toBe(oracle.residues);
        expect(bp.product.sites).toEqual(oracle.sites);
        return bp.product;
      });
      const sequentialLr = runGatewayLr(
        {
          destination,
          entryClones: sequentialEntryProducts.map(productAsFragment),
        },
        SOURCE_INPUT,
      );
      const direct = runGatewayBpLr({ fragments: operands, destination }, SOURCE_INPUT);
      expect(direct.entryClones).toHaveLength(count);
      expect(direct.entryClones).toEqual(sequentialEntryProducts);
      expect(direct.product).toEqual(sequentialLr.product);
      const finalOracle = oracleProduct(destination, direct.entryClones, scheme.expectedSites);
      expect(direct.product.residues).toBe(finalOracle.residues);
      expect(direct.product.sites).toEqual(finalOracle.sites);
      expectProductShape(direct.product, count + 1);
    },
  );
});

describe("Gateway named refusals", () => {
  const base = bpCase(1, 2, pick(INSERT_BODIES, 0));
  const baseEntry = entryFragment(
    site("attL", 1, 1),
    pick(INSERT_BODIES, 0),
    site("attL", 2, -1),
    pick(ENTRY_BACKBONES, 0),
  );
  const destination = destinationFragment();

  it("refuses a missing, ambiguous, duplicate or misordered site", () => {
    const missing = linearFragment([
      INSERT_PREFIX,
      site("attB", 1, 1),
      pick(INSERT_BODIES, 0),
      INSERT_SUFFIX,
    ]);
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: missing }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.missing-site");

    const ambiguous = linearFragment([
      site("attB", 1, 1),
      "ACGT",
      site("attB", 2, -1),
      "ACGT",
      site("attB", 3, 1),
    ]);
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: ambiguous }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.ambiguous-site");

    const duplicate = linearFragment([
      site("attB", 1, 1),
      "ACGT",
      site("attB", 1, 1),
      INSERT_SUFFIX,
    ]);
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: duplicate }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.duplicate-site");

    const misordered = withSites(base.insert, siteOf(base.insert, 1), siteOf(base.insert, 0));
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: misordered }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.ambiguous-order");
  });

  it("refuses wrong kind and variant pairings", () => {
    const wrongVariant = insertFragment(1, 1, pick(INSERT_BODIES, 0), 3, -1);
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: wrongVariant }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.variant-mismatch");

    const wrongKindInsert = linearFragment([
      INSERT_PREFIX,
      site("attL", 1, 1),
      pick(INSERT_BODIES, 0),
      site("attL", 2, -1),
      INSERT_SUFFIX,
    ]);
    expect(
      directRejection(() =>
        runGatewayBp({ donor: base.donor, insert: wrongKindInsert }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.kind-mismatch");

    const wrongKindEntry = entryFragment(
      site("attR", 1, 1),
      pick(INSERT_BODIES, 0),
      site("attR", 2, -1),
      pick(ENTRY_BACKBONES, 0),
    );
    expect(
      directRejection(() =>
        runGatewayLr({ destination, entryClones: [wrongKindEntry] }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.kind-mismatch");

    const mismatchedEntry = entryFragment(
      site("attL", 1, 1),
      pick(INSERT_BODIES, 0),
      site("attL", 3, -1),
      pick(ENTRY_BACKBONES, 0),
    );
    expect(
      directRejection(() =>
        runGatewayLr({ destination, entryClones: [mismatchedEntry] }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.variant-mismatch");
  });

  it("refuses duplicate and ambiguous entry-clone site pairs", () => {
    const duplicateEntry = withSites(baseEntry, siteOf(baseEntry, 0), siteOf(baseEntry, 0));
    expect(
      directRejection(() =>
        runGatewayLr({ destination, entryClones: [duplicateEntry] }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.duplicate-site");

    const repeatedVariantEntry = entryFragment(
      site("attL", 1, 1),
      pick(INSERT_BODIES, 0),
      site("attR", 1, -1),
      pick(ENTRY_BACKBONES, 0),
    );
    expect(
      directRejection(() =>
        runGatewayLr({ destination, entryClones: [repeatedVariantEntry] }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.ambiguous-order");
  });

  it("refuses inverted polarity and unproductive LR orientation", () => {
    const invertedInsert = insertFragment(1, -1, pick(INSERT_BODIES, 0), 2, -1);
    expect(
      directRejection(() =>
        runGatewayBp({ donor: base.donor, insert: invertedInsert }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.inverted-orientation");

    const invertedEntry = entryFragment(
      site("attL", 1, -1),
      pick(INSERT_BODIES, 0),
      site("attL", 2, -1),
      pick(ENTRY_BACKBONES, 0),
    );
    expect(
      directRejection(() =>
        runGatewayLr({ destination, entryClones: [invertedEntry] }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.inverted-orientation");

    const invertedDestination = circularFragment([
      DEST_PREFIX,
      site("attR", 1, 1),
      DEST_STUFFER,
      site("attR", 2, 1),
      DEST_SUFFIX,
    ]);
    expect(
      directRejection(() =>
        runGatewayLr({ destination: invertedDestination, entryClones: [baseEntry] }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.inverted-orientation");
  });

  it("refuses wrong topology where a circular or linear substrate is required", () => {
    expect(
      directRejection(() =>
        runGatewayBp(
          { donor: base.donor, insert: { ...base.insert, topology: "circular" } },
          SOURCE_INPUT,
        ),
      ).code,
    ).toBe("science.gateway.topology-mismatch");
    expect(
      directRejection(() =>
        runGatewayBp(
          { donor: { ...base.donor, topology: "linear" }, insert: base.insert },
          SOURCE_INPUT,
        ),
      ).code,
    ).toBe("science.gateway.topology-mismatch");
    expect(
      directRejection(() =>
        runGatewayLr(
          { destination: { ...destination, topology: "linear" }, entryClones: [baseEntry] },
          SOURCE_INPUT,
        ),
      ).code,
    ).toBe("science.gateway.topology-mismatch");
    expect(
      directRejection(() =>
        runGatewayLr(
          { destination, entryClones: [{ ...baseEntry, topology: "linear" }] },
          SOURCE_INPUT,
        ),
      ).code,
    ).toBe("science.gateway.topology-mismatch");
  });

  it("refuses overlapping, out-of-range, malformed-core and mismatched site spans", () => {
    const first = siteOf(base.insert, 0);
    const second = siteOf(base.insert, 1);
    const overlapping = withSites(base.insert, first, {
      ...shiftSite(second, -30),
    });
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: overlapping }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.overlapping-sites");

    const outOfRange = withSites(base.insert, first, {
      ...second,
      end: base.insert.residues.length + 1,
    });
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: outOfRange }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.out-of-range-site");

    const badCore = withSites(base.insert, first, {
      ...second,
      coreStart: second.coreStart + 1,
      coreEnd: second.coreEnd + 1,
    });
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: badCore }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.core-boundary-mismatch");

    const wrongLength = withSites(base.insert, { ...first, end: first.end + 1 }, second);
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: wrongLength }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.site-span-length");

    const mutated = {
      ...base.insert,
      residues: mutateBase(base.insert.residues, first.start + 1),
    };
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: mutated }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.site-sequence-mismatch");
  });

  it("refuses empty molecules, non-ACGT residues and unsupported variants", () => {
    expect(
      directRejection(() =>
        runGatewayBp({ donor: base.donor, insert: { ...base.insert, residues: "" } }, SOURCE_INPUT),
      ).code,
    ).toBe("science.gateway.empty-sequence");
    const nonAcgt = {
      ...base.insert,
      residues: `N${base.insert.residues.slice(1)}`,
    };
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: nonAcgt }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.non-acgt-residue");
    const badDonor = withSites(
      base.donor,
      {
        ...siteOf(base.donor, 0),
        variant: 6,
      } as unknown as GatewaySiteDeclaration,
      siteOf(base.donor, 1),
    );
    expect(
      directRejection(() => runGatewayBp({ donor: badDonor, insert: base.insert }, SOURCE_INPUT))
        .code,
    ).toBe("science.gateway.unsupported-variant");
  });

  it("refuses wrong arity and wrong source input envelopes", () => {
    expect(
      directRejection(() => runGatewayLr({ destination, entryClones: [] }, SOURCE_INPUT)).code,
    ).toBe("science.gateway.wrong-arity");
    expect(
      directRejection(() => runGatewayBp({ donor: base.donor, insert: base.insert }, [])).code,
    ).toBe("science.gateway.input-count");
    expect(
      directRejection(() =>
        runGatewayBp({ donor: base.donor, insert: base.insert }, [
          {
            kind: "sequence",
            molecule: "rna",
            topology: "linear",
            strandedness: "single",
            residues: "ACGU",
          },
        ]),
      ).code,
    ).toBe("science.gateway.unsupported-molecule");
  });
});

describe("Gateway engine path", () => {
  const base = bpCase(1, 2, pick(INSERT_BODIES, 0));

  it("returns an invalid-request diagnostic for parameter guard failures", async () => {
    const result = await ENGINE.run(request("gateway-bp", { donor: base.donor }));
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.reason).toBe("invalid-request");
      expect(result.diagnostics.map((entry) => entry.code)).toContain("science.invalid-parameters");
    }
  });

  it("maps handler refusals to science.gateway diagnostics", async () => {
    const destination = destinationFragment();
    const result = await ENGINE.run(request("gateway-lr", { destination, entryClones: [] }));
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.reason).toBe("failed");
      expect(result.diagnostics[0]?.code).toBe("science.gateway.wrong-arity");
    }
    const malformedSites = { ...base.insert, sites: [siteOf(base.insert, 0)] };
    const second = await ENGINE.run(
      request("gateway-bp", { donor: base.donor, insert: malformedSites }),
    );
    expect(second.status).toBe("error");
    if (second.status === "error") {
      expect(second.diagnostics[0]?.code).toBe("science.gateway.missing-site");
    }
  });

  it("serializes valid BP, LR and BP-LR outputs through the engine", async () => {
    const bpDirect = runGatewayBp({ donor: base.donor, insert: base.insert }, SOURCE_INPUT);
    const bpResult = await ENGINE.run(
      request("gateway-bp", { donor: base.donor, insert: base.insert }),
    );
    expect(bpResult.status).toBe("ok");
    if (bpResult.status === "ok") {
      expect(bpResult.outputs[0]?.kind).toBe(gatewayBpSpec.outputKind);
      expect(bpResult.outputs[0]?.value).toEqual(bpDirect);
      expect(JSON.parse(JSON.stringify(bpResult))).toEqual(bpResult);
    }
    const destination = destinationFragment();
    const entryClones = [productAsFragment(bpDirect.product)];
    const lrDirect = runGatewayLr({ destination, entryClones }, SOURCE_INPUT);
    const lrResult = await ENGINE.run(request("gateway-lr", { destination, entryClones }));
    expect(lrResult.status).toBe("ok");
    if (lrResult.status === "ok") {
      expect(lrResult.outputs[0]?.kind).toBe(gatewayLrSpec.outputKind);
      expect(lrResult.outputs[0]?.value).toEqual(lrDirect);
      expect(JSON.parse(JSON.stringify(lrResult))).toEqual(lrResult);
    }
    const parameters = {
      fragments: [{ donor: base.donor, insert: base.insert }],
      destination,
    };
    const bplrDirect = runGatewayBpLr(parameters, SOURCE_INPUT);
    const bplrResult = await ENGINE.run(request("gateway-bp-lr", parameters));
    expect(bplrResult.status).toBe("ok");
    if (bplrResult.status === "ok") {
      expect(bplrResult.outputs[0]?.kind).toBe(gatewayBpLrSpec.outputKind);
      expect(bplrResult.outputs[0]?.value).toEqual(bplrDirect);
      expect(JSON.parse(JSON.stringify(bplrResult))).toEqual(bplrResult);
    }
  });
});
