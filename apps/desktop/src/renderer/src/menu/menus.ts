/**
 * The menu bar model for one shell state.
 *
 * The tree itself is composed in `./index`: the ten menus in reference order.
 * This module owns the step before that, which capabilities the shell has right
 * now. The document facts (open, undoable, redoable, dirty, active tab) are
 * derived here from the active document and the gel tab, so the shell passes
 * state rather than a hand-built capability record, and there is one place that
 * decides what "can save" means.
 *
 * It is a pure function, not a hook: the same inputs always give the same tree.
 */
import type { ThemePreference } from "../../../shared/ipc";
import type { DocumentSummary } from "../document-store";
import type { EnzymeSetMenuItem } from "../enzyme-set-model";
import type { GelTab } from "../gel-tab-model";
import { menuCapabilities } from "./capabilities";
import { buildMenus as composeMenus, type MenuDefinition } from "./index";

interface MenuModelInputs {
  /** The active molecule document, or null while a gel or nothing is active. */
  readonly activeDocument: DocumentSummary | null;
  readonly activeGelTab: GelTab | null;
  readonly gelActive: boolean;
  readonly busy: boolean;
  /** Any open molecule or gel document has unsaved changes. */
  readonly hasUnsavedChanges: boolean;
  readonly hasSelection: boolean;
  /** A clicked primer is the viewer's selection, with no residue range. */
  readonly hasPrimerSelection: boolean;
  /** Two panes are visible, so Close Pane has a target. */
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
  /** The enzyme-set submenu the session's saved sets supply. */
  readonly enzymeSets: readonly EnzymeSetMenuItem[];
  /** The stored appearance, which marks the current entry in View ▸ Appearance. */
  readonly appearance: ThemePreference;
}

export function menusForShell({
  activeDocument,
  activeGelTab,
  gelActive,
  busy,
  hasUnsavedChanges,
  hasSelection,
  hasPrimerSelection,
  split,
  dnaDocumentOpen,
  proteinDocumentOpen,
  primerSelected,
  featureSelected,
  translationSelected,
  enzymeSiteSelected,
  enzymeSiteHighlighted,
  enzymeHidden,
  enzymeSelection,
  enzymeSets,
  appearance,
}: MenuModelInputs): readonly MenuDefinition[] {
  return composeMenus(
    menuCapabilities({
      documentOpen: activeDocument !== null,
      canUndo: activeDocument?.canUndo === true,
      canRedo: activeDocument?.canRedo === true,
      activeTabOpen: activeDocument !== null || gelActive,
      busy,
      gelActive,
      gelTab: activeGelTab,
      documentDirty: activeDocument?.dirty === true,
      hasUnsavedChanges,
      hasSelection,
      hasPrimerSelection,
      split,
      dnaDocumentOpen,
      proteinDocumentOpen,
      primerSelected,
      featureSelected,
      translationSelected,
      enzymeSiteSelected,
      enzymeSiteHighlighted,
      enzymeHidden,
      enzymeSelection,
    }),
    enzymeSets,
    appearance,
  );
}
