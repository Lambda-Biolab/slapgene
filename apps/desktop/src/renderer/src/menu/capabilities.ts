/**
 * The menu capability flags, derived from the shell state.
 *
 * This is the one place that turns what the shell can do right now into the
 * booleans the menu builders read, so no menu file has to know how a
 * capability is decided.
 */
import { gelTabDirty, type GelTab } from "../gel-tab-model";
import type { MenuCapabilities } from "./shared";

function canSaveMenuItem(
  busy: boolean,
  gelActive: boolean,
  gelTab: GelTab | null,
  documentDirty: boolean,
): boolean {
  if (busy) return false;
  if (gelActive) return gelTabDirty(gelTab);
  return documentDirty;
}

/** The menu tree's capability flags, derived once from the shell state. */
export function menuCapabilities(args: {
  readonly documentOpen: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly activeTabOpen: boolean;
  readonly busy: boolean;
  readonly gelActive: boolean;
  readonly gelTab: GelTab | null;
  readonly documentDirty: boolean;
  readonly hasUnsavedChanges: boolean;
  readonly hasSelection: boolean;
  /** A clicked primer is the viewer's selection, with no residue range. */
  readonly hasPrimerSelection: boolean;
  readonly split: boolean;
  readonly dnaDocumentOpen: boolean;
  readonly proteinDocumentOpen: boolean;
  readonly primerSelected: boolean;
  readonly featureSelected: boolean;
  readonly translationSelected: boolean;
  readonly enzymeSiteSelected: boolean;
  readonly enzymeSiteHighlighted: boolean;
  readonly enzymeHidden: boolean;
  readonly enzymeSelection: boolean;
}): MenuCapabilities {
  return {
    documentOpen: args.documentOpen,
    canUndo: args.canUndo,
    canRedo: args.canRedo,
    canSave: canSaveMenuItem(args.busy, args.gelActive, args.gelTab, args.documentDirty),
    canSaveAs: args.activeTabOpen && !args.busy,
    canSaveAll: args.hasUnsavedChanges && !args.busy,
    canClose: args.activeTabOpen,
    hasSelection: args.hasSelection,
    hasPrimerSelection: args.hasPrimerSelection,
    split: args.split,
    dnaDocumentOpen: args.dnaDocumentOpen,
    proteinDocumentOpen: args.proteinDocumentOpen,
    primerSelected: args.primerSelected,
    featureSelected: args.featureSelected,
    translationSelected: args.translationSelected,
    enzymeSiteSelected: args.enzymeSiteSelected,
    enzymeSiteHighlighted: args.enzymeSiteHighlighted,
    enzymeHidden: args.enzymeHidden,
    enzymeSelection: args.enzymeSelection,
  };
}
