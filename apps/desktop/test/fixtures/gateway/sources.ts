/**
 * Test-only source document builders for Gateway site extraction and model
 * tests. Every feature location and strand comes from the independent literal
 * fixture declarations, never from `gateway-sites.ts`.
 */
import {
  moleculeDocumentFromDraft,
  type Feature,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";
import type { GatewayFragment, GatewaySiteDeclaration } from "@slapgene/science";

import {
  captureGatewaySource,
  extractGatewaySites,
  type GatewaySourceRange,
  type GatewaySourceSnapshot,
  type GatewaySourceSiteDeclaration,
} from "../../../src/renderer/src/gateway-sites";
import type { GatewaySourceSelection } from "../../../src/renderer/src/gateway-model";
import { fixtureSiteLabel } from "./chemistry";

export function siteFeature(
  featureId: string,
  declaration: GatewaySiteDeclaration,
  name: string = fixtureSiteLabel(declaration),
): Feature {
  return {
    id: featureId,
    name,
    type: "misc_feature",
    strand: declaration.strand === 1 ? "forward" : "reverse",
    location: {
      kind: "single",
      segments: [{ start: declaration.start, end: declaration.end }],
    },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

export function regionFeature(
  featureId: string,
  name: string,
  start: number,
  end: number,
  strand: Feature["strand"] = "forward",
  type = "CDS",
): Feature {
  return {
    id: featureId,
    name,
    type,
    strand,
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

export function primerWith(id: string, name: string, sequence: string): Primer {
  return {
    id,
    name,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

/** Build a source document carrying its fragment's site features and body. */
export function fragmentDocument(args: {
  readonly documentId: string;
  readonly name: string;
  readonly fragment: GatewayFragment;
  readonly features?: readonly Feature[];
  readonly primers?: readonly Primer[];
}): MoleculeDocument {
  const siteFeatures = args.fragment.sites.map((site, index) =>
    siteFeature(`${args.documentId}-site-${String(index + 1)}`, site, fixtureSiteLabel(site)),
  );
  return moleculeDocumentFromDraft({
    documentId: args.documentId,
    name: args.name,
    molecule: "dna",
    topology: args.fragment.topology,
    residues: args.fragment.residues,
    features: [...siteFeatures, ...(args.features ?? [])],
    primers: args.primers ?? [],
  });
}

export type SelectionResult =
  | {
      readonly ok: true;
      readonly selection: GatewaySourceSelection;
      readonly snapshot: GatewaySourceSnapshot;
      readonly declaration: GatewaySourceSiteDeclaration;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Capture and extract one source document; returns the result without throw. */
export function selectionFromDocument(
  document: MoleculeDocument,
  range?: GatewaySourceRange,
): SelectionResult {
  const captured = captureGatewaySource(document, range);
  if (!captured.ok) return captured;
  const extracted = extractGatewaySites(captured.snapshot);
  if (!extracted.ok) return extracted;
  return {
    ok: true,
    selection: { snapshot: captured.snapshot, declaration: extracted.declaration },
    snapshot: captured.snapshot,
    declaration: extracted.declaration,
  };
}

/** Asserting helper for tests whose fixture is expected to extract cleanly. */
export function requireSelection(
  document: MoleculeDocument,
  range?: GatewaySourceRange,
): GatewaySourceSelection {
  const result = selectionFromDocument(document, range);
  if (!result.ok) {
    throw new Error(`fixture selection failed: ${result.code}: ${result.message}`);
  }
  return result.selection;
}
