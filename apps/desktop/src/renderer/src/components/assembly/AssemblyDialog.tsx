/**
 * Assembly wizard: terminal-homology (Gibson Assembly and NEBuilder HiFi),
 * In-Fusion Cloning and Golden Gate Assembly as the SnapGene-shaped three-tab
 * flow (Vector, Fragments, Product).
 *
 * One dialog. The Actions menu fixes the mode, the mode fixes the operation
 * (`gibson-assembly`, `in-fusion-assembly` or `golden-gate-assembly`) through
 * the frozen table in `assembly-model.ts`, and this dialog never switches it.
 * HiFi is an alias of the Gibson mode's operation with its own window, labels
 * and History prefix. Golden Gate has two entries over the same mode: Insert
 * Fragment starts on the Vector tab and Insert Multiple Fragments starts on the
 * Fragments tab.
 *
 * The wizard is vector-centric:
 * - Vector: the active document by default (any open DNA document can be
 *   chosen). Terminal homology adds the guide's three linearisation choices: a
 *   chosen restriction cut (or the span between two cuts), the PCR path, or an
 *   already-linear vector used directly; the cut list and labels come from the
 *   science restriction helpers. In-Fusion keeps the whole/selection/insertion
 *   point path. Orientation reverses through the science `reverseComplement`.
 *   Golden Gate adds the enzyme selector, the digestion choices and the
 *   read-only region to replace, all from the science's site summary.
 * - Fragments: ordered rows, each an open document or a pasted sequence, with
 *   its own region and +/- orientation; add, remove and move up/down. Gibson
 *   adds the template/direct radio: a template row sends the designed PCR
 *   amplicon with its two homology tails, while a direct row sends its region.
 *   Golden Gate shows each row's two overhang blocks and keeps the rows in
 *   declared order, one junction per adjacent pair.
 * - Product: runs the mode's operation over the planned residues (vector
 *   first, then the inserts), lists every product unranked with its length,
 *   topology and composition, and creates one through the shared
 *   `createPayloadFromProduct` channel. Terminal homology adds `Choose
 *   Overlapping PCR Primers…`, the Linearized Vector/Fragment blocks, the
 *   per-junction overlap callouts, source-feature remapping, the designed pair
 *   as product primers, and the PCR root plus its GIBSON ASSEMBLY or
 *   HIFI DNA ASSEMBLY History child.
 *   Golden Gate lists the linearized vector and every fragment with its length
 *   and overhangs, names the pieces on both sides of each junction, states that
 *   fidelity is not predicted (the Potapov dataset is absent), and asks the
 *   create seam for one `GOLDEN GATE ASSEMBLY` History node.
 *
 * The dialog performs no join, trim, overlap search, orientation search or
 * reverse-complement arithmetic itself. Every overlap, amplicon and cut comes
 * from `@slapgene/science`; the dialog only maps the answers into the guide's
 * controls. A terminal-homology product's features are remapped by
 * `annotation-remap.ts` from the planned windows, never from the product string,
 * and a feature or footprint the product cannot express refuses by name. The
 * Golden Gate PCR-then-digest path stays a named refusal rather than an
 * approximation, and the footer can optionally write each PCR product as an
 * intermediate linear DNA document. Leaving the dialog changes nothing, and
 * creating a product leaves the fragment documents at their revision, residues
 * and annotations.
 */
import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { moleculeDocumentFromDraft } from "@slapgene/core";
import { goldenGateSiteSummary } from "@slapgene/science";
import { DEFAULT_GOLDEN_GATE_SETTINGS, type CreateDocumentPayload } from "../../../../shared/ipc";
import type {
  AssemblyOutcome,
  AssemblySuccess,
  GoldenGateFragmentReport,
  VectorPrimerDesign,
} from "../../assembly-model";
import type { RemedyTarget } from "../../assembly-contracts";
import {
  remedyFocusSelectorFor,
  remedyTabFor,
  type AssemblyReadiness,
} from "../../assembly-readiness";
import type { ResolvedOverlapPolicy } from "../../assembly-model";
import type { ProductRemedy } from "./assembly-derivations";
import type { ReadinessAction } from "./gibson-readiness";
import type { PrimerChoice } from "./assembly-helpers";
import {
  type CreatePlan,
  type NamedError,
  type PlannedRow,
  regenerationSeedOf,
} from "./assembly-helpers";
import type {
  Orientation,
  PartPlanOutcome,
  VectorLinearization,
  WizardSourceDocument,
} from "../../assembly-wizard-model";
import {
  ASSEMBLY_MODES,
  GOLDEN_GATE_ENZYME_OPTIONS,
  defaultAssemblyProductName,
  disambiguatedDisplayNames,
  goldenGateActiveEnzymeNames,
  resolveOverlapPolicy,
  type GoldenGateDigestChoice,
} from "../../assembly-model";
import { JunctionPanel } from "../wizard/JunctionPanel";
import type { SelectedJunctionItem } from "../wizard/JunctionPanelSurface";
import type { ReactionSchematicView } from "../wizard/ReactionSchematic";
import { WizardFooter, type WizardFooterPcrOption } from "../wizard/WizardFooter";
import { WizardQuadrant, WizardQuadrants } from "../wizard/WizardQuadrants";
import { WizardShell } from "../wizard/WizardShell";
import { productReadinessSummary } from "../wizard/gibson-readiness-model";
import {
  ProductPreviewQuadrant,
  PlannedProductOverview,
  GoldenGateProductSummary,
  HomologyProductOptions,
  GibsonProductSummary,
  ProductOutputOptions,
  type PlanningSchematic,
} from "./product-previews";
import { sequenceFocusAvailability, type SequenceFocusRequest } from "./product-inspector";
import type { ProductSelection } from "./product-inspection-model";
import { panelJunctions } from "./linear-junctions";
import { junctionEmptyReason, ProductsTable, ProductValidationQuadrant } from "./product-step";
import { FragmentsStepPanel } from "./fragments-step";
import { rowHasSource } from "./fragment-row-editor";
import {
  vectorInputResidues,
  chooseVectorMode,
  applyCutEnzyme,
  pcrPanelHint,
  vectorPlanFactsText,
  VectorStepPanel,
} from "./vector-step";
import {
  OverlappingPrimerDialog,
  FragmentCountDialog,
  FragmentOrderDialog,
  overlapSemanticsCopy,
} from "./dialogs";
import { readinessStateOf } from "./gibson-readiness";
import {
  gibsonVectorDetailText,
  vectorFactsText,
  primerDialogFragmentsOf,
  primerDesignRouteOf,
  gibsonCalloutsFor,
  gibsonPrimerNoticeFor,
  vectorCutSitesFor,
  vectorEnzymeRowsFor,
  vectorSitesReasonFor,
  goldenGateVectorPreparationFor,
  goldenGateVectorSiteRows,
  goldenGateSitesReasonFor,
  goldenGateVectorOverlay,
  selectedGoldenGateProductJunctionsFor,
  goldenGateProductSchematicView,
  selectedProductJunctionsFor,
  productSchematicView,
  workspaceActiveRowFor,
  pastedDocumentFor,
  canAddDocumentFor,
  vectorPartName,
  vectorNameOrFallback,
  shellSuspended,
} from "./assembly-derivations";
import { useAssemblyWizardState, type AssemblyDialogProps } from "./assembly-wizard-state";
import { useAssemblyWizardActions } from "./assembly-wizard-actions";
import { pcrSaveOptionOf } from "./assembly-creation";

/**
 * The creation projection's annotation result, or null.
 *
 * A failed projection names its problem; a successful one with clipped features
 * states which ones were kept partial, so the map warning never hides the fact
 * that a marker crosses the junction.
 */
function annotationNoticeOf(createPlan: CreatePlan | null): string | null {
  if (createPlan === null) return null;
  if (!createPlan.ok) return createPlan.message;
  if (createPlan.partial.length === 0) return null;
  return `${String(createPlan.partial.length)} feature(s) cross a fusion junction and keep their surviving bases on the product: ${createPlan.partial
    .map((entry) => entry.name)
    .join(", ")}.`;
}

/**
 * The molecule the product map draws.
 *
 * The science's residues and topology are always available; the creation
 * projection only adds successfully mapped annotations. An annotation problem
 * must not hide a product the science already produced.
 */
function productPreviewPayload(
  selectedProduct: AssemblySuccess["products"][number] | null,
  productName: string,
  createPlan: CreatePlan | null,
): CreateDocumentPayload | null {
  if (selectedProduct === null) return null;
  const mapped = createPlan?.ok === true ? createPlan : null;
  return {
    name: productName.trim() === "" ? "Assembly product preview" : productName,
    molecule: "dna",
    topology: selectedProduct.topology,
    residues: selectedProduct.residues,
    ...(mapped?.features === undefined ? {} : { features: mapped.features }),
    ...(mapped?.primers === undefined ? {} : { primers: mapped.primers }),
  };
}

/**
 * The shared Product-step inspection selection (CU08): the junction the panel
 * has selected, whether its detail is open, the annotation selected inside it,
 * and the inspector's feature/primer selection. One keyed value, owned here —
 * the nearest shared owner of both consumers — and read through a candidate
 * mask so a candidate change or any input invalidation discards it. The empty
 * value is what the mask reads while no candidate is keyed.
 *
 * `junctionOpener` (CU09) is the focus bookkeeping the open itself produces:
 * the data-testid of the control that opened the detail — its overview row, a
 * schematic marker, or the map legend's action — stored as one fresh object per
 * open so a consumer can see "an open happened" even for the same control, and
 * discarded with the rest of the selection when the candidate changes.
 */
interface InspectionSelection {
  readonly candidateKey: string | null;
  readonly junctionId: string | null;
  readonly detailOpen: boolean;
  readonly item: SelectedJunctionItem | null;
  readonly productSelection: ProductSelection | null;
  readonly junctionOpener: { readonly testid: string } | null;
}

const EMPTY_INSPECTION: InspectionSelection = {
  candidateKey: null,
  junctionId: null,
  detailOpen: false,
  item: null,
  productSelection: null,
  junctionOpener: null,
};

/** The shell hint: what the operation does and refuses, per mode. */
function shellHint(
  isGoldenGate: boolean,
  isTerminalHomology: boolean,
  operation: string,
): JSX.Element {
  if (isGoldenGate) {
    return (
      <>
        Runs the in-process <code>{operation}</code> operation: it digests the vector and each
        insert at the selected Type IIS enzyme&apos;s two sites and ligates the cohesive ends of
        every junction into one circular product in the declared fragment order. The science reports
        the sites, overhangs and junctions; this wizard performs no cut arithmetic, predicts no
        fidelity and designs no primers.
      </>
    );
  }
  if (!isTerminalHomology) {
    return (
      <>
        Runs the in-process <code>{operation}</code> operation over the planned parts. The operation
        searches every fragment order and orientation for terminal homology of at least the overlap;
        this wizard performs no join or trim, and a part&apos;s +/- orientation calls the science
        reverse-complement helper.
      </>
    );
  }
  return (
    <>
      Runs the in-process <code>{operation}</code> operation over the planned parts. The vector is
      linearised by restriction cut, by PCR, or used directly; a template fragment sends the
      designed PCR amplicon and its two homology tails. The operation searches every fragment order
      and orientation for terminal homology of at least the overlap; this wizard performs no join,
      trim or overlap arithmetic.
    </>
  );
}

/**
 * Terminal-homology (Gibson and NEBuilder HiFi), In-Fusion and Golden Gate
 * cloning wizard. Every product, length, topology, composition and science
 * refusal comes from the science operation named by the mode; no product is
 * privileged and the list order is the science's documented presentation order.
 */
/**
 * The vector primer workbench props, resolved once. Keeping the optional-value
 * reads out of the dialog body keeps its branching in the tab switch alone.
 */
function vectorPrimerEditProps(args: {
  readonly design: VectorPrimerDesign | null;
  readonly lastValid: VectorPrimerDesign | null;
  readonly editRefusal: NamedError | null;
  readonly edited: boolean;
  readonly staleReason: string | null;
  readonly onEdit: (
    side: "forward" | "reverse",
    patch: { readonly name?: string; readonly sequence?: string },
  ) => void;
}): {
  readonly onEditVectorPrimer: typeof args.onEdit;
  readonly vectorPrimerEditRefusal: NamedError | null;
  readonly vectorPrimerStaleReason: string | null;
  readonly vectorPrimerBestEffort: boolean | null;
  readonly vectorPrimerTargetTmCelsius: number | null;
  readonly vectorPrimerEdited: boolean;
  readonly vectorPrimerLastValid: VectorPrimerDesign | null;
} {
  return {
    onEditVectorPrimer: args.onEdit,
    vectorPrimerEditRefusal: args.editRefusal,
    vectorPrimerStaleReason: args.staleReason,
    vectorPrimerBestEffort: args.design?.bestEffort ?? null,
    vectorPrimerTargetTmCelsius: args.design?.targetTmCelsius ?? null,
    vectorPrimerEdited: args.edited,
    vectorPrimerLastValid: args.lastValid,
  };
}

type PlanningPiece = PlanningSchematic["pieces"][number];
type PlanningJoin = PlanningSchematic["joins"][number];

/** The dialog's one source-sites projection for Golden Gate or the restriction path. */
function vectorSiteProjection(args: {
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly vectorSiteSummary: ReturnType<typeof goldenGateSiteSummary> | null;
  readonly enzyme: string;
  readonly sourceLength: number | null;
  readonly source: WizardSourceDocument | null;
  readonly cutEnzyme: string;
  readonly cutEnzyme2: string;
}): {
  readonly preparation: ReturnType<typeof goldenGateVectorPreparationFor> | null;
  readonly overlay: ReturnType<typeof goldenGateVectorOverlay> | null;
  readonly rows: ReturnType<typeof vectorEnzymeRowsFor>;
  readonly reason: string | null;
} {
  if (args.isGoldenGate) {
    const preparation = goldenGateVectorPreparationFor(
      args.vectorSiteSummary,
      args.enzyme,
      args.sourceLength,
    );
    return {
      preparation,
      overlay: goldenGateVectorOverlay(preparation),
      rows: goldenGateVectorSiteRows(preparation),
      reason: goldenGateSitesReasonFor(args.enzyme, preparation),
    };
  }
  const rows = vectorEnzymeRowsFor(
    vectorCutSitesFor(args.isTerminalHomology, args.source, args.cutEnzyme, args.cutEnzyme2),
  );
  return {
    preparation: null,
    overlay: null,
    rows,
    reason: vectorSitesReasonFor(args.isTerminalHomology, args.cutEnzyme, rows.length),
  };
}

/** The selected candidate's junction projection, one list for its chemistry. */
function productJunctionsOf(args: {
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly product: AssemblySuccess["products"][number] | null;
  readonly candidateKey: string | null;
}): ReturnType<typeof selectedProductJunctionsFor> {
  if (args.isGoldenGate) {
    return selectedGoldenGateProductJunctionsFor({
      product: args.product,
      ...(args.candidateKey === null ? {} : { candidateKey: args.candidateKey }),
    });
  }
  return selectedProductJunctionsFor({
    isTerminalHomology: args.isTerminalHomology,
    product: args.product,
    ...(args.candidateKey === null ? {} : { candidateKey: args.candidateKey }),
  });
}

/** The selected candidate's projected reaction schematic, per chemistry. */
function productSchematicOf(args: {
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly product: AssemblySuccess["products"][number] | null;
  readonly junctions: ReturnType<typeof selectedProductJunctionsFor>;
  readonly reports: readonly GoldenGateFragmentReport[];
}): ReactionSchematicView | null {
  if (args.isGoldenGate) {
    return goldenGateProductSchematicView({
      product: args.product,
      junctions: args.junctions,
      reports: args.reports,
    });
  }
  return args.isTerminalHomology
    ? productSchematicView({ product: args.product, junctions: args.junctions })
    : null;
}

/** The Golden Gate product tab's pending/refused/resolved display state. */
function goldenGateProductStatusOf(
  isGoldenGate: boolean,
  selectedProduct: AssemblySuccess["products"][number] | null,
  outcome: AssemblyOutcome | null,
): {
  readonly state: "pending" | "refused" | "resolved";
  readonly refusal: { readonly code: string; readonly message: string } | null;
} {
  if (!isGoldenGate) return { state: "pending", refusal: null };
  const refusal =
    outcome !== null && !outcome.ok ? { code: outcome.code, message: outcome.message } : null;
  if (selectedProduct !== null) return { state: "resolved", refusal };
  return { state: refusal === null ? "pending" : "refused", refusal };
}

/** The vector's known preparation, from the mode already chosen. */
function vectorPreparationOf(
  isGoldenGate: boolean,
  digest: GoldenGateDigestChoice,
  mode: VectorLinearization,
): string | null {
  // Golden Gate's selected Digestion choice is the vector's own mode fact; an
  // unsupported choice is a refusal, so its preparation stays pending rather
  // than borrowing a blanket Type IIS label from the method.
  if (isGoldenGate) return digest === "digest" ? "Type IIS digest" : null;
  switch (mode) {
    case "restriction":
      return "restriction cut";
    case "pcr":
      return "PCR template";
    case "direct":
      return "used directly";
    case "replace-region":
      return "region replaced";
  }
}

/** One planned source piece; the vector is first when the flow has one. */
function planningPiecesOf(args: {
  readonly vectorFree: boolean;
  readonly vectorName: string;
  readonly vectorPlan: PartPlanOutcome;
  readonly planned: readonly PlannedRow[];
  readonly isGoldenGate: boolean;
  readonly goldenGateDigest: GoldenGateDigestChoice;
  readonly vectorMode: VectorLinearization;
  readonly vectorOrientation: Orientation;
}): { readonly pieces: readonly PlanningPiece[]; readonly designed: readonly boolean[] } {
  const rawPieces: PlanningPiece[] = [];
  const designed: boolean[] = [];
  if (!args.vectorFree) {
    rawPieces.push({
      name: args.vectorName,
      length: args.vectorPlan.ok ? args.vectorPlan.part.length : null,
      topology: args.vectorPlan.ok ? args.vectorPlan.part.topology : "circular",
      role: "vector",
      // The declared direction and preparation the wizard already holds, never
      // a re-derived product fact.
      orientation: args.vectorOrientation,
      preparation: vectorPreparationOf(args.isGoldenGate, args.goldenGateDigest, args.vectorMode),
    });
    designed.push(true);
  }
  for (const entry of args.planned) {
    const part = entry.plan.part;
    if (part === null) continue;
    rawPieces.push({
      name: part.name,
      length: part.length,
      topology: part.topology,
      role: "insert",
      orientation: entry.row.orientation,
      // A Golden Gate insert has no per-part mode fact in this slice, so its
      // planned preparation stays pending instead of claiming a digest.
      preparation: args.isGoldenGate
        ? null
        : entry.row.sourceMode === "template"
          ? "PCR template"
          : "used directly",
    });
    // Whether this planned insert already carries a designed amplicon. The
    // join callout states only that, never a placed join or a coordinate.
    designed.push(entry.row.design?.amplicon != null);
  }
  const labels = disambiguatedDisplayNames(rawPieces.map((piece) => piece.name));
  return {
    pieces: rawPieces.map((piece, index) => ({
      ...piece,
      name: labels[index] ?? piece.name,
    })),
    designed,
  };
}

/** One join's prepared-tail fact, from the insert it brings in. */
function planningJoinLabel(piece: PlanningPiece, designed: boolean): string {
  if (piece.preparation === "PCR template") {
    return designed ? "designed homology tail" : "pending primer design";
  }
  return "direct ends";
}

/** The closing request on a circular intent, from the last insert's own tail. */
function planningClosingJoinLabel(piece: PlanningPiece, designed: boolean): string {
  if (piece.preparation === "PCR template") {
    return designed ? "designed closing homology" : "pending primer design";
  }
  return "closing join intended";
}

/** Consecutive intended joins, plus the closing request on a circular intent. */
function planningJoinsOf(
  pieces: readonly PlanningPiece[],
  designed: readonly boolean[],
  intention: "circular" | "linear",
): readonly PlanningJoin[] {
  const joins: PlanningJoin[] = [];
  for (let index = 1; index < pieces.length; index += 1) {
    const left = pieces[index - 1];
    const right = pieces[index];
    if (left === undefined || right === undefined) continue;
    joins.push({
      left: left.name,
      right: right.name,
      label: planningJoinLabel(right, designed[index] === true),
      verified: false,
    });
  }
  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  if (intention === "circular" && pieces.length > 1 && first !== undefined && last !== undefined) {
    joins.push({
      left: last.name,
      right: first.name,
      label: planningClosingJoinLabel(last, designed[designed.length - 1] === true),
      verified: false,
    });
  }
  return joins;
}

/** A linear intent keeps both ends free; a circular one closes them. */
function planningFreeEndsOf(
  pieces: readonly PlanningPiece[],
  intention: "circular" | "linear",
): readonly string[] {
  const first = pieces[0];
  const last = pieces[pieces.length - 1];
  if (intention !== "linear" || first === undefined || last === undefined) return [];
  return [`${first.name} 5′ end`, `${last.name} 3′ end`];
}

/**
 * GU9: the planned assembly overview, built only from already-resolved parts,
 * the declared vector mode and orientation, and each row's declared mode. It is
 * a labeled schematic of sources, intended joins and free ends, never a map and
 * never a finished molecule.
 */
function planningSchematicOf(args: {
  readonly vectorFree: boolean;
  readonly vectorName: string;
  readonly vectorPlan: PartPlanOutcome;
  readonly planned: readonly PlannedRow[];
  readonly isGoldenGate: boolean;
  readonly goldenGateDigest: GoldenGateDigestChoice;
  readonly vectorMode: VectorLinearization;
  readonly vectorOrientation: Orientation;
  readonly intention: "circular" | "linear";
}): PlanningSchematic {
  const { pieces, designed } = planningPiecesOf(args);
  return {
    pieces,
    joins: planningJoinsOf(pieces, designed, args.intention),
    freeEnds: planningFreeEndsOf(pieces, args.intention),
    intention: args.intention,
  };
}

/** GU1: resolve the dialog's policy, or leave it absent for the dialog's own refusal. */
function overlapPolicyOf(choice: PrimerChoice): ResolvedOverlapPolicy | undefined {
  try {
    return resolveOverlapPolicy(choice);
  } catch {
    return undefined;
  }
}

/** The coordinator's one target for the Product action, or none when ready. */
function productRemedyTargetOf(remedy: ProductRemedy | null): RemedyTarget | null {
  if (remedy === null) return null;
  return remedy.target;
}

/** GU7: one Product action for the readiness reason, or none when ready. */
function readinessActionOf(
  remedy: ProductRemedy | null,
  running: boolean,
  select: (target: RemedyTarget) => void,
): ReadinessAction | undefined {
  if (remedy === null) return undefined;
  return {
    code: remedy.code,
    label: remedy.label,
    busy: running,
    disabled: running,
    onSelect: () => {
      select(remedy.target);
    },
  };
}

/** Reuse the published target. A tab-only remedy can navigate from another
 * step, but never renders a generic product button or a dead same-tab control. */
function preparationAction(
  readiness: AssemblyReadiness,
  current: string,
  action: ReadinessAction | undefined,
): ReadinessAction | undefined {
  if (readiness.phase === "ready" || readiness.phase === "calculating") return undefined;
  const { target } = readiness.reason;
  if (target === null || remedyTabFor(target) === current) return undefined;
  if (target.kind === "tab") return undefined;
  return action;
}

// eslint-disable-next-line complexity -- GX9: one dialog owns the step tabs, readiness state, nested dialogs and one create payload
export function AssemblyDialog(props: AssemblyDialogProps): JSX.Element {
  const {
    mode,
    entry = "single",
    recent,
    onOpenRecent,
    onSelectFile,
    onDropSource,
    suspended = false,
    goldenGateSettings = DEFAULT_GOLDEN_GATE_SETTINGS,
    onOpenGoldenGateSettings,
    onClose,
  } = props;
  const state = useAssemblyWizardState(props);
  const {
    isTerminalHomology,
    vectorFree,
    historyNodeName,
    overlapWindowText,
    operationName,
    dnaDocuments,
    offerOrder,
    selectionFor,
    tab,
    setTab,
    vectorDocumentId,
    vectorSelection,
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
    setVectorModeChosen,
    cutEnzyme,
    setCutEnzyme,
    cutEnzyme2,
    setCutEnzyme2,
    setCutKey,
    vectorPrimerDesign,
    vectorPrimerLastValid,
    vectorPrimerError,
    vectorPrimerEditRefusal,
    vectorPrimerEdited,
    vectorPrimerStaleReason,
    primerStaleReason,
    primerLastValid,
    vectorDesigning,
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
    rows,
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
    sourceBusy,
    sourceListOpen,
    setSourceListOpen,
    planError,
    overlapValid,
    selectedIndex,
    setSelectedIndex,
    runPartNames,
    productName,
    setProductName,
    autoProductNameRef,
    createError,
    setCreateError,
    savePcrDocuments,
    setSavePcrDocuments,
    running,
    activeRowKey,
    setActiveRowKey,
    workspaceNotice,
    nestedDialogOpen,
    dialogRef,
    nestedOpenerRef,
    invalidate,
    clearDesigns,
    vectorRange,
    vectorSource,
    vectorSourceInput,
    captureSites,
    selectedSite,
    regenerationTargets,
    chooseVectorDocument,
    changeVectorSelection,
    changeRowSelection,
    noteWorkspaceRefusal,
    editPrimer,
    updateRow,
  } = state;
  const actions = useAssemblyWizardActions(props, state);
  const {
    vectorPlan,
    displayPcrJunction,
    planned,
    isGoldenGate,
    goldenGateEnzymeDetails,
    goldenGateDigestChoices,
    goldenGateDigestProblem,
    vectorSiteSummary,
    vectorRegionText,
    fragmentReports,
    fragmentReportFor,
    addDocumentFragment,
    pickSource,
    addPastedFragment,
    removeRow,
    moveRow,
    applyFragmentCount,
    applyFragmentOrder,
    outcome,
    planRefusal,
    designVectorPair,
    editVectorPrimer,
    choosePrimers,
    selectedProduct,
    createPlan,
    readiness,
    assemblyMinimum,
    primerDialogFacts,
    productRemedy,
    create,
  } = actions;
  const productSummary = productReadinessSummary(selectedProduct);
  const chooseProduct = (index: number): void => {
    setSelectedIndex(index);
    const suggestion = defaultAssemblyProductName(mode, runPartNames);
    setProductName((current) =>
      current === "" || current === autoProductNameRef.current ? suggestion : current,
    );
    autoProductNameRef.current = suggestion;
    setCreateError(null);
  };

  /**
   * GU1: the dialog renders the same policy the design and assembly use. A
   * malformed fixed length is the dialog's own refusal, not a crash; keep the
   * prop absent so the field shows its default and the design call names it.
   */
  const overlapPolicy = overlapPolicyOf(primerChoice);

  /**
   * GU4: reopening seeds the exact committed regeneration boxes.
   */
  const regenerationSeed = regenerationSeedOf(primerChoice, regenerationTargets);

  const gibsonPrimerNotice = gibsonPrimerNoticeFor(isTerminalHomology, rows);
  const hasTemplateRows = rows.some((row) => row.sourceMode === "template");
  const canOpenOverlappingPrimerDialog = isTerminalHomology && gibsonPrimerNotice === null;
  const unifiedPrimerDesign = canOpenOverlappingPrimerDialog && vectorPrimerDesign === null;

  /**
   * GU7: one Product remedy routes to the step that owns the fix and focuses
   * the control the step published with `data-remedy-focus`. The tab switch
   * happens first; the focus waits for that step's panel to mount.
   */
  const focusRemedy = (target: RemedyTarget): void => {
    const destinationTab = remedyTabFor(target);
    setTab(destinationTab);
    if ("rowKey" in target && target.rowKey !== undefined) setActiveRowKey(target.rowKey);
    const hook = remedyFocusSelectorFor(target);
    const attempt = (remaining: number): void => {
      window.requestAnimationFrame(() => {
        const root = dialogRef.current;
        if (!root) return;
        const control =
          hook === null
            ? null
            : root.querySelector<HTMLElement>(`[data-remedy-focus="${hook}"]:not(:disabled)`);
        if (control !== null) {
          // A focus target nested in a disclosure must be visible before it
          // can receive focus; a summary itself toggles that disclosure.
          const details = control.closest("details");
          if (details !== null && !details.open && control.tagName !== "SUMMARY") {
            details.open = true;
            window.requestAnimationFrame(() => {
              if (control.isConnected) control.focus();
            });
            return;
          }
          control.focus();
          return;
        }
        if (remaining > 0) {
          attempt(remaining - 1);
          return;
        }
        const destination = root.querySelector<HTMLElement>(
          `#assembly-tab-${destinationTab}[aria-selected="true"]`,
        );
        destination?.focus();
      });
    };
    attempt(2);
  };

  /**
   * VF06 unified workflow: with a template row present, every primer-design
   * remedy/control opens the single overlapping primer dialog, whose `Choose
   * primers` call designs the required vector and template PCR pairs together.
   * A vector-only state or an existing pair keeps the direct vector path at the
   * current resolved target. Every other target keeps focus/navigation.
   */
  const primerDesignRoute = (target: RemedyTarget) =>
    primerDesignRouteOf({
      isTerminalHomology,
      target,
      hasTemplateRows,
      hasVectorDesign: vectorPrimerDesign !== null,
      targetTmCelsius: primerChoice.targetTmCelsius,
    });

  const openOverlappingPrimerDialog = (): void => {
    setTab("product");
    setPrimerDialogOpen(true);
  };

  const performRemedy = (target: RemedyTarget): void => {
    const route = primerDesignRoute(target);
    if (route?.kind === "dialog") {
      openOverlappingPrimerDialog();
      return;
    }
    if (route?.kind === "direct-vector") {
      focusRemedy(target);
      void designVectorPair(route.targetTm);
      return;
    }
    focusRemedy(target);
  };

  const openPrimerDesign = (): void => {
    performRemedy({ kind: "primer-design", occurrenceId: "fragment" });
  };

  const designVectorFromControl = (): void => {
    const route = primerDesignRoute({ kind: "primer-design", occurrenceId: "vector" });
    if (route?.kind === "dialog") {
      openOverlappingPrimerDialog();
      return;
    }
    const targetTm =
      route?.kind === "direct-vector" ? route.targetTm : (primerChoice.targetTmCelsius ?? 60);
    void designVectorPair(targetTm);
  };

  const readinessAction = readinessActionOf(productRemedy, running, performRemedy);
  const navigationAction = preparationAction(readiness, tab, readinessAction);

  // The opt-in PCR product documents. They exist only for the terminal-homology
  // flow, so the other modes hide the control instead of offering a dead box.
  const pcrSaveOption = ((): WizardFooterPcrOption | undefined => {
    if (!isTerminalHomology) return undefined;
    const option = pcrSaveOptionOf(createPlan);
    return {
      enabled: option.enabled,
      reason: option.reason,
      checked: savePcrDocuments,
      onChange: setSavePcrDocuments,
    };
  })();

  /**
   * CU11: inspect a resolved Prepared DNA source in this same wizard. The
   * handlers only move to the owning step and focus an existing control there;
   * they never change a source, candidate, document, History or plan.
   */
  const inspectVectorSource = (): void => {
    if (vectorFree || vectorSource === undefined || vectorDocumentId === "") return;
    setTab("vector");
    window.requestAnimationFrame(() => {
      dialogRef.current
        ?.querySelector<HTMLElement>('[data-testid="assembly-vector-source"]')
        ?.focus();
    });
  };
  const inspectFragmentSource = (rowKey: string): void => {
    const row = rows.find((entry) => entry.rowKey === rowKey);
    if (row === undefined || !rowHasSource(row)) return;
    setTab("fragments");
    setActiveRowKey(rowKey);
    window.requestAnimationFrame(() => {
      const root = dialogRef.current;
      if (root === null) return;
      const inspector =
        Array.from(
          root.querySelectorAll<HTMLElement>(
            '[data-testid="assembly-fragment-inspector"][data-row-key]',
          ),
        ).find((element) => element.dataset.rowKey === rowKey) ?? null;
      const insertRow =
        Array.from(
          root.querySelectorAll<HTMLElement>(
            '[data-testid="assembly-insert-slot"] li[data-row-key]',
          ),
        ).find((element) => element.dataset.rowKey === rowKey) ?? null;
      const destination = inspector ?? insertRow;
      if (destination === null) return;
      const control = destination.querySelector<HTMLElement>(
        "select:not([disabled]), input:not([disabled]), button:not([disabled]), textarea:not([disabled])",
      );
      if (control !== null) control.focus();
      else destination.focus();
    });
  };

  const planning = planningSchematicOf({
    vectorFree,
    vectorName: vectorNameOrFallback(vectorPlan),
    vectorPlan,
    planned,
    isGoldenGate,
    goldenGateDigest,
    vectorMode: gibsonVectorMode,
    vectorOrientation,
    intention: productTopology,
  });

  const previewPayload = productPreviewPayload(selectedProduct, productName, createPlan);
  const annotationNotice = annotationNoticeOf(createPlan);

  /**
   * A declared topology change invalidates everything that depends on it: the
   * close-tail primer designs, the published answer and the chosen candidate.
   * Sources, regions and the overlap minimum stay.
   */
  const changeTopology = (next: "circular" | "linear"): void => {
    if (next === productTopology) return;
    setProductTopology(next);
    clearDesigns();
    setSelectedIndex(null);
    setCreateError(null);
    invalidate();
  };

  const { label, operation } = ASSEMBLY_MODES[mode];
  const canAddDocument = canAddDocumentFor(offerOrder, vectorDocumentId, rows);
  const gibsonVectorDetail = gibsonVectorDetailText({
    isTerminalHomology,
    mode: gibsonVectorMode,
    site: selectedSite,
    design: vectorPrimerDesign,
    junction: displayPcrJunction,
  });
  const vectorFacts = vectorFactsText({
    plan: vectorPlan,
    isTerminalHomology,
    detail: gibsonVectorDetail,
    region: vectorRegion,
  });

  const primerDialogFragments = primerDialogFragmentsOf(rows, planned, selectionFor);
  // One callout per junction, in planned order: each insert's forward tail,
  // then the last insert's reverse tail for a circular product. A direct row
  // has no pair and contributes none, so the single-insert callouts are
  // unchanged.
  const gibsonCallouts = gibsonCalloutsFor(
    isTerminalHomology,
    vectorPartName(vectorPlan),
    rows,
    circularOnly,
  );

  // Enzyme rows are the science's own site search, one row per cut, keyed like
  // the `Site of insertion` choices so a row click is the same selection.
  const siteProjection = vectorSiteProjection({
    isGoldenGate,
    isTerminalHomology,
    vectorSiteSummary,
    enzyme: goldenGateEnzyme,
    sourceLength: vectorSourceInput?.residues.length ?? null,
    source: vectorSourceInput,
    cutEnzyme,
    cutEnzyme2,
  });
  const goldenGatePreparation = siteProjection.preparation;
  const goldenGateOverlay = siteProjection.overlay;
  const vectorEnzymeRows = siteProjection.rows;
  const vectorSitesReason = siteProjection.reason;

  // The science publishes each fusion's actual terminal match on the product,
  // so the schematic reads those facts directly instead of re-deriving a
  // boundary from planned part lengths and designed tails.
  //
  // The selected candidate's caller-supplied stable identity scopes the
  // attached evidence projection to this dialog's current choice, and keys the
  // shared inspection selection (CU08): every candidate change and every input
  // invalidation — which resets `selectedIndex` to null — therefore discards
  // the selected join, the open detail, the selected annotation and the Focus
  // request, even when the replacing product reuses the same local
  // `junction-N` ids for different joins. The wizard's plan key is not in this
  // component's scope; no new identity is minted and nothing is recomputed for
  // the seam.
  const junctionCandidateKey =
    selectedIndex === null ? null : `product-choice-${String(selectedIndex)}`;
  const selectedProductJunctions = productJunctionsOf({
    isGoldenGate,
    isTerminalHomology,
    product: selectedProduct,
    candidateKey: junctionCandidateKey,
  });
  // The shared result schematic (CU07) is one projected view over the very
  // junctions derived above, so it never starts a second pipeline. Golden Gate
  // uses the same schematic from its resolved composition and junction facts.
  const productSchematic = productSchematicOf({
    isGoldenGate,
    isTerminalHomology,
    product: selectedProduct,
    junctions: selectedProductJunctions,
    reports: fragmentReports,
  });
  // The junction panel draws the product window with its mapped annotations.
  // The preview payload carries exactly the features and primers the new
  // document would receive; residues alone would leave every junction blank.
  const productDocumentForJunctions = useMemo(
    () =>
      previewPayload === null
        ? null
        : moleculeDocumentFromDraft({
            documentId: "assembly-product-junctions",
            name: "Product",
            molecule: "dna",
            topology: previewPayload.topology,
            residues: previewPayload.residues,
            ...(previewPayload.features === undefined ? {} : { features: previewPayload.features }),
            ...(previewPayload.primers === undefined ? {} : { primers: previewPayload.primers }),
          }),
    [previewPayload],
  );

  // ---------------------------------------------------------------- CU08
  // One keyed inspection selection, shared by the junction panel and the
  // product inspector. The mask below reads it empty the instant the candidate
  // key changes, and the effect clears the stored value so switching back to a
  // candidate cannot resurrect what the change discarded. Every setter derives
  // from the masked effective state, so a stale stored field is never spread
  // back into the new candidate's selection.
  const [inspection, setInspection] = useState<InspectionSelection>(EMPTY_INSPECTION);
  const [focusRequest, setFocusRequest] = useState<SequenceFocusRequest | null>(null);
  const focusRequestSequence = useRef(0);
  useEffect(() => {
    setInspection((current) =>
      current.candidateKey === junctionCandidateKey ? current : EMPTY_INSPECTION,
    );
    setFocusRequest((current) =>
      current === null || current.candidateKey === junctionCandidateKey ? current : null,
    );
  }, [junctionCandidateKey]);
  const effectiveInspection =
    inspection.candidateKey === junctionCandidateKey ? inspection : EMPTY_INSPECTION;
  const effectiveFocusRequest =
    focusRequest !== null && focusRequest.candidateKey === junctionCandidateKey
      ? focusRequest
      : null;
  const currentJunction =
    effectiveInspection.junctionId === null
      ? null
      : (selectedProductJunctions.find(
          (junction) => junction.id === effectiveInspection.junctionId,
        ) ?? null);
  // The Focus gate reads the same facts the panels draw: a valid create
  // payload, the current junction's published position or the resolved spans
  // of the selected product region. Nothing here measures or infers either.
  const focusAvailability = sequenceFocusAvailability({
    productValid: previewPayload !== null,
    junction: currentJunction,
    payload: previewPayload,
    selection: effectiveInspection.productSelection,
  });

  /** Stores `patch` over the masked effective state under the current key. */
  const patchInspection = (patch: Partial<Omit<InspectionSelection, "candidateKey">>): void => {
    setInspection((current) => {
      const base = current.candidateKey === junctionCandidateKey ? current : EMPTY_INSPECTION;
      return {
        ...base,
        candidateKey: junctionCandidateKey,
        ...patch,
      };
    });
  };
  const openJunction = (id: string, openerTestid: string): void => {
    // Defensive: only an id the current candidate's junction list carries. The
    // opener testid is stored with the selection (CU09): it is the control the
    // detail was opened from — an overview row, a schematic marker, or the map
    // legend's action — so focus can follow the open to the detail heading and
    // Back can return to that exact launcher while it is still reachable.
    if (junctionCandidateKey === null) return;
    if (!selectedProductJunctions.some((junction) => junction.id === id)) return;
    patchInspection({ junctionId: id, detailOpen: true, junctionOpener: { testid: openerTestid } });
  };
  const closeJunctionDetail = (): void => {
    // Back keeps the selected ID: the overview row stays selected and the next
    // open continues from this junction.
    patchInspection({ detailOpen: false });
  };
  const stepJunction = (delta: number): void => {
    // Bounded by the visible junctions, the same rule the panel renders.
    const visible = panelJunctions(selectedProductJunctions, productTopology);
    const position = visible.findIndex(
      (junction) => junction.id === effectiveInspection.junctionId,
    );
    if (position < 0) return;
    const next = visible[position + delta];
    if (next === undefined) return;
    patchInspection({ junctionId: next.id });
  };
  const selectJunctionItem = (item: SelectedJunctionItem | null): void => {
    patchInspection({ item });
  };
  const changeProductSelection = (next: ProductSelection | null): void => {
    patchInspection({ productSelection: next });
  };
  const requestSequenceFocus = (): void => {
    // One focus request per interaction: a fresh sequence number makes even an
    // unchanged target a new request, and the candidate key scopes it. The
    // availability gate already refused a missing position or region.
    if (
      junctionCandidateKey === null ||
      !focusAvailability.enabled ||
      focusAvailability.target === null
    ) {
      return;
    }
    focusRequestSequence.current += 1;
    setFocusRequest({
      candidateKey: junctionCandidateKey,
      sequence: focusRequestSequence.current,
      target: focusAvailability.target,
    });
  };

  // The one gate. The canonical readiness decides whether Assemble may run;
  // the dialog only turns its reason into the footer's sentence. The old
  // `assembleRefusal` path is subsumed: busy, a plan refusal, a science
  // refusal, a missing product and an unchosen product are all readiness
  // states now.
  const assembleBlockedReason =
    readiness.phase === "ready"
      ? null
      : {
          code: readiness.reason.code,
          message: `${readiness.reason.message}. ${readiness.reason.nextAction}.`,
        };

  // A pasted row has no open document, so its workspace is a read-only
  // projection of the residues the row was validated with. The row's key keeps
  // the projection identity stable while the dialog is open.
  const workspaceActiveRow = workspaceActiveRowFor(rows, activeRowKey);
  const pastedWorkspaceDocument = useMemo(
    () => pastedDocumentFor(workspaceActiveRow),
    [workspaceActiveRow],
  );

  /**
   * The mode's own model and its named limits. They describe what the
   * operation does and refuses, not what this assembly is, so they belong in
   * the shell's technical disclosure rather than beside the plan.
   */
  const technical = (
    <div className="assembly-limits" data-testid="assembly-limits">
      <h3>Model and limits</h3>
      <ul>
        <li>
          The operation is <strong>value-only</strong>: residues in, residues out.{" "}
          {isTerminalHomology
            ? "The wizard remaps source features with the ligation rules and records each source's product span at creation; a feature that crosses a fusion junction, an unknown composition, or two sources sharing an id refuses by name instead of being clipped."
            : "Features are not remapped onto the product, so a product document has no features even when the vector or a fragment did."}
        </li>
        <li>
          The plan is computed as it stands, without a separate run step. An answer with several
          valid products is never auto-chosen: they are shown unranked and exactly one is required
          before assembling (<code className="assembly-code">assembly.product.choice-required</code>
          ).
        </li>
        {isGoldenGate ? (
          <>
            <li>
              This slice assembles one or more inserts, each with two existing flanking Type IIS
              sites, in the row order. Adjacent rows must share cohesive ends, and with more than
              one insert a repeated junction overhang is refused because it cannot identify the
              order. Overhang adjustment, the fidelity matrix, the PCR-then-digest path (primer
              design), non-Type IIS vector cuts and multi-enzyme mixes are named refusals rather
              than approximations. Golden Gate Settings is available from the enzyme selector in the
              Vector step and from the Actions menu.
            </li>
            <li>
              Assembly fidelity is <strong>not predicted</strong>: the Potapov 2018
              overhang-mispairing dataset is absent, so no percentage is shown. Palindromic
              overhangs, and complementary overhangs at different junctions, are legal and are
              reported as warnings, not refused.
            </li>
            <li>
              Rotating a circular vector to the insertion point and slicing a region are index
              operations; reverse complements call the science operation&apos;s own helper. Gateway
              and TOPO entries are not offered.
            </li>
          </>
        ) : isTerminalHomology ? (
          <>
            <li>
              The overlapping pair and amplicon come from <code>overlapping-primer-design</code> and{" "}
              <code>pcr-amplification</code>. The design searches the {overlapWindowText} base
              overlap window for the arm whose own duplex Tm is nearest the Overlap target Tm (the
              guide&apos;s 50 °C default), with a fixed 40-base option. {label} owns that window.
              The two regenerate boxes send the missing half of a split restriction site as a typed
              request; the added bases are shown on the primer row and carried into the product.
            </li>
            <li>
              The overlap is the <strong>minimum</strong> terminal homology per junction; which
              junctions actually join, in which order and orientation, is the operation&apos;s graph
              search, never the row order. A direct fragment has no designed pair, so no overlap
              callout is guessed from its product sequence.
            </li>
            <li>
              The <code>Also save each PCR product</code> option can write each PCR product as an
              intermediate linear DNA document; the dialog creates no other intermediate files.
            </li>
            <li>
              Rotating a circular vector to a chosen cut and slicing a region are index operations;
              every cut comes from the science restriction helpers, and reverse complements call the
              science operation&apos;s own helper. Gateway and TOPO entries are not offered, and
              AddGene import is not part of this wizard.
            </li>
          </>
        ) : (
          <>
            <li>
              In-Fusion keeps the whole/selection/insertion-point vector path: primer design, an
              annealing tail or an amplicon is not shown for this mode, and every part is a blunt
              double-stranded residue string.
            </li>
            <li>
              The overlap is the <strong>minimum</strong> terminal homology per junction; which
              junctions actually join, in which order and orientation, is the operation&apos;s graph
              search, never the row order.
            </li>
            <li>
              The product list is the operation&apos;s whole answer in a documented canonical order;
              this wizard privileges no product and shows them unranked.
            </li>
            <li>
              Rotating a circular vector to the insertion point and slicing a region are index
              operations; reverse complements call the science operation&apos;s own helper. Gateway
              and TOPO entries are not offered.
            </li>
          </>
        )}
      </ul>
    </div>
  );

  const vectorPrimerPanelProps = vectorPrimerEditProps({
    design: vectorPrimerDesign,
    lastValid: vectorPrimerLastValid,
    editRefusal: vectorPrimerEditRefusal,
    edited: vectorPrimerEdited,
    staleReason: vectorPrimerStaleReason,
    onEdit: editVectorPrimer,
  });

  // VF06F2: when the owner elected to choose the set while simulating, the
  // persisted enabled subset bounds the enzyme picker; unchecked keeps all nine
  // supported enzymes available for a manual choice.
  const activeGoldenGateNames = goldenGateActiveEnzymeNames(goldenGateSettings);
  const goldenGateOptions = GOLDEN_GATE_ENZYME_OPTIONS.filter((option) =>
    activeGoldenGateNames.includes(option.name),
  );

  // R4: one product tab projects selected product, semantic labels and the
  // committed overlap request; the branches are display states, not new biology.
  const goldenGateProductStatus = goldenGateProductStatusOf(isGoldenGate, selectedProduct, outcome);
  // eslint-disable-next-line complexity
  const tabPanel = ((): JSX.Element => {
    if (tab === "vector") {
      return (
        <VectorStepPanel
          productSummary={productSummary}
          readiness={readiness}
          navigationAction={navigationAction}
          onRemedyTarget={performRemedy}
          productTopology={productTopology}
          onProductTopologyChange={changeTopology}
          source={vectorSource}
          documentId={vectorDocumentId}
          selection={vectorSelection}
          range={vectorRange}
          sites={vectorEnzymeRows}
          sitesReason={vectorSitesReason}
          plan={vectorPlan}
          facts={vectorFacts}
          planFactsText={vectorPlanFactsText(vectorPlan)}
          offerOrder={offerOrder}
          recent={recent}
          sourceBusy={sourceBusy}
          sourceListOpen={sourceListOpen}
          isGoldenGate={isGoldenGate}
          enzyme={goldenGateEnzyme}
          enzymeOptions={goldenGateOptions}
          onOpenGoldenGateSettings={onOpenGoldenGateSettings}
          enzymeDetails={goldenGateEnzymeDetails}
          digest={goldenGateDigest}
          digestChoices={goldenGateDigestChoices}
          digestProblem={goldenGateDigestProblem}
          regionText={vectorRegionText}
          isTerminalHomology={isTerminalHomology}
          goldenGatePreparation={goldenGatePreparation}
          goldenGateOverlay={goldenGateOverlay}
          goldenGateResolvedJunctions={selectedProductJunctions}
          mode={gibsonVectorMode}
          cutEnzyme={cutEnzyme}
          cutEnzyme2={cutEnzyme2}
          selectedSite={selectedSite}
          captureSites={captureSites}
          pcrHint={pcrPanelHint({
            label,
            plan: vectorPlan,
            junction: displayPcrJunction,
            topology: vectorSourceInput?.topology,
          })}
          vectorDesignLabel={unifiedPrimerDesign ? "Design PCR primers" : "Design vector primers"}
          designingVector={vectorDesigning}
          primerDesign={vectorPrimerDesign}
          primerError={vectorPrimerError}
          {...vectorPrimerPanelProps}
          orientation={vectorOrientation}
          region={vectorRegion}
          positionText={vectorPositionText}
          linearise={vectorLinearise}
          workspaceNotice={workspaceNotice}
          onChangeSelection={changeVectorSelection}
          onSelectionRefused={noteWorkspaceRefusal}
          onChooseDocument={chooseVectorDocument}
          onToggleSourceList={() => {
            setSourceListOpen((current) => (current === "vector" ? null : "vector"));
          }}
          onBrowse={() => {
            void pickSource("vector", onSelectFile, "browse");
          }}
          onChooseRecent={(recentId) => {
            void pickSource("vector", () => onOpenRecent(recentId), "list");
          }}
          onDropFile={(file) => {
            void pickSource("vector", () => onDropSource(file), "drop");
          }}
          onEnzyme={(name) => {
            const next = GOLDEN_GATE_ENZYME_OPTIONS.find((option) => option.name === name);
            if (next !== undefined) {
              setGoldenGateEnzyme(next.name);
              invalidate();
            }
          }}
          onDigest={(choice) => {
            setGoldenGateDigest(choice);
            invalidate();
          }}
          onMarkModeChosen={() => {
            setVectorModeChosen(true);
          }}
          onChooseMode={(mode) => {
            chooseVectorMode({
              mode,
              residues: vectorInputResidues(vectorSourceInput),
              cutEnzyme,
              cutEnzyme2,
              setChosen: setVectorModeChosen,
              setMode: setGibsonVectorMode,
              setCutKey,
              clearDesigns,
              invalidate,
            });
          }}
          onCutEnzyme={(name) => {
            applyCutEnzyme({
              next: name,
              residues: vectorInputResidues(vectorSourceInput),
              other: cutEnzyme2,
              first: true,
              setCutEnzyme,
              setCutEnzyme2,
              setCutKey,
              clearDesigns,
              invalidate,
            });
          }}
          onCutEnzyme2={(name) => {
            applyCutEnzyme({
              next: name,
              residues: vectorInputResidues(vectorSourceInput),
              other: cutEnzyme,
              first: false,
              setCutEnzyme,
              setCutEnzyme2,
              setCutKey,
              clearDesigns,
              invalidate,
            });
          }}
          onSite={(key) => {
            setCutKey(key);
            clearDesigns();
            invalidate();
          }}
          onDesignVector={designVectorFromControl}
          onRegion={(region) => {
            setVectorRegion(region);
            invalidate();
          }}
          onPositionText={(text) => {
            setVectorPositionText(text);
            invalidate();
          }}
          onLinearise={(checked) => {
            setVectorLinearise(checked);
            invalidate();
          }}
          onOrientation={(orientation) => {
            setVectorOrientation(orientation);
            if (isTerminalHomology) clearDesigns();
            invalidate();
          }}
        />
      );
    }

    if (tab === "fragments") {
      return (
        <FragmentsStepPanel
          productSummary={productSummary}
          readiness={readiness}
          navigationAction={navigationAction}
          onOpenPrimerDesign={openPrimerDesign}
          primerStaleReason={primerStaleReason}
          primerLastValid={primerLastValid}
          productTopology={productTopology}
          onProductTopologyChange={changeTopology}
          rows={rows}
          planned={planned}
          documents={dnaDocuments}
          pastedDocument={pastedWorkspaceDocument}
          activeRowKey={activeRowKey}
          isGoldenGate={isGoldenGate}
          enzyme={goldenGateEnzyme}
          entry={entry}
          isTerminalHomology={isTerminalHomology}
          canAddDocument={canAddDocument}
          workspaceNotice={workspaceNotice}
          nestedOpenerRef={nestedOpenerRef}
          offerOrder={offerOrder}
          vectorDocumentId={vectorDocumentId}
          selectionFor={selectionFor}
          fragmentReportFor={fragmentReportFor}
          pasteText={pasteText}
          setPasteText={setPasteText}
          pasteError={pasteError}
          addPastedFragment={addPastedFragment}
          recent={recent}
          sourceBusy={sourceBusy}
          sourceListOpen={sourceListOpen}
          setSourceListOpen={setSourceListOpen}
          pickSource={pickSource}
          onSelectFile={onSelectFile}
          onOpenRecent={onOpenRecent}
          onDropSource={onDropSource}
          changeRowSelection={changeRowSelection}
          noteWorkspaceRefusal={noteWorkspaceRefusal}
          addDocumentFragment={addDocumentFragment}
          removeRow={removeRow}
          moveRow={moveRow}
          updateRow={updateRow}
          setCountDialogOpen={setCountDialogOpen}
          setOrderDialogOpen={setOrderDialogOpen}
          editPrimer={editPrimer}
          setActiveRowKey={setActiveRowKey}
        />
      );
    }

    return (
      <WizardQuadrants testId="assembly-quad-product">
        <ProductPreviewQuadrant
          selectedProduct={selectedProduct}
          planning={planning}
          previewPayload={previewPayload}
          plan={createPlan}
          annotationNotice={annotationNotice}
          productTopology={productTopology}
          junctions={selectedProductJunctions}
          overlapSemantics={primerChoice?.overlapSemantics ?? "v1-arm"}
          requestedShared={primerChoice?.fixedOverlapLength ?? null}
          selection={effectiveInspection.productSelection}
          onSelectionChange={changeProductSelection}
          focusRequest={effectiveFocusRequest}
          currentJunction={currentJunction}
          onOpenJunction={openJunction}
        />
        <WizardQuadrant quadrant="config" modifier="config" testId="assembly-quad-product-config">
          {isGoldenGate ? (
            <GoldenGateProductSummary
              enzyme={goldenGateEnzyme}
              vectorPlan={vectorPlan}
              vectorSiteSummary={vectorSiteSummary}
              reports={fragmentReports}
              state={goldenGateProductStatus.state}
              refusal={goldenGateProductStatus.refusal}
            />
          ) : (
            <>
              {isTerminalHomology && (
                <GibsonProductSummary
                  primerNotice={gibsonPrimerNotice}
                  onChoosePrimers={() => {
                    if (gibsonPrimerNotice === null) setPrimerDialogOpen(true);
                  }}
                  vectorFree={vectorFree}
                  vectorPlan={vectorPlan}
                  rows={rows}
                  planned={planned}
                  callouts={gibsonCallouts}
                  onInspectVector={
                    !vectorFree && vectorSource !== undefined && vectorDocumentId !== ""
                      ? inspectVectorSource
                      : undefined
                  }
                  onInspectFragment={inspectFragmentSource}
                />
              )}
              {pcrSaveOption !== undefined && <ProductOutputOptions option={pcrSaveOption} />}
              <HomologyProductOptions
                overlapText={overlapText}
                overlapValid={overlapValid}
                designedOverlapMinimum={
                  assemblyMinimum.source === "design" && Number.isFinite(assemblyMinimum.minimum)
                    ? assemblyMinimum.minimum
                    : null
                }
                semantics={
                  overlapSemanticsCopy(primerChoice?.overlapSemantics === "v2-shared").sentence
                }
                productTopology={productTopology}
                onOverlapText={(text) => {
                  setOverlapText(text);
                  invalidate();
                }}
                onProductTopologyChange={changeTopology}
              />
            </>
          )}
          {mode === "gibson" && !vectorFree && outcome?.ok && (
            <ProductsTable
              outcome={outcome}
              selectedIndex={selectedIndex}
              label={label}
              operationName={operationName}
              onChoose={chooseProduct}
            />
          )}
        </WizardQuadrant>
        <WizardQuadrant
          quadrant="primers"
          modifier="schematic"
          testId="assembly-quad-product-schematic"
        >
          <JunctionPanel
            junctions={selectedProductJunctions}
            productDocument={productDocumentForJunctions}
            emptyReason={junctionEmptyReason(isTerminalHomology, isGoldenGate)}
            planOverview={
              selectedProduct === null ? <PlannedProductOverview planning={planning} /> : null
            }
            topology={productTopology}
            productLength={selectedProduct?.length ?? null}
            schematic={productSchematic}
            selectedId={effectiveInspection.junctionId}
            detailOpen={effectiveInspection.detailOpen}
            selectedItem={effectiveInspection.item}
            openerRequest={effectiveInspection.junctionOpener}
            onOpenJunction={openJunction}
            onBack={closeJunctionDetail}
            onStep={stepJunction}
            onSelectItem={selectJunctionItem}
            focusSequenceEnabled={focusAvailability.enabled}
            onFocusSequence={requestSequenceFocus}
          />
        </WizardQuadrant>
        <ProductValidationQuadrant
          candidatesInConfig={mode === "gibson" && !vectorFree}
          readiness={readiness}
          outcome={outcome}
          planError={planError ?? planRefusal}
          running={running}
          rows={rows}
          label={label}
          selectedIndex={selectedIndex}
          selectedProduct={selectedProduct}
          isGoldenGate={isGoldenGate}
          isTerminalHomology={isTerminalHomology}
          historyNodeName={historyNodeName}
          enzyme={goldenGateEnzyme}
          operationName={operationName}
          createError={createError}
          onChoose={chooseProduct}
          readinessAction={readinessAction}
          readinessTarget={productRemedyTargetOf(productRemedy)}
          onReadinessTarget={focusRemedy}
        />
      </WizardQuadrants>
    );
  })();

  return (
    <>
      <WizardShell
        dialogRef={dialogRef}
        title={label}
        gxState={readiness === undefined ? undefined : readinessStateOf(readiness)}
        suspended={shellSuspended(suspended, nestedDialogOpen)}
        hint={shellHint(isGoldenGate, isTerminalHomology, operation)}
        technical={technical}
        onClose={onClose}
        className="assembly-modal"
        lowerRightCreation={tabs.length === 3}
        steps={tabs}
        activeStep={tab}
        onStepSelect={(id) => {
          setTab(id);
        }}
        footer={
          <WizardFooter
            productName={productName}
            onProductNameChange={(value) => {
              setProductName(value);
            }}
            blocked={assembleBlockedReason}
            diagnosticInReadiness
            createDisabled={assembleBlockedReason !== null}
            onCreate={() => {
              void create();
            }}
            /* CU11: the footer Cancel invokes this dialog's one existing close
               handler — the same `onClose` the header Close uses — so it leaves
               without a second create path or any mutation. */
            onCancel={onClose}
            pcrOption={tab === "product" ? undefined : pcrSaveOption}
          />
        }
      >
        {tabPanel}
      </WizardShell>
      {primerDialogOpen && (
        <OverlappingPrimerDialog
          vectorName={vectorNameOrFallback(vectorPlan)}
          fragments={primerDialogFragments}
          circularAssembly={circularOnly}
          regeneration={regenerationTargets}
          choice={primerChoice}
          overlapPolicy={overlapPolicy}
          regenerationSeed={regenerationSeed}
          sections={primerDialogFacts}
          onChoose={choosePrimers}
          onClose={() => {
            setPrimerDialogOpen(false);
          }}
        />
      )}
      {countDialogOpen && (
        <FragmentCountDialog
          rows={rows}
          onApply={(next) => {
            applyFragmentCount(next);
            setCountDialogOpen(false);
          }}
          onClose={() => {
            setCountDialogOpen(false);
          }}
        />
      )}
      {orderDialogOpen && (
        <FragmentOrderDialog
          rows={rows}
          onApply={(order) => {
            applyFragmentOrder(order);
            setOrderDialogOpen(false);
          }}
          onClose={() => {
            setOrderDialogOpen(false);
          }}
        />
      )}
    </>
  );
}
