/**
 * Legible annotation callouts for a History node's map caption.
 *
 * The static map previews are drawn by OVE without labels in the History graph
 * so the ring and annotation arcs stay large; these callouts name the major
 * features and primers from the same snapshot document in readable host text.
 * They are presentation only and never edit the document.
 *
 * Dense documents cannot print unbounded caption text without overflowing the
 * node row. The list is therefore bounded deterministically: features claim
 * the first slots (document order), then primers (document order), and any
 * omitted annotations are disclosed by a single truncation entry that still
 * carries every hidden identity in its title.
 */
import type { MoleculeDocument } from "@slapgene/core";

/** Maximum visible feature/primer entries before the truncation disclosure. */
const HISTORY_MAP_CALLOUT_LIMIT = 8;

export interface HistoryMapCallout {
  readonly id: string;
  readonly kind: "feature" | "primer" | "truncated";
  readonly label: string;
  readonly color: string | null;
  readonly title: string;
}

function displayName(name: string, fallback: string): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function featureCallouts(document: MoleculeDocument): readonly HistoryMapCallout[] {
  return document.features.map((feature) => {
    const label = displayName(feature.name, feature.id);
    return {
      id: `feature:${feature.id}`,
      kind: "feature" as const,
      label,
      color: feature.color,
      title: `${feature.type} feature ${label}${feature.strand === "reverse" ? " (reverse)" : ""}`,
    };
  });
}

function primerCallouts(document: MoleculeDocument): readonly HistoryMapCallout[] {
  return document.primers.map((primer) => {
    const label = displayName(primer.name, primer.id);
    return {
      id: `primer:${primer.id}`,
      kind: "primer" as const,
      label,
      color: primer.color,
      title: `primer ${label}`,
    };
  });
}

function orderedCallouts(document: MoleculeDocument): readonly HistoryMapCallout[] {
  return [...featureCallouts(document), ...primerCallouts(document)];
}

function truncationCallout(hidden: readonly HistoryMapCallout[]): HistoryMapCallout {
  return {
    id: "callout:truncated",
    kind: "truncated",
    label: `+${String(hidden.length)} more annotations`,
    color: null,
    title: `${String(hidden.length)} more annotations not shown: ${hidden
      .map((entry) => entry.title)
      .join("; ")}`,
  };
}

export function historyMapCallouts(document: MoleculeDocument): readonly HistoryMapCallout[] {
  const ordered = orderedCallouts(document);
  if (ordered.length <= HISTORY_MAP_CALLOUT_LIMIT) return ordered;
  const visible = ordered.slice(0, HISTORY_MAP_CALLOUT_LIMIT);
  const hidden = ordered.slice(HISTORY_MAP_CALLOUT_LIMIT);
  return [...visible, truncationCallout(hidden)];
}
