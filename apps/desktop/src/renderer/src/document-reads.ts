/**
 * Reads of the document authority that the shell needs as plain functions.
 *
 * The workspace getters swallow the store's "no such document" throw, so a
 * vanished or closed document resolves to `null` instead of reaching the
 * renderer as an exception. The target resolvers do the same for a selection
 * that points at a row a command has since removed.
 */
import type { Feature, HistoryGraph, MoleculeDocument, Primer } from "@slapgene/core";

import type { DocumentStore } from "./document-store";

export function workspaceDocument(
  workspace: ReturnType<DocumentStore["currentWorkspace"]>,
  documentId: string | null,
): MoleculeDocument | null {
  if (workspace === null || documentId === null) return null;
  try {
    return workspace.document(documentId);
  } catch {
    return null;
  }
}

export function workspaceHistory(
  workspace: ReturnType<DocumentStore["currentWorkspace"]>,
  documentId: string | null,
): HistoryGraph | null {
  if (workspace === null || documentId === null) return null;
  try {
    return workspace.history(documentId);
  } catch {
    return null;
  }
}

/** Read a primer back from the authority; a vanished row resolves to null. */
export function resolvePrimerTarget(
  model: MoleculeDocument | null,
  primerId: string | null,
): Primer | null {
  if (primerId === null) return null;
  return model?.primers.find((primer) => primer.id === primerId) ?? null;
}

/** Read a feature back from the authority; a vanished row resolves to null. */
export function resolveFeatureTarget(
  model: MoleculeDocument | null,
  featureId: string | null,
): Feature | null {
  if (featureId === null) return null;
  return model?.features.find((feature) => feature.id === featureId) ?? null;
}

export function documentMoleculeFlags(model: MoleculeDocument | null): {
  readonly dna: boolean;
  readonly protein: boolean;
} {
  return {
    dna: model?.molecule === "dna",
    protein: model?.molecule === "protein",
  };
}
