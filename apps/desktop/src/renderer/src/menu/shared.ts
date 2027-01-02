/**
 * Shared menu types and item builders.
 *
 * One file per menu lives beside this module; the reason strings here are the
 * ones more than one menu quotes, so File, View and Primers agree word for word
 * instead of drifting apart.
 */
import type { ViewId } from "../shell-state";

export const MENU_IDS = [
  "file",
  "edit",
  "view",
  "enzymes",
  "features",
  "primers",
  "actions",
  "tools",
  "window",
  "help",
] as const;

export type MenuId = (typeof MENU_IDS)[number];

export type MenuActionId =
  | `view:${ViewId}`
  | "info:toggle"
  | "appearance:system"
  | "appearance:light"
  | "appearance:dark"
  | "file:new-dna"
  | "file:new-from-selection"
  | "file:open"
  | "file:import"
  | "file:export"
  | "file:export-history"
  | "file:batch-convert"
  | "file:export-selected-dna"
  | "file:export-selected-protein"
  | "file:save"
  | "file:save-as"
  | "file:save-all"
  | "file:close"
  | "file:close-all"
  | "edit:undo"
  | "edit:redo"
  | "edit:cut"
  | "edit:copy"
  | "edit:copy-history"
  | "edit:paste"
  | "edit:paste-reverse-complement"
  | "edit:select-all"
  | "edit:select-range"
  | "edit:invert-selection"
  | "edit:go-to"
  | "edit:delete"
  | "edit:dna-ends"
  | "edit:find"
  | "edit:find-protein"
  | "edit:find-similar"
  | "edit:set-topology"
  | "edit:flip"
  | "edit:preferences"
  | "layout:split-side-by-side"
  | "layout:split-top-and-bottom"
  | "layout:close-pane"
  | "layout:multifile"
  | "primers:database"
  | "primers:add"
  | "primers:edit"
  | "primers:remove"
  | "primers:color"
  | "primers:hybridization"
  | "primers:export"
  | "enzymes:choose"
  | "enzymes:methylation"
  | "enzymes:digest"
  | "enzymes:manage-sets"
  | "enzymes:save-set"
  | "enzymes:export-set"
  | `enzymes:use-set:${string}`
  | "enzymes:noncutters"
  | "enzymes:highlight-site"
  | "enzymes:clear-site-highlight"
  | "enzymes:clear-all-site-highlights"
  | "enzymes:show-all"
  | "features:add"
  | "features:edit"
  | "features:duplicate"
  | "features:remove"
  | "features:color"
  | "features:import"
  | "features:export"
  | "features:add-translation"
  | "features:edit-translation"
  | "features:remove-translation"
  | "tools:gel"
  | "tools:rna-fold"
  | "tools:dna-calculations"
  | "tools:protein-properties"
  | "tools:find-orfs"
  | "tools:codon-usage"
  | "tools:codon-optimisation"
  | "tools:silent-site"
  | "tools:reverse-translate"
  | "tools:crispr-guides"
  | "tools:pcr-primers"
  | "tools:align-two"
  | "tools:trace"
  | "tools:contig"
  | "actions:delete-fragment"
  | "actions:insert-fragment"
  | "actions:linear-ligation"
  | "actions:pcr"
  | "actions:pcr-overlap"
  | "actions:mutagenesis"
  | "actions:gibson"
  | "actions:golden-gate"
  | "actions:golden-gate-multi"
  | "actions:golden-gate-settings"
  | "actions:gibson-multi"
  | "actions:gibson-assemble-multi"
  | "actions:nebuilder"
  | "actions:nebuilder-multi"
  | "actions:nebuilder-assemble-multi"
  | "actions:in-fusion"
  | "actions:in-fusion-multi"
  | "actions:ta-cloning"
  | "actions:gc-cloning"
  | "actions:topo-ta-cloning"
  | "actions:topo-blunt-cloning"
  | "actions:topo-directional-cloning"
  | "actions:gateway-bp"
  | "actions:gateway-lr-1"
  | "actions:gateway-lr-2"
  | "actions:gateway-lr-3"
  | "actions:gateway-lr-4"
  | "actions:gateway-bp-lr-1"
  | "actions:gateway-bp-lr-2"
  | "actions:gateway-bp-lr-3"
  | "actions:gateway-bp-lr-4"
  | "help:about"
  | "help:licences";

/**
 * What the shell can honestly do with the current document state. A command is
 * available only when it has an open document and the prerequisite (an undo
 * entry, a selection, a dirty revision) is satisfied.
 */
export interface MenuCapabilities {
  readonly documentOpen: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly canSave: boolean;
  readonly canSaveAs: boolean;
  /** At least one open molecule or gel document has unsaved changes. */
  readonly canSaveAll: boolean;
  readonly canClose: boolean;
  readonly hasSelection: boolean;
  /** A clicked primer is the viewer's selection, with no residue range. */
  readonly hasPrimerSelection: boolean;
  /** Two panes are visible, so Close Pane has a target. */
  readonly split: boolean;
  /** The active document is DNA, so reference-guided alignment has a target. */
  readonly dnaDocumentOpen: boolean;
  /** The active document is protein, so pairwise protein alignment has a target. */
  readonly proteinDocumentOpen: boolean;
  /** A primer row is selected in the Primers table, so edit/remove/colour have a target. */
  readonly primerSelected: boolean;
  /** A feature row is selected in the Features table, so edit/remove/colour have a target. */
  readonly featureSelected: boolean;
  /** A translation is selected, so edit/remove have a target. */
  readonly translationSelected: boolean;
  /** An enzyme site row is selected, so highlight/clear-selected have a target. */
  readonly enzymeSiteSelected: boolean;
  /** At least one site is highlighted, so Clear All Highlighting has a target. */
  readonly enzymeSiteHighlighted: boolean;
  /** At least one selected enzyme is hidden, so Show All Enzymes has a target. */
  readonly enzymeHidden: boolean;
  /** The session selection names at least one enzyme, so it can be exported. */
  readonly enzymeSelection: boolean;
}

export const NO_DOCUMENT_CAPABILITIES: MenuCapabilities = Object.freeze({
  documentOpen: false,
  canUndo: false,
  canRedo: false,
  canSave: false,
  canSaveAs: false,
  canSaveAll: false,
  canClose: false,
  hasSelection: false,
  hasPrimerSelection: false,
  split: false,
  dnaDocumentOpen: false,
  proteinDocumentOpen: false,
  primerSelected: false,
  featureSelected: false,
  translationSelected: false,
  enzymeSiteSelected: false,
  enzymeSiteHighlighted: false,
  enzymeHidden: false,
  enzymeSelection: false,
});

interface MenuItemBase {
  readonly id: string;
  readonly label: string;
  readonly shortcut?: string;
}

export interface AvailableMenuItem extends MenuItemBase {
  /** Present only when the shell can perform the action today. */
  readonly action: MenuActionId;
}

export interface UnavailableMenuItem extends MenuItemBase {
  /** Why the command is unavailable and which slice supplies it. */
  readonly reason: string;
}

/** A parent row that opens the nested menu it carries. */
export interface SubmenuMenuItem extends MenuItemBase {
  readonly items: readonly MenuItemDefinition[];
}

export type MenuItemDefinition = AvailableMenuItem | UnavailableMenuItem | SubmenuMenuItem;

export interface MenuDefinition {
  readonly id: MenuId;
  readonly label: string;
  readonly items: readonly MenuItemDefinition[];
}

/** Reasons for the Enzymes menu's unavailable commands. */
export const ENZYME_DATABASE_REASON =
  "The enzyme database and custom enzymes are not available in this build";
export const ENZYMES_PREFERENCES_REASON =
  "Enzyme preferences are not implemented; owner is the preferences slice";
/** Quoted by the Features menu and by View's Features entry. */
export const FEATURES_REASON =
  "Feature tables and annotation dialogs are not available in this build";
/** Quoted by the Primers menu and by View's Primers entry. */
export const PRIMERS_REASON = "Primer tables and management are not available in this build";

export const REQUIRES_DOCUMENT = "Open a document first";

export function unavailable(
  id: string,
  label: string,
  reason: string,
  shortcut?: string,
): UnavailableMenuItem {
  return shortcut === undefined ? { id, label, reason } : { id, label, reason, shortcut };
}

export function command(
  id: string,
  label: string,
  action: MenuActionId,
  enabled: boolean,
  disabledReason: string,
  shortcut?: string,
): MenuItemDefinition {
  if (!enabled) return unavailable(id, label, disabledReason, shortcut);
  return shortcut === undefined ? { id, label, action } : { id, label, action, shortcut };
}

/** A parent row with nested commands; the menu surface renders a submenu. */
export function submenu(
  id: string,
  label: string,
  items: readonly MenuItemDefinition[],
): SubmenuMenuItem {
  return { id, label, items };
}

export function viewItem(view: ViewId, label: string, shortcut: string): AvailableMenuItem {
  return { id: `view-${view}`, label, shortcut, action: `view:${view}` };
}

/**
 * Why Edit/Remove/Color cannot run. A document with no feature row selected is
 * the common case, so the reason names the Features table rather than the
 * document.
 */
export function featureTargetReason(capabilities: MenuCapabilities): string {
  return capabilities.documentOpen
    ? "Select a feature row in the Features table first"
    : "Open a document first";
}

/** Why Edit/Remove Translation cannot run: no translation is selected. */
export function translationTargetReason(capabilities: MenuCapabilities): string {
  return capabilities.documentOpen
    ? "Select a translation in the document first"
    : "Open a document first";
}

/**
 * Why Edit/Remove/Color cannot run. A DNA document with no primer row selected
 * is the common case, so the reason names the Primers table rather than the
 * document.
 */
export function primerTargetReason(capabilities: MenuCapabilities): string {
  return capabilities.dnaDocumentOpen
    ? "Select a primer row in the Primers table first"
    : "Open a DNA document first";
}
