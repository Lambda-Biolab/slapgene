/**
 * The dialog view model.
 *
 * `buildDialogEntries` enumerates the dialogs; this hook supplies the state and
 * callbacks each entry reads and returns the entries in registry order. It is
 * the one place that knows which document, selection, enzyme and settings data a
 * dialog needs, which is why its parameter list is the widest in the shell.
 *
 * The submit closures below (`createDocument` and the three `submit*Edit`) live
 * here because they only adapt a dialog's payload to the
 * store and to the entity selection; they are plain functions recreated on every
 * render, as they were in the component body. The result is deliberately not
 * memoised: `buildDialogEntries` was called inline per render, so a fresh array
 * is the existing behaviour, and a memo with an incomplete dependency list would
 * freeze every dialog's props at its first render.
 */
import type { Feature, MoleculeDocument, Primer, Translation } from "@slapgene/core";

import type {
  CreateDocumentPayload,
  CreateGelDocumentPayload,
  DocumentCreateResponse,
  RecentEntry,
  SettingsValues,
} from "../../shared/ipc";
import type { EnzymeSetImportOutcome } from "./components/EnzymeSetsDialog";
import type { ExportTarget } from "./dialog-state";
import { buildDialogEntries } from "./dialogs/registry";
import type { CloseDialogs, DialogEntry, OpenDialogs } from "./dialogs/registry";
import type {
  DocumentShellSnapshot,
  DocumentStore,
  DocumentSummary,
  FeatureWriteResult,
  PrimerWriteResult,
} from "./document-store";
import type { FeatureEditDraft } from "./feature-edit-model";
import type { PrimerEditDraft } from "./primer-edit-model";
import type { EntityRef } from "./tables";
import type { TranslationEditDraft, TranslationWriteResult } from "./translation-edit-model";
import type { LicenceInventoryState } from "./use-licence-inventory";
import type { ShellInfoState } from "./use-shell-info";

interface DialogEntriesInputs {
  readonly store: DocumentStore;
  readonly snapshot: DocumentShellSnapshot;
  readonly activeDocument: DocumentSummary | null;
  readonly activeDocumentModel: MoleculeDocument | null;
  readonly exportTarget: ExportTarget;
  readonly traceDocuments: readonly MoleculeDocument[];
  readonly shellInfo: ShellInfoState;
  readonly licenceInventory: LicenceInventoryState;
  readonly settings: SettingsValues;
  readonly settingsError: string | null;
  readonly enzymeNames: readonly string[];
  readonly setEnzymeNames: (names: readonly string[]) => void;
  readonly exportEnzymeSet: (fileName: string, text: string) => Promise<string | null>;
  readonly importEnzymeSets: () => Promise<EnzymeSetImportOutcome | null>;
  readonly selectedPrimer: Primer | null;
  readonly removeTarget: Primer | null;
  readonly selectedFeature: Feature | null;
  readonly removeFeatureTarget: Feature | null;
  readonly selectedTranslation: Translation | null;
  readonly setSelectedEntity: (ref: EntityRef) => void;
  readonly setSelectedTranslationId: (id: string | null) => void;
  readonly open: OpenDialogs;
  readonly close: CloseDialogs;
  readonly openGoldenGateSettings?: (() => void) | undefined;
  readonly savePreferences: (values: SettingsValues) => Promise<string | null>;
  readonly createGel: (payload: CreateGelDocumentPayload) => Promise<string | null>;
  readonly chooseSourceFile: () => Promise<string | null>;
  readonly chooseGelFiles: () => Promise<string | null>;
  readonly recent: readonly RecentEntry[];
  readonly openRecentSource: (recentId: string) => Promise<string | null>;
  readonly openDroppedSource: (file: File) => Promise<string | null>;
}

export function useDialogEntries(inputs: DialogEntriesInputs): readonly DialogEntry[] {
  const {
    store,
    snapshot,
    activeDocument,
    activeDocumentModel,
    exportTarget,
    traceDocuments,
    shellInfo,
    licenceInventory,
    settings,
    settingsError,
    enzymeNames,
    setEnzymeNames,
    exportEnzymeSet,
    importEnzymeSets,
    selectedPrimer,
    removeTarget,
    selectedFeature,
    removeFeatureTarget,
    selectedTranslation,
    setSelectedEntity,
    setSelectedTranslationId,
    open,
    close,
    openGoldenGateSettings,
    savePreferences,
    createGel,
    chooseSourceFile,
    chooseGelFiles,
    recent,
    openRecentSource,
    openDroppedSource,
  } = inputs;

  const createDocument = (
    payload: CreateDocumentPayload,
    successMessage?: string,
  ): Promise<DocumentCreateResponse | null> => store.createDocument(payload, successMessage);
  const submitPrimerEdit = (draft: PrimerEditDraft): PrimerWriteResult => {
    const result =
      open.primerEditor === "edit" && selectedPrimer !== null
        ? store.editPrimer(selectedPrimer.id, draft)
        : store.addPrimer(draft);
    if (result.ok) setSelectedEntity({ kind: "primer", id: result.primerId });
    return result;
  };
  const submitFeatureEdit = (draft: FeatureEditDraft): FeatureWriteResult => {
    const result =
      open.featureEditor === "edit" && selectedFeature !== null
        ? store.editFeature(selectedFeature.id, draft)
        : store.addFeature(draft);
    if (result.ok) setSelectedEntity({ kind: "feature", id: result.featureId });
    return result;
  };
  const submitTranslationEdit = (draft: TranslationEditDraft): TranslationWriteResult => {
    const result =
      open.translationEditor === "edit" && selectedTranslation !== null
        ? store.editTranslation(selectedTranslation.id, draft)
        : store.addTranslation(draft);
    if (result.ok) setSelectedTranslationId(result.translationId);
    return result;
  };

  return buildDialogEntries({
    store,
    snapshot,
    activeDocument,
    activeDocumentModel,
    exportTarget,
    traceDocuments,
    openDocuments: traceDocuments,
    createGel,
    chooseSourceFile,
    chooseGelFiles,
    recent,
    openRecentSource,
    openDroppedSource,
    shellInfo,
    licenceInventory,
    settings,
    settingsError,
    enzymeNames,
    onEnzymeSelectionChange: setEnzymeNames,
    exportEnzymeSet,
    importEnzymeSets,
    selectedPrimer,
    removeTarget,
    selectedFeature,
    removeFeatureTarget,
    selectedTranslation,
    open,
    close,
    openGoldenGateSettings,
    savePreferences,
    createDocument,
    submitPrimerEdit,
    submitFeatureEdit,
    submitTranslationEdit,
  });
}
