/**
 * The menu action dependency contract.
 *
 * A menu action reads what the shell can offer (`ui` for dialog and message
 * state, `commands` for the operations) plus the current selection and enzyme
 * state. Both the handler table and the dispatcher take this one argument, so
 * neither has to know how the shell wires its callbacks.
 */
import type { MoleculeDocument, Span } from "@slapgene/core";
import type { SettingsValues, ThemePreference } from "../../../shared/ipc";
import type { DialogSetters } from "../dialog-state";
import type { DocumentStore } from "../document-store";
import type { PaneId, SplitOrientation, WorkspaceLayout } from "../layout";
import type { SearchMode } from "../search-model";
import type { ViewId } from "../shell-state";

/** The dialog and message state a menu action may set. */
interface MenuActionUi extends DialogSetters {
  readonly setEnzymeSetMessage: (message: string | null) => void;
  readonly setEnzymeNames: (names: readonly string[]) => void;
  readonly setPrimerRemoveId: (id: string | null) => void;
  readonly setFeatureRemoveId: (id: string | null) => void;
  readonly setHiddenEnzymes: (names: readonly string[]) => void;
  readonly toggleInfo: () => void;
  /** Open the inline Find bar on the active document in one of its modes. */
  readonly openFind: (mode: SearchMode) => void;
}

/** The shell callbacks a menu action may run. */
interface MenuActionCommands {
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
  /** Persist and apply one View ▸ Appearance choice, through the dialog's paths. */
  readonly chooseAppearance: (preference: ThemePreference) => void;
}

export interface MenuActionDeps {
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
  /** The stored appearance; choosing it again is a no-op. */
  readonly appearance: ThemePreference;
  readonly commands: MenuActionCommands;
  readonly ui: MenuActionUi;
}
