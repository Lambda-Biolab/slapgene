/**
 * The shell's dialog state in one hook.
 *
 * `open`, `close` and `setters` are each built once here, and the registry and
 * the menu layer take them from the returned object instead of the component
 * body. `dialogOpen` is derived from the same `open` object through
 * `dialogsOpen`, so a dialog cannot be mounted without the aggregate knowing:
 * the old hand-maintained boolean array is gone rather than kept alongside.
 *
 * The hook does not take the store. The record-choice inspection belongs to the
 * store and reaches the hook as a value plus its dismiss path; the two removal
 * ids and the primer seed remain entity-editing state in the shell and reach it
 * the same way. The Find/Replace mode is returned as well as the boolean flag
 * because the registry opens its dialog on the mode.
 */
import { useState } from "react";
import type { RecordInspectionSuccess, RecoveryEntry } from "../../shared/ipc";
import type { AssemblyEntry, AssemblyMode } from "./assembly-model";
import type { AboutTab } from "./components/AboutDialog";
import type { CloseDialogs, OpenDialogs } from "./dialogs/registry";
import type { PendingCloseDocument } from "./document-store";
import { dialogsOpen } from "./dialogs/dialogs-open";
import type {
  CoordinateDialogMode,
  DialogSetters,
  EditorMode,
  ExportTarget,
  FileDialogState,
  InsertLigationMode,
} from "./dialog-state";
import type { GatewayCommand } from "./gateway-model";
import type { PcrMode } from "./pcr-model";
import type { PhysicalCloningMode } from "./physical-cloning-model";

/** A named refusal for an edit gesture the shell cannot honour. */
interface AnnotationRefusal {
  readonly title: string;
  readonly message: string;
}

interface DialogState {
  readonly open: OpenDialogs;
  readonly close: CloseDialogs;
  readonly exportTarget: ExportTarget;
  readonly dialogOpen: boolean;
  readonly setters: DialogSetters;
  /** Opens or clears the refusal note; surface gestures and gel refusals write it. */
  readonly setAnnotationRefusal: (refusal: AnnotationRefusal | null) => void;
  /** Opens or clears the startup recovery list; null closes the modal. */
  readonly setRecoveryEntries: (entries: readonly RecoveryEntry[] | null) => void;
}

export function useDialogState(args: {
  readonly inspection: RecordInspectionSuccess | null;
  readonly dismissInspection: () => void;
  readonly closeRequest: PendingCloseDocument | null;
  readonly dismissCloseRequest: () => void;
  readonly primerRemoval: boolean;
  readonly featureRemoval: boolean;
  /** The two removal ids stay in the shell, so their close paths arrive here. */
  readonly dismissPrimerRemoval: () => void;
  readonly dismissFeatureRemoval: () => void;
}): DialogState {
  const {
    inspection,
    dismissInspection,
    closeRequest,
    dismissCloseRequest,
    primerRemoval,
    featureRemoval,
    dismissPrimerRemoval,
    dismissFeatureRemoval,
  } = args;
  const [fileDialog, setFileDialog] = useState<FileDialogState>(null);
  const [exportTarget, setExportTarget] = useState<ExportTarget>("document");
  const [primerDialogOpen, setPrimerDialogOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [goldenGateSettingsOpen, setGoldenGateSettingsOpen] = useState(false);
  const [gelOpen, setGelOpen] = useState(false);
  const [enzymePickerOpen, setEnzymePickerOpen] = useState(false);
  const [enzymeSetsOpen, setEnzymeSetsOpen] = useState(false);
  const [digestOpen, setDigestOpen] = useState(false);
  const [methylationOpen, setMethylationOpen] = useState(false);
  const [dnaEndsOpen, setDnaEndsOpen] = useState(false);
  const [rnaFoldOpen, setRnaFoldOpen] = useState(false);
  const [dnaCalculationsOpen, setDnaCalculationsOpen] = useState(false);
  const [proteinPropertiesOpen, setProteinPropertiesOpen] = useState(false);
  const [topologyOpen, setTopologyOpen] = useState(false);
  const [orfOpen, setOrfOpen] = useState(false);
  const [codonUsageOpen, setCodonUsageOpen] = useState(false);
  const [codonOptimisationOpen, setCodonOptimisationOpen] = useState(false);
  const [silentSiteOpen, setSilentSiteOpen] = useState(false);
  const [reverseTranslateOpen, setReverseTranslateOpen] = useState(false);
  const [crisprOpen, setCrisprOpen] = useState(false);
  const [pcrPrimerOpen, setPcrPrimerOpen] = useState(false);
  const [pcrMode, setPcrMode] = useState<PcrMode | null>(null);
  const [deleteFragmentOpen, setDeleteFragmentOpen] = useState(false);
  const [insertLigationMode, setInsertLigationMode] = useState<InsertLigationMode>(null);
  const [coordinateDialog, setCoordinateDialog] = useState<CoordinateDialogMode>(null);
  const [mutagenesisOpen, setMutagenesisOpen] = useState(false);
  // One assembly dialog: the menu action fixes the mode and, for Golden Gate,
  // which entry (and so which tab) opened it; null closes it.
  const [assemblyMode, setAssemblyMode] = useState<AssemblyMode | null>(null);
  const [assemblyEntry, setAssemblyEntry] = useState<AssemblyEntry>("single");
  // One physical-end cloning dialog: the menu action fixes the mode; null closes it.
  const [physicalCloningMode, setPhysicalCloningMode] = useState<PhysicalCloningMode | null>(null);
  // One Gateway cloning dialog: the menu action fixes mode and arity; null closes it.
  const [gatewayCommand, setGatewayCommand] = useState<GatewayCommand | null>(null);
  const [primerEditor, setPrimerEditor] = useState<EditorMode>(null);
  const [primerSelectionOpen, setPrimerSelectionOpen] = useState(false);
  const [primerColorOpen, setPrimerColorOpen] = useState(false);
  const [hybridizationParametersOpen, setHybridizationParametersOpen] = useState(false);
  const [featureEditor, setFeatureEditor] = useState<EditorMode>(null);
  const [featureColorOpen, setFeatureColorOpen] = useState(false);
  const [featureExportOpen, setFeatureExportOpen] = useState(false);
  const [translationEditor, setTranslationEditor] = useState<EditorMode>(null);
  const [annotationRefusal, setAnnotationRefusal] = useState<AnnotationRefusal | null>(null);
  const [traceOpen, setTraceOpen] = useState(false);
  const [contigOpen, setContigOpen] = useState(false);
  const [alignTwoOpen, setAlignTwoOpen] = useState(false);
  const [aboutTab, setAboutTab] = useState<AboutTab | null>(null);
  const [recoveryEntries, setRecoveryEntries] = useState<readonly RecoveryEntry[] | null>(null);

  const open: OpenDialogs = {
    fileDialog,
    closeRequest,
    recovery: recoveryEntries,
    records: inspection,
    primerDatabase: primerDialogOpen,
    preferences: preferencesOpen,
    goldenGateSettings: goldenGateSettingsOpen,
    gel: gelOpen,
    enzymePicker: enzymePickerOpen,
    enzymeSets: enzymeSetsOpen,
    digest: digestOpen,
    methylation: methylationOpen,
    dnaEnds: dnaEndsOpen,
    rnaFold: rnaFoldOpen,
    dnaCalculations: dnaCalculationsOpen,
    proteinProperties: proteinPropertiesOpen,
    topology: topologyOpen,
    orf: orfOpen,
    codonUsage: codonUsageOpen,
    codonOptimisation: codonOptimisationOpen,
    silentSite: silentSiteOpen,
    reverseTranslate: reverseTranslateOpen,
    crispr: crisprOpen,
    pcrPrimer: pcrPrimerOpen,
    pcr: pcrMode,
    deleteFragment: deleteFragmentOpen,
    insertLigation: insertLigationMode,
    coordinateDialog,
    mutagenesis: mutagenesisOpen,
    assembly: assemblyMode,
    assemblyEntry,
    physicalCloningMode,
    gatewayCommand,
    primerEditor,
    primerSelection: primerSelectionOpen,
    primerColor: primerColorOpen,
    hybridizationParameters: hybridizationParametersOpen,
    featureEditor,
    featureColor: featureColorOpen,
    translationEditor,
    featureExport: featureExportOpen,
    annotationRefusal,
    trace: traceOpen,
    contig: contigOpen,
    alignTwo: alignTwoOpen,
    aboutTab,
  };

  const close: CloseDialogs = {
    fileDialog: () => {
      setFileDialog(null);
    },
    closeRequest: dismissCloseRequest,
    recovery: () => {
      setRecoveryEntries(null);
    },
    records: dismissInspection,
    primerDatabase: () => {
      setPrimerDialogOpen(false);
    },
    preferences: () => {
      setPreferencesOpen(false);
    },
    goldenGateSettings: () => {
      setGoldenGateSettingsOpen(false);
    },
    gel: () => {
      setGelOpen(false);
    },
    enzymePicker: () => {
      setEnzymePickerOpen(false);
    },
    enzymeSets: () => {
      setEnzymeSetsOpen(false);
    },
    digest: () => {
      setDigestOpen(false);
    },
    deleteFragment: () => {
      setDeleteFragmentOpen(false);
    },
    insertLigation: () => {
      setInsertLigationMode(null);
    },
    coordinateDialog: () => {
      setCoordinateDialog(null);
    },
    methylation: () => {
      setMethylationOpen(false);
    },
    dnaEnds: () => {
      setDnaEndsOpen(false);
    },
    rnaFold: () => {
      setRnaFoldOpen(false);
    },
    dnaCalculations: () => {
      setDnaCalculationsOpen(false);
    },
    proteinProperties: () => {
      setProteinPropertiesOpen(false);
    },
    topology: () => {
      setTopologyOpen(false);
    },
    orf: () => {
      setOrfOpen(false);
    },
    codonUsage: () => {
      setCodonUsageOpen(false);
    },
    codonOptimisation: () => {
      setCodonOptimisationOpen(false);
    },
    silentSite: () => {
      setSilentSiteOpen(false);
    },
    reverseTranslate: () => {
      setReverseTranslateOpen(false);
    },
    crispr: () => {
      setCrisprOpen(false);
    },
    pcrPrimer: () => {
      setPcrPrimerOpen(false);
    },
    pcr: () => {
      setPcrMode(null);
    },
    mutagenesis: () => {
      setMutagenesisOpen(false);
    },
    assembly: () => {
      setAssemblyMode(null);
    },
    physicalCloningMode: () => {
      setPhysicalCloningMode(null);
    },
    gatewayCommand: () => {
      setGatewayCommand(null);
    },
    primerEditor: () => {
      setPrimerEditor(null);
      setPrimerSelectionOpen(false);
    },
    primerSelection: () => {
      setPrimerSelectionOpen(false);
    },
    primerColor: () => {
      setPrimerColorOpen(false);
    },
    hybridizationParameters: () => {
      setHybridizationParametersOpen(false);
    },
    primerRemoval: dismissPrimerRemoval,
    featureEditor: () => {
      setFeatureEditor(null);
    },
    featureColor: () => {
      setFeatureColorOpen(false);
    },
    featureExport: () => {
      setFeatureExportOpen(false);
    },
    featureRemoval: dismissFeatureRemoval,
    translationEditor: () => {
      setTranslationEditor(null);
    },
    annotationRefusal: () => {
      setAnnotationRefusal(null);
    },
    trace: () => {
      setTraceOpen(false);
    },
    contig: () => {
      setContigOpen(false);
    },
    alignTwo: () => {
      setAlignTwoOpen(false);
    },
    about: () => {
      setAboutTab(null);
    },
  };

  const setters: DialogSetters = {
    setFileDialog,
    setExportTarget,
    setPreferencesOpen,
    setGoldenGateSettingsOpen,
    setGelOpen,
    setEnzymePickerOpen,
    setEnzymeSetsOpen,
    setDigestOpen,
    setMethylationOpen,
    setDnaEndsOpen,
    setRnaFoldOpen,
    setDnaCalculationsOpen,
    setProteinPropertiesOpen,
    setTopologyOpen,
    setOrfOpen,
    setCodonUsageOpen,
    setCodonOptimisationOpen,
    setSilentSiteOpen,
    setReverseTranslateOpen,
    setCrisprOpen,
    setPcrPrimerOpen,
    setPcrMode,
    setDeleteFragmentOpen,
    setInsertLigationMode,
    setCoordinateDialog,
    setMutagenesisOpen,
    setAssemblyMode,
    setAssemblyEntry,
    setPhysicalCloningMode,
    setGatewayCommand,
    setPrimerDialogOpen,
    setPrimerEditor,
    setPrimerSelectionOpen,
    setPrimerColorOpen,
    setHybridizationParametersOpen,
    setFeatureEditor,
    setFeatureColorOpen,
    setFeatureExportOpen,
    setTranslationEditor,
    setTraceOpen,
    setContigOpen,
    setAlignTwoOpen,
    setAboutTab,
  };

  const dialogOpen = dialogsOpen(open, { primerRemoval, featureRemoval });

  return {
    open,
    close,
    exportTarget,
    dialogOpen,
    setters,
    setAnnotationRefusal,
    setRecoveryEntries,
  };
}
