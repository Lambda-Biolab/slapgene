/**
 * Gateway BP and LR recombination science.
 *
 * The chemistry is conservative arm exchange around a 15-bp homologous core:
 * for each variant, attB = B_left + core + B_right, attP = P_left + core +
 * P_right, attL = P_left + core + B_right and attR = B_left + core + P_right.
 * The P arms are shared across variants 1-5 because public consensus alignments
 * place variant specificity in the core; the B flanks follow the published
 * Gateway/MultiSite primers. `test/fixtures/gateway-chemistry.md` records the
 * exact source sequences and how the test oracle derives products from them.
 *
 * A reaction replaces the host arc between two declared att sites with one or
 * more source arcs. Every paired site must belong to the same variant, use the
 * matching BP (attB/attP) or LR (attL/attR) kinds, and share the same top-strand
 * orientation; an inverted pair is refused rather than approximated. Product
 * residues are circular and start at the host's left site start, with result
 * sites, contribution intervals and join offsets reported in 0-based product
 * coordinates. No site is guessed from terminal letters and no product is
 * fabricated when a site or pairing rule fails.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  GatewayAttKind,
  GatewayAttVariant,
  GatewayBpLrOutput,
  GatewayBpLrParameters,
  GatewayBpOutput,
  GatewayBpParameters,
  GatewayCompositionRole,
  GatewayContribution,
  GatewayFragment,
  GatewayJunction,
  GatewayLrOutput,
  GatewayLrParameters,
  GatewayProduct,
  GatewayResultSite,
  GatewaySiteDeclaration,
  GatewayStrand,
  GatewayTopology,
} from "./operations/gateway-contract.js";

/** Operation diagnostic prefix; every rejection code is `science.gateway.*`. */
const PREFIX = "science.gateway";
const CORE_LENGTH = 15;
const ACGT_ONLY = /^[ACGT]+$/;

/**
 * Shared P arms from the published Gateway attP1/attL1/attR1 sequences. The
 * 79-bp left arm and 138-bp right arm span the lambda arm-type Int, IHF and Xis
 * binding region around the 15-bp core.
 */
const P_LEFT = "AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAAC";
const P_RIGHT =
  "TGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA";

interface VariantArms {
  readonly core: string;
  readonly bLeft: string;
  readonly bRight: string;
}

/**
 * Variant 1-5 15-bp cores and attB flanks. Variants 1 and 2 use the classic
 * 25-bp attB1/attB2 sites; variants 3-5 use the 22-bp MultiSite attB3/attB4/
 * attB5 primers. The 7-bp overlap inside each core carries variant specificity.
 */
const VARIANT_ARMS: Readonly<Record<GatewayAttVariant, VariantArms>> = {
  1: { core: "TTTGTACAAAAAAGC", bLeft: "ACAAG", bRight: "AGGCT" },
  2: { core: "TTTGTACAAGAAAGC", bLeft: "ACCAC", bRight: "TGGGT" },
  3: { core: "TTTGTATAATAAAGT", bLeft: "ACAAC", bRight: "TG" },
  4: { core: "TTTGTATAGAAAAGT", bLeft: "ACAAC", bRight: "TG" },
  5: { core: "TTTGTATACAAAAGT", bLeft: "ACAAC", bRight: "TG" },
};

function refuse(code: string, message: string, path: string): never {
  throw new ScienceHandlerRejection(`${PREFIX}.${code}`, message, path);
}

function siteParts(
  kind: GatewayAttKind,
  arms: VariantArms,
): { readonly left: string; readonly right: string } {
  switch (kind) {
    case "attB":
      return { left: arms.bLeft, right: arms.bRight };
    case "attP":
      return { left: P_LEFT, right: P_RIGHT };
    case "attL":
      return { left: P_LEFT, right: arms.bRight };
    case "attR":
      return { left: arms.bLeft, right: P_RIGHT };
  }
}

interface SiteGeometry {
  readonly sequence: string;
  readonly leftLength: number;
  readonly rightLength: number;
}

/** Canonical top-strand geometry of one frozen Gateway att site. */
interface GatewayAttSiteGeometry {
  readonly length: number;
  readonly coreOffset: number;
  readonly coreLength: number;
  readonly sequence: string;
}

function variantArms(variant: GatewayAttVariant, path: string): VariantArms {
  if (!Number.isInteger(variant) || variant < 1 || variant > 5) {
    refuse(
      "unsupported-variant",
      `Variant ${String(variant)} is not a Gateway variant in this slice; choose one of 1, 2, 3, 4, 5`,
      path,
    );
  }
  const arms: VariantArms | undefined = VARIANT_ARMS[variant];
  if (arms === undefined) {
    refuse(
      "unsupported-variant",
      `Variant ${String(variant)} is not a Gateway variant in this slice; choose one of 1, 2, 3, 4, 5`,
      path,
    );
  }
  return arms;
}

function siteGeometry(kind: GatewayAttKind, variant: GatewayAttVariant, path = "$"): SiteGeometry {
  const arms = variantArms(variant, path);
  const parts = siteParts(kind, arms);
  return {
    sequence: `${parts.left}${arms.core}${parts.right}`,
    leftLength: parts.left.length,
    rightLength: parts.right.length,
  };
}

/**
 * Public pure geometry helper for UI callers and annotation validators.
 *
 * Returns the canonical top-strand sequence for the requested kind, variant
 * and orientation, plus the 0-based offset of the 15-bp core within that
 * sequence. `strand = -1` returns the reverse complement and places the core
 * offset after the reversed canonical right arm, matching the handler's
 * declared-site contract without duplicating the frozen chemistry tables.
 */
export function gatewayAttSiteGeometry(
  kind: GatewayAttKind,
  variant: GatewayAttVariant,
  strand: GatewayStrand,
): GatewayAttSiteGeometry {
  const knownKind = requireKnownSiteKind(kind, "$");
  const forward = siteGeometry(knownKind, variant, "$.variant");
  const knownStrand = requireSiteStrand(strand, "$");
  const sequence = knownStrand === 1 ? forward.sequence : reverseComplement(forward.sequence);
  return {
    length: sequence.length,
    coreOffset: knownStrand === 1 ? forward.leftLength : forward.rightLength,
    coreLength: CORE_LENGTH,
    sequence,
  };
}

/**
 * Public pure builder for a complete, 0-based Gateway site declaration. The
 * returned span and core coordinates match the frozen chemistry and can be
 * passed directly to the operation contracts.
 */
export function gatewaySiteDeclaration(
  kind: GatewayAttKind,
  variant: GatewayAttVariant,
  strand: GatewayStrand,
  start: number,
): GatewaySiteDeclaration {
  if (!Number.isInteger(start) || start < 0) {
    refuse(
      "invalid-start",
      `Gateway site start must be a non-negative integer, received ${String(start)}`,
      "$.start",
    );
  }
  const geometry = gatewayAttSiteGeometry(kind, variant, strand);
  const coreStart = start + geometry.coreOffset;
  return {
    kind,
    variant,
    strand,
    start,
    end: start + geometry.length,
    coreStart,
    coreEnd: coreStart + geometry.coreLength,
  };
}

function requireKnownSiteKind(value: string, sitePath: string): GatewayAttKind {
  if (value === "attB" || value === "attP" || value === "attL" || value === "attR") {
    return value;
  }
  refuse("unsupported-kind", `Unknown att site kind ${JSON.stringify(value)}`, `${sitePath}.kind`);
}

function requireSiteStrand(value: GatewayStrand, sitePath: string): GatewayStrand {
  if (value === 1 || value === -1) {
    return value;
  }
  refuse(
    "invalid-strand",
    `Att site strand must be 1 or -1, received ${String(value)}`,
    `${sitePath}.strand`,
  );
}

function requireSiteSpan(
  site: GatewaySiteDeclaration,
  residuesLength: number,
  label: string,
  sitePath: string,
): void {
  const coordinates = [site.start, site.end, site.coreStart, site.coreEnd];
  if (coordinates.some((coordinate) => !Number.isInteger(coordinate) || coordinate < 0)) {
    refuse(
      "out-of-range-site",
      `The ${label} site span [${site.start}, ${site.end}) has a non-integer or negative coordinate`,
      sitePath,
    );
  }
  if (site.end > residuesLength || site.start >= site.end) {
    refuse(
      "out-of-range-site",
      `The ${label} site span [${site.start}, ${site.end}) is outside the ${residuesLength}-base molecule or empty`,
      sitePath,
    );
  }
}

function requireCoreSpan(
  site: GatewaySiteDeclaration,
  expectedCoreStart: number,
  expectedCoreEnd: number,
  kind: GatewayAttKind,
  variant: number,
  strand: GatewayStrand,
  sitePath: string,
): void {
  if (
    site.coreStart < site.start ||
    site.coreEnd > site.end ||
    site.coreStart !== expectedCoreStart ||
    site.coreEnd !== expectedCoreEnd
  ) {
    refuse(
      "core-boundary-mismatch",
      `The ${kind}${String(variant)} core must span [${expectedCoreStart}, ${expectedCoreEnd}) on strand ${String(strand)}; declared [${site.coreStart}, ${site.coreEnd})`,
      sitePath,
    );
  }
}

function normaliseSiteGeometry(
  site: GatewaySiteDeclaration,
  residuesLength: number,
  label: string,
  path: string,
  index: number,
): NormalisedSite {
  const sitePath = `${path}.sites[${index}]`;
  const kind = requireKnownSiteKind(site.kind, sitePath);
  const variantValue: number = site.variant;
  const arms = variantArms(variantValue as GatewayAttVariant, `${sitePath}.variant`);
  const strand = requireSiteStrand(site.strand, sitePath);
  requireSiteSpan(site, residuesLength, label, sitePath);
  const parts = siteParts(kind, arms);
  const sequence = `${parts.left}${arms.core}${parts.right}`;
  if (site.end - site.start !== sequence.length) {
    refuse(
      "site-span-length",
      `A ${kind}${String(variantValue)} site spans ${sequence.length} bases, but the ${label} declares [${site.start}, ${site.end}) (${site.end - site.start} bases)`,
      sitePath,
    );
  }
  const prefixTopLength = strand === 1 ? parts.left.length : parts.right.length;
  const suffixTopLength = strand === 1 ? parts.right.length : parts.left.length;
  const expectedCoreStart = site.start + prefixTopLength;
  const expectedCoreEnd = expectedCoreStart + CORE_LENGTH;
  requireCoreSpan(site, expectedCoreStart, expectedCoreEnd, kind, variantValue, strand, sitePath);
  return {
    kind,
    variant: variantValue as GatewayAttVariant,
    strand,
    start: site.start,
    end: site.end,
    coreStart: site.coreStart,
    coreEnd: site.coreEnd,
    prefixTopLength,
    suffixTopLength,
  };
}

function verifySiteSequence(
  site: NormalisedSite,
  residues: string,
  label: string,
  path: string,
  index: number,
): void {
  const geometry = siteGeometry(site.kind, site.variant);
  const expectedSequence =
    site.strand === 1 ? geometry.sequence : reverseComplement(geometry.sequence);
  const actualSequence = residues.slice(site.start, site.end);
  if (actualSequence !== expectedSequence) {
    const offset = firstDifference(actualSequence, expectedSequence);
    refuse(
      "site-sequence-mismatch",
      `The ${label} declares ${site.kind}${String(site.variant)} on strand ${String(site.strand)} at [${site.start}, ${site.end}), but residue ${site.start + offset} is ${JSON.stringify(actualSequence[offset] ?? "?")} where ${JSON.stringify(expectedSequence[offset] ?? "?")} is required`,
      `${path}.sites[${index}]`,
    );
  }
}

function firstDifference(actual: string, expected: string): number {
  const limit = Math.min(actual.length, expected.length);
  for (let index = 0; index < limit; index += 1) {
    if (actual[index] !== expected[index]) {
      return index;
    }
  }
  return limit;
}

interface NormalisedSite {
  readonly kind: GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strand: GatewayStrand;
  readonly start: number;
  readonly end: number;
  readonly coreStart: number;
  readonly coreEnd: number;
  readonly prefixTopLength: number;
  readonly suffixTopLength: number;
}

interface NormalisedFragment {
  readonly residues: string;
  readonly topology: GatewayTopology;
  readonly sites: readonly [NormalisedSite, NormalisedSite];
}

function validateSitePairOrdering(
  first: NormalisedSite,
  second: NormalisedSite,
  label: string,
  path: string,
): void {
  if (first.kind === second.kind && first.variant === second.variant) {
    refuse(
      "duplicate-site",
      `The ${label} declares two ${first.kind}${String(first.variant)} sites; a fragment must carry two distinct att sites`,
      `${path}.sites[1]`,
    );
  }
  if (first.start === second.start && first.end === second.end) {
    refuse(
      "duplicate-site",
      `The ${label} declares two sites on the same span [${first.start}, ${first.end})`,
      `${path}.sites[1]`,
    );
  }
  if (first.variant === second.variant) {
    refuse(
      "ambiguous-order",
      `The ${label} uses variant ${String(first.variant)} on both flanks; repeated variants make the ordered pair ambiguous`,
      `${path}.sites[1]`,
    );
  }
  if (first.start > second.start) {
    refuse(
      "ambiguous-order",
      `The ${label} sites must be declared in ascending 0-based start order`,
      `${path}.sites`,
    );
  }
  if (first.end > second.start) {
    refuse(
      "overlapping-sites",
      `The ${label} sites overlap: [${first.start}, ${first.end}) and [${second.start}, ${second.end})`,
      `${path}.sites`,
    );
  }
}

function requireFragmentTopology(
  topologyValue: string,
  label: string,
  path: string,
  requiredTopology: GatewayTopology,
): GatewayTopology {
  if (topologyValue !== "linear" && topologyValue !== "circular") {
    refuse(
      "invalid-topology",
      `The ${label} topology must be linear or circular, received ${JSON.stringify(topologyValue)}`,
      `${path}.topology`,
    );
  }
  if (topologyValue !== requiredTopology) {
    refuse(
      "topology-mismatch",
      `The ${label} must be ${requiredTopology}; received ${topologyValue}`,
      `${path}.topology`,
    );
  }
  return requiredTopology;
}

function normaliseResidues(value: string, label: string, path: string): string {
  const residues = value.toUpperCase();
  if (residues.length === 0) {
    refuse(
      "empty-sequence",
      `The ${label} has no residues; Gateway recombination needs a non-empty DNA molecule`,
      `${path}.residues`,
    );
  }
  if (!ACGT_ONLY.test(residues)) {
    const offending = [...residues].findIndex((base) => !"ACGT".includes(base));
    refuse(
      "non-acgt-residue",
      `The ${label} contains ${JSON.stringify(residues[offending] ?? "?")} at position ${String(offending)}; Gateway site chemistry is defined only over A/C/G/T`,
      `${path}.residues`,
    );
  }
  return residues;
}

function requireSiteCount(count: number, label: string, path: string): void {
  if (count < 2) {
    refuse(
      "missing-site",
      `The ${label} declares ${String(count)} att site${count === 1 ? "" : "s"}; exactly two ordered flanking sites are required`,
      `${path}.sites`,
    );
  }
  if (count > 2) {
    refuse(
      "ambiguous-site",
      `The ${label} declares ${String(count)} att sites; exactly two ordered flanking sites are required`,
      `${path}.sites`,
    );
  }
}

function normaliseFragment(
  fragment: GatewayFragment,
  label: string,
  path: string,
  requiredTopology: GatewayTopology,
): NormalisedFragment {
  const topology = requireFragmentTopology(fragment.topology, label, path, requiredTopology);
  const residues = normaliseResidues(fragment.residues, label, path);
  requireSiteCount(fragment.sites.length, label, path);
  const firstRaw = fragment.sites[0];
  const secondRaw = fragment.sites[1];
  if (firstRaw === undefined || secondRaw === undefined) {
    refuse("missing-site", `The ${label} must declare two flanking att sites`, `${path}.sites`);
  }
  const first = normaliseSiteGeometry(firstRaw, residues.length, label, path, 0);
  const second = normaliseSiteGeometry(secondRaw, residues.length, label, path, 1);
  validateSitePairOrdering(first, second, label, path);
  verifySiteSequence(first, residues, label, path, 0);
  verifySiteSequence(second, residues, label, path, 1);
  return { residues, topology, sites: [first, second] };
}

function requireSiteKinds(
  fragment: NormalisedFragment,
  allowed: readonly GatewayAttKind[],
  label: string,
  path: string,
): void {
  fragment.sites.forEach((site, index) => {
    if (!allowed.includes(site.kind)) {
      refuse(
        "kind-mismatch",
        `The ${label} must carry ${allowed.join(" or ")} sites; site ${String(index)} is ${site.kind}`,
        `${path}.sites[${String(index)}].kind`,
      );
    }
  });
}

interface SiteSource {
  readonly site: NormalisedSite;
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly path: string;
}

interface ChainSource {
  readonly fragment: NormalisedFragment;
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly path: string;
}

interface HostSource {
  readonly fragment: NormalisedFragment;
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly path: string;
}

interface PairEvaluation {
  readonly left: SiteSource;
  readonly right: SiteSource;
  readonly resultKind: GatewayAttKind;
  readonly resultVariant: GatewayAttVariant;
  readonly resultStrand: GatewayStrand;
  readonly topSequence: string;
}

function siteSource(
  site: NormalisedSite,
  role: GatewayCompositionRole,
  index: number,
  path: string,
  siteIndex: number,
): SiteSource {
  return { site, role, index, path: `${path}.sites[${String(siteIndex)}]` };
}

function canonicalResultKind(
  left: GatewayAttKind,
  right: GatewayAttKind,
): GatewayAttKind | undefined {
  switch (left) {
    case "attP":
      return right === "attB" ? "attL" : undefined;
    case "attB":
      return right === "attP" ? "attR" : undefined;
    case "attR":
      return right === "attL" ? "attB" : undefined;
    case "attL":
      return right === "attR" ? "attP" : undefined;
  }
}

type PairRule = "bp" | "lr";

function pairKindMatches(left: GatewayAttKind, right: GatewayAttKind, rule: PairRule): boolean {
  if (rule === "bp") {
    return (left === "attP" && right === "attB") || (left === "attB" && right === "attP");
  }
  return (left === "attL" && right === "attR") || (left === "attR" && right === "attL");
}

function requirePairKinds(left: SiteSource, right: SiteSource, rule: PairRule): void {
  if (pairKindMatches(left.site.kind, right.site.kind, rule)) {
    return;
  }
  const expectation =
    rule === "bp" ? "BP recombines attB with attP" : "LR recombines attL with attR";
  refuse(
    "kind-mismatch",
    `${expectation}; received ${left.site.kind}${String(left.site.variant)} (left) and ${right.site.kind}${String(right.site.variant)} (right)`,
    right.path,
  );
}

function requirePairVariants(left: SiteSource, right: SiteSource): void {
  if (left.site.variant === right.site.variant) {
    return;
  }
  refuse(
    "variant-mismatch",
    `Paired att sites must share a variant; received ${left.site.kind}${String(left.site.variant)} and ${right.site.kind}${String(right.site.variant)}`,
    right.path,
  );
}

function requireDirectPairOrientation(left: SiteSource, right: SiteSource): void {
  if (left.site.strand === right.site.strand) {
    return;
  }
  refuse(
    "inverted-orientation",
    `Paired att sites must share the same top-strand orientation for productive integration; ${left.site.kind}${String(left.site.variant)} is on strand ${String(left.site.strand)} and ${right.site.kind}${String(right.site.variant)} is on strand ${String(right.site.strand)}`,
    right.path,
  );
}

function resolveResultKind(left: SiteSource, right: SiteSource, rule: PairRule): GatewayAttKind {
  const leftKind = left.site.kind;
  const rightKind = right.site.kind;
  const canonicalKind =
    left.site.strand === 1
      ? canonicalResultKind(leftKind, rightKind)
      : canonicalResultKind(rightKind, leftKind);
  if (canonicalKind === undefined) {
    refuse(
      "kind-mismatch",
      `Sites ${leftKind} and ${rightKind} do not define a Gateway recombination product`,
      right.path,
    );
  }
  if (rule === "lr" && canonicalKind !== "attB") {
    refuse(
      "inverted-orientation",
      `LR recombination of ${leftKind}${String(left.site.variant)} (left) and ${rightKind}${String(right.site.variant)} (right) would yield ${canonicalKind} rather than attB in the expression clone; the site order or orientation is inverted`,
      right.path,
    );
  }
  return canonicalKind;
}

function evaluatePair(left: SiteSource, right: SiteSource, rule: PairRule): PairEvaluation {
  requirePairKinds(left, right, rule);
  requirePairVariants(left, right);
  requireDirectPairOrientation(left, right);
  const canonicalKind = resolveResultKind(left, right, rule);
  const geometry = siteGeometry(canonicalKind, left.site.variant, right.path);
  const topSequence =
    left.site.strand === 1 ? geometry.sequence : reverseComplement(geometry.sequence);
  const expectedLength = left.site.prefixTopLength + CORE_LENGTH + right.site.suffixTopLength;
  if (expectedLength !== topSequence.length) {
    throw new Error(
      `gateway chemistry arm lengths do not compose for ${left.site.kind} and ${right.site.kind}`,
    );
  }
  return {
    left,
    right,
    resultKind: canonicalKind,
    resultVariant: left.site.variant,
    resultStrand: left.site.strand,
    topSequence,
  };
}

interface Piece {
  readonly role: GatewayCompositionRole;
  readonly index: number;
  readonly sourceStart: number;
  readonly sequence: string;
}

function pushPiece(
  pieces: Piece[],
  role: GatewayCompositionRole,
  index: number,
  sourceStart: number,
  sequence: string,
): void {
  if (sequence.length > 0) {
    pieces.push({ role, index, sourceStart, sequence });
  }
}

function buildPairs(
  host: HostSource,
  sources: readonly ChainSource[],
  rule: PairRule,
): readonly PairEvaluation[] {
  const hostL = host.fragment.sites[0];
  const hostR = host.fragment.sites[1];
  const firstSource = sources[0];
  const lastSource = sources[sources.length - 1];
  if (firstSource === undefined || lastSource === undefined) {
    throw new Error("gateway chain requires at least one source fragment");
  }
  const pairs: PairEvaluation[] = [
    evaluatePair(
      siteSource(hostL, host.role, host.index, host.path, 0),
      siteSource(
        firstSource.fragment.sites[0],
        firstSource.role,
        firstSource.index,
        firstSource.path,
        0,
      ),
      rule,
    ),
  ];
  for (let index = 1; index < sources.length; index += 1) {
    const previous = sources[index - 1];
    const next = sources[index];
    if (previous === undefined || next === undefined) {
      throw new Error("gateway chain has a missing source fragment");
    }
    pairs.push(
      evaluatePair(
        siteSource(previous.fragment.sites[1], previous.role, previous.index, previous.path, 1),
        siteSource(next.fragment.sites[0], next.role, next.index, next.path, 0),
        rule,
      ),
    );
  }
  pairs.push(
    evaluatePair(
      siteSource(
        lastSource.fragment.sites[1],
        lastSource.role,
        lastSource.index,
        lastSource.path,
        1,
      ),
      siteSource(hostR, host.role, host.index, host.path, 1),
      rule,
    ),
  );
  return pairs;
}

function buildPieces(host: HostSource, sources: readonly ChainSource[]): readonly Piece[] {
  const hostL = host.fragment.sites[0];
  const hostR = host.fragment.sites[1];
  const pieces: Piece[] = [];
  pushPiece(
    pieces,
    host.role,
    host.index,
    hostL.start,
    host.fragment.residues.slice(hostL.start, hostL.coreEnd),
  );
  for (const source of sources) {
    const sourceL = source.fragment.sites[0];
    const sourceR = source.fragment.sites[1];
    pushPiece(
      pieces,
      source.role,
      source.index,
      sourceL.coreEnd,
      source.fragment.residues.slice(sourceL.coreEnd, sourceR.coreEnd),
    );
  }
  pushPiece(
    pieces,
    host.role,
    host.index,
    hostR.coreEnd,
    host.fragment.residues.slice(hostR.coreEnd),
  );
  pushPiece(pieces, host.role, host.index, 0, host.fragment.residues.slice(0, hostL.start));
  return pieces;
}

function productFromPieces(
  pieces: readonly Piece[],
  pairs: readonly PairEvaluation[],
  sourceCount: number,
): GatewayProduct {
  const residues = pieces.map((piece) => piece.sequence).join("");
  const composition: GatewayContribution[] = [];
  let offset = 0;
  for (const piece of pieces) {
    const length = piece.sequence.length;
    composition.push({
      role: piece.role,
      index: piece.index,
      orientation: 1,
      start: offset,
      end: offset + length,
      length,
      sourceStart: piece.sourceStart,
    });
    offset += length;
  }
  const boundaries: number[] = [];
  let boundaryOffset = 0;
  for (let index = 0; index <= sourceCount; index += 1) {
    const piece = pieces[index];
    if (piece === undefined) {
      throw new Error("gateway product is missing a chain piece");
    }
    boundaryOffset += piece.sequence.length;
    boundaries.push(boundaryOffset);
  }
  const sites: GatewayResultSite[] = [];
  const junctions: GatewayJunction[] = [];
  pairs.forEach((pair, index) => {
    const joinPosition = boundaries[index];
    if (joinPosition === undefined) {
      throw new Error("gateway product is missing a junction boundary");
    }
    const leftSite = pair.left.site;
    const start = joinPosition - (leftSite.coreEnd - leftSite.start);
    const coreStart = start + (leftSite.coreStart - leftSite.start);
    const coreEnd = coreStart + CORE_LENGTH;
    const end = start + pair.topSequence.length;
    if (start < 0 || end > residues.length) {
      throw new Error("gateway product result site falls outside the product");
    }
    const actual = residues.slice(start, end);
    if (actual !== pair.topSequence) {
      throw new Error(
        `gateway product does not match expected ${pair.resultKind}${String(pair.resultVariant)} sequence`,
      );
    }
    sites.push({
      kind: pair.resultKind,
      variant: pair.resultVariant,
      strand: pair.resultStrand,
      start,
      end,
      coreStart,
      coreEnd,
    });
    junctions.push({
      position: joinPosition,
      variant: pair.resultVariant,
      kind: pair.resultKind,
      strand: pair.resultStrand,
      leftRole: pair.left.role,
      leftIndex: pair.left.index,
      rightRole: pair.right.role,
      rightIndex: pair.right.index,
    });
  });
  return {
    residues,
    length: residues.length,
    topology: "circular",
    circular: true,
    composition,
    sites,
    junctions,
  };
}

function buildProduct(
  host: HostSource,
  sources: readonly ChainSource[],
  rule: PairRule,
): GatewayProduct {
  const pairs = buildPairs(host, sources, rule);
  const pieces = buildPieces(host, sources);
  return productFromPieces(pieces, pairs, sources.length);
}

function requireGatewaySource(inputs: readonly ScienceSequenceInput[]): void {
  if (inputs.length !== 1) {
    refuse(
      "input-count",
      `Gateway recombination expects exactly one source sequence input, received ${String(inputs.length)}; the substrates travel in request parameters`,
      "$.inputs",
    );
  }
  const source = inputs[0];
  if (source === undefined || source.molecule !== "dna") {
    refuse(
      "unsupported-molecule",
      `Gateway recombination requires a DNA source input, received ${source?.molecule ?? "nothing"}`,
      "$.inputs[0].molecule",
    );
  }
}

function requireArity(count: number, path: string, operation: string): void {
  if (count < 1 || count > 4) {
    refuse(
      "wrong-arity",
      `${operation} accepts 1 to 4 ordered entries, received ${String(count)}`,
      path,
    );
  }
}

function runBpCore(
  donor: GatewayFragment,
  insert: GatewayFragment,
  donorPath: string,
  insertPath: string,
): GatewayProduct {
  const normalisedDonor = normaliseFragment(donor, "donor attP vector", donorPath, "circular");
  requireSiteKinds(normalisedDonor, ["attP"], "donor attP vector", donorPath);
  const normalisedInsert = normaliseFragment(insert, "linear attB fragment", insertPath, "linear");
  requireSiteKinds(normalisedInsert, ["attB"], "linear attB fragment", insertPath);
  return buildProduct(
    { fragment: normalisedDonor, role: "donor", index: 0, path: donorPath },
    [{ fragment: normalisedInsert, role: "insert", index: 0, path: insertPath }],
    "bp",
  );
}

function runLrCore(
  destination: GatewayFragment,
  entryClones: readonly GatewayFragment[],
  destinationPath: string,
  entryClonePaths: readonly string[],
): GatewayProduct {
  const normalisedDestination = normaliseFragment(
    destination,
    "destination attR vector",
    destinationPath,
    "circular",
  );
  requireSiteKinds(normalisedDestination, ["attR"], "destination attR vector", destinationPath);
  const sources: ChainSource[] = entryClones.map((fragment, index) => {
    const path = entryClonePaths[index] ?? `$.parameters.entryClones[${String(index)}]`;
    const label = `entry clone ${String(index + 1)}`;
    const normalised = normaliseFragment(fragment, label, path, "circular");
    requireSiteKinds(normalised, ["attL", "attR"], label, path);
    return { fragment: normalised, role: "entry", index, path };
  });
  return buildProduct(
    { fragment: normalisedDestination, role: "destination", index: 0, path: destinationPath },
    sources,
    "lr",
  );
}

function productAsFragment(product: GatewayProduct): GatewayFragment {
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

export function runGatewayBp(
  parameters: GatewayBpParameters,
  inputs: readonly ScienceSequenceInput[],
): GatewayBpOutput {
  requireGatewaySource(inputs);
  return {
    product: runBpCore(
      parameters.donor,
      parameters.insert,
      "$.parameters.donor",
      "$.parameters.insert",
    ),
  };
}

export function runGatewayLr(
  parameters: GatewayLrParameters,
  inputs: readonly ScienceSequenceInput[],
): GatewayLrOutput {
  requireGatewaySource(inputs);
  requireArity(parameters.entryClones.length, "$.parameters.entryClones", "gateway-lr");
  const paths = parameters.entryClones.map(
    (_entry, index) => `$.parameters.entryClones[${String(index)}]`,
  );
  return {
    product: runLrCore(
      parameters.destination,
      parameters.entryClones,
      "$.parameters.destination",
      paths,
    ),
  };
}

export function runGatewayBpLr(
  parameters: GatewayBpLrParameters,
  inputs: readonly ScienceSequenceInput[],
): GatewayBpLrOutput {
  requireGatewaySource(inputs);
  requireArity(parameters.fragments.length, "$.parameters.fragments", "gateway-bp-lr");
  const entryClones: GatewayProduct[] = [];
  const entryFragments: GatewayFragment[] = [];
  const entryPaths: string[] = [];
  parameters.fragments.forEach((pair, index) => {
    const base = `$.parameters.fragments[${String(index)}]`;
    const product = runBpCore(pair.donor, pair.insert, `${base}.donor`, `${base}.insert`);
    entryClones.push(product);
    entryFragments.push(productAsFragment(product));
    entryPaths.push(base);
  });
  const product = runLrCore(
    parameters.destination,
    entryFragments,
    "$.parameters.destination",
    entryPaths,
  );
  return { entryClones, product };
}
