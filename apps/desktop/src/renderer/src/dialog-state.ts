/**
 * The shell's dialog and modal-editor state vocabulary.
 *
 * These are the state shapes the shell holds for the file dialogs and the
 * inline editors, plus the setters the menu layer may call. The predicate that
 * answers "is a modal dialog mounted" is `dialogsOpen` in
 * `dialogs/dialogs-open.ts`; it is field by field on purpose, so it cannot be
 * derived from an arbitrary boolean list.
 */
import type { AssemblyEntry, AssemblyMode } from "./assembly-model";
import type { AboutTab } from "./components/AboutDialog";
import type { GatewayCommand } from "./gateway-model";
import type { PcrMode } from "./pcr-model";
import type { PhysicalCloningMode } from "./physical-cloning-model";

export type FileDialogState = "export" | "batch" | "new-document" | "new-from-selection" | null;
export type ExportTarget = "document" | "selection";
export type EditorMode = "add" | "edit" | null;
export type InsertLigationMode = "insert-fragment" | "linear-ligation" | null;
export type CoordinateDialogMode = "go-to" | "select-range" | null;

/**
 * The dialog setters the menu layer calls: one per `OpenDialogs` field that has
 * a setter, plus the export target. The two removal ids are entity state, and
 * the enzyme and info setters belong to their own hooks, so they are not here.
 */
export interface DialogSetters {
  readonly setFileDialog: (value: FileDialogState) => void;
  readonly setExportTarget: (target: ExportTarget) => void;
  readonly setPreferencesOpen: (open: boolean) => void;
  readonly setGoldenGateSettingsOpen: (open: boolean) => void;
  readonly setGelOpen: (open: boolean) => void;
  readonly setEnzymePickerOpen: (open: boolean) => void;
  readonly setEnzymeSetsOpen: (open: boolean) => void;
  readonly setDigestOpen: (open: boolean) => void;
  readonly setMethylationOpen: (open: boolean) => void;
  readonly setDnaEndsOpen: (open: boolean) => void;
  readonly setRnaFoldOpen: (open: boolean) => void;
  readonly setDnaCalculationsOpen: (open: boolean) => void;
  readonly setProteinPropertiesOpen: (open: boolean) => void;
  readonly setTopologyOpen: (open: boolean) => void;
  readonly setOrfOpen: (open: boolean) => void;
  readonly setCodonUsageOpen: (open: boolean) => void;
  readonly setCodonOptimisationOpen: (open: boolean) => void;
  readonly setSilentSiteOpen: (open: boolean) => void;
  readonly setReverseTranslateOpen: (open: boolean) => void;
  readonly setCrisprOpen: (open: boolean) => void;
  readonly setPcrPrimerOpen: (open: boolean) => void;
  readonly setPcrMode: (mode: PcrMode | null) => void;
  readonly setDeleteFragmentOpen: (open: boolean) => void;
  readonly setInsertLigationMode: (mode: InsertLigationMode) => void;
  readonly setCoordinateDialog: (mode: CoordinateDialogMode) => void;
  readonly setMutagenesisOpen: (open: boolean) => void;
  readonly setAssemblyMode: (mode: AssemblyMode | null) => void;
  readonly setAssemblyEntry: (entry: AssemblyEntry) => void;
  readonly setPhysicalCloningMode: (mode: PhysicalCloningMode | null) => void;
  readonly setGatewayCommand: (command: GatewayCommand | null) => void;
  readonly setPrimerDialogOpen: (open: boolean) => void;
  readonly setPrimerEditor: (mode: EditorMode) => void;
  readonly setPrimerSelectionOpen: (open: boolean) => void;
  readonly setPrimerColorOpen: (open: boolean) => void;
  readonly setHybridizationParametersOpen: (open: boolean) => void;
  readonly setFeatureEditor: (mode: EditorMode) => void;
  readonly setFeatureColorOpen: (open: boolean) => void;
  readonly setFeatureExportOpen: (open: boolean) => void;
  readonly setTranslationEditor: (mode: EditorMode) => void;
  readonly setTraceOpen: (open: boolean) => void;
  readonly setContigOpen: (open: boolean) => void;
  readonly setAlignTwoOpen: (open: boolean) => void;
  readonly setAboutTab: (tab: AboutTab | null) => void;
}
