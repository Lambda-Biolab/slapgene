/**
 * Independent Gateway chemistry manifest for tests and the derivation recorded
 * in `../gateway-chemistry.md`.
 *
 * This module deliberately duplicates the frozen site sequences as literals
 * instead of importing chemistry from `src/gateway.ts`. It also implements a
 * small product oracle from the arm-swap rule so handler outputs are checked
 * against an independent construction of the expected residues and result-site
 * coordinates.
 */
import type {
  GatewayAttKind,
  GatewayAttVariant,
  GatewayFragment,
  GatewayResultSite,
  GatewaySiteDeclaration,
  GatewayStrand,
  GatewayTopology,
} from "../../../src/operations/gateway-contract.js";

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
    if (base === undefined) {
      throw new Error("missing base");
    }
    const complement = COMPLEMENTS[base];
    if (complement === undefined) {
      throw new Error(`cannot complement ${JSON.stringify(base)}`);
    }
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

/**
 * Independent product oracle: join each expected result-site top sequence with
 * the source body between its two declared flanking sites, then append the host
 * arc outside its two full sites (right site end wrapping to left site start).
 * Product coordinates start at the first result site.
 */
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
    if (nextSpec === undefined) {
      throw new Error("oracle missing result site");
    }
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
