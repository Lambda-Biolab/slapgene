/**
 * Independent literal Gateway chemistry fixture for desktop unit tests.
 *
 * Site sequences, cores and the product oracle are duplicated literals from
 * the public chemistry manifest (`packages/science/test/fixtures/gateway-chemistry.md`)
 * and never import `packages/science/src/gateway.ts`, so expected products can
 * be derived without the implementation under test.
 */
import type {
  GatewayAttKind,
  GatewayAttVariant,
  GatewayFragment,
  GatewayProduct,
  GatewayResultSite,
  GatewaySiteDeclaration,
  GatewayStrand,
  GatewayTopology,
} from "@slapgene/science";

export const P_LEFT =
  "AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAAC";
export const P_RIGHT =
  "TGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA";

interface FixtureArms {
  readonly core: string;
  readonly bLeft: string;
  readonly bRight: string;
}

export const VARIANT_ARMS: Readonly<Record<GatewayAttVariant, FixtureArms>> = {
  1: { core: "TTTGTACAAAAAAGC", bLeft: "ACAAG", bRight: "AGGCT" },
  2: { core: "TTTGTACAAGAAAGC", bLeft: "ACCAC", bRight: "TGGGT" },
  3: { core: "TTTGTATAATAAAGT", bLeft: "ACAAC", bRight: "TG" },
  4: { core: "TTTGTATAGAAAAGT", bLeft: "ACAAC", bRight: "TG" },
  5: { core: "TTTGTATACAAAAGT", bLeft: "ACAAC", bRight: "TG" },
};

const COMPLEMENTS: Readonly<Record<string, string>> = {
  A: "T",
  C: "G",
  G: "C",
  T: "A",
};

export function reverseComplement(residues: string): string {
  let result = "";
  for (let index = residues.length - 1; index >= 0; index -= 1) {
    const base = residues[index];
    if (base === undefined) throw new Error("missing base");
    const complement = COMPLEMENTS[base];
    if (complement === undefined) throw new Error(`cannot complement ${JSON.stringify(base)}`);
    result += complement;
  }
  return result;
}

export interface FixtureGeometry {
  readonly sequence: string;
  readonly leftLength: number;
  readonly rightLength: number;
}

export function siteGeometry(kind: GatewayAttKind, variant: GatewayAttVariant): FixtureGeometry {
  const arms = VARIANT_ARMS[variant];
  let left = "";
  let right = "";
  switch (kind) {
    case "attB":
      left = arms.bLeft;
      right = arms.bRight;
      break;
    case "attP":
      left = P_LEFT;
      right = P_RIGHT;
      break;
    case "attL":
      left = P_LEFT;
      right = arms.bRight;
      break;
    case "attR":
      left = arms.bLeft;
      right = P_RIGHT;
      break;
  }
  return {
    sequence: `${left}${arms.core}${right}`,
    leftLength: left.length,
    rightLength: right.length,
  };
}

export function siteTop(
  kind: GatewayAttKind,
  variant: GatewayAttVariant,
  strand: GatewayStrand,
): string {
  const geometry = siteGeometry(kind, variant);
  return strand === 1 ? geometry.sequence : reverseComplement(geometry.sequence);
}

export type FragmentPart =
  | string
  | {
      readonly kind: GatewayAttKind;
      readonly variant: GatewayAttVariant;
      readonly strand: GatewayStrand;
    };

export function assembleFragment(
  topology: GatewayTopology,
  parts: readonly FragmentPart[],
): GatewayFragment {
  let residues = "";
  const sites: GatewaySiteDeclaration[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      residues += part.toUpperCase();
      continue;
    }
    const sequence = siteTop(part.kind, part.variant, part.strand);
    const geometry = siteGeometry(part.kind, part.variant);
    const start = residues.length;
    const end = start + sequence.length;
    const prefixLength = part.strand === 1 ? geometry.leftLength : geometry.rightLength;
    const coreStart = start + prefixLength;
    const coreEnd = coreStart + 15;
    sites.push({
      kind: part.kind,
      variant: part.variant,
      strand: part.strand,
      start,
      end,
      coreStart,
      coreEnd,
    });
    residues += sequence;
  }
  return { residues, topology, sites };
}

export function linearFragment(parts: readonly FragmentPart[]): GatewayFragment {
  return assembleFragment("linear", parts);
}

export function circularFragment(parts: readonly FragmentPart[]): GatewayFragment {
  return assembleFragment("circular", parts);
}

export interface ResultSiteSpec {
  readonly kind: GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strand: GatewayStrand;
}

/** Independent product oracle matching the manifest's derivation. */
export function oracleProduct(
  host: GatewayFragment,
  sources: readonly GatewayFragment[],
  resultSiteSpecs: readonly ResultSiteSpec[],
): { readonly residues: string; readonly sites: readonly GatewayResultSite[] } {
  if (resultSiteSpecs.length !== sources.length + 1) {
    throw new Error("oracle expects one more result site than sources");
  }
  let residues = "";
  const sites: GatewayResultSite[] = [];
  const appendSite = (spec: ResultSiteSpec): void => {
    const sequence = siteTop(spec.kind, spec.variant, spec.strand);
    const geometry = siteGeometry(spec.kind, spec.variant);
    const start = residues.length;
    const prefixLength = spec.strand === 1 ? geometry.leftLength : geometry.rightLength;
    const coreStart = start + prefixLength;
    const coreEnd = coreStart + 15;
    residues += sequence;
    sites.push({
      kind: spec.kind,
      variant: spec.variant,
      strand: spec.strand,
      start,
      end: residues.length,
      coreStart,
      coreEnd,
    });
  };
  appendSite(resultSiteSpecs[0] as ResultSiteSpec);
  sources.forEach((source, index) => {
    const left = source.sites[0];
    const right = source.sites[1];
    if (left === undefined || right === undefined) {
      throw new Error("oracle source needs two sites");
    }
    residues += source.residues.slice(left.end, right.start);
    const nextSpec = resultSiteSpecs[index + 1];
    if (nextSpec === undefined) throw new Error("oracle missing result site");
    appendSite(nextSpec);
  });
  const hostLeft = host.sites[0];
  const hostRight = host.sites[1];
  if (hostLeft === undefined || hostRight === undefined) {
    throw new Error("oracle host needs two sites");
  }
  residues += host.residues.slice(hostRight.end) + host.residues.slice(0, hostLeft.start);
  return { residues, sites };
}

/** Fixed public-style synthetic sequences used across the desktop tests. */
export const DONOR_PREFIX = "GATTACAGT";
export const DONOR_STUFFER = "CGTAGCTAAGCTTCCGGAATT";
export const DONOR_SUFFIX = "TTGCAAGGTC";
export const INSERT_PREFIX = "ACGTTA";
export const INSERT_SUFFIX = "GGATCC";
export const DEST_PREFIX = "TTGACAGG";
export const DEST_SUFFIX = "CCTGAAGT";
export const DEST_STUFFER = "GCTTACGGAATCCTAGGCTA";
export const INSERT_BODIES = [
  "ACGTTGCAAGTCCTAGGA",
  "TTGACCGGATAAGCTTCG",
  "CAGTCGATACGGTTAACC",
  "GGCATTACGATCTAGGA",
] as const;
export const ENTRY_BACKBONES = [
  "AACCGGTTAGCTAGGATCC",
  "TTGGCCAATCGGTACCTAG",
  "CCGGTTAACGGAATTCCTA",
  "GGAACCCTTAAGGTTCGAT",
] as const;

export interface BpLrFragmentDescriptor {
  readonly leftVariant: GatewayAttVariant;
  readonly leftStrand: GatewayStrand;
  readonly rightVariant: GatewayAttVariant;
  readonly rightStrand: GatewayStrand;
  readonly body: string;
}

export interface BpLrScheme {
  readonly fragments: readonly BpLrFragmentDescriptor[];
  readonly expectedSites: readonly ResultSiteSpec[];
}

export const BPLR_SCHEMES: Readonly<Record<1 | 2 | 3 | 4, BpLrScheme>> = {
  1: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: INSERT_BODIES[0],
      },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
  2: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 5,
        rightStrand: 1,
        body: INSERT_BODIES[0],
      },
      {
        leftVariant: 5,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: INSERT_BODIES[1],
      },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 5, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
  3: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 4,
        rightStrand: -1,
        body: INSERT_BODIES[0],
      },
      {
        leftVariant: 4,
        leftStrand: -1,
        rightVariant: 3,
        rightStrand: 1,
        body: INSERT_BODIES[1],
      },
      {
        leftVariant: 3,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: INSERT_BODIES[2],
      },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 4, strand: -1 },
      { kind: "attB", variant: 3, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
  4: {
    fragments: [
      {
        leftVariant: 1,
        leftStrand: 1,
        rightVariant: 5,
        rightStrand: 1,
        body: INSERT_BODIES[0],
      },
      {
        leftVariant: 5,
        leftStrand: 1,
        rightVariant: 4,
        rightStrand: -1,
        body: INSERT_BODIES[1],
      },
      {
        leftVariant: 4,
        leftStrand: -1,
        rightVariant: 3,
        rightStrand: 1,
        body: INSERT_BODIES[2],
      },
      {
        leftVariant: 3,
        leftStrand: 1,
        rightVariant: 2,
        rightStrand: -1,
        body: INSERT_BODIES[3],
      },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 5, strand: 1 },
      { kind: "attB", variant: 4, strand: -1 },
      { kind: "attB", variant: 3, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
};

export function donorFragment(
  leftVariant: GatewayAttVariant,
  leftStrand: GatewayStrand,
  rightVariant: GatewayAttVariant,
  rightStrand: GatewayStrand,
): GatewayFragment {
  return circularFragment([
    DONOR_PREFIX,
    { kind: "attP", variant: leftVariant, strand: leftStrand },
    DONOR_STUFFER,
    { kind: "attP", variant: rightVariant, strand: rightStrand },
    DONOR_SUFFIX,
  ]);
}

export function insertFragment(
  leftVariant: GatewayAttVariant,
  leftStrand: GatewayStrand,
  body: string,
  rightVariant: GatewayAttVariant,
  rightStrand: GatewayStrand,
): GatewayFragment {
  return linearFragment([
    INSERT_PREFIX,
    { kind: "attB", variant: leftVariant, strand: leftStrand },
    body,
    { kind: "attB", variant: rightVariant, strand: rightStrand },
    INSERT_SUFFIX,
  ]);
}

export function destinationFragment(): GatewayFragment {
  return circularFragment([
    DEST_PREFIX,
    { kind: "attR", variant: 1, strand: 1 },
    DEST_STUFFER,
    { kind: "attR", variant: 2, strand: -1 },
    DEST_SUFFIX,
  ]);
}

export function entryFragment(
  left: ResultSiteSpec,
  body: string,
  right: ResultSiteSpec,
  backbone: string,
): GatewayFragment {
  return circularFragment([left, body, right, backbone]);
}

export function productAsFragment(product: GatewayProduct): GatewayFragment {
  return {
    residues: product.residues,
    topology: product.topology,
    sites: product.sites.map((site) => ({
      kind: site.kind,
      variant: site.variant,
      strand: site.strand,
      start: site.start,
      end: site.end,
      coreStart: site.coreStart,
      coreEnd: site.coreEnd,
    })),
  };
}

export function fixtureSiteLabel(
  site: Pick<GatewaySiteDeclaration, "kind" | "variant" | "strand">,
): string {
  return `${site.kind}${String(site.variant)}${site.strand === -1 ? "r" : ""}`;
}

export function fixtureDeclaration(
  kind: GatewayAttKind,
  variant: GatewayAttVariant,
  strand: GatewayStrand,
  start: number,
): GatewaySiteDeclaration {
  const geometry = siteGeometry(kind, variant);
  const length = geometry.sequence.length;
  const coreStart = start + (strand === 1 ? geometry.leftLength : geometry.rightLength);
  return {
    kind,
    variant,
    strand,
    start,
    end: start + length,
    coreStart,
    coreEnd: coreStart + 15,
  };
}

export function bpExpectedSites(descriptor: {
  readonly leftVariant: GatewayAttVariant;
  readonly leftStrand: GatewayStrand;
  readonly rightVariant: GatewayAttVariant;
  readonly rightStrand: GatewayStrand;
}): readonly [ResultSiteSpec, ResultSiteSpec] {
  return [
    {
      kind: descriptor.leftStrand === 1 ? "attL" : "attR",
      variant: descriptor.leftVariant,
      strand: descriptor.leftStrand,
    },
    {
      kind: descriptor.rightStrand === 1 ? "attR" : "attL",
      variant: descriptor.rightVariant,
      strand: descriptor.rightStrand,
    },
  ];
}
