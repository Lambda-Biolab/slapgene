/**
 * The assembly dialog's own state: the mode-derived windows, the source
 * selections, the row list, the run cache and the nested dialog flags.
 *
 * The container owns the shell; this hook owns everything the wizard remembers
 * between renders, plus the vector selection gestures the workspace sends.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type MoleculeDocument, type Span } from "@slapgene/core";
import { ASSEMBLY_DEFAULT_OVERLAP, type GoldenGateEnzyme } from "@slapgene/science";
import {
  type CreateDocumentPayload,
  type DocumentCreateResponse,
  type RecentEntry,
  type AssemblySettings,
  DEFAULT_GOLDEN_GATE_SETTINGS,
  type GoldenGateSettings,
} from "../../../../shared/ipc";
import { useDialogFocus } from "../../dialog-focus";
import {
  ASSEMBLY_MODES,
  assemblyScienceEngine,
  goldenGateRetainedEnzyme,
  goldenGateSeedEnzyme,
  isVectorFreeEntry,
  revalidatePrimerPair,
  type AssemblyEntry,
  type AssemblyFragmentDraft,
  type AssemblyMode,
  type AssemblyOutcome,
  type AssemblyPrimerPairView,
  type GoldenGateDigestChoice,
  type PrimerEditOutcome,
  type VectorPrimerDesign,
} from "../../assembly-model";
import {
  gibsonVectorDefaults,
  matchVectorSelection,
  primerRegenerationTarget,
  type Orientation,
  type PlannedAmplicon,
  type PrimerRegenerationOutcome,
  type VectorLinearization,
  type VectorRegionChoice,
} from "../../assembly-wizard-model";
import { assemblyStartTab, wizardTabs, type WizardTab } from "../../wizard-steps";
import {
  type NamedError,
  type FragmentRow,
  type LastValidPair,
  type RowDesign,
  type PrimerChoice,
  lastValidPairFor,
  primerChoiceAfterRegenerationChange,
  rowPlan,
  withLastValidPair,
} from "./assembly-helpers";
import { assemblyWizardSeedOf } from "./assembly-settings";
import {
  gestureModeAdopted,
  gestureStalesDesigns,
  applyVectorRegion,
  applyRestrictionMatch,
  wizardSourceDocument,
  vectorCaptureSites,
  selectedInsertionSite,
  cutSelectionOf,
  isTerminalHomologyMode,
  overlapWindowTextOf,
  operationNameOf,
  activeDocumentIdOf,
  openedSpanOf,
  openedRangeOf,
  openedCaretOf,
  caretSpanOf,
  selectionResolver,
  initialVectorIdOf,
  initialVectorRegion,
  initialPositionText,
  initialRows,
  initialRowSeq,
  overlapIsValid,
  regionPatch,
  anyNestedDialogOpen,
  dialogFocusActive,
  historyNodeNameOf,
} from "./assembly-derivations";

export interface AssemblyDialogProps {
  /** Every open document; the DNA ones are the vector and fragment sources. */
  readonly documents: readonly MoleculeDocument[];
  readonly activeDocument: MoleculeDocument | null;
  /** The active surface's range spans at the moment the dialog opens. */
  readonly selection: readonly Span[];
  /**
   * The active surface's caret at the moment the dialog opens. Core keeps it
   * beside the spans, and a bare caret is the vector's single-base insertion
   * point, so it must reach the plan.
   */
  readonly caret: number | null;
  /** The mode chosen by the menu entry; the dialog never switches it. */
  readonly mode: AssemblyMode;
  /** Which entry opened the dialog; the multi-fragment entry starts on Fragments. */
  readonly entry?: AssemblyEntry;
  readonly busy: boolean;
  /**
   * The shell's recent-file list and its open paths. The dialog never opens a
   * file itself: `onOpenRecent` runs the store's ordinary open, `onSelectFile`
   * runs the same picker the gel lane uses (a cancelled picker resolves null),
   * and `onDropSource` opens a single OS-dropped file through that authority.
   */
  readonly recent: readonly RecentEntry[];
  readonly onOpenRecent: (recentId: string) => Promise<string | null>;
  readonly onSelectFile: () => Promise<string | null>;
  /** Open one OS-dropped file and resolve its document id, or null on refusal. */
  readonly onDropSource: (file: File) => Promise<string | null>;
  /**
   * A stacked dialog (the shell's record chooser) owns the screen; the wizard
   * keeps its state and hides.
   */
  readonly suspended?: boolean;
  /**
   * The persisted assembly defaults. They seed a fresh dialog only: the dialog
   * is remounted per open, so a stored value cannot rewrite an open wizard.
   */
  readonly assemblySettings: AssemblySettings;
  /**
   * Persisted Golden Gate defaults/enabled set; absent uses documented
   * defaults. Saving from the wizard shortcut reconciles a now-disabled
   * selection instead of leaving stale state behind the filtered picker.
   */
  readonly goldenGateSettings?: GoldenGateSettings | undefined;
  /** Opens the Golden Gate Settings dialog from the wizard. */
  readonly onOpenGoldenGateSettings?: (() => void) | undefined;
  /**
   * The settings save path. Called once after a successful Assemble with the
   * design values the user chose, and never on a failed create.
   */
  readonly onSaveAssemblyDefaults: (values: AssemblySettings) => Promise<string | null>;
  readonly onCreate: (
    payload: CreateDocumentPayload,
    successMessage?: string,
  ) => Promise<DocumentCreateResponse | null>;
  readonly onClose: () => void;
}

/** A source port's pending pick, waiting for the opened document to arrive. */
export interface PendingSource {
  readonly scope: "vector" | "fragment";
  readonly documentId: string;
}

export function useAssemblyWizardState(props: AssemblyDialogProps) {
  const {
    documents,
    activeDocument,
    selection,
    caret,
    mode,
    entry = "single",
    suspended = false,
    assemblySettings,
    goldenGateSettings = DEFAULT_GOLDEN_GATE_SETTINGS,
    onClose,
  } = props;

  const isTerminalHomology = isTerminalHomologyMode(mode, entry);
  // The vector-free entry plans fragments on their own: no open document is a
  // dummy vector, and the Vector tab is not in its table.
  const vectorFree = isVectorFreeEntry(entry);
  const modeInfo = ASSEMBLY_MODES[mode];
  // The stored design parameters are read once, when the dialog mounts.
  // Re-reading them while it is open would rewrite choices already made.
  const [primerDefaults] = useState(() => assemblyWizardSeedOf(assemblySettings, mode, entry));
  // The History node's prefix is the mode/entry's own; every "Gibson" sentence
  // below that names that node reads this, so HiFi never reports a GIBSON node
  // and In-Fusion multi reports its distinct IN-FUSION CLONING prefix.
  const historyNodeName = historyNodeNameOf(mode, entry);
  const overlapWindowText = overlapWindowTextOf(mode);
  // The raw operation id is `gibson-assembly` for HiFi too; a HiFi product's
  // caption must name the workflow that ran, not the shared engine's id.
  const operationName = operationNameOf(mode);
  const dnaDocuments = useMemo(
    () => documents.filter((document) => document.molecule === "dna"),
    [documents],
  );
  // The active document is offered first: the pickers list it before the rest.
  const offerOrder = useMemo(() => {
    if (activeDocument === null) return dnaDocuments;
    return [
      ...dnaDocuments.filter((document) => document.documentId === activeDocument.documentId),
      ...dnaDocuments.filter((document) => document.documentId !== activeDocument.documentId),
    ];
  }, [dnaDocuments, activeDocument]);

  // The selection is captured once, like the Align Two dialog: a later change
  // behind the dialog cannot re-scope a row or the vector. Inside the dialog,
  // however, the workspace is the authority: its gestures replace this seed.
  const [openedSelection] = useState(selection);
  const activeDocumentId = activeDocumentIdOf(activeDocument);
  const openedSpan = openedSpanOf(openedSelection);
  const openedRange = openedRangeOf(openedSpan);
  const openedCaret = openedCaretOf(openedSpan);
  const openedCaretFromPosition = caretSpanOf(caret);
  const selectionFor = selectionResolver({
    activeDocumentId,
    range: openedRange,
    caret: openedCaret,
    fromPosition: openedCaretFromPosition,
  });

  const initialVectorId = initialVectorIdOf(activeDocument, dnaDocuments);
  const initialGibson = useMemo(
    () =>
      gibsonVectorDefaults(
        activeDocument === null
          ? null
          : {
              documentId: activeDocument.documentId,
              name: activeDocument.name,
              residues: activeDocument.residues,
              topology: activeDocument.topology,
            },
        openedRange ?? openedCaret ?? caretSpanOf(caret),
      ),
    [activeDocument, openedRange, openedCaret, caret],
  );
  // The entry fixes the first tab: Golden Gate's multi-fragment entry starts on
  // Fragments so rows can be added immediately. The dialog is remounted per
  // open, so the initial value is the one the entry chose.
  const [tab, setTab] = useState<WizardTab>(assemblyStartTab(entry));
  // The vector-free entry seeds no vector document, so every open document
  // (the active one included) is offered as a fragment source.
  const [vectorDocumentId, setVectorDocumentId] = useState(vectorFree ? "" : initialVectorId);
  // The vector's in-wizard selection. It seeds from the span captured when the
  // dialog opened on the active document, and every workspace gesture replaces
  // it; a source change reseeds it from the new document's captured span.
  const [vectorSelection, setVectorSelection] = useState<Span | null>(() =>
    vectorFree ? null : selectionFor(initialVectorId),
  );
  const [vectorRegion, setVectorRegion] = useState<VectorRegionChoice>(
    vectorFree ? "whole" : initialVectorRegion(activeDocument, openedRange),
  );
  const [vectorPositionText, setVectorPositionText] = useState(initialPositionText(openedSpan));
  const [vectorLinearise, setVectorLinearise] = useState(false);
  const [vectorOrientation, setVectorOrientation] = useState<Orientation>("+");
  const [gibsonVectorMode, setGibsonVectorMode] = useState<VectorLinearization>(initialGibson.mode);
  // Until the user chooses a linearisation mode explicitly, a workspace gesture
  // declares the intent: a caret inserts at one base, a range replaces exactly
  // itself. An explicit radio choice keeps the mode and lets restriction
  // matching own the gesture.
  const [vectorModeChosen, setVectorModeChosen] = useState(false);
  const [cutEnzyme, setCutEnzyme] = useState(initialGibson.enzyme);
  const [cutEnzyme2, setCutEnzyme2] = useState("");
  const [cutKey, setCutKey] = useState(initialGibson.cutKey);
  const [vectorPrimerDesign, setVectorPrimerDesign] = useState<VectorPrimerDesign | null>(null);
  /**
   * The last vector pair the science accepted. Mirrored here because a refused
   * edit or `clearDesigns` drops the live design; display-only, never read by
   * the create projection.
   */
  const [vectorPrimerLastValid, setVectorPrimerLastValid] = useState<VectorPrimerDesign | null>(
    null,
  );
  const [vectorPrimerError, setVectorPrimerError] = useState<NamedError | null>(null);
  const [vectorDesigning, setVectorDesigning] = useState(false);
  const [vectorPrimerEditRefusal, setVectorPrimerEditRefusal] = useState<NamedError | null>(null);
  const [vectorPrimerEdited, setVectorPrimerEdited] = useState(false);
  const [vectorPrimerStaleReason, setVectorPrimerStaleReason] = useState<string | null>(null);
  /** Explicit stale text per row; a cleared design leaves its reason here. */
  const [primerStaleReasons, setPrimerStaleReasons] = useState<Readonly<Record<string, string>>>(
    {},
  );
  /**
   * The last pair the science accepted for each row, kept in parallel because
   * `RowDesign` is overwritten by an edit and nulled by a refusal or a clear.
   * Display-only: the create projection reads `row.design` alone.
   */
  const [lastValidPairs, setLastValidPairs] = useState<Readonly<Record<string, LastValidPair>>>({});
  const [primerDialogOpen, setPrimerDialogOpen] = useState(false);
  const [countDialogOpen, setCountDialogOpen] = useState(false);
  const [orderDialogOpen, setOrderDialogOpen] = useState(false);
  /**
   * The declared product topology. It drives the primer closing-tail contract
   * and filters the candidates; the science is asked for both topologies, so it
   * is a design intent, not a request flag. "circular" keeps the previous
   * default behaviour. It is a per-assembly choice and is never persisted, so a
   * stored setting cannot change a fresh dialog.
   */
  const [productTopology, setProductTopology] = useState<"circular" | "linear">("circular");
  const circularOnly = productTopology === "circular";
  const [primerChoice, setPrimerChoice] = useState<PrimerChoice>({
    ...primerDefaults,
    // The window is the mode's own row; Golden Gate has none because it
    // designs no primers.
    circularAssembly: circularOnly,
    amplifyVector: false,
  });
  const [rows, setRows] = useState<readonly FragmentRow[]>(() =>
    initialRows(entry, isTerminalHomology),
  );
  // The multi entry's tab names the row count as the guide's `Fragments (N)`;
  // the single entry keeps its singular label and ignores the count.
  const tabs = wizardTabs(entry, rows.length);
  const [overlapText, setOverlapText] = useState(String(ASSEMBLY_DEFAULT_OVERLAP));
  const [goldenGateEnzyme, setGoldenGateEnzyme] = useState<GoldenGateEnzyme>(() =>
    goldenGateSeedEnzyme(goldenGateSettings),
  );
  const [goldenGateDigest, setGoldenGateDigest] = useState<GoldenGateDigestChoice>("digest");
  const [pasteText, setPasteText] = useState("");
  const [pasteError, setPasteError] = useState<NamedError | null>(null);
  // A source port's pick, held until the opened document reaches the props.
  const [pendingSource, setPendingSource] = useState<PendingSource | null>(null);
  const [sourceBusy, setSourceBusy] = useState(false);
  /** Which scope's Recent… list is open; one at a time. */
  const [sourceListOpen, setSourceListOpen] = useState<"vector" | "fragment" | null>(null);
  // A Recent… choice closes its list immediately; once the pick's busy state
  // clears, focus returns to the port that owned the list rather than to the
  // body where the removed list item left it.
  const sourceFocusRef = useRef<"vector" | "fragment" | null>(null);
  const [planError, setPlanError] = useState<NamedError | null>(null);
  // The science answer and the plan key it belongs to, published and
  // cleared together. `outcome` below is null unless the stored plan key is
  // the current plan's, so an answer for a plan the user has since changed can
  // never be shown, chosen or created from.
  const [publishedRun, setPublishedRun] = useState<{
    readonly planKey: string;
    readonly outcome: AssemblyOutcome;
  } | null>(null);
  // The overlap minimum is one of the request's own parameters, so its
  // validity is decided before a request exists rather than by the operation.
  const overlapValid = overlapIsValid(overlapText);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [runPartNames, setRunPartNames] = useState<readonly string[]>([]);
  const [productName, setProductName] = useState("");
  // The name this dialog generated last, so the automatic computation can fill
  // an empty name and clear its own, but never overwrite one the user typed.
  const autoProductNameRef = useRef("");
  const [createError, setCreateError] = useState<string | null>(null);
  /**
   * Also save each PCR-sourced row's amplicon as its own document. Off by
   * default: the assembled product is what the user asked for, and the PCR
   * documents are an opt-in record of how it was made. It is a per-assembly
   * choice and is never persisted.
   */
  const [savePcrDocuments, setSavePcrDocuments] = useState(false);
  /**
   * The plan key whose product this dialog already created. A second
   * Assemble over the same plan would duplicate the product, so readiness is
   * blocked until the design (and with it the plan key) changes.
   */
  const [createdPlanKey, setCreatedPlanKey] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  // Which row's document the Fragment step's workspace shows.
  const [activeRowKey, setActiveRowKey] = useState<string | null>(null);
  // A workspace gesture the model refused (a selection that wraps the origin).
  const [workspaceNotice, setWorkspaceNotice] = useState<NamedError | null>(null);
  const rowSeq = useRef(initialRowSeq(entry, isTerminalHomology));
  const runSeq = useRef(0);
  // Monotonic token: only the newest primer-sequence validation may land.
  const primerEditSeq = useRef(new Map<string, number>());
  /** Guards the vector PCR pair against publishing into a newer plan. */
  const vectorDesignSeq = useRef(0);
  /** A dialog stacked above this one owns focus and the Escape key. */
  const nestedDialogOpen = anyNestedDialogOpen(primerDialogOpen, countDialogOpen, orderDialogOpen);
  // A nested dialog owns focus while it is open; the parent trap parks.
  const dialogRef = useDialogFocus(onClose, {
    active: dialogFocusActive(suspended, nestedDialogOpen),
  });
  // These two commands live inside the shell, which `suspended` hides while
  // their dialog is open. Closing the dialog re-activates the parent trap, whose
  // first-control focus runs after the child's own unmount restore and would
  // leave focus on the shell instead of the command; the parent therefore
  // records the command and focuses it once that trap effect has run.
  const nestedOpenerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (countDialogOpen || orderDialogOpen) return;
    const opener = nestedOpenerRef.current;
    if (opener === null) return;
    nestedOpenerRef.current = null;
    opener.focus();
  }, [countDialogOpen, orderDialogOpen]);

  /** Return focus to the Recent… button of the scope whose list just closed. */
  const focusSourcePort = useCallback(
    (scope: "vector" | "fragment"): void => {
      const testId =
        scope === "vector" ? "assembly-source-recent-vector" : "assembly-source-recent-fragments";
      dialogRef.current?.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)?.focus();
    },
    [dialogRef],
  );

  // Escape closes the open source list before the dialog. This listener is on
  // `window` capture so it runs before `useDialogFocus`'s document capture,
  // which would otherwise close the whole dialog on the same key.
  useEffect(() => {
    if (suspended || nestedDialogOpen || sourceListOpen === null) return undefined;
    const scope = sourceListOpen;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setSourceListOpen(null);
      focusSourcePort(scope);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [sourceListOpen, suspended, nestedDialogOpen, focusSourcePort]);

  // A list belongs to the step that shows it; changing steps, parking the
  // wizard, or stacking a nested dialog must not leave an invisible list open
  // where Escape would close it instead of the surface that owns the key.
  useEffect(() => {
    setSourceListOpen(null);
  }, [tab, suspended, nestedDialogOpen]);

  // A Recent… pick closes the list on click; when its busy state clears, put
  // focus back on the port instead of the body.
  useEffect(() => {
    if (sourceBusy) return;
    const scope = sourceFocusRef.current;
    if (scope === null) return;
    sourceFocusRef.current = null;
    focusSourcePort(scope);
  }, [sourceBusy, focusSourcePort]);

  /** Any vector, fragment or option change invalidates the previous answers. */
  const invalidate = useCallback((): void => {
    setPlanError(null);
    setPublishedRun(null);
    setSelectedIndex(null);
    setCreateError(null);
  }, []);

  // Reason: the settings shortcut can save a smaller enabled set while this
  // wizard stays mounted; replace a disabled enzyme and clear answers built
  // from it, while keeping the user's choice whenever it is still allowed.
  useEffect(() => {
    const next = goldenGateRetainedEnzyme(goldenGateEnzyme, goldenGateSettings);
    if (next === goldenGateEnzyme) return;
    setGoldenGateEnzyme(next);
    invalidate();
  }, [goldenGateEnzyme, goldenGateSettings, invalidate]);

  /** Mint the next validation token for one row; tokens never collide across rows. */
  const nextPrimerToken = (rowKey: string): number => {
    const token = (primerEditSeq.current.get(rowKey) ?? 0) + 1;
    primerEditSeq.current.set(rowKey, token);
    return token;
  };

  /**
   * A vector change moves the tails, so every designed pair is stale: the row
   * pairs and the vector PCR pair were designed against the previous vector
   * plan. Clearing them together keeps the History node from recording a pair
   * the run did not use.
   */
  /** Record why each cleared pair is stale before its design is dropped. */
  const noteStaleRows = (): void => {
    setPrimerStaleReasons((current) => ({
      ...current,
      ...Object.fromEntries(
        rows
          .filter((row) => row.design !== null)
          .map((row) => [row.rowKey, "The assembly inputs changed since this pair was designed"]),
      ),
    }));
  };

  const clearPrimerStale = (rowKey: string): void => {
    setPrimerStaleReasons((current) => {
      if (!(rowKey in current)) return current;
      const next = { ...current };
      delete next[rowKey];
      return next;
    });
  };

  const primerStaleReason = (rowKey: string): string | null => primerStaleReasons[rowKey] ?? null;

  /** The row's retained pair, for the read-only last-valid view only. */
  const primerLastValid = (rowKey: string): LastValidPair | null =>
    lastValidPairFor(lastValidPairs, rowKey);

  const clearDesigns = (): void => {
    noteStaleRows();
    if (vectorPrimerDesign !== null) {
      setVectorPrimerStaleReason(
        "The vector or assembly inputs changed since this pair was designed",
      );
    }
    setVectorPrimerEditRefusal(null);
    setVectorPrimerEdited(false);
    primerEditSeq.current.clear();
    vectorDesignSeq.current += 1;
    setRows((current) =>
      current.some((row) => row.design !== null)
        ? current.map((row) => ({ ...row, design: null }))
        : current,
    );
    setVectorPrimerDesign(null);
    setVectorPrimerError(null);
  };

  /**
   * Any change to the fragment list or its order.
   *
   * A designed pair's tails are copied from the adjacent part's edge, so the
   * moment a neighbour moves, a row arrives or a row leaves, every pair is
   * stale and the product it built no longer describes the list. Clearing the
   * pairs and the product together here, rather than at each call site, is what
   * keeps a stale tail out of the run.
   */
  const rowListChanged = (): void => {
    clearDesigns();
    invalidate();
  };

  // The workspace's span is authoritative once the dialog is open; the captured
  // span only seeded it when the dialog opened on this document.
  const vectorRange = vectorSelection;
  const vectorSource = dnaDocuments.find((document) => document.documentId === vectorDocumentId);
  const vectorSourceInput = wizardSourceDocument(vectorSource);
  const captureSites = vectorCaptureSites(
    isTerminalHomology,
    vectorSourceInput,
    cutEnzyme,
    cutEnzyme2,
  );
  const selectedSite = selectedInsertionSite(captureSites, cutKey);
  const cutSelection = cutSelectionOf(selectedSite);

  /**
   * The two half-site requests the primer dialog may send. Each side is derived
   * from the science site search over the original vector: the upstream box is
   * the insert pair's forward primer at the first cut, the downstream box its
   * reverse primer at the second cut (the same cut for a single-site
   * insertion). Every unavailable case carries its own code instead of the old
   * blanket refusal. A reverse-complemented vector plan reads the tails from the
   * other flank, so the derived halves would not match and the boxes stay off.
   */
  const regenerationTargets = ((): {
    readonly forward: PrimerRegenerationOutcome;
    readonly reverse: PrimerRegenerationOutcome;
  } => {
    const reason = (code: string, message: string): PrimerRegenerationOutcome => ({
      ok: false,
      code,
      message,
    });
    const both = (code: string, message: string) => ({
      forward: reason(code, message),
      reverse: reason(code, message),
    });
    if (!isTerminalHomology) {
      return both(
        "assembly.wizard.regeneration-terminal-homology-only",
        "Site regeneration applies to Gibson and HiFi assembly only",
      );
    }
    if (gibsonVectorMode !== "restriction") {
      return both(
        "assembly.wizard.regeneration-needs-restriction",
        gibsonVectorMode === "pcr"
          ? "The vector is linearized by PCR, so no restriction cut splits a site to regenerate; use restriction linearization"
          : "The vector is used directly, so no restriction cut splits a site to regenerate; use restriction linearization",
      );
    }
    if (vectorSourceInput === null || selectedSite === null) {
      return both(
        "assembly.wizard.no-cut-site",
        "Choose a site of insertion (a restriction cut) before regenerating a site",
      );
    }
    if (vectorSourceInput.topology !== "circular") {
      return both(
        "assembly.wizard.restriction-requires-circular",
        "Restriction linearisation needs a circular vector, so there is no cut to regenerate a site at",
      );
    }
    if (vectorOrientation === "-") {
      return both(
        "assembly.wizard.regeneration-reverse-vector-unsupported",
        "The vector is planned as its reverse complement, so the tails are read from the other flank; set the vector orientation to Forward to regenerate a site",
      );
    }
    return {
      forward: primerRegenerationTarget(
        vectorSourceInput.residues,
        selectedSite.enzyme,
        selectedSite.cut,
        "forward",
      ),
      reverse: primerRegenerationTarget(
        vectorSourceInput.residues,
        selectedSite.secondEnzyme ?? selectedSite.enzyme,
        selectedSite.endCut ?? selectedSite.cut,
        "reverse",
      ),
    };
  })();

  /**
   * GU4: a source or cut change can make a previously requested half-site
   * unavailable. Clear only that side and name why; the other checkbox keeps
   * the user's committed selection. The key is the availability fact itself,
   * so an unchanged dialog never rewrites an accepted choice.
   */
  const regenerationAvailabilityKey = [
    regenerationTargets.forward.ok ? "ok" : regenerationTargets.forward.code,
    regenerationTargets.reverse.ok ? "ok" : regenerationTargets.reverse.code,
  ].join("|");
  const revisedRegeneration = primerChoiceAfterRegenerationChange(
    primerChoice,
    regenerationTargets,
  );
  useEffect(() => {
    if (revisedRegeneration.notice === null) return;
    setPrimerChoice(revisedRegeneration.choice);
    setWorkspaceNotice({
      code: "assembly.wizard.regeneration-unavailable",
      message: revisedRegeneration.notice,
    });
    // Reason: the key captures the availability change; `revisedRegeneration`
    // is rebuilt from that render's choice and is deliberately not a dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regenerationAvailabilityKey]);

  /**
   * The PCR junction's original-frame position for one workspace selection:
   * the caret when the user set one on a circular vector, otherwise the
   * resolved cut; null for a linear vector, which the PCR path amplifies whole
   * without rotating, and when the vector is not being PCR-linearised.
   */
  const pcrJunctionFor = (selection: Span | null): number | null => {
    if (!isTerminalHomology || gibsonVectorMode !== "pcr") return null;
    if (vectorSourceInput?.topology !== "circular") return null;
    // Only a caret names a junction. A range is a replacement intent (exact
    // kept complement) or an explicit inverse-PCR exclusion; returning a
    // previously matched cut here is what let a range borrow an unrelated nick.
    return selection !== null && selection.kind === "caret" ? selection.start : null;
  };
  const pcrJunctionPosition = pcrJunctionFor(vectorRange);

  /** Reset Gibson's site list when the vector document changes. */
  const resetGibsonVector = (document: MoleculeDocument | undefined, span: Span | null): void => {
    const defaults = gibsonVectorDefaults(
      document === undefined
        ? null
        : {
            documentId: document.documentId,
            name: document.name,
            residues: document.residues,
            topology: document.topology,
          },
      span,
    );
    setGibsonVectorMode(defaults.mode);
    setVectorModeChosen(false);
    setCutEnzyme(defaults.enzyme);
    setCutEnzyme2("");
    setCutKey(defaults.cutKey);
    clearDesigns();
  };

  /**
   * Make `nextId` the vector document. The selector and the source ports both
   * come through here, so a port cannot apply a different set of resets than a
   * choice in the list.
   */
  const chooseVectorDocument = (nextId: string): void => {
    const next = dnaDocuments.find((document) => document.documentId === nextId);
    setVectorDocumentId(nextId);
    const nextSpan = selectionFor(nextId);
    // Reason: the old document's span is not a coordinate in the new one;
    // reseed from the captured span (or clear it) so the map, the readout and
    // the selected region cannot disagree.
    setVectorSelection(nextSpan);
    setWorkspaceNotice(null);
    if (vectorRegion === "selection" && (nextSpan === null || nextSpan.kind !== "range")) {
      setVectorRegion("whole");
    }
    if (next?.topology !== "circular") {
      if (vectorRegion === "insertion") setVectorRegion("whole");
      setVectorLinearise(false);
    }
    if (isTerminalHomology) resetGibsonVector(next, nextSpan);
    invalidate();
  };

  /**
   * A Vector-step workspace gesture.
   *
   * Gibson's restriction mode resolves the gesture to a science cut site: the
   * span is matched against the catalogue site search (never a local motif
   * search), and a match moves the enzyme and cut. Other modes take the gesture
   * as the region to use or the insertion point. Any change that moves the plan
   * clears the designed pairs, because their tails belong to the old plan.
   */
  const changeVectorSelection = (span: Span | null): void => {
    setWorkspaceNotice(null);
    setVectorSelection(span);
    const adopted = gestureModeAdopted(
      isTerminalHomology,
      vectorModeChosen,
      gibsonVectorMode,
      span,
    );
    if (adopted !== null) {
      setGibsonVectorMode(adopted);
      clearDesigns();
    }
    const modeForGesture = adopted ?? gibsonVectorMode;
    const pcrJunctionMoved = pcrJunctionFor(span) !== pcrJunctionPosition;
    if (gestureStalesDesigns(isTerminalHomology, gibsonVectorMode, pcrJunctionMoved)) {
      // Reason: the vector PCR pair and every insert tail were designed
      // against the old rotation, and every gesture in replace-region mode
      // moves the removed range, so those tails belong to the old complement.
      clearDesigns();
    }
    if (span === null) {
      invalidate();
      return;
    }
    if (isTerminalHomology) {
      if (modeForGesture === "restriction" && vectorSourceInput !== null) {
        applyRestrictionMatch(matchVectorSelection(vectorSourceInput, span), cutEnzyme, cutKey, {
          enzyme: setCutEnzyme,
          secondEnzyme: setCutEnzyme2,
          key: setCutKey,
          clearDesigns,
        });
      }
    } else {
      applyVectorRegion(span, setVectorRegion, setVectorPositionText);
    }
    invalidate();
  };

  /** A Fragment-step workspace gesture: the row's own region, from the map. */
  const changeRowSelection = (index: number, span: Span | null): void => {
    setWorkspaceNotice(null);
    // Reason: a caret is an insertion point, not a region; it is shown in the
    // workspace read-out but the row keeps whole/selection, which the plan
    // needs. `updateRow` clears the row's design because the region moved. A
    // range uses the same patch the Region control does, so a map selection and
    // a dropdown selection cannot disagree about the default preparation.
    updateRow(
      index,
      span !== null && span.kind === "range"
        ? { selection: span, ...regionPatch(isTerminalHomology, "selection") }
        : { selection: span },
    );
  };

  const noteWorkspaceRefusal = (code: string, message: string): void => {
    setWorkspaceNotice({ code, message });
  };

  /**
   * One primer row edit. A name edit is local and keeps the amplified product;
   * a sequence edit drops the product immediately and revalidates the pair
   * through the science, so a refused pair shows its own code and the run is
   * blocked by name instead of falling back to the designed pair.
   */
  const editPrimer = (
    index: number,
    side: "forward" | "reverse",
    patch: { readonly name?: string; readonly sequence?: string },
  ): void => {
    const row = rows[index];
    const design = row?.design ?? null;
    if (row === undefined || design === null) return;
    const nextPair: AssemblyPrimerPairView =
      side === "forward"
        ? { ...design.pair, forward: { ...design.pair.forward, ...patch } }
        : { ...design.pair, reverse: { ...design.pair.reverse, ...patch } };
    clearPrimerStale(row.rowKey);
    const sequenceChanged =
      patch.sequence !== undefined && patch.sequence !== design.pair[side].sequence;
    const nextDesign: RowDesign = {
      ...design,
      pair: nextPair,
      origin: "edited",
      amplicon: sequenceChanged ? null : design.amplicon,
      refusal: sequenceChanged ? null : design.refusal,
    };
    setRows((current) =>
      current.map((entry, position) =>
        position === index ? { ...entry, design: nextDesign } : entry,
      ),
    );
    invalidate();
    if (!sequenceChanged) return;
    const token = nextPrimerToken(row.rowKey);
    void revalidatePrimerPairRow(row, nextPair, token);
  };

  /** Revalidate one edited pair against the row's planned template molecule. */
  const revalidatePrimerPairRow = async (
    row: FragmentRow,
    pair: AssemblyPrimerPairView,
    token: number,
  ): Promise<void> => {
    const planned = rowPlan(row, dnaDocuments, selectionFor);
    const part = planned.part;
    if (part === null) {
      const refusal = planned.error;
      setRows((current) =>
        current.map((entry) =>
          entry.rowKey === row.rowKey && entry.design !== null
            ? {
                ...entry,
                design: { ...entry.design, amplicon: null, origin: "edited", refusal },
              }
            : entry,
        ),
      );
      return;
    }
    const template: AssemblyFragmentDraft = {
      key: part.rowKey,
      name: part.name,
      residues: part.residues,
      topology: part.topology,
    };
    const outcome: PrimerEditOutcome = await revalidatePrimerPair(
      assemblyScienceEngine(),
      template,
      { forward: pair.forward.sequence, reverse: pair.reverse.sequence },
      part.topology === "circular",
    );
    // Row-scoped: another row's edit must not discard this result, and a source
    // change on this row must, because the token moves with the row.
    if ((primerEditSeq.current.get(row.rowKey) ?? 0) !== token) return;
    if (!outcome.ok) {
      const refusal = { code: outcome.code, message: outcome.message };
      setRows((current) =>
        current.map((entry) =>
          entry.rowKey !== row.rowKey || entry.design === null
            ? entry
            : {
                ...entry,
                design: {
                  ...entry.design,
                  amplicon: null,
                  origin: "edited",
                  refusal,
                },
              },
        ),
      );
      return;
    }
    const amplicon: PlannedAmplicon = {
      residues: outcome.amplicon.residues,
      length: outcome.amplicon.length,
      start: part.origin,
      end: part.origin + part.length,
      sourceLength: part.length,
    };
    setRows((current) =>
      current.map((entry) => {
        if (entry.rowKey !== row.rowKey || entry.design === null) return entry;
        return {
          ...entry,
          design: {
            // Names are the user's: revalidation recomputes the science fields
            // but must not rename a row back to the designed label.
            pair: {
              // Synthesis metadata is the request the user made when the pair
              // was designed; a sequence revalidation must not clear it.
              forward: {
                ...outcome.pair.forward,
                name: entry.design.pair.forward.name,
                phosphorylated5Prime: entry.design.pair.forward.phosphorylated5Prime,
              },
              reverse: {
                ...outcome.pair.reverse,
                name: entry.design.pair.reverse.name,
                phosphorylated5Prime: entry.design.pair.reverse.phosphorylated5Prime,
              },
            },
            amplicon,
            origin: "edited",
            refusal: null,
            circularAssembly: entry.design.circularAssembly,
            // The target is the user's request, not a generated science value:
            // a successful revalidation must keep showing it.
            ...(entry.design.targetTmCelsius === undefined
              ? {}
              : { targetTmCelsius: entry.design.targetTmCelsius }),
          },
        };
      }),
    );
    // The accepted pair becomes the retained snapshot; a refusal above leaves
    // the previous one untouched.
    setLastValidPairs((current) =>
      withLastValidPair(current, row.rowKey, {
        pair: {
          forward: {
            ...outcome.pair.forward,
            name: pair.forward.name,
            phosphorylated5Prime: pair.forward.phosphorylated5Prime,
          },
          reverse: {
            ...outcome.pair.reverse,
            name: pair.reverse.name,
            phosphorylated5Prime: pair.reverse.phosphorylated5Prime,
          },
        },
        amplicon,
        origin: "edited",
        refusal: null,
        circularAssembly: row.design?.circularAssembly ?? circularOnly,
        ...(row.design?.targetTmCelsius === undefined
          ? {}
          : { targetTmCelsius: row.design.targetTmCelsius }),
      }),
    );
  };

  const updateRow = (index: number, patch: Partial<FragmentRow>): void => {
    // A design patch is the science publishing a result; anything else changes
    // the row's contribution. A row's edge is its neighbours' homology tail, so
    // changing one row's source, region or orientation makes every designed
    // pair stale, not just this row's. Clear them all (the conservative form of
    // the neighbour rule) and invalidate every in-flight revalidation.
    if (patch.design !== undefined) {
      setRows((current) =>
        current.map((row, position) => (position === index ? { ...row, ...patch } : row)),
      );
      invalidate();
      return;
    }
    const key = rows[index]?.rowKey;
    if (key !== undefined) nextPrimerToken(key);
    setRows((current) =>
      current.map((row, position) =>
        position === index ? { ...row, ...patch, design: null } : row,
      ),
    );
    clearDesigns();
    invalidate();
  };

  return {
    isTerminalHomology,
    vectorFree,
    modeInfo,
    historyNodeName,
    overlapWindowText,
    operationName,
    dnaDocuments,
    offerOrder,
    openedSelection,
    activeDocumentId,
    openedSpan,
    openedRange,
    openedCaret,
    openedCaretFromPosition,
    selectionFor,
    initialVectorId,
    initialGibson,
    tab,
    setTab,
    vectorDocumentId,
    setVectorDocumentId,
    vectorSelection,
    setVectorSelection,
    vectorRegion,
    setVectorRegion,
    vectorPositionText,
    setVectorPositionText,
    vectorLinearise,
    setVectorLinearise,
    vectorOrientation,
    setVectorOrientation,
    gibsonVectorMode,
    setGibsonVectorMode,
    vectorModeChosen,
    setVectorModeChosen,
    cutEnzyme,
    setCutEnzyme,
    cutEnzyme2,
    setCutEnzyme2,
    cutKey,
    setCutKey,
    vectorPrimerDesign,
    setVectorPrimerDesign,
    vectorPrimerLastValid,
    setVectorPrimerLastValid,
    vectorPrimerError,
    setVectorPrimerError,
    vectorDesigning,
    setVectorDesigning,
    vectorPrimerEditRefusal,
    setVectorPrimerEditRefusal,
    vectorPrimerEdited,
    setVectorPrimerEdited,
    vectorPrimerStaleReason,
    setVectorPrimerStaleReason,
    primerStaleReason,
    clearPrimerStale,
    lastValidPairs,
    setLastValidPairs,
    primerLastValid,
    primerDialogOpen,
    setPrimerDialogOpen,
    countDialogOpen,
    setCountDialogOpen,
    orderDialogOpen,
    setOrderDialogOpen,
    productTopology,
    setProductTopology,
    circularOnly,
    primerChoice,
    setPrimerChoice,
    rows,
    setRows,
    tabs,
    overlapText,
    setOverlapText,
    goldenGateEnzyme,
    setGoldenGateEnzyme,
    goldenGateDigest,
    setGoldenGateDigest,
    pasteText,
    setPasteText,
    pasteError,
    setPasteError,
    pendingSource,
    setPendingSource,
    sourceBusy,
    setSourceBusy,
    sourceListOpen,
    setSourceListOpen,
    sourceFocusRef,
    planError,
    setPlanError,
    publishedRun,
    setPublishedRun,
    overlapValid,
    selectedIndex,
    setSelectedIndex,
    runPartNames,
    setRunPartNames,
    productName,
    setProductName,
    autoProductNameRef,
    createError,
    setCreateError,
    savePcrDocuments,
    setSavePcrDocuments,
    createdPlanKey,
    setCreatedPlanKey,
    running,
    setRunning,
    activeRowKey,
    setActiveRowKey,
    workspaceNotice,
    setWorkspaceNotice,
    rowSeq,
    runSeq,
    primerEditSeq,
    vectorDesignSeq,
    nestedDialogOpen,
    dialogRef,
    nestedOpenerRef,
    focusSourcePort,
    invalidate,
    nextPrimerToken,
    clearDesigns,
    rowListChanged,
    vectorRange,
    vectorSource,
    vectorSourceInput,
    captureSites,
    selectedSite,
    cutSelection,
    regenerationTargets,
    pcrJunctionFor,
    pcrJunctionPosition,
    resetGibsonVector,
    chooseVectorDocument,
    changeVectorSelection,
    changeRowSelection,
    noteWorkspaceRefusal,
    editPrimer,
    revalidatePrimerPairRow,
    updateRow,
  };
}
