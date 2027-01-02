/**
 * The shell's menu dispatch entry.
 *
 * `MenuBar` calls one function with the action id its item carries; that
 * function assembles `MenuActionDeps` from the shell's current state and hands
 * it to `runMenuAction`, which owns the order (enzyme-set actions, then the gel
 * refusal path, then the handler table, then the view fallback). Nothing about
 * that order moves here; this hook only builds the argument, so the `view:` and
 * `enzymes:use-set:` handling stays in one place.
 *
 * The returned function is a plain function recreated on every render, which is
 * what it was when it sat in the component body. `MenuBar` is not memoised, so
 * stability would buy no render and would only add the chance of a stale
 * closure: memoising it would make every field below a dependency, which is the
 * opposite of the intent.
 */
import type { MoleculeDocument, Span } from "@slapgene/core";

import type { SettingsValues, ThemePreference } from "../../shared/ipc";
import type { DialogSetters } from "./dialog-state";
import type { DocumentStore } from "./document-store";
import type { PaneId, SplitOrientation, WorkspaceLayout } from "./layout";
import type { SearchMode } from "./search-model";
import type { MenuActionId } from "./menu-model";
import { runMenuAction } from "./menu/dispatch";
import type { ViewId } from "./shell-state";

interface MenuActionInputs {
  readonly gelActive: boolean;
  readonly layout: WorkspaceLayout;
  readonly activeDocumentModel: MoleculeDocument | null;
  readonly selectionSpans: readonly Span[];
  readonly selectedPrimer: { readonly id: string } | null;
  readonly selectedFeature: { readonly id: string } | null;
  readonly selectedTranslation: { readonly id: string } | null;
  readonly enzymeNames: readonly string[];
  readonly enzymeSetName: string | null;
  readonly enzymeUserSets: SettingsValues["enzymeSets"]["userSets"];
  readonly appearance: ThemePreference;
  readonly store: DocumentStore;
  readonly changeView: (view: ViewId) => void;
  readonly splitCurrent: (orientation: SplitOrientation) => void;
  readonly closePaneAction: (paneId: PaneId) => void;
  readonly multifileAction: (open: boolean) => void;
  readonly cutSelection: () => Promise<void>;
  readonly copySelection: () => Promise<void>;
  readonly pasteFromClipboard: () => Promise<void>;
  readonly pasteReverseComplement: () => Promise<void>;
  readonly saveAll: () => Promise<void>;
  readonly closeAll: () => Promise<void>;
  readonly beginAddPrimer: (spans: readonly Span[]) => void;
  readonly refuseForGel: (command: string) => void;
  readonly saveActiveGel: (mode: "save" | "save-as") => Promise<void>;
  readonly closeActiveGel: () => Promise<void>;
  readonly exportEnzymeSet: (fileName: string, text: string) => Promise<string | null>;
  readonly chooseAppearance: (preference: ThemePreference) => void;
  /** The dialog setters `MenuActionUi` spreads; the extras below are not dialogs. */
  readonly setters: DialogSetters;
  readonly setEnzymeSetMessage: (message: string | null) => void;
  readonly setEnzymeNames: (names: readonly string[]) => void;
  readonly setPrimerRemoveId: (id: string | null) => void;
  readonly setFeatureRemoveId: (id: string | null) => void;
  readonly setHiddenEnzymes: (names: readonly string[]) => void;
  readonly toggleInfoPanel: () => void;
  readonly openFind: (mode: SearchMode) => void;
}

export function useMenuActions(inputs: MenuActionInputs): (action: MenuActionId) => void {
  const {
    gelActive,
    layout,
    activeDocumentModel,
    selectionSpans,
    selectedPrimer,
    selectedFeature,
    selectedTranslation,
    enzymeNames,
    enzymeSetName,
    enzymeUserSets,
    appearance,
    store,
    changeView,
    splitCurrent,
    closePaneAction,
    multifileAction,
    cutSelection,
    copySelection,
    pasteFromClipboard,
    pasteReverseComplement,
    saveAll,
    closeAll,
    beginAddPrimer,
    refuseForGel,
    saveActiveGel,
    closeActiveGel,
    exportEnzymeSet,
    chooseAppearance,
    setters,
    setEnzymeSetMessage,
    setEnzymeNames,
    setPrimerRemoveId,
    setFeatureRemoveId,
    setHiddenEnzymes,
    toggleInfoPanel,
    openFind,
  } = inputs;

  return (action: MenuActionId): void => {
    runMenuAction(action, {
      gelActive,
      layout,
      activeDocumentModel,
      selectionSpans,
      selectedPrimer,
      selectedFeature,
      selectedTranslation,
      enzymeNames,
      enzymeSetName,
      enzymeUserSets,
      appearance,
      commands: {
        store,
        changeView,
        splitCurrent,
        closePaneAction,
        multifileAction,
        cutSelection,
        copySelection,
        pasteFromClipboard,
        pasteReverseComplement,
        saveAll,
        closeAll,
        beginAddPrimer,
        refuseForGel,
        saveActiveGel,
        closeActiveGel,
        exportEnzymeSet,
        chooseAppearance,
      },
      ui: {
        ...setters,
        setEnzymeSetMessage,
        setEnzymeNames,
        setPrimerRemoveId,
        setFeatureRemoveId,
        setHiddenEnzymes,
        toggleInfo: toggleInfoPanel,
        openFind,
      },
    });
  };
}
