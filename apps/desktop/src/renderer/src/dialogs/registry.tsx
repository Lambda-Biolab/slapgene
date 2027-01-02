/**
 * Dialog registry.
 *
 * `use-dialog-state.ts` keeps the dialog state, `App.tsx` keeps the command
 * handlers and the shortcuts, and this module owns the enumeration of dialogs,
 * so a feature slice that adds or changes a dialog edits one list instead of the
 * app shell. Every entry carries its id, the element to render and the close
 * handler its dialog calls, and `DialogRegistry` renders exactly the entries
 * that are currently open.
 *
 * This is a structural move: each dialog keeps the props and behaviour it had
 * when it was mounted inline in `App.tsx`.
 */
import { Fragment, type JSX, type ReactElement } from "react";
import type { Feature, MoleculeDocument, Primer, Translation } from "@slapgene/core";
import { AboutDialog, type AboutTab } from "../components/AboutDialog";
import { AlignTwoDialog } from "../components/AlignTwoDialog";
import { AnnotationGestureRefusalDialog } from "../components/AnnotationGestureRefusalDialog";
import { AssemblyDialog } from "../components/assembly/AssemblyDialog";
import { BatchDialog } from "../components/BatchDialog";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CoordinateDialog } from "../components/CoordinateDialog";
import { CodonOptimisationDialog } from "../components/CodonOptimisationDialog";
import { CloseDocumentDialog } from "../components/CloseDocumentDialog";
import { CodonUsageDialog } from "../components/CodonUsageDialog";
import { ContigDialog } from "../components/ContigDialog";
import { CrisprGuideDialog } from "../components/CrisprGuideDialog";
import { DnaCalculationsDialog } from "../components/DnaCalculationsDialog";
import { DeleteFragmentDialog } from "../components/DeleteFragmentDialog";
import { DigestDialog } from "../components/DigestDialog";
import { EditDnaEndsDialog } from "../components/EditDnaEndsDialog";
import { EnzymePickerDialog } from "../components/EnzymePickerDialog";
import { EnzymeSetsDialog, type EnzymeSetImportOutcome } from "../components/EnzymeSetsDialog";
import { ExportDialog } from "../components/ExportDialog";
import { FeatureColorDialog } from "../components/FeatureColorDialog";
import { FeatureEditDialog } from "../components/FeatureEditDialog";
import { FeatureExportDialog } from "../components/FeatureExportDialog";
import { GelCreateDialog } from "../components/GelCreateDialog";
import { GoldenGateSettingsDialog } from "../components/GoldenGateSettingsDialog";
import { InsertLigationDialog } from "../components/InsertLigationDialog";
import { MethylationDialog } from "../components/MethylationDialog";
import { NewDocumentDialog } from "../components/NewDocumentDialog";
import { NewFromSelectionDialog } from "../components/NewFromSelectionDialog";
import { OrfDialog } from "../components/OrfDialog";
import { MutagenesisDialog } from "../components/MutagenesisDialog";
import { PcrDialog } from "../components/PcrDialog";
import { PhysicalCloningDialog } from "../components/physical-cloning/PhysicalCloningDialog";
import { GatewayDialog } from "../components/gateway/GatewayDialog";
import { PreferencesDialog } from "../components/PreferencesDialog";
import { PrimerColorDialog } from "../components/PrimerColorDialog";
import { HybridizationParametersDialog } from "../components/HybridizationParametersDialog";
import { PrimerDatabaseDialog } from "../components/PrimerDatabaseDialog";
import { PrimerDesignDialog } from "../components/PrimerDesignDialog";
import { PrimerEditDialog } from "../components/PrimerEditDialog";
import { ProteinPropertiesDialog } from "../components/ProteinPropertiesDialog";
import { RecordChooserDialog } from "../components/RecordChooserDialog";
import { RecoveryDialog } from "../components/RecoveryDialog";
import { ReverseTranslateDialog } from "../components/ReverseTranslateDialog";
import { RnaFoldDialog } from "../components/RnaFoldDialog";
import { SetTopologyDialog } from "../components/SetTopologyDialog";
import { SilentSiteDialog } from "../components/SilentSiteDialog";
import { TraceDialog } from "../components/TraceDialog";
import { TranslationEditDialog } from "../components/TranslationEditDialog";
import type {
  DocumentShellSnapshot,
  DocumentStore,
  DocumentSummary,
  FeatureWriteResult,
  PendingCloseDocument,
  PrimerWriteResult,
} from "../document-store";
import type { FeatureEditDraft } from "../feature-edit-model";
import type { TranslationEditDraft, TranslationWriteResult } from "../translation-edit-model";
import type { AssemblyEntry, AssemblyMode } from "../assembly-model";
import type { PrimerEditDraft } from "../primer-edit-model";
import type { PcrMode } from "../pcr-model";
import type { PhysicalCloningMode } from "../physical-cloning-model";
import type { GatewayCommand } from "../gateway-model";
import type { LicenceInventoryState } from "../use-licence-inventory";
import type { ShellInfoState } from "../use-shell-info";
import type {
  BatchPlanPayload,
  CreateDocumentPayload,
  CreateGelDocumentPayload,
  DocumentCreateResponse,
  RecentEntry,
  RecordInspectionSuccess,
  RecoveryEntry,
  SettingsValues,
} from "../../../shared/ipc";
import {
  effectiveHybridizationPolicy,
  hybridizationPolicyEquals,
  hybridizationSettingsWithPolicy,
} from "../../../shared/ipc";

export interface DialogEntry {
  /** Stable identity of the dialog, not rendered into the document. */
  readonly id: string;
  readonly element: ReactElement;
  /** The close path the entry's dialog calls; carried so the registry is the one place that names a dialog's identity and its close. */
  readonly onClose: () => void;
}

/** Which dialogs are open. Owned by `use-dialog-state.ts`; read here to build the entries. */
export interface OpenDialogs {
  readonly fileDialog: "export" | "batch" | "new-document" | "new-from-selection" | null;
  /** A dirty document waiting for Save, Don't Save, Close with Recovery, or Cancel. */
  readonly closeRequest: PendingCloseDocument | null;
  /** Startup recovery entries while the recovery modal is open; null when closed. */
  readonly recovery: readonly RecoveryEntry[] | null;
  /** A multi-record file waiting for the user's record choice; null when closed. */
  readonly records: RecordInspectionSuccess | null;
  readonly primerDatabase: boolean;
  readonly preferences: boolean;
  readonly goldenGateSettings: boolean;
  readonly gel: boolean;
  readonly enzymePicker: boolean;
  readonly enzymeSets: boolean;
  readonly digest: boolean;
  /** Delete Restriction Fragment; optional until the shell owns the state. */
  readonly deleteFragment?: boolean;
  /** Insert Fragment or Linear Ligation; null/absent when closed. */
  readonly insertLigation?: "insert-fragment" | "linear-ligation" | null;
  /** The shared Go To / Select Range prompt; null when closed. */
  readonly coordinateDialog?: "go-to" | "select-range" | null;
  readonly methylation: boolean;
  readonly dnaEnds: boolean;
  readonly rnaFold: boolean;
  readonly dnaCalculations: boolean;
  readonly proteinProperties: boolean;
  readonly topology: boolean;
  readonly orf: boolean;
  /** Codon Usage; optional until the shell owns the state. */
  readonly codonUsage?: boolean;
  /** Codon Optimisation; optional until the shell owns the state. */
  readonly codonOptimisation?: boolean;
  /** Silent Site Editing; optional until the shell owns the state. */
  readonly silentSite?: boolean;
  /** Reverse Translate; optional until the shell owns the state. */
  readonly reverseTranslate?: boolean;
  readonly crispr: boolean;
  readonly pcrPrimer: boolean;
  /** The PCR dialog's starting mode; null when the dialog is closed. */
  readonly pcr: PcrMode | null;
  readonly mutagenesis: boolean;
  /** The assembly dialog's mode, fixed by the menu entry; null when closed. */
  readonly assembly: AssemblyMode | null;
  /**
   * Which Actions entry opened the assembly dialog; absent means the
   * single-insert entry, and the Golden Gate multi entry starts on Fragments.
   */
  readonly assemblyEntry?: AssemblyEntry;
  /** The one physical-end cloning dialog mode; null when closed. */
  readonly physicalCloningMode: PhysicalCloningMode | null;
  /** The one Gateway cloning dialog command; null when closed. */
  readonly gatewayCommand: GatewayCommand | null;
  readonly primerEditor: "add" | "edit" | null;
  /** The Top/Bottom strand prompt for Add Primer over a range selection. */
  readonly primerSelection: boolean;
  readonly primerColor: boolean;
  readonly hybridizationParameters: boolean;
  readonly featureEditor: "add" | "edit" | null;
  readonly featureColor: boolean;
  readonly translationEditor: "add" | "edit" | null;
  readonly featureExport: boolean;
  /** A named refusal for an edit gesture the shell cannot honour. */
  readonly annotationRefusal: { readonly title: string; readonly message: string } | null;
  readonly trace: boolean;
  readonly contig: boolean;
  readonly alignTwo: boolean;
  readonly aboutTab: AboutTab | null;
}

/** The close handler for each dialog `App.tsx` owns the state for. */
export interface CloseDialogs {
  readonly fileDialog: () => void;
  readonly closeRequest: () => void;
  readonly recovery: () => void;
  readonly records: () => void;
  readonly primerDatabase: () => void;
  readonly preferences: () => void;
  readonly goldenGateSettings: () => void;
  readonly gel: () => void;
  readonly enzymePicker: () => void;
  readonly enzymeSets: () => void;
  readonly digest: () => void;
  /** Present once the shell owns the Delete Restriction Fragment state. */
  readonly deleteFragment?: () => void;
  /** Present once the shell owns the Insert Fragment / Linear Ligation state. */
  readonly insertLigation?: () => void;
  /** Present once the shell owns the Go To / Select Range state. */
  readonly coordinateDialog?: () => void;
  readonly methylation: () => void;
  readonly dnaEnds: () => void;
  readonly rnaFold: () => void;
  readonly dnaCalculations: () => void;
  readonly proteinProperties: () => void;
  readonly topology: () => void;
  readonly orf: () => void;
  /** Present once the shell owns the Codon Usage state. */
  readonly codonUsage?: () => void;
  /** Present once the shell owns the Codon Optimisation state. */
  readonly codonOptimisation?: () => void;
  /** Present once the shell owns the Silent Site Editing state. */
  readonly silentSite?: () => void;
  /** Present once the shell owns the Reverse Translate state. */
  readonly reverseTranslate?: () => void;
  readonly crispr: () => void;
  readonly pcrPrimer: () => void;
  readonly pcr: () => void;
  readonly mutagenesis: () => void;
  readonly assembly: () => void;
  readonly physicalCloningMode: () => void;
  readonly gatewayCommand: () => void;
  readonly primerEditor: () => void;
  readonly primerSelection: () => void;
  readonly primerColor: () => void;
  readonly hybridizationParameters: () => void;
  readonly primerRemoval: () => void;
  readonly featureEditor: () => void;
  readonly featureColor: () => void;
  readonly featureExport: () => void;
  readonly featureRemoval: () => void;
  readonly translationEditor: () => void;
  readonly annotationRefusal: () => void;
  readonly trace: () => void;
  readonly contig: () => void;
  readonly alignTwo: () => void;
  readonly about: () => void;
}

export interface DialogContext {
  readonly store: DocumentStore;
  readonly snapshot: DocumentShellSnapshot;
  /** The active document descriptor (name, dirty, undo availability). */
  readonly activeDocument: DocumentSummary | null;
  readonly activeDocumentModel: MoleculeDocument | null;
  /** A menu command opens the export chooser on a specific target. */
  readonly exportTarget: "document" | "selection";
  /** The Find mode the shell opened the bar in; null when it is closed. */
  readonly traceDocuments: readonly MoleculeDocument[];
  readonly shellInfo: ShellInfoState;
  readonly licenceInventory: LicenceInventoryState;
  readonly settings: SettingsValues;
  readonly settingsError: string | null;
  /** Session enzyme selection shared by the picker, view and digest dialog. */
  readonly enzymeNames: readonly string[];
  readonly onEnzymeSelectionChange: (names: readonly string[]) => void;
  /** The Primers table row the Edit/Remove/Color dialogs act on. */
  readonly selectedPrimer: Primer | null;
  /** The primer the removal confirmation names. */
  readonly removeTarget: Primer | null;
  /** The Features table row the Edit/Color dialogs act on. */
  readonly selectedFeature: Feature | null;
  /** The translation Edit/Remove act on. */
  readonly selectedTranslation: Translation | null;
  /** The feature the removal confirmation names. */
  readonly removeFeatureTarget: Feature | null;
  readonly open: OpenDialogs;
  readonly close: CloseDialogs;
  readonly openGoldenGateSettings?: (() => void) | undefined;
  readonly savePreferences: (values: SettingsValues) => Promise<string | null>;
  readonly exportEnzymeSet: (fileName: string, text: string) => Promise<string | null>;
  readonly importEnzymeSets: () => Promise<EnzymeSetImportOutcome | null>;
  /** Submits the Add/Edit primer draft and returns the store's result. */
  readonly submitPrimerEdit: (draft: PrimerEditDraft) => PrimerWriteResult;
  /** Submits the Add/Edit feature draft and returns the store's result. */
  readonly submitFeatureEdit: (draft: FeatureEditDraft) => FeatureWriteResult;
  /** Submits the Add/Edit translation draft and returns the store's result. */
  readonly submitTranslationEdit: (draft: TranslationEditDraft) => TranslationWriteResult;
  /** Creates a document through the main-process create channel. */
  readonly createDocument: (
    payload: CreateDocumentPayload,
    successMessage?: string,
  ) => Promise<DocumentCreateResponse | null>;
  /** Every open molecule document, used as the gel creation source list. */
  readonly openDocuments: readonly MoleculeDocument[];
  /**
   * Opens the shell's file picker for a gel lane source and resolves the opened
   * document id; a cancelled picker (or a closed multi-record chooser) resolves
   * null. The gel lane and the assembly wizard's source port share this path.
   */
  readonly chooseSourceFile: () => Promise<string | null>;
  /**
   * Opens the shell's file picker for gel creation and resolves the opened
   * document id, or null. Unlike a single-source lane, a multi-record file's
   * records stay candidates in the dialog instead of the first one being taken.
   */
  readonly chooseGelFiles: () => Promise<string | null>;
  /** The store's recent-file list, in store order. */
  readonly recent: readonly RecentEntry[];
  /**
   * Opens one recent entry through the store's ordinary open path and resolves
   * the opened document id, or null when the open was refused or cancelled.
   */
  readonly openRecentSource: (recentId: string) => Promise<string | null>;
  /** Opens one OS-dropped file as a source and resolves its document id. */
  readonly openDroppedSource: (file: File) => Promise<string | null>;
  /** Creates a gel document and returns null, or a refusal message. */
  readonly createGel: (payload: CreateGelDocumentPayload) => Promise<string | null>;
}

function gatewayDialogSuspended(open: OpenDialogs): boolean {
  return (
    open.records !== null ||
    open.goldenGateSettings ||
    open.digest ||
    open.physicalCloningMode !== null
  );
}

export function buildDialogEntries(context: DialogContext): readonly DialogEntry[] {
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
    onEnzymeSelectionChange,
    selectedPrimer,
    removeTarget,
    selectedFeature,
    removeFeatureTarget,
    selectedTranslation,
    open,
    close,
    openGoldenGateSettings,
    savePreferences,
    exportEnzymeSet,
    importEnzymeSets,
    submitPrimerEdit,
    submitFeatureEdit,
    submitTranslationEdit,
    createDocument,
    openDocuments,
    chooseSourceFile,
    chooseGelFiles,
    recent,
    openRecentSource,
    openDroppedSource,
    createGel,
  } = context;
  const entries: DialogEntry[] = [];
  const pushFileEntries = (): void => {
    if (open.fileDialog === "export") {
      entries.push({
        id: "export",
        onClose: close.fileDialog,
        element: (
          <ExportDialog
            busy={snapshot.busy}
            onClose={close.fileDialog}
            onExport={(formatId) => store.exportActive(formatId)}
            documentModel={activeDocumentModel}
            spans={snapshot.selection.spans}
            onExportSelection={(formatId) => store.exportSelection(formatId)}
            initialTarget={exportTarget}
          />
        ),
      });
    }
    if (open.fileDialog === "new-document") {
      entries.push({
        id: "new-document",
        onClose: close.fileDialog,
        element: (
          <NewDocumentDialog
            busy={snapshot.busy}
            onCreate={createDocument}
            onClose={close.fileDialog}
          />
        ),
      });
    }
    if (open.fileDialog === "new-from-selection") {
      entries.push({
        id: "new-from-selection",
        onClose: close.fileDialog,
        element: (
          <NewFromSelectionDialog
            document={activeDocumentModel}
            spans={snapshot.selection.spans}
            busy={snapshot.busy}
            onCreate={createDocument}
            onClose={close.fileDialog}
          />
        ),
      });
    }
    if (open.records !== null) {
      entries.push({
        id: "record-chooser",
        onClose: close.records,
        element: (
          <RecordChooserDialog
            inspection={open.records}
            busy={snapshot.busy}
            onOpen={(indices) => {
              void store.openSelectedRecords(indices);
            }}
            onClose={close.records}
          />
        ),
      });
    }
    if (open.fileDialog === "batch") {
      entries.push({
        id: "batch-convert",
        onClose: close.fileDialog,
        element: (
          <BatchDialog
            busy={snapshot.busy}
            onClose={close.fileDialog}
            onPlan={(payload: BatchPlanPayload) => store.planBatch(payload)}
            onRun={(batchId) => store.runBatch({ batchId })}
            onPlanHistoryTrim={(payload) => store.planBatchHistoryTrim(payload)}
            onSaveSelectedHistoryTrim={(payload) => store.saveSelectedBatchHistoryTrim(payload)}
          />
        ),
      });
    }
  };
  const pushLibraryEntries = (): void => {
    if (open.primerDatabase) {
      entries.push({
        id: "primer-database",
        onClose: close.primerDatabase,
        element: (
          <PrimerDatabaseDialog
            busy={snapshot.busy}
            documentOpen={activeDocument !== null}
            onClose={close.primerDatabase}
            list={() => store.listPrimerLibrary()}
            add={(payload) => store.addLibraryPrimer(payload)}
            update={(payload) => store.updateLibraryPrimer(payload)}
            remove={(payload) => store.removeLibraryPrimer(payload)}
            importFromDocument={() => store.importPrimersFromDocument()}
            importCsv={() => store.importPrimerLibraryCsv()}
            exportCsv={() => store.exportPrimerLibraryCsv()}
            insertPrimer={(entry) => store.insertLibraryPrimer(entry)}
          />
        ),
      });
    }
    if (open.preferences) {
      entries.push({
        id: "preferences",
        onClose: close.preferences,
        element: (
          <PreferencesDialog
            settings={settings}
            settingsError={settingsError}
            onSave={savePreferences}
            onClose={close.preferences}
          />
        ),
      });
    }
    if (open.goldenGateSettings) {
      entries.push({
        id: "golden-gate-settings",
        onClose: close.goldenGateSettings,
        element: (
          <GoldenGateSettingsDialog
            settings={settings.goldenGate}
            onSave={(goldenGate) =>
              // Reason: the Golden Gate group rides along with the stored
              // settings so saving it cannot reset another preference group.
              savePreferences({ ...settings, goldenGate })
            }
            onClose={close.goldenGateSettings}
          />
        ),
      });
    }
    if (open.gel) {
      entries.push({
        id: "gel",
        onClose: close.gel,
        element: (
          <GelCreateDialog
            documents={openDocuments}
            onCreate={createGel}
            onChooseFiles={chooseGelFiles}
            suspended={open.records !== null}
            onClose={close.gel}
          />
        ),
      });
    }
  };
  const pushCloningEntries = (): void => {
    if (open.deleteFragment === true && close.deleteFragment !== undefined) {
      const closeDeleteFragment = close.deleteFragment;
      entries.push({
        id: "delete-fragment",
        onClose: closeDeleteFragment,
        element: (
          <DeleteFragmentDialog
            document={activeDocumentModel}
            enzymeNames={enzymeNames}
            busy={snapshot.busy}
            onCreate={createDocument}
            onClose={closeDeleteFragment}
          />
        ),
      });
    }
    if (
      open.insertLigation !== undefined &&
      open.insertLigation !== null &&
      close.insertLigation !== undefined
    ) {
      const closeInsertLigation = close.insertLigation;
      entries.push({
        id: "insert-ligation",
        onClose: closeInsertLigation,
        element: (
          <InsertLigationDialog
            mode={open.insertLigation}
            document={activeDocumentModel}
            documents={openDocuments}
            enzymeNames={enzymeNames}
            busy={snapshot.busy}
            onCreate={createDocument}
            onClose={closeInsertLigation}
          />
        ),
      });
    }
    if (open.enzymePicker) {
      entries.push({
        id: "enzyme-picker",
        onClose: close.enzymePicker,
        element: (
          <EnzymePickerDialog
            selected={enzymeNames}
            onChange={onEnzymeSelectionChange}
            savedSets={settings.enzymeSets.userSets}
            onSaveSets={(sets) => savePreferences({ ...settings, enzymeSets: { userSets: sets } })}
            onClose={close.enzymePicker}
          />
        ),
      });
    }
    if (open.enzymeSets) {
      entries.push({
        id: "enzyme-sets",
        onClose: close.enzymeSets,
        element: (
          <EnzymeSetsDialog
            selected={enzymeNames}
            savedSets={settings.enzymeSets.userSets}
            onSaveSets={(sets) => savePreferences({ ...settings, enzymeSets: { userSets: sets } })}
            onApplySet={onEnzymeSelectionChange}
            onExportSet={exportEnzymeSet}
            onImportSets={importEnzymeSets}
            onClose={close.enzymeSets}
          />
        ),
      });
    }
  };
  const pushCoordinateEntries = (): void => {
    if (
      open.coordinateDialog === undefined ||
      open.coordinateDialog === null ||
      close.coordinateDialog === undefined
    ) {
      return;
    }
    const coordinateDialog = open.coordinateDialog;
    const closeCoordinateDialog = close.coordinateDialog;
    entries.push({
      id: "coordinate",
      onClose: closeCoordinateDialog,
      element: (
        <CoordinateDialog
          mode={coordinateDialog}
          document={activeDocumentModel}
          onGoTo={(position) => store.goToPosition(position)}
          onSelectRange={(spans) => store.selectRangeSpans(spans)}
          onClose={closeCoordinateDialog}
        />
      ),
    });
  };
  const pushDigestEntries = (): void => {
    if (open.digest) {
      entries.push({
        id: "digest-fragments",
        onClose: close.digest,
        element: (
          <DigestDialog
            document={activeDocumentModel}
            enzymeNames={enzymeNames}
            busy={snapshot.busy}
            onCreate={createDocument}
            onClose={close.digest}
          />
        ),
      });
    }
    if (open.methylation) {
      entries.push({
        id: "methylation",
        onClose: close.methylation,
        element: (
          <MethylationDialog
            document={activeDocumentModel}
            busy={snapshot.busy}
            onSubmit={(flags) => store.setMethylation(flags)}
            onClose={close.methylation}
          />
        ),
      });
    }
    if (open.dnaEnds) {
      entries.push({
        id: "dna-ends",
        onClose: close.dnaEnds,
        element: (
          <EditDnaEndsDialog
            document={activeDocumentModel}
            busy={snapshot.busy}
            onSubmit={(draft) => store.editDnaEnds(draft)}
            onClose={close.dnaEnds}
          />
        ),
      });
    }
  };
  const pushAnalysisEntries = (): void => {
    if (open.rnaFold) {
      entries.push({
        id: "rna-fold",
        onClose: close.rnaFold,
        element: (
          <RnaFoldDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            onClose={close.rnaFold}
          />
        ),
      });
    }
    if (open.dnaCalculations) {
      entries.push({
        id: "dna-calculations",
        onClose: close.dnaCalculations,
        element: (
          <DnaCalculationsDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            onClose={close.dnaCalculations}
          />
        ),
      });
    }
    if (open.proteinProperties) {
      entries.push({
        id: "protein-properties",
        onClose: close.proteinProperties,
        element: (
          <ProteinPropertiesDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            onClose={close.proteinProperties}
          />
        ),
      });
    }
    if (open.topology) {
      entries.push({
        id: "set-topology",
        onClose: close.topology,
        element: (
          <SetTopologyDialog
            document={activeDocumentModel}
            onSubmit={(choice) => store.setTopology(choice)}
            onClose={close.topology}
          />
        ),
      });
    }
    if (open.orf) {
      entries.push({
        id: "orf-finder",
        onClose: close.orf,
        element: (
          <OrfDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            onSelect={(span) => {
              store.selectSpans([span]);
            }}
            onClose={close.orf}
          />
        ),
      });
    }
  };
  const pushCodonEntries = (): void => {
    if (open.codonUsage === true && close.codonUsage !== undefined) {
      const closeCodonUsage = close.codonUsage;
      entries.push({
        id: "codon-usage",
        onClose: closeCodonUsage,
        element: (
          <CodonUsageDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            onClose={closeCodonUsage}
          />
        ),
      });
    }
    if (open.codonOptimisation === true && close.codonOptimisation !== undefined) {
      const closeCodonOptimisation = close.codonOptimisation;
      entries.push({
        id: "codon-optimisation",
        onClose: closeCodonOptimisation,
        element: (
          <CodonOptimisationDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            store={store}
            onClose={closeCodonOptimisation}
          />
        ),
      });
    }
    if (open.silentSite === true && close.silentSite !== undefined) {
      const closeSilentSite = close.silentSite;
      entries.push({
        id: "silent-site",
        onClose: closeSilentSite,
        element: (
          <SilentSiteDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            store={store}
            onClose={closeSilentSite}
          />
        ),
      });
    }
    if (open.reverseTranslate === true && close.reverseTranslate !== undefined) {
      const closeReverseTranslate = close.reverseTranslate;
      entries.push({
        id: "reverse-translate",
        onClose: closeReverseTranslate,
        element: (
          <ReverseTranslateDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            caret={snapshot.selection.caret}
            busy={snapshot.busy}
            store={store}
            onCreate={createDocument}
            onClose={closeReverseTranslate}
          />
        ),
      });
    }
  };
  const pushGuideEntries = (): void => {
    if (open.crispr) {
      entries.push({
        id: "crispr-guides",
        onClose: close.crispr,
        element: (
          <CrisprGuideDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            onSelect={(span) => {
              store.selectSpans([span]);
            }}
            busy={snapshot.busy}
            onExport={(plan) => {
              void store.exportGuideTsv(plan);
            }}
            onClose={close.crispr}
          />
        ),
      });
    }
    if (open.pcrPrimer) {
      entries.push({
        id: "pcr-primers",
        onClose: close.pcrPrimer,
        element: (
          <PrimerDesignDialog
            document={activeDocumentModel}
            selection={snapshot.selection.spans}
            onAdd={(pair) => store.addDesignedPrimerPair(pair)}
            onUndo={() => store.undo()}
            onClose={close.pcrPrimer}
          />
        ),
      });
    }
    if (open.pcr !== null) {
      const pcrMode = open.pcr;
      entries.push({
        id: "pcr",
        onClose: close.pcr,
        // `traceDocuments` is the open-document set, read once per render; the
        // dialog keeps the DNA documents as fragment templates.
        element: (
          <PcrDialog
            documents={traceDocuments}
            activeDocument={activeDocumentModel}
            initialMode={pcrMode}
            busy={snapshot.busy}
            onCreate={createDocument}
            onClose={close.pcr}
          />
        ),
      });
    }
    if (open.mutagenesis) {
      entries.push({
        id: "mutagenesis",
        onClose: close.mutagenesis,
        element: (
          <MutagenesisDialog
            document={activeDocumentModel}
            busy={snapshot.busy}
            onCreate={createDocument}
            onClose={close.mutagenesis}
          />
        ),
      });
    }
    if (open.physicalCloningMode !== null) {
      const physicalCloningMode = open.physicalCloningMode;
      entries.push({
        id: "physical-cloning",
        onClose: close.physicalCloningMode,
        element: (
          <PhysicalCloningDialog
            key={physicalCloningMode}
            mode={physicalCloningMode}
            documents={traceDocuments}
            activeDocument={activeDocumentModel}
            busy={snapshot.busy}
            recent={recent}
            onOpenRecent={openRecentSource}
            onSelectFile={chooseSourceFile}
            onDropSource={openDroppedSource}
            suspended={open.records !== null}
            onCreate={createDocument}
            onClose={close.physicalCloningMode}
          />
        ),
      });
    }
    if (open.gatewayCommand !== null) {
      const gatewayCommand = open.gatewayCommand;
      entries.push({
        id: "gateway",
        onClose: close.gatewayCommand,
        element: (
          <GatewayDialog
            key={`${gatewayCommand.mode}:${String(gatewayCommand.arity)}`}
            command={gatewayCommand}
            documents={traceDocuments}
            activeDocument={activeDocumentModel}
            selection={snapshot.selection.spans}
            caret={snapshot.selection.caret}
            busy={snapshot.busy}
            recent={recent}
            onOpenRecent={openRecentSource}
            onSelectFile={chooseSourceFile}
            onDropSource={openDroppedSource}
            suspended={gatewayDialogSuspended(open)}
            onCreate={createDocument}
            onClose={close.gatewayCommand}
          />
        ),
      });
    }
    if (open.assembly !== null) {
      const assemblyMode = open.assembly;
      entries.push({
        id: "assembly",
        onClose: close.assembly,
        // `traceDocuments` is the open-document set, read once per render; the
        // dialog offers every DNA document as a fragment, the active one first.
        element: (
          <AssemblyDialog
            documents={traceDocuments}
            activeDocument={activeDocumentModel}
            selection={snapshot.selection.spans}
            caret={snapshot.selection.caret}
            mode={assemblyMode}
            entry={open.assemblyEntry ?? "single"}
            busy={snapshot.busy}
            recent={recent}
            onOpenRecent={openRecentSource}
            onSelectFile={chooseSourceFile}
            onDropSource={openDroppedSource}
            suspended={open.records !== null || open.goldenGateSettings}
            assemblySettings={settings.assembly}
            goldenGateSettings={settings.goldenGate}
            onOpenGoldenGateSettings={openGoldenGateSettings}
            onSaveAssemblyDefaults={(assembly) =>
              // Reason: the assembly group rides along with the stored settings
              // so a save from a successful Assemble cannot reset another group.
              savePreferences({ ...settings, assembly })
            }
            onCreate={createDocument}
            onClose={close.assembly}
          />
        ),
      });
    }
  };
  const pushPrimerEditorEntry = (): void => {
    if (open.primerEditor !== null) {
      const editor = open.primerEditor;
      if (editor === "add" || selectedPrimer !== null) {
        entries.push({
          id: "primer-edit",
          onClose: close.primerEditor,
          element: (
            <PrimerEditDialog
              mode={editor}
              document={activeDocumentModel}
              primer={editor === "edit" ? selectedPrimer : null}
              spans={snapshot.selection.spans}
              policy={
                activeDocument?.hybridizationPolicy ??
                (activeDocumentModel === null
                  ? settings.hybridization.smallTemplatePolicy
                  : effectiveHybridizationPolicy(
                      settings.hybridization,
                      activeDocumentModel.residues.length,
                    ))
              }
              onPolicyUsed={(used) => {
                if (activeDocumentModel === null) return;
                // Reason: a document override is the explicit control in
                // Hybridization Parameters; an edit in this dialog must not
                // silently shadow or replace it.
                if (activeDocument?.hybridizationPolicy != null) return;
                const length = activeDocumentModel.residues.length;
                const current = effectiveHybridizationPolicy(settings.hybridization, length);
                // Reason: only a changed policy is a settings write; an
                // unchanged one must not add a revision-like side effect.
                if (hybridizationPolicyEquals(used, current)) return;
                // Reason: the primer command already succeeded, so a refused
                // settings save leaves the stored policy in force rather than
                // pretending the primer write failed.
                void savePreferences({
                  ...settings,
                  hybridization: hybridizationSettingsWithPolicy(
                    settings.hybridization,
                    length,
                    used,
                  ),
                });
              }}
              selectionPrompt={open.primerSelection}
              onDismissSelection={close.primerSelection}
              onSubmit={submitPrimerEdit}
              onClose={close.primerEditor}
            />
          ),
        });
      }
    }
  };
  const pushHybridizationParametersEntry = (): void => {
    if (!open.hybridizationParameters || activeDocument === null || activeDocumentModel === null) {
      return;
    }
    const length = activeDocumentModel.residues.length;
    entries.push({
      id: "hybridization-parameters",
      onClose: close.hybridizationParameters,
      element: (
        <HybridizationParametersDialog
          documentLength={length}
          formatId={activeDocument.formatId}
          defaultPolicy={effectiveHybridizationPolicy(settings.hybridization, length)}
          override={activeDocument.hybridizationPolicy}
          onSave={async (policy) => {
            const response = await store.setDocumentHybridization(policy);
            if (response === null) return "The hybridization policy could not be saved.";
            return response.ok ? null : response.message;
          }}
          onClose={close.hybridizationParameters}
        />
      ),
    });
  };
  const pushPrimerColorEntries = (): void => {
    if (open.primerColor && selectedPrimer !== null) {
      const primer = selectedPrimer;
      entries.push({
        id: "primer-color",
        onClose: close.primerColor,
        element: (
          <PrimerColorDialog
            primer={primer}
            onSubmit={(color) => store.setPrimerColor(primer.id, color)}
            onClose={close.primerColor}
          />
        ),
      });
    }
    if (removeTarget !== null) {
      const target = removeTarget;
      entries.push({
        id: "primer-remove",
        onClose: close.primerRemoval,
        element: (
          <ConfirmDialog
            title="Remove Primer"
            message={`Remove ${target.name} (${String(
              target.sequence.length,
            )} bases) from ${activeDocument?.name ?? "the document"}? One undo restores it; History records the removal.`}
            confirmLabel="Remove primer"
            testId="primer-remove-dialog"
            onConfirm={() => store.removePrimer(target.id)}
            onClose={close.primerRemoval}
          />
        ),
      });
    }
  };
  const pushFeatureEditorEntry = (): void => {
    if (open.featureEditor !== null) {
      const editor = open.featureEditor;
      if (editor === "add" || selectedFeature !== null) {
        entries.push({
          id: "feature-edit",
          onClose: close.featureEditor,
          element: (
            <FeatureEditDialog
              mode={editor}
              document={activeDocumentModel}
              feature={editor === "edit" ? selectedFeature : null}
              selection={snapshot.selection.spans}
              onSubmit={submitFeatureEdit}
              onClose={close.featureEditor}
            />
          ),
        });
      }
    }
  };
  const pushTranslationEditorEntry = (): void => {
    if (open.translationEditor !== null) {
      const editor = open.translationEditor;
      if (editor === "add" || selectedTranslation !== null) {
        entries.push({
          id: "translation-edit",
          onClose: close.translationEditor,
          element: (
            <TranslationEditDialog
              mode={editor}
              document={activeDocumentModel}
              translation={editor === "edit" ? selectedTranslation : null}
              selection={snapshot.selection.spans}
              onSubmit={submitTranslationEdit}
              onRemove={(translationId) => store.removeTranslation(translationId)}
              onClose={close.translationEditor}
            />
          ),
        });
      }
    }
    if (open.featureColor && selectedFeature !== null) {
      const feature = selectedFeature;
      entries.push({
        id: "feature-color",
        onClose: close.featureColor,
        element: (
          <FeatureColorDialog
            feature={feature}
            onSubmit={(color) => store.setFeatureColor(feature.id, color)}
            onClose={close.featureColor}
          />
        ),
      });
    }
  };
  const pushFeatureViewEntries = (): void => {
    if (open.featureExport) {
      entries.push({
        id: "feature-export",
        onClose: close.featureExport,
        element: (
          <FeatureExportDialog
            document={activeDocumentModel}
            busy={snapshot.busy}
            onExport={(selection) => {
              void store.exportFeatureData(selection);
            }}
            onClose={close.featureExport}
          />
        ),
      });
    }
    if (open.annotationRefusal !== null) {
      const refusal = open.annotationRefusal;
      entries.push({
        id: "annotation-refusal",
        onClose: close.annotationRefusal,
        element: (
          <AnnotationGestureRefusalDialog
            title={refusal.title}
            message={refusal.message}
            onClose={close.annotationRefusal}
          />
        ),
      });
    }
    if (removeFeatureTarget !== null) {
      const target = removeFeatureTarget;
      entries.push({
        id: "feature-remove",
        onClose: close.featureRemoval,
        element: (
          <ConfirmDialog
            title="Remove Feature"
            message={`Remove ${target.name} (${target.type}) from ${
              activeDocument?.name ?? "the document"
            }? One undo restores it; History records the removal.`}
            confirmLabel="Remove feature"
            testId="feature-remove-dialog"
            onConfirm={() => store.removeFeature(target.id)}
            onClose={close.featureRemoval}
          />
        ),
      });
    }
    if (open.contig) {
      entries.push({
        id: "contig",
        onClose: close.contig,
        element: (
          <ContigDialog
            reference={activeDocumentModel}
            onImport={() => store.importTrace()}
            onClose={close.contig}
          />
        ),
      });
    }
  };
  const pushViewEntries = (): void => {
    if (open.alignTwo) {
      entries.push({
        id: "align-two",
        onClose: close.alignTwo,
        // `traceDocuments` is the open-document set: Sequence B is one of those
        // documents or pasted text, and the active document supplies Sequence A.
        element: (
          <AlignTwoDialog
            document={activeDocumentModel}
            documents={traceDocuments}
            selection={snapshot.selection.spans}
            onClose={close.alignTwo}
          />
        ),
      });
    }
    if (open.trace) {
      entries.push({
        id: "trace",
        onClose: close.trace,
        element: (
          <TraceDialog
            documents={traceDocuments}
            activeDocumentId={activeDocument?.documentId ?? null}
            onShowAlignment={(alignment, reference) =>
              store.showTraceAlignment(alignment, reference)
            }
            onImport={() => store.importTrace()}
            onClose={close.trace}
          />
        ),
      });
    }
    if (open.aboutTab !== null) {
      entries.push({
        id: "about",
        onClose: close.about,
        element: (
          <AboutDialog
            initialTab={open.aboutTab}
            info={shellInfo}
            inventory={licenceInventory}
            onClose={close.about}
          />
        ),
      });
    }
  };

  const pushDocumentSafetyEntries = (): void => {
    if (open.closeRequest !== null) {
      const request = open.closeRequest;
      entries.push({
        id: "close-document",
        onClose: close.closeRequest,
        element: (
          <CloseDocumentDialog
            documentName={request.documentName}
            busy={request.busy}
            error={request.error}
            canCloseWithRecovery={request.canCloseWithRecovery}
            onSave={() => {
              void store.saveAndClosePending();
            }}
            onDontSave={() => {
              void store.dontSaveAndClosePending();
            }}
            onCloseWithRecovery={() => {
              void store.closeWithRecoveryPending();
            }}
            onCancel={close.closeRequest}
          />
        ),
      });
    }
    if (open.recovery !== null) {
      entries.push({
        id: "recovery",
        onClose: close.recovery,
        element: (
          <RecoveryDialog
            entries={open.recovery}
            onRestore={(entry) => store.restoreRecoveryEntry(entry)}
            onDiscard={(entry) => store.discardRecoveryEntry(entry)}
            onClose={close.recovery}
          />
        ),
      });
    }
  };

  pushDocumentSafetyEntries();
  pushFileEntries();
  pushLibraryEntries();
  pushCloningEntries();
  pushCoordinateEntries();
  pushDigestEntries();
  pushAnalysisEntries();
  pushCodonEntries();
  pushGuideEntries();
  pushPrimerEditorEntry();
  pushHybridizationParametersEntry();
  pushPrimerColorEntries();
  pushFeatureEditorEntry();
  pushTranslationEditorEntry();
  pushFeatureViewEntries();
  pushViewEntries();
  return entries;
}

export function DialogRegistry({
  entries,
}: {
  readonly entries: readonly DialogEntry[];
}): JSX.Element {
  return (
    <>
      {entries.map((entry) => (
        <Fragment key={entry.id}>{entry.element}</Fragment>
      ))}
    </>
  );
}
