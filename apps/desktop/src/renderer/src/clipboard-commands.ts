/**
 * The shell's clipboard commands: copy the selected residues through the system
 * bridge, cut them through the document authority, and paste the clipboard text
 * back through the same authority.
 *
 * Every function takes the store and its three callbacks as parameters, so this
 * module imports no shell state and has no edge back to `App.tsx`. The routing
 * table's commands land here through `runShortcutCommand`.
 */
import type {
  MoleculeDocument,
  Primer,
  SelectionState,
  Span,
  MutationOperation,
} from "@slapgene/core";
import type { ShortcutCommand } from "@slapgene/ove-adapter";

import {
  capturePasteAnnotations,
  copiedAnnotationsFor,
  pasteAnnotationEdits,
  planPaste,
  rememberCopiedAnnotations,
  detachFeatureEditsForPaste,
  selectedPrimer,
  selectedResidues,
  selectionDeleteOperation,
  type PasteAnnotations,
  type PastePlan,
} from "./clipboard";
import type { DocumentStore } from "./document-store";

type CopySelectionResult =
  | {
      readonly ok: true;
      readonly document: MoleculeDocument;
      /** The base selection, or null when the copied text is a primer. */
      readonly selection: SelectionState | null;
      readonly text: string;
      /** The clicked primer the text came from, or null for template residues. */
      readonly primerName: string | null;
    }
  | { readonly ok: false; readonly message: string };

/**
 * The text a selection copies: the clicked primer's own oligo, or the template
 * residues a plain range covers.
 */
function selectionText(
  document: MoleculeDocument,
  spans: readonly Span[],
  selected: Primer | null,
): { readonly text: string | null; readonly primerName: string | null } {
  // A clicked primer is the selection, so copying must yield that oligo, not
  // the template it sits on.
  if (selected !== null) {
    return {
      text: selected.sequence,
      primerName: selected.name || selected.id,
    };
  }
  // A base range that exactly covers a drawn primer is the same statement from
  // a table-driven selection; keep it primer-aware too.
  const primer = selectedPrimer(document, spans);
  if (primer !== null) {
    return {
      text: primer.primer.sequence,
      primerName: primer.primer.name || primer.primer.id,
    };
  }
  return { text: selectedResidues(document, spans), primerName: null };
}

async function copySelectionText(
  store: DocumentStore,
  document: MoleculeDocument | null,
): Promise<CopySelectionResult> {
  if (document === null) {
    return { ok: false, message: "Open a document before copying" };
  }
  const selection = store.selectionForActive();
  const selected = store.selectedPrimerForActive();
  const { text, primerName } = selectionText(document, selection?.spans ?? [], selected);
  if (text === null) {
    return { ok: false, message: "Select residues first" };
  }
  const bridge = window.slapgene;
  if (bridge === undefined) {
    return { ok: false, message: "The system clipboard is unavailable in this build" };
  }
  try {
    const response = await bridge.copyText({ text });
    if (!response.ok) {
      return { ok: false, message: response.message };
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return {
    ok: true,
    document,
    selection,
    text,
    primerName,
  };
}

/** The authority's first error diagnostic, or the named refusal. */
function refuseOperation(
  store: DocumentStore,
  result: {
    readonly diagnostics: readonly { readonly severity: string; readonly message: string }[];
  },
  fallback: string,
): void {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  store.publishStatus(diagnostic?.message ?? fallback);
}

export async function copyDocumentSelection(
  store: DocumentStore,
  document: MoleculeDocument | null,
): Promise<void> {
  const copied = await copySelectionText(store, document);
  if (!copied.ok) {
    store.publishStatus(copied.message);
    return;
  }
  if (copied.primerName === null && copied.selection !== null) {
    rememberCopiedAnnotations(
      copied.text,
      capturePasteAnnotations(copied.document, copied.selection, copied.text),
    );
  } else {
    // A primer copy is an oligo, not a template region; it carries nothing.
    rememberCopiedAnnotations(copied.text, null);
  }
  store.publishStatus(
    copied.primerName === null
      ? `Copied ${String(copied.text.length)} residues`
      : `Copied primer ${copied.primerName} (${String(copied.text.length)} bases)`,
  );
}

export async function cutDocumentSelection(
  store: DocumentStore,
  document: MoleculeDocument | null,
): Promise<void> {
  const copied = await copySelectionText(store, document);
  if (!copied.ok) {
    store.publishStatus(copied.message);
    return;
  }
  if (copied.selection === null || copied.primerName !== null) {
    // A primer is not template text: there is no span to remove, and deleting
    // the annealed bases is a different edit than the user asked for.
    store.publishStatus("A primer cannot be cut; select template residues instead");
    return;
  }
  const workspace = store.currentWorkspace();
  const surfaceId = store.addressedSurfaceId();
  if (workspace === null || surfaceId === null) {
    store.publishStatus("Open a document before cutting");
    return;
  }
  const operation = selectionDeleteOperation(copied.selection.spans);
  if (operation === null) {
    store.publishStatus("Select residues first");
    return;
  }
  const result = workspace.submitOperation(copied.document.documentId, surfaceId, operation);
  store.refresh(true);
  if (result.status !== "accepted") {
    refuseOperation(store, result, "The document authority refused the cut");
    return;
  }
  store.publishStatus(`Cut ${String(copied.text.length)} residues`);
}

/** Where the pasted residues land, in document coordinates. */
type PasteTarget =
  | { readonly kind: "insert"; readonly at: number }
  | { readonly kind: "replace"; readonly start: number; readonly end: number };

/** Everything the Insert Bases dialog needs to describe and perform one paste. */
export interface ClipboardPasteDraft {
  readonly documentId: string;
  readonly documentName: string;
  readonly surfaceId: string;
  readonly plan: PastePlan;
  readonly target: PasteTarget;
  /** True when the clipboard residues are inserted as their reverse complement. */
  readonly reverseComplement: boolean;
  /** The annotations captured by the matching copy, or null. */
  readonly annotations: PasteAnnotations | null;
  /** Recipient features detached from the pasted block. */
  readonly splitFeatures: readonly MutationOperation[];
}

/**
 * Read the clipboard and plan one paste without changing the document.
 *
 * Paste is a user-visible edit with an annotation choice, so the command asks
 * for the draft and the dialog submits it; a refusal (bad residue, no anchor)
 * is published here and no dialog opens.
 */
function pasteTargetFor(
  operation: PastePlan["operation"],
  selection: { readonly caret: number | null },
): PasteTarget {
  return operation.kind === "replace"
    ? { kind: "replace", start: operation.span.start, end: operation.span.end }
    : { kind: "insert", at: selection.caret ?? 0 };
}

function pasteAnnotationsFor(plan: PastePlan, reverseComplement: boolean): PasteAnnotations | null {
  return reverseComplement ? null : copiedAnnotationsFor(plan.residues);
}

export async function planClipboardPaste(
  store: DocumentStore,
  document: MoleculeDocument | null,
  options?: { readonly reverseComplement?: boolean },
): Promise<ClipboardPasteDraft | null> {
  const workspace = store.currentWorkspace();
  const surfaceId = store.addressedSurfaceId();
  const selection = store.selectionForActive();
  if (document === null || workspace === null || surfaceId === null || selection === null) {
    store.publishStatus("Open a DNA document before pasting");
    return null;
  }
  if (document.molecule !== "dna") {
    store.publishStatus(
      `Paste is only available for DNA documents; this document is ${document.molecule.toUpperCase()}`,
    );
    return null;
  }
  const raw = await readClipboardText(store);
  if (raw === null) return null;
  const reverseComplement = options?.reverseComplement === true;
  const plan = planPaste(document, selection, raw, { reverseComplement });
  if (!plan.ok) {
    store.publishStatus(plan.message);
    return null;
  }
  const target = pasteTargetFor(plan.operation, selection);
  // Captured annotations describe the forward-orientation copy, not the
  // reverse-complement residues being inserted. Reverse-complement paste never
  // transfers them; the dialog states that explicitly.
  const annotations = pasteAnnotationsFor(plan, reverseComplement);
  const splitFeatures = splitRecipientFeatures(document, target, annotations);
  return {
    documentId: document.documentId,
    documentName: document.name,
    surfaceId,
    plan,
    target,
    reverseComplement,
    annotations,
    splitFeatures,
  };
}

/**
 * Recipient features that must stop at the pasted block, or none.
 *
 * A primer-only transfer carries no annotation block of its own, so binding a
 * primer inside a gene does not split that gene.
 */
function splitRecipientFeatures(
  document: MoleculeDocument,
  target: PasteTarget,
  annotations: PasteAnnotations | null,
): readonly MutationOperation[] {
  if (annotations === null || annotations.features.length === 0) return [];
  return target.kind === "insert"
    ? detachFeatureEditsForPaste(document, target.at, target.at)
    : detachFeatureEditsForPaste(document, target.start, target.end);
}

/**
 * Submit the planned paste, optionally with the transferred annotations, as one
 * compound operation so History records one node and one undo removes both.
 */
export function submitClipboardPaste(
  store: DocumentStore,
  draft: ClipboardPasteDraft,
  transferAnnotations: boolean,
): void {
  const workspace = store.currentWorkspace();
  if (workspace === null) {
    store.publishStatus("Open a DNA document before pasting");
    return;
  }
  const offset = draft.target.kind === "insert" ? draft.target.at : draft.target.start;
  const annotations = transferAnnotations ? draft.annotations : null;
  const edits =
    annotations === null
      ? [draft.plan.operation]
      : [
          ...draft.splitFeatures,
          draft.plan.operation,
          ...pasteAnnotationEdits(annotations, { offset }),
        ];
  const operation =
    edits.length === 1
      ? (edits[0] as (typeof edits)[number])
      : ({ kind: "compound", edits } as const);
  const result = workspace.submitOperation(draft.documentId, draft.surfaceId, operation);
  store.refresh(true);
  if (result.status !== "accepted") {
    refuseOperation(store, result, "The document authority refused the paste");
    return;
  }
  const transferred =
    annotations === null
      ? ""
      : ` with ${String(annotations.features.length)} feature(s) and ${String(
          annotations.primers.length,
        )} primer(s)`;
  store.publishStatus(
    draft.reverseComplement
      ? `Pasted the reverse complement of ${String(draft.plan.insertedLength)} residues without annotations`
      : `Pasted ${String(draft.plan.insertedLength)} residues${transferred}`,
  );
}

/** The clipboard text, or null after publishing the reason it was not read. */
async function readClipboardText(store: DocumentStore): Promise<string | null> {
  const bridge = window.slapgene;
  if (bridge === undefined) {
    store.publishStatus("The system clipboard is unavailable in this build");
    return null;
  }
  try {
    const response = await bridge.readClipboardText();
    if (!response.ok) {
      store.publishStatus(response.message);
      return null;
    }
    return response.text;
  } catch (error) {
    store.publishStatus(error instanceof Error ? error.message : String(error));
    return null;
  }
}

/** Execute one routing-policy command; each entry is the store path it names. */
export function runShortcutCommand(
  command: ShortcutCommand,
  store: DocumentStore,
  cutSelection: () => Promise<void>,
  copySelection: () => Promise<void>,
  pasteFromClipboard: () => Promise<void>,
): void {
  const handlers: Readonly<Record<ShortcutCommand, () => void>> = {
    undo: () => {
      store.undo();
    },
    redo: () => {
      store.redo();
    },
    "select-all": () => {
      store.selectAll();
    },
    delete: () => {
      store.deleteSelection();
    },
    "insert-anchor": () => {
      store.insertAnchor();
    },
    cut: () => {
      void cutSelection();
    },
    copy: () => {
      void copySelection();
    },
    paste: () => {
      void pasteFromClipboard();
    },
  };
  handlers[command]();
}
