/**
 * Read-only facts the Product inspector shows for the selected candidate.
 *
 * Every value here comes from the payload `create()` already submits: the
 * residues, mapped features and placed primers. Nothing joins parts, re-derives
 * a junction or recomputes the product sequence. Two lookups are science calls
 * on those payload residues, not a second assembly:
 *
 * - the enzyme sites are `findSites` over the curated `openEnzymeDefinitions()`
 *   catalog, the same scan the Vector tab uses; and
 * - each primer's drawn span is `resolvePrimerBinding`, the adapter authority
 *   the product map already uses, so a row and the canvas cannot disagree.
 *
 * `productPrimerPositions` stays the display source for a primer's label and
 * refusal code; this module only adds the half-open span the sequence view and
 * the map need to mark the same primer.
 */
import type { Feature } from "@slapgene/core";
import { resolvePrimerBinding } from "@slapgene/ove-adapter";
import { findSites, openEnzymeDefinitions } from "@slapgene/science";

import type { CreateDocumentPayload } from "../../../../shared/ipc";
import type { GibsonClippedFeatureWindow, GibsonFeatureIdentity } from "../../annotation-remap";
import type { StaticMapHighlightGroup, StaticMapSite } from "../StaticMapPreview";
import { PREVIEW_TOKENS, productPrimerPositions } from "../wizard/gibson-preview-model";

// The Product view reads actual joins from this pure summary; re-exported so a
// renderer consumer can import every Product fact from one module.
export {
  productTopologySummary,
  type ProductTopologySummary,
  type ProductTopologyInput,
  productRemedyOf,
  type ProductRemedy,
} from "./assembly-derivations";

/** The inspector's five read-only views. */
export type ProductInspectorTab = "map" | "sequence" | "enzymes" | "primers" | "provenance";

interface ProductInspectorTabItem {
  readonly id: ProductInspectorTab;
  readonly label: string;
}

/** The tab order the strip renders; Map first so the existing preview stays the default. */
export const PRODUCT_INSPECTOR_TABS: readonly ProductInspectorTabItem[] = [
  { id: "map", label: "Map" },
  { id: "sequence", label: "Sequence" },
  { id: "enzymes", label: "Enzymes" },
  { id: "primers", label: "Primers" },
  { id: "provenance", label: "Provenance" },
];

/** A selected payload feature, primer or curated enzyme site, by stable id. */
export type ProductSelection =
  | { readonly kind: "feature"; readonly id: string }
  | { readonly kind: "primer"; readonly id: string }
  | { readonly kind: "enzyme"; readonly id: string };

/** A 0-based half-open product span. */
interface ProductSpan {
  readonly start: number;
  readonly end: number;
}

/** One feature as the sequence view marks it. */
export interface ProductFeatureRow {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly strand: "+" | "-";
  readonly spans: readonly ProductSpan[];
  /** `11–50`, or `11–50 + 90–120` for a joined feature. */
  readonly label: string;
}

/**
 * One source feature a junction clipped, with the product windows it still
 * occupies. This is the display companion of `GibsonClippedFeatureWindow`: the
 * windows are already product coordinates from the remap, so nothing is
 * re-derived here.
 */
export interface ProductClippedRow {
  readonly productFeatureId: string;
  readonly name: string;
  readonly role: "vector" | "insert";
  readonly occurrenceId: string | null;
  readonly reason: string;
  readonly spans: readonly ProductSpan[];
  /** `11–50`, or `11–50 + 90–120` for a feature kept on two arcs. */
  readonly label: string;
}

/**
 * One occurrence-scoped source feature identity, joined to the product feature
 * it was placed as when the payload still carries it.
 */
export interface ProductIdentityRow {
  readonly productFeatureId: string;
  readonly occurrenceId: string;
  readonly role: "vector" | "insert";
  readonly name: string;
  /** The joined product feature's span label, or null when it is not on the payload. */
  readonly featureLabel: string | null;
}

/** One primer as the Primers tab and the sequence view mark it. */
export interface ProductPrimerRow {
  readonly id: string;
  readonly name: string;
  readonly sequence: string;
  /** The product span the adapter draws, or null when the binding is refused. */
  readonly span: ProductSpan | null;
  /** The published 1-based inclusive label, e.g. `1–20`. */
  readonly label: string | null;
  readonly strand: "+" | "-" | null;
  /** The adapter's refusal code when the primer is not drawn. */
  readonly refusalCode: string | null;
}

/** One enzyme recognition site the curated catalog finds on the product. */
export interface ProductEnzymeRow {
  readonly enzyme: string;
  /** 0-based recognition-site start on the product. */
  readonly siteStart: number;
  /** 0-based top-strand nick, reduced onto a circular product. */
  readonly cut: number;
  readonly strand: "+" | "-";
}

/** The selected row's name and span, formatted for the status line. */
interface ProductSelectionDetail {
  readonly kind: "feature" | "primer" | "enzyme";
  readonly name: string;
  readonly spanLabel: string;
  readonly strand: "+" | "-" | null;
}

/** `11–50`, 1-based inclusive, the convention every panel uses. */
function spanLabel(spans: readonly ProductSpan[]): string {
  if (spans.length === 0) return "not placed";
  return spans.map((span) => `${String(span.start + 1)}–${String(span.end)}`).join(" + ");
}

/** A feature's segments clamped to the product; an empty or reversed one is dropped. */
function featureSpans(feature: Feature, length: number): readonly ProductSpan[] {
  return feature.location.segments.flatMap((segment) => {
    const start = Math.max(0, Math.min(segment.start, length));
    const end = Math.max(0, Math.min(segment.end, length));
    return end > start ? [{ start, end }] : [];
  });
}

/** Every mapped feature with its product spans. */
export function productFeatureRows(payload: CreateDocumentPayload): readonly ProductFeatureRow[] {
  const length = payload.residues.length;
  return (payload.features ?? []).map((feature) => {
    const spans = featureSpans(feature, length);
    return {
      id: feature.id,
      name: feature.name,
      type: feature.type,
      strand: feature.strand === "reverse" ? "-" : "+",
      spans,
      label: spanLabel(spans),
    };
  });
}

/** Every payload primer with the span the product map draws. */
export function productPrimerRows(payload: CreateDocumentPayload): readonly ProductPrimerRow[] {
  const positions = productPrimerPositions(payload);
  return (payload.primers ?? []).map((primer, index) => {
    const position = positions[index];
    const resolution = resolvePrimerBinding(primer, {
      residues: payload.residues,
      topology: payload.topology,
      strandedness: "double",
    });
    return {
      id: primer.id,
      name: position?.name ?? primer.name,
      sequence: primer.sequence,
      span: resolution.ok ? { start: resolution.binding.start, end: resolution.binding.end } : null,
      label: position?.label ?? null,
      strand: position?.strand ?? null,
      refusalCode: position?.refusalCode ?? null,
    };
  });
}

/** Every clipped feature with the product windows it survives on. */
export function productClippedRows(
  clipped: readonly GibsonClippedFeatureWindow[],
  productLength: number,
): readonly ProductClippedRow[] {
  return clipped.map((entry) => {
    const spans = entry.windows.flatMap((window) => {
      const start = Math.max(0, Math.min(window.start, productLength));
      const end = Math.max(0, Math.min(window.end, productLength));
      return end > start ? [{ start, end }] : [];
    });
    return {
      productFeatureId: entry.productFeatureId,
      name: entry.name,
      role: entry.role,
      occurrenceId: entry.occurrenceId ?? null,
      reason: entry.reason,
      spans,
      label: spanLabel(spans),
    };
  });
}

/** Every source feature identity, joined to its product feature row when present. */
export function productIdentityRows(
  identities: readonly GibsonFeatureIdentity[],
  features: readonly ProductFeatureRow[],
): readonly ProductIdentityRow[] {
  return identities.map((identity) => ({
    productFeatureId: identity.productFeatureId,
    occurrenceId: identity.occurrenceId,
    role: identity.role,
    name: identity.name,
    featureLabel:
      features.find((feature) => feature.id === identity.productFeatureId)?.label ?? null,
  }));
}

/** One primer binding's half-open span, or null when the adapter refuses it. */
function primerSpan(
  payload: CreateDocumentPayload,
  primer: NonNullable<CreateDocumentPayload["primers"]>[number],
): ProductSpan | null {
  const resolution = resolvePrimerBinding(primer, {
    residues: payload.residues,
    topology: payload.topology,
    strandedness: "double",
  });
  return resolution.ok ? { start: resolution.binding.start, end: resolution.binding.end } : null;
}

/**
 * The spans a selection marks on the product.
 *
 * A feature contributes each of its mapped segments; a primer contributes the
 * one resolved footprint. A stale id or a refused primer marks nothing, which
 * is why the caller can keep a selection without an effect to clear it.
 */
function selectionSpans(
  payload: CreateDocumentPayload,
  selection: ProductSelection | null,
): readonly ProductSpan[] {
  if (selection === null) return [];
  if (selection.kind === "feature") {
    const feature = (payload.features ?? []).find((candidate) => candidate.id === selection.id);
    return feature === undefined ? [] : featureSpans(feature, payload.residues.length);
  }
  if (selection.kind === "enzyme") {
    const row = productEnzymeRows(payload).find(
      (candidate) => productEnzymeRowId(candidate) === selection.id,
    );
    if (row === undefined) return [];
    const length = payload.residues.length;
    const position = Math.min(Math.max(row.cut, 0), Math.max(0, length - 1));
    return [{ start: position, end: Math.min(length, position + 1) }];
  }
  const primer = (payload.primers ?? []).find((candidate) => candidate.id === selection.id);
  if (primer === undefined) return [];
  const span = primerSpan(payload, primer);
  return span === null ? [] : [span];
}

/**
 * The selection's map highlight, in the tokens the previews already draw.
 *
 * The spans are the ones `selectionSpans` resolved from the payload; this adds
 * no coordinate. A stale id or a refused primer contributes no group, so the
 * map keeps the junction-only projection.
 */
export function selectionHighlightGroups(
  payload: CreateDocumentPayload,
  selection: ProductSelection | null,
): readonly StaticMapHighlightGroup[] {
  const spans = selectionSpans(payload, selection);
  if (spans.length === 0) return [];
  return [
    {
      spans,
      token:
        selection !== null && selection.kind === "primer"
          ? PREVIEW_TOKENS.primer
          : selection !== null && selection.kind === "enzyme"
            ? PREVIEW_TOKENS.junction
            : PREVIEW_TOKENS.kept,
      className: "product-inspector__selection-highlight",
    },
  ];
}

/** The selected row's name, span and strand for the inspector's status line. */
export function productSelectionDetail(
  payload: CreateDocumentPayload,
  selection: ProductSelection | null,
): ProductSelectionDetail | null {
  if (selection === null) return null;
  const spans = selectionSpans(payload, selection);
  if (selection.kind === "feature") {
    const feature = productFeatureRows(payload).find((row) => row.id === selection.id);
    if (feature === undefined) return null;
    return {
      kind: "feature",
      name: feature.name,
      spanLabel: feature.label,
      strand: feature.strand,
    };
  }
  if (selection.kind === "enzyme") {
    const row = productEnzymeRows(payload).find(
      (candidate) => productEnzymeRowId(candidate) === selection.id,
    );
    if (row === undefined) return null;
    return {
      kind: "enzyme",
      name: row.enzyme,
      spanLabel: `${String(row.siteStart + 1)} (cut ${String(row.cut + 1)})`,
      strand: row.strand,
    };
  }
  const primer = productPrimerRows(payload).find((row) => row.id === selection.id);
  if (primer === undefined) return null;
  return {
    kind: "primer",
    name: primer.name,
    spanLabel: primer.label ?? spanLabel(spans),
    strand: primer.strand,
  };
}

/**
 * The curated catalog's sites on the product residues.
 *
 * A circular product is scanned once around by searching the sequence doubled
 * and keeping the starts in the first turn: that finds a site spanning the
 * origin exactly once without re-deriving anything. A linear product is
 * scanned as stored. This is a site search on the payload residues, not an
 * assembly computation.
 */
export function productEnzymeRows(payload: CreateDocumentPayload): readonly ProductEnzymeRow[] {
  const length = payload.residues.length;
  if (length === 0) return [];
  const circular = payload.topology === "circular";
  const scanned = circular ? payload.residues + payload.residues : payload.residues;
  return findSites(scanned, openEnzymeDefinitions())
    .filter((site) => site.position < length)
    .map((site) => ({
      enzyme: site.enzyme,
      siteStart: site.position,
      cut: circular ? ((site.cut % length) + length) % length : site.cut,
      strand: site.strand === -1 ? "-" : "+",
    }));
}

/** Stable occurrence identity for one curated site row (name alone repeats legally). */
export function productEnzymeRowId(row: ProductEnzymeRow): string {
  return `${row.enzyme}:${String(row.siteStart)}:${String(row.cut)}:${row.strand}`;
}

/**
 * The curated sites as map site occurrences: exact 0-based cut positions,
 * 1-based display coordinates and stable occurrence keys.
 */
export function productEnzymeSites(payload: CreateDocumentPayload): readonly StaticMapSite[] {
  return productEnzymeRows(payload).map((row) => ({
    key: productEnzymeRowId(row),
    enzyme: row.enzyme,
    position: row.cut,
    coordinate: row.cut + 1,
    label: `${row.enzyme} · ${String(row.cut + 1)}`,
  }));
}
