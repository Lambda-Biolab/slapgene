/**
 * Gateway att-site capture, declaration and validation for the desktop model.
 *
 * Every Gateway substrate reaches science as an explicit, revision-bound pair
 * of `att` site declarations. The sites are either extracted from documented
 * source feature labels (`attB1`, `attP2r`, ...) or declared explicitly on a
 * captured source document/range. Full site spans and cores are derived from
 * the public `@slapgene/science` geometry helpers, never from desktop tables,
 * and each span is checked against the captured residues. Source documents are
 * never mutated: a snapshot copies the identity, revision, topology, residues,
 * features and primers, and a declaration records the snapshot metadata so a
 * later revision or topology change is refused rather than reused.
 */
import {
  remapProjectedFeature,
  type Feature,
  type FeatureSegment,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";
import {
  gatewayAttSiteGeometry,
  gatewaySiteDeclaration,
  type GatewayAttKind,
  type GatewayAttVariant,
  type GatewayFragment,
  type GatewaySiteDeclaration,
  type GatewayStrand,
  type GatewayTopology,
} from "@slapgene/science";

/** A named refusal every Gateway site helper returns instead of guessing. */
export interface GatewaySiteRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

const ATT_KINDS: readonly GatewayAttKind[] = ["attB", "attP", "attL", "attR"];
const ATT_VARIANTS: readonly GatewayAttVariant[] = [1, 2, 3, 4, 5];

function refusal(code: string, message: string): GatewaySiteRefusal {
  return { ok: false, code, message };
}

function isGatewayAttKind(value: unknown): value is GatewayAttKind {
  return typeof value === "string" && (ATT_KINDS as readonly string[]).includes(value);
}

function isGatewayAttVariant(value: unknown): value is GatewayAttVariant {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    (ATT_VARIANTS as readonly number[]).includes(value)
  );
}

function isGatewayStrand(value: unknown): value is GatewayStrand {
  return value === 1 || value === -1;
}

/** A half-open 0-based range in source coordinates. */
export interface GatewaySourceRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Immutable capture of one source molecule or selected linear range.
 *
 * `residues` is the captured substrate sequence, `features` and `primers` are
 * the annotations for that captured sequence, and `range` records a proper
 * source range (null for a whole molecule). A captured circular source keeps
 * its circular topology; a proper range is captured only from a linear source
 * so no circle is silently linearised or rotated.
 */
export interface GatewaySourceSnapshot {
  readonly documentId: string;
  readonly name: string;
  readonly revision: number;
  readonly topology: GatewayTopology;
  readonly residues: string;
  readonly length: number;
  readonly features: readonly Feature[];
  readonly primers: readonly Primer[];
  readonly range: GatewaySourceRange | null;
}

type GatewayCaptureResult =
  | { readonly ok: true; readonly snapshot: GatewaySourceSnapshot }
  | GatewaySiteRefusal;

function clipFeaturesToRange(
  features: readonly Feature[],
  range: GatewaySourceRange,
): readonly Feature[] {
  const length = range.end - range.start;
  const clipped: Feature[] = [];
  for (const feature of features) {
    const pieces: FeatureSegment[] = [];
    let total = 0;
    let kept = 0;
    for (const segment of feature.location.segments) {
      total += segment.end - segment.start;
      const start = Math.max(segment.start, range.start);
      const end = Math.min(segment.end, range.end);
      if (end <= start) continue;
      kept += end - start;
      pieces.push({ start: start - range.start, end: end - range.start });
    }
    if (pieces.length === 0) continue;
    pieces.sort((left, right) => left.start - right.start);
    const exact = kept === total;
    let decision = remapProjectedFeature({
      policy: "clip",
      template: feature.location.kind,
      pieces,
      exact,
      productLength: length,
    });
    if (decision.kind === "drop" && pieces.length > 1) {
      decision = remapProjectedFeature({
        policy: "clip",
        template: "joined",
        pieces,
        exact,
        productLength: length,
      });
    }
    if (decision.kind !== "keep") continue;
    clipped.push({
      ...feature,
      location: decision.location,
      ...(exact
        ? {}
        : {
            qualifiers: [
              ...feature.qualifiers,
              { key: "note", value: "Partial feature: clipped to the captured source range." },
            ],
          }),
    });
  }
  return clipped;
}

function wholeSnapshot(
  document: MoleculeDocument,
  residues: string,
  range: GatewaySourceRange | null,
): GatewaySourceSnapshot {
  return {
    documentId: document.documentId,
    name: document.name,
    revision: document.revision,
    topology: document.topology,
    residues,
    length: residues.length,
    features: [...document.features],
    primers: [...document.primers],
    range,
  };
}

function validateCaptureRange(
  range: GatewaySourceRange,
  total: number,
  name: string,
): GatewaySiteRefusal | null {
  const valid =
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.end > range.start &&
    range.end <= total;
  if (!valid) {
    return refusal(
      "gateway.sites.out-of-range",
      `Captured range [${String(range.start)}, ${String(range.end)}) is outside the ${String(total)}-base source ${JSON.stringify(name)}`,
    );
  }
  return null;
}

function captureRange(document: MoleculeDocument, range: GatewaySourceRange): GatewayCaptureResult {
  const total = document.residues.length;
  const invalid = validateCaptureRange(range, total, document.name);
  if (invalid !== null) return invalid;
  const whole = range.start === 0 && range.end === total;
  if (document.topology === "circular" && !whole) {
    return refusal(
      "gateway.sites.range-topology",
      `A proper range of circular source ${JSON.stringify(document.name)} cannot be captured without changing topology; select the whole circular molecule or a linear source`,
    );
  }
  if (whole) return { ok: true, snapshot: wholeSnapshot(document, document.residues, null) };
  const rangeValue = { start: range.start, end: range.end };
  const residues = document.residues.slice(rangeValue.start, rangeValue.end);
  return {
    ok: true,
    snapshot: {
      documentId: document.documentId,
      name: document.name,
      revision: document.revision,
      topology: "linear",
      residues,
      length: residues.length,
      features: clipFeaturesToRange(document.features, rangeValue),
      primers: [...document.primers],
      range: rangeValue,
    },
  };
}

/**
 * Capture an open document, or one selected range of a linear document, as a
 * source snapshot. The source document is only read.
 */
export function captureGatewaySource(
  document: MoleculeDocument,
  range?: GatewaySourceRange,
): GatewayCaptureResult {
  if (document.molecule !== "dna") {
    return refusal(
      "gateway.sites.unsupported-molecule",
      `Gateway cloning needs a DNA source; ${JSON.stringify(document.name)} is ${document.molecule.toUpperCase()}`,
    );
  }
  if (range === undefined) {
    return { ok: true, snapshot: wholeSnapshot(document, document.residues, null) };
  }
  return captureRange(document, range);
}

/** Result of parsing one source feature label as a Gateway att site label. */
type GatewayAttLabelParse =
  | {
      readonly ok: true;
      readonly kind: GatewayAttKind;
      readonly variant: GatewayAttVariant;
      readonly reverse: boolean;
      /** Canonical lower-case label, e.g. `attB5r`. */
      readonly label: string;
    }
  | {
      readonly ok: false;
      /** True when the label looks like an att-site label but is invalid. */
      readonly recognized: boolean;
      readonly code: string;
      readonly message: string;
    };

const ATT_LABEL_PATTERN = /^att([A-Za-z])(\d+)(r?)$/iu;
const ATT_LOOKALIKE = /^att(?:[A-Za-z]+\d+[A-Za-z0-9]*|\d+[A-Za-z0-9]*)$/iu;

function unparsedLabel(raw: string, label: string): GatewayAttLabelParse {
  if (ATT_LOOKALIKE.test(label)) {
    return {
      ok: false,
      recognized: true,
      code: "gateway.sites.invalid-label",
      message: `Feature label ${JSON.stringify(raw)} is not a documented Gateway att site label; use attB1..attR5 with an optional r suffix`,
    };
  }
  return {
    ok: false,
    recognized: false,
    code: "gateway.sites.not-att-label",
    message: `Feature label ${JSON.stringify(raw)} is not a Gateway att site label`,
  };
}

function parsedLabelMatch(
  raw: string,
  letterRaw: string,
  variantRaw: string,
  reverse: boolean,
): GatewayAttLabelParse {
  const letter = letterRaw.toUpperCase();
  if (letter !== "B" && letter !== "P" && letter !== "L" && letter !== "R") {
    return {
      ok: false,
      recognized: true,
      code: "gateway.sites.invalid-label",
      message: `Feature label ${JSON.stringify(raw)} names an unsupported Gateway att kind ${JSON.stringify(letter)}; use B, P, L or R`,
    };
  }
  const variant = Number(variantRaw);
  if (!Number.isInteger(variant) || variant < 1 || variant > 5) {
    return {
      ok: false,
      recognized: true,
      code: "gateway.sites.invalid-variant",
      message: `Feature label ${JSON.stringify(raw)} names variant ${variantRaw}; Gateway variants are 1 to 5`,
    };
  }
  const kind = `att${letter}` as GatewayAttKind;
  const variantValue = variant as GatewayAttVariant;
  return {
    ok: true,
    kind,
    variant: variantValue,
    reverse,
    label: gatewayAttSiteLabel(kind, variantValue, reverse ? -1 : 1),
  };
}

/**
 * Parse a documented Gateway site label (`attB1`, `attP5r`, ...).
 *
 * A non-att feature label returns `recognized: false` so extraction can ignore
 * it. An att-like but malformed label (`attB6`, `attX1`, `attB1rr`) returns a
 * named refusal instead of being skipped silently.
 */
function parseGatewayAttSiteLabel(raw: string): GatewayAttLabelParse {
  const label = raw.trim();
  const match = ATT_LABEL_PATTERN.exec(label);
  if (match === null) return unparsedLabel(raw, label);
  return parsedLabelMatch(
    raw,
    match[1] ?? "",
    match[2] ?? "",
    (match[3] ?? "").toLowerCase() === "r",
  );
}

/** Canonical label for one declared site (`attL1`, `attL1r`). */
export function gatewayAttSiteLabel(
  kind: GatewayAttKind,
  variant: GatewayAttVariant,
  strand: GatewayStrand,
): string {
  return `${kind}${String(variant)}${strand === -1 ? "r" : ""}`;
}

/**
 * A revision-bound declaration of the two ordered Gateway sites on one source.
 * The metadata is compared against the current snapshot before any fragment is
 * built, so a source edit, topology change or range change invalidates it.
 */
export interface GatewaySourceSiteDeclaration {
  readonly documentId: string;
  readonly documentName: string;
  readonly revision: number;
  readonly topology: GatewayTopology;
  readonly range: GatewaySourceRange | null;
  readonly labels: readonly [string, string];
  readonly sites: readonly [GatewaySiteDeclaration, GatewaySiteDeclaration];
}

/** One explicit site declaration chosen by the user from source coordinates. */
export interface GatewayExplicitSite {
  readonly kind: GatewayAttKind;
  readonly variant: GatewayAttVariant;
  readonly strand: GatewayStrand;
  readonly start: number;
  /** Optional end; when supplied it must equal the canonical site span end. */
  readonly end?: number;
}

interface GatewayExtractionSuccess {
  readonly ok: true;
  readonly declaration: GatewaySourceSiteDeclaration;
  /** The source feature id/name each extracted site came from, in order. */
  readonly features: readonly [
    { readonly id: string; readonly name: string },
    { readonly id: string; readonly name: string },
  ];
}

type GatewayExtractionResult = GatewayExtractionSuccess | GatewaySiteRefusal;

type NormalisedSites =
  | {
      readonly ok: true;
      readonly sites: readonly [GatewaySiteDeclaration, GatewaySiteDeclaration];
    }
  | GatewaySiteRefusal;

function scalarDeclarationRefusal(
  raw: GatewaySiteDeclaration,
  subject: string,
): GatewaySiteRefusal | null {
  if (!isGatewayAttKind(raw.kind)) {
    return refusal(
      "gateway.sites.invalid-kind",
      `${subject} declares an unsupported Gateway att kind ${JSON.stringify(raw.kind)}`,
    );
  }
  if (!isGatewayAttVariant(raw.variant)) {
    return refusal(
      "gateway.sites.invalid-variant",
      `${subject} declares Gateway variant ${String(raw.variant)}; variants are 1 to 5`,
    );
  }
  if (!isGatewayStrand(raw.strand)) {
    return refusal(
      "gateway.sites.invalid-strand",
      `${subject} declares strand ${String(raw.strand)}; Gateway sites use +1 or -1`,
    );
  }
  if (
    !Number.isInteger(raw.start) ||
    !Number.isInteger(raw.end) ||
    !Number.isInteger(raw.coreStart) ||
    !Number.isInteger(raw.coreEnd)
  ) {
    return refusal(
      "gateway.sites.invalid-declaration",
      `${subject} has a non-integer Gateway site coordinate`,
    );
  }
  return null;
}

function expectedDeclaration(
  raw: GatewaySiteDeclaration,
  subject: string,
): { readonly ok: true; readonly site: GatewaySiteDeclaration } | GatewaySiteRefusal {
  try {
    return {
      ok: true,
      site: gatewaySiteDeclaration(raw.kind, raw.variant, raw.strand, raw.start),
    };
  } catch (error: unknown) {
    return refusal(
      "gateway.sites.invalid-declaration",
      `${subject} cannot form a Gateway site: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function declarationShapeRefusal(
  raw: GatewaySiteDeclaration,
  expected: GatewaySiteDeclaration,
  subject: string,
): GatewaySiteRefusal | null {
  if (
    raw.end === expected.end &&
    raw.coreStart === expected.coreStart &&
    raw.coreEnd === expected.coreEnd
  ) {
    return null;
  }
  return refusal(
    "gateway.sites.declaration-mismatch",
    `${subject} declares ${gatewayAttSiteLabel(raw.kind, raw.variant, raw.strand)} at [${String(raw.start)}, ${String(raw.end)}) with core [${String(raw.coreStart)}, ${String(raw.coreEnd)}), but the canonical site span is [${String(expected.start)}, ${String(expected.end)}) with core [${String(expected.coreStart)}, ${String(expected.coreEnd)})`,
  );
}

function declarationRangeRefusal(
  raw: GatewaySiteDeclaration,
  residuesLength: number,
  snapshotName: string,
  subject: string,
): GatewaySiteRefusal | null {
  if (raw.start >= 0 && raw.end <= residuesLength && raw.start < raw.end) return null;
  return refusal(
    "gateway.sites.out-of-range",
    `${subject} declares ${gatewayAttSiteLabel(raw.kind, raw.variant, raw.strand)} at [${String(raw.start)}, ${String(raw.end)}) outside the ${String(residuesLength)}-base ${JSON.stringify(snapshotName)}`,
  );
}

function declarationSequenceRefusal(
  raw: GatewaySiteDeclaration,
  residues: string,
  snapshotName: string,
  subject: string,
): GatewaySiteRefusal | null {
  const geometry = gatewayAttSiteGeometry(raw.kind, raw.variant, raw.strand);
  const actual = residues.slice(raw.start, raw.end).toUpperCase();
  if (actual === geometry.sequence) return null;
  return refusal(
    "gateway.sites.sequence-mismatch",
    `${subject} declares ${gatewayAttSiteLabel(raw.kind, raw.variant, raw.strand)} at [${String(raw.start)}, ${String(raw.end)}) on ${JSON.stringify(snapshotName)}, but the source residues do not match the canonical sequence`,
  );
}

function structuralDeclaration(
  raw: GatewaySiteDeclaration,
  residuesLength: number,
  snapshotName: string,
  subject: string,
): { readonly ok: true; readonly site: GatewaySiteDeclaration } | GatewaySiteRefusal {
  const scalar = scalarDeclarationRefusal(raw, subject);
  if (scalar !== null) return scalar;
  const expected = expectedDeclaration(raw, subject);
  if (!expected.ok) return expected;
  const shape = declarationShapeRefusal(raw, expected.site, subject);
  if (shape !== null) return shape;
  const range = declarationRangeRefusal(raw, residuesLength, snapshotName, subject);
  if (range !== null) return range;
  const site = expected.site;
  return {
    ok: true,
    site: {
      kind: site.kind,
      variant: site.variant,
      strand: site.strand,
      start: site.start,
      end: site.end,
      coreStart: site.coreStart,
      coreEnd: site.coreEnd,
    },
  };
}

function pairDuplicateRefusal(
  left: GatewaySiteDeclaration,
  right: GatewaySiteDeclaration,
  subject: string,
): GatewaySiteRefusal | null {
  const duplicate =
    (left.kind === right.kind && left.variant === right.variant) ||
    (left.start === right.start && left.end === right.end);
  if (!duplicate) return null;
  return refusal(
    "gateway.sites.duplicate",
    `${subject} declares duplicate Gateway sites: ${gatewayAttSiteLabel(left.kind, left.variant, left.strand)} and ${gatewayAttSiteLabel(right.kind, right.variant, right.strand)}`,
  );
}

function pairAmbiguityRefusal(
  left: GatewaySiteDeclaration,
  right: GatewaySiteDeclaration,
  subject: string,
): GatewaySiteRefusal | null {
  if (left.variant !== right.variant) return null;
  return refusal(
    "gateway.sites.ambiguous",
    `${subject} declares variant ${String(left.variant)} on both flanks (${gatewayAttSiteLabel(left.kind, left.variant, left.strand)} and ${gatewayAttSiteLabel(right.kind, right.variant, right.strand)}); the ordered site pair is ambiguous`,
  );
}

function pairOrderRefusal(
  left: GatewaySiteDeclaration,
  right: GatewaySiteDeclaration,
  subject: string,
): GatewaySiteRefusal | null {
  if (left.start < right.start) return null;
  return refusal(
    "gateway.sites.order",
    `${subject} must declare its two sites in ascending start order; received [${String(left.start)}, ${String(left.end)}) before [${String(right.start)}, ${String(right.end)})`,
  );
}

function pairOverlapRefusal(
  left: GatewaySiteDeclaration,
  right: GatewaySiteDeclaration,
  subject: string,
): GatewaySiteRefusal | null {
  if (left.end <= right.start) return null;
  return refusal(
    "gateway.sites.overlapping",
    `${subject} declares overlapping Gateway sites [${String(left.start)}, ${String(left.end)}) and [${String(right.start)}, ${String(right.end)})`,
  );
}

function normalisePair(
  raw: readonly [GatewaySiteDeclaration, GatewaySiteDeclaration],
  residues: string,
  snapshotName: string,
  subject: string,
): NormalisedSites {
  const first = structuralDeclaration(raw[0], residues.length, snapshotName, `${subject} site 1`);
  if (!first.ok) return first;
  const second = structuralDeclaration(raw[1], residues.length, snapshotName, `${subject} site 2`);
  if (!second.ok) return second;
  const left = first.site;
  const right = second.site;
  const duplicate = pairDuplicateRefusal(left, right, subject);
  if (duplicate !== null) return duplicate;
  const ambiguous = pairAmbiguityRefusal(left, right, subject);
  if (ambiguous !== null) return ambiguous;
  const order = pairOrderRefusal(left, right, subject);
  if (order !== null) return order;
  const overlap = pairOverlapRefusal(left, right, subject);
  if (overlap !== null) return overlap;
  const firstSequence = declarationSequenceRefusal(
    left,
    residues,
    snapshotName,
    `${subject} site 1`,
  );
  if (firstSequence !== null) return firstSequence;
  const secondSequence = declarationSequenceRefusal(
    right,
    residues,
    snapshotName,
    `${subject} site 2`,
  );
  if (secondSequence !== null) return secondSequence;
  return { ok: true, sites: [left, right] };
}

function recordOf(
  snapshot: GatewaySourceSnapshot,
  labels: readonly [string, string],
  sites: readonly [GatewaySiteDeclaration, GatewaySiteDeclaration],
): GatewaySourceSiteDeclaration {
  return {
    documentId: snapshot.documentId,
    documentName: snapshot.name,
    revision: snapshot.revision,
    topology: snapshot.topology,
    range:
      snapshot.range === null ? null : { start: snapshot.range.start, end: snapshot.range.end },
    labels: [labels[0], labels[1]],
    sites: [
      {
        kind: sites[0].kind,
        variant: sites[0].variant,
        strand: sites[0].strand,
        start: sites[0].start,
        end: sites[0].end,
        coreStart: sites[0].coreStart,
        coreEnd: sites[0].coreEnd,
      },
      {
        kind: sites[1].kind,
        variant: sites[1].variant,
        strand: sites[1].strand,
        start: sites[1].start,
        end: sites[1].end,
        coreStart: sites[1].coreStart,
        coreEnd: sites[1].coreEnd,
      },
    ],
  };
}

interface ExtractedCandidate {
  readonly label: string;
  readonly site: GatewaySiteDeclaration;
  readonly feature: { readonly id: string; readonly name: string };
}

function candidateStrandRefusal(
  snapshot: GatewaySourceSnapshot,
  feature: Feature,
  parsed: Extract<GatewayAttLabelParse, { readonly ok: true }>,
): GatewaySiteRefusal | null {
  const featureStrand: GatewayStrand = feature.strand === "forward" ? 1 : -1;
  const expectedStrand: GatewayStrand = parsed.reverse ? -1 : 1;
  if (featureStrand === expectedStrand) return null;
  return refusal(
    "gateway.sites.strand-mismatch",
    `Feature ${JSON.stringify(feature.name)} (${JSON.stringify(feature.id)}) on ${JSON.stringify(snapshot.name)} is on the ${feature.strand} strand but label ${JSON.stringify(parsed.label)} ${parsed.reverse ? "carries the reverse r suffix" : "has no reverse r suffix"}`,
  );
}

function candidateSpanRefusal(
  snapshot: GatewaySourceSnapshot,
  feature: Feature,
  parsed: Extract<GatewayAttLabelParse, { readonly ok: true }>,
): { readonly ok: true; readonly segment: FeatureSegment } | GatewaySiteRefusal {
  if (
    feature.location.kind !== "single" ||
    feature.location.segments.length !== 1 ||
    feature.location.segments[0] === undefined
  ) {
    return refusal(
      "gateway.sites.feature-shape",
      `Feature ${JSON.stringify(feature.name)} (${JSON.stringify(feature.id)}) must have one contiguous span to declare a Gateway att site`,
    );
  }
  const segment = feature.location.segments[0];
  if (segment.start < 0 || segment.end > snapshot.residues.length || segment.start >= segment.end) {
    return refusal(
      "gateway.sites.out-of-range",
      `Feature ${JSON.stringify(feature.name)} (${JSON.stringify(feature.id)}) spans [${String(segment.start)}, ${String(segment.end)}) outside the ${String(snapshot.residues.length)}-base ${JSON.stringify(snapshot.name)}`,
    );
  }
  const geometry = gatewayAttSiteGeometry(parsed.kind, parsed.variant, parsed.reverse ? -1 : 1);
  if (segment.end - segment.start !== geometry.length) {
    return refusal(
      "gateway.sites.span-length",
      `Feature ${JSON.stringify(feature.name)} (${JSON.stringify(feature.id)}) spans [${String(segment.start)}, ${String(segment.end)}) (${String(segment.end - segment.start)} bp), but ${parsed.label} is ${String(geometry.length)} bp`,
    );
  }
  return { ok: true, segment };
}

function extractCandidate(
  snapshot: GatewaySourceSnapshot,
  feature: Feature,
  parsed: Extract<GatewayAttLabelParse, { readonly ok: true }>,
): { readonly ok: true; readonly candidate: ExtractedCandidate } | GatewaySiteRefusal {
  const strand = candidateStrandRefusal(snapshot, feature, parsed);
  if (strand !== null) return strand;
  const span = candidateSpanRefusal(snapshot, feature, parsed);
  if (!span.ok) return span;
  const strandValue: GatewayStrand = parsed.reverse ? -1 : 1;
  return {
    ok: true,
    candidate: {
      label: gatewayAttSiteLabel(parsed.kind, parsed.variant, strandValue),
      site: gatewaySiteDeclaration(parsed.kind, parsed.variant, strandValue, span.segment.start),
      feature: { id: feature.id, name: feature.name },
    },
  };
}

function collectCandidates(
  snapshot: GatewaySourceSnapshot,
): { readonly ok: true; readonly candidates: readonly ExtractedCandidate[] } | GatewaySiteRefusal {
  const candidates: ExtractedCandidate[] = [];
  for (const feature of snapshot.features) {
    const parsed = parseGatewayAttSiteLabel(feature.name);
    if (!parsed.ok) {
      if (parsed.recognized) return refusal(parsed.code, parsed.message);
      continue;
    }
    const extracted = extractCandidate(snapshot, feature, parsed);
    if (!extracted.ok) return extracted;
    candidates.push(extracted.candidate);
  }
  return { ok: true, candidates };
}

function hasDuplicateCandidate(candidates: readonly ExtractedCandidate[]): boolean {
  return candidates.some((candidate, index) =>
    candidates.some(
      (other, otherIndex) =>
        otherIndex > index &&
        ((other.site.kind === candidate.site.kind &&
          other.site.variant === candidate.site.variant) ||
          (other.site.start === candidate.site.start && other.site.end === candidate.site.end)),
    ),
  );
}

function tooManyCandidatesRefusal(
  snapshot: GatewaySourceSnapshot,
  candidates: readonly ExtractedCandidate[],
): GatewaySiteRefusal {
  const labels = candidates.map((candidate) => candidate.label).join(", ");
  return refusal(
    hasDuplicateCandidate(candidates) ? "gateway.sites.duplicate" : "gateway.sites.ambiguous",
    `${JSON.stringify(snapshot.name)} carries ${String(candidates.length)} Gateway att site annotations (${labels}); exactly two ordered sites are required`,
  );
}

function pairCandidates(
  snapshot: GatewaySourceSnapshot,
  candidates: readonly ExtractedCandidate[],
): GatewayExtractionResult {
  const ordered = [...candidates].sort((left, right) => left.site.start - right.site.start);
  const first = ordered[0];
  const second = ordered[1];
  if (first === undefined || second === undefined) {
    return refusal("gateway.sites.missing", "Exactly two ordered Gateway sites are required");
  }
  const pair = normalisePair(
    [first.site, second.site],
    snapshot.residues,
    snapshot.name,
    "Gateway substrate",
  );
  if (!pair.ok) return pair;
  return {
    ok: true,
    declaration: recordOf(snapshot, [first.label, second.label], pair.sites),
    features: [first.feature, second.feature],
  };
}

/**
 * Extract exactly two ordered Gateway site declarations from the captured
 * source features. Missing, extra, duplicate, ambiguous, malformed, mismatched
 * or wrong-strand labels are refused by name.
 */
export function extractGatewaySites(snapshot: GatewaySourceSnapshot): GatewayExtractionResult {
  const collected = collectCandidates(snapshot);
  if (!collected.ok) return collected;
  const { candidates } = collected;
  if (candidates.length < 2) {
    return refusal(
      "gateway.sites.missing",
      `${JSON.stringify(snapshot.name)} carries ${String(candidates.length)} documented Gateway att site annotation${candidates.length === 1 ? "" : "s"}; exactly two ordered sites are required`,
    );
  }
  if (candidates.length > 2) return tooManyCandidatesRefusal(snapshot, candidates);
  return pairCandidates(snapshot, candidates);
}

function explicitInputRefusal(
  input: GatewayExplicitSite,
  subject: string,
): GatewaySiteRefusal | null {
  if (!isGatewayAttKind(input.kind)) {
    return refusal(
      "gateway.sites.invalid-kind",
      `${subject} names unsupported kind ${JSON.stringify(input.kind)}`,
    );
  }
  if (!isGatewayAttVariant(input.variant)) {
    return refusal(
      "gateway.sites.invalid-variant",
      `${subject} names variant ${String(input.variant)}; variants are 1 to 5`,
    );
  }
  if (!isGatewayStrand(input.strand)) {
    return refusal(
      "gateway.sites.invalid-strand",
      `${subject} names strand ${String(input.strand)}; Gateway sites use +1 or -1`,
    );
  }
  if (!Number.isInteger(input.start) || input.start < 0) {
    return refusal(
      "gateway.sites.out-of-range",
      `${subject} start ${String(input.start)} is not a non-negative integer`,
    );
  }
  return null;
}

function explicitSpanRefusal(
  snapshot: GatewaySourceSnapshot,
  input: GatewayExplicitSite,
  subject: string,
  end: number,
): GatewaySiteRefusal | null {
  const label = gatewayAttSiteLabel(input.kind, input.variant, input.strand);
  if (input.end !== undefined && input.end !== end) {
    return refusal(
      "gateway.sites.span-length",
      `${subject} declares span [${String(input.start)}, ${String(input.end)}) but ${label} spans ${String(end - input.start)} bases ending at ${String(end)}`,
    );
  }
  if (end > snapshot.residues.length) {
    return refusal(
      "gateway.sites.out-of-range",
      `${subject} span [${String(input.start)}, ${String(end)}) exceeds the ${String(snapshot.residues.length)}-base ${JSON.stringify(snapshot.name)}`,
    );
  }
  return null;
}

function explicitSite(
  snapshot: GatewaySourceSnapshot,
  input: GatewayExplicitSite,
  index: number,
):
  | { readonly ok: true; readonly site: GatewaySiteDeclaration; readonly label: string }
  | GatewaySiteRefusal {
  const subject = `Explicit Gateway site ${String(index + 1)}`;
  const scalar = explicitInputRefusal(input, subject);
  if (scalar !== null) return scalar;
  const geometry = gatewayAttSiteGeometry(input.kind, input.variant, input.strand);
  const end = input.start + geometry.length;
  const span = explicitSpanRefusal(snapshot, input, subject, end);
  if (span !== null) return span;
  return {
    ok: true,
    site: gatewaySiteDeclaration(input.kind, input.variant, input.strand, input.start),
    label: gatewayAttSiteLabel(input.kind, input.variant, input.strand),
  };
}

/**
 * Declare exactly two ordered Gateway sites explicitly from source coordinates.
 * The canonical span, core coordinates and sequence are verified against the
 * captured snapshot; nothing is guessed or searched for.
 */
export function declareGatewaySites(
  snapshot: GatewaySourceSnapshot,
  inputs: readonly GatewayExplicitSite[],
): { readonly ok: true; readonly declaration: GatewaySourceSiteDeclaration } | GatewaySiteRefusal {
  if (inputs.length < 2) {
    return refusal(
      "gateway.sites.missing",
      `Exactly two ordered Gateway sites are required; received ${String(inputs.length)}`,
    );
  }
  if (inputs.length > 2) {
    return refusal(
      "gateway.sites.ambiguous",
      `Exactly two ordered Gateway sites are required; received ${String(inputs.length)}`,
    );
  }
  const firstInput = inputs[0];
  const secondInput = inputs[1];
  if (firstInput === undefined || secondInput === undefined) {
    return refusal("gateway.sites.missing", "Exactly two ordered Gateway sites are required");
  }
  const first = explicitSite(snapshot, firstInput, 0);
  if (!first.ok) return first;
  const second = explicitSite(snapshot, secondInput, 1);
  if (!second.ok) return second;
  const pair = normalisePair(
    [first.site, second.site],
    snapshot.residues,
    snapshot.name,
    "Explicit Gateway declaration",
  );
  if (!pair.ok) return pair;
  return {
    ok: true,
    declaration: recordOf(snapshot, [first.label, second.label], pair.sites),
  };
}

type GatewaySiteValidationResult =
  | { readonly ok: true; readonly fragment: GatewayFragment }
  | GatewaySiteRefusal;

function sameRange(left: GatewaySourceRange | null, right: GatewaySourceRange | null): boolean {
  if (left === null || right === null) return left === right;
  return left.start === right.start && left.end === right.end;
}

function declarationMetadataRefusal(
  snapshot: GatewaySourceSnapshot,
  record: GatewaySourceSiteDeclaration,
): GatewaySiteRefusal | null {
  if (record.documentId !== snapshot.documentId) {
    return refusal(
      "gateway.sites.source-mismatch",
      `Gateway site declaration belongs to document ${JSON.stringify(record.documentId)}, not ${JSON.stringify(snapshot.documentId)}`,
    );
  }
  if (record.revision !== snapshot.revision) {
    return refusal(
      "gateway.sites.stale-revision",
      `Gateway site declaration was made for ${JSON.stringify(record.documentName)} revision ${String(record.revision)}, but the source is now revision ${String(snapshot.revision)}; declare the sites again`,
    );
  }
  if (record.topology !== snapshot.topology) {
    return refusal(
      "gateway.sites.topology-changed",
      `Gateway site declaration was made on a ${record.topology} source, but ${JSON.stringify(snapshot.name)} is now ${snapshot.topology}; declare the sites again`,
    );
  }
  if (!sameRange(record.range, snapshot.range)) {
    return refusal(
      "gateway.sites.range-changed",
      `Gateway site declaration captured a different source range of ${JSON.stringify(snapshot.name)}; declare the sites again`,
    );
  }
  return null;
}

function declarationCountRefusal(
  snapshot: GatewaySourceSnapshot,
  record: GatewaySourceSiteDeclaration,
): GatewaySiteRefusal | null {
  if (record.sites.length < 2) {
    return refusal(
      "gateway.sites.missing",
      `Gateway site declaration for ${JSON.stringify(snapshot.name)} carries ${String(record.sites.length)} sites; exactly two are required`,
    );
  }
  if (record.sites.length > 2) {
    return refusal(
      "gateway.sites.ambiguous",
      `Gateway site declaration for ${JSON.stringify(snapshot.name)} carries ${String(record.sites.length)} sites; exactly two are required`,
    );
  }
  return null;
}

function declarationLabelsRefusal(
  snapshot: GatewaySourceSnapshot,
  record: GatewaySourceSiteDeclaration,
): GatewaySiteRefusal | null {
  const first = record.sites[0];
  const second = record.sites[1];
  if (first === undefined || second === undefined) {
    return refusal(
      "gateway.sites.missing",
      `Gateway site declaration for ${JSON.stringify(snapshot.name)} needs two sites`,
    );
  }
  const expectedFirst = gatewayAttSiteLabel(first.kind, first.variant, first.strand);
  const expectedSecond = gatewayAttSiteLabel(second.kind, second.variant, second.strand);
  if (record.labels[0] === expectedFirst && record.labels[1] === expectedSecond) return null;
  return refusal(
    "gateway.sites.label-mismatch",
    `Gateway site labels [${JSON.stringify(record.labels[0])}, ${JSON.stringify(record.labels[1])}] do not match the declared sites ${expectedFirst} and ${expectedSecond}`,
  );
}

/**
 * Validate a stored declaration against the current snapshot and build the
 * exact `GatewayFragment` science consumes. A changed document id, revision,
 * topology, range or residue sequence refuses by name.
 */
export function validateGatewaySiteRecord(
  snapshot: GatewaySourceSnapshot,
  record: GatewaySourceSiteDeclaration,
): GatewaySiteValidationResult {
  const metadata = declarationMetadataRefusal(snapshot, record);
  if (metadata !== null) return metadata;
  const count = declarationCountRefusal(snapshot, record);
  if (count !== null) return count;
  const labels = declarationLabelsRefusal(snapshot, record);
  if (labels !== null) return labels;
  const first = record.sites[0];
  const second = record.sites[1];
  if (first === undefined || second === undefined) {
    return refusal("gateway.sites.missing", "Gateway declaration needs two sites");
  }
  const pair = normalisePair(
    [first, second],
    snapshot.residues,
    snapshot.name,
    "Gateway declaration",
  );
  if (!pair.ok) return pair;
  return {
    ok: true,
    fragment: {
      residues: snapshot.residues,
      topology: snapshot.topology,
      sites: [pair.sites[0], pair.sites[1]],
    },
  };
}
