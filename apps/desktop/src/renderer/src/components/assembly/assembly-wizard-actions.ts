/**
 * The wizard's actions: the fragment rows, the run and create flows, the
 * overlapping-primer requests, and the vector primer pair.
 *
 * The request builders above the hook are pure data shaping; the hook reads the
 * state from `useAssemblyWizardState` and returns the handlers and derived plans
 * the container and its steps call.
 */

import { type MoleculeDocument, type Span } from "@slapgene/core";
import {
  assemblyScienceEngine,
  designOverlappingPrimers,
  type AssemblyFragmentDraft,
  type AssemblyMode,
  type AssemblyOptions,
  type AssemblyPrimerPairView,
  type AssemblyPrimerView,
  type GibsonCreationInput,
  type GoldenGateCreationInput,
  type PrimerDesignOptions,
  type PrimerEditOutcome,
  defaultAssemblyProductName,
  gibsonCreation,
  goldenGateDigestOptions,
  goldenGateDigestRefusal,
  goldenGateEnzymeOption,
  parsePastedFragment,
  revalidatePrimerPair,
  runAssembly,
  runSingleFragmentClosure,
  type AssemblyOutcome,
  type AssemblySuccess,
  type GibsonRegeneratedSite,
  type GoldenGateFragmentReport,
  type VectorPrimerDesign,
} from "../../assembly-model";
import {
  assemblePlannedParts,
  planAssembly,
  planVectorFreeAssembly,
  sliceRegion,
  substituteVectorAmplicon,
  wizardDrafts,
  type Orientation,
  type PartPlanOutcome,
  type PlannedPart,
  type PlannedPrimer,
  type PlannedPrimerPair,
  type VectorInsertionSite,
  type VectorLinearization,
  type VectorPartOutcome,
  type VectorPlanRequest,
  type WizardPlan,
  type WizardPrimerDesign,
  type WizardSourceDocument,
  attachPrimerDesigns,
  planVector,
  requireVectorAmplicon,
  selectDeclaredProducts,
} from "../../assembly-wizard-model";
import type { VectorPreparationFacts } from "../../vector-preparation";
import {
  type FragmentRow,
  type NamedError,
  type RowDesign,
  type PrimerChoice,
  type PrimerChoiceOutcome,
  committedPrimerChoiceOf,
  fragmentRequest,
  withLastValidPair,
} from "../assembly/assembly-helpers";
import { useEffect, useRef } from "react";
import {
  type AssemblyRunResult,
  type CreatePlan,
  type PlannedRow,
  type RunBuild,
  type RunRowParts,
  rowPlan,
  runRowParts,
  vectorAmpliconForRun,
} from "./assembly-helpers";
import {
  vectorTerminatorName,
  circularTerminalRefusal,
  runPreconditionRefusal,
  refusedRowRefusal,
  staleFlagRefusal,
  missingTailRefusal,
  primerChoiceRefusal,
} from "./assembly-refusals";
import { newDocumentRow, newPastedRow, singleSlotReplacement } from "./assembly-row-builders";
import { FRAGMENT_COUNT_MIN, FRAGMENT_COUNT_MAX } from "./dialogs";
import { transferSourceRangeToPcrPlan } from "../../assembly-source-range";
import { assemblyPlanKey } from "../../assembly-plan-key";
import {
  positionValue,
  acceptedAssemblyOutcome,
  adoptRunSelection,
  outcomeFor,
  selectedProductFor,
  vectorPlanRequest,
  displayJunctionOf,
  vectorSiteSummaryFor,
  vectorRegionTextFor,
  fragmentReportsFor,
  planRefusalOf,
  planKeyOf,
  publishedPlanKeyOf,
  ensureVectorPair,
  candidatesForTopology,
  preparationFactsOfPlan,
  primerDialogSections,
  preparationReadinessOf,
  productRemedyOf,
  readinessSourceOf,
  vectorOverlapsOf,
  vectorRequiresPcrOf,
  vectorLengthOf,
  vectorPartNameOr,
  assemblyReadinessOf,
} from "./assembly-derivations";
import {
  NO_ANNOTATIONS,
  productCountOf,
  buildHomologyAnnotations,
  buildPcrIntermediateDocuments,
  createDocumentSteps,
  pcrSaveOptionOf,
  gibsonSiteInput,
  gibsonVectorRegion,
  vectorPrimersInput,
  pcrJunctionInput,
  gibsonCreationInput,
  goldenGateCreationInput,
  creationRecord,
  gibsonHistoryProvenance,
  createPayload,
  createPayloadProblem,
  createdStatusText,
  runAssemblyCreateSteps,
  createdStepsForPlan,
  createProgressAfterFailure,
  type AssemblyCreateProgress,
} from "./assembly-creation";
import {
  assemblyMinimumOf,
  type AssemblyReadiness,
  type ReadinessError,
} from "../../assembly-readiness";
import {
  planInsertPcrForRow,
  planVectorPcr,
  type VectorPcrPlan,
} from "../../assembly-pcr-planning";
import { expectedInsertPcrProduct } from "@slapgene/science";
import { useAssemblyWizardState, type AssemblyDialogProps } from "./assembly-wizard-state";
import { assemblySettingsAfterAssemble } from "./assembly-settings";
import { assemblySettingsEqual, type AssemblySettings } from "../../../../shared/ipc";
import { overlapSemanticsOf } from "../../../../shared/assembly-settings";

/** How long a valid plan must hold still before the answer is computed. */
export const AUTO_RUN_DELAY_MS = 250;

export function runPrimerDesigns(rows: readonly FragmentRow[]): readonly WizardPrimerDesign[] {
  return rows.flatMap((row) =>
    row.design === null || row.design.amplicon === null
      ? []
      : [{ rowKey: row.rowKey, pair: row.design.pair, amplicon: row.design.amplicon }],
  );
}

/**
 * The science options for the mode: Golden Gate digests, the rest overlap.
 *
 * GU1: the overlap comes from the one derived minimum, never from a second
 * parse of the Advanced field. The caller resolves the design policy (or the
 * explicit Advanced threshold for direct work) before this request is built.
 */
export function runOptions(args: {
  readonly isGoldenGate: boolean;
  readonly enzyme: GoldenGateCreationInput["enzyme"];
  readonly overlapMinimum: number;
  /** GX4: the direct/direct join's own declared minimum, when one exists. */
  readonly directOverlapMinimum?: number | undefined;
  readonly productTopology: "circular" | "linear";
}): AssemblyOptions {
  if (args.isGoldenGate) {
    // The wizard already applied each row's orientation through the science
    // reverse-complement helper, so the request is forward.
    return { enzyme: args.enzyme, insertOrientation: "forward" };
  }
  // GU5: ask for both topologies. The science reports linear paths only when
  // `circular` is false and still reports circular paths when a verified
  // closing join exists, so the declared intent filters candidates rather than
  // deciding which molecules are reachable or relabelling a selected product.
  return {
    overlap: args.overlapMinimum,
    circular: false,
    ...(args.directOverlapMinimum === undefined
      ? {}
      : { directOverlapMinimum: args.directOverlapMinimum }),
  };
}

/**
 * GX4: the Advanced threshold belongs to direct/direct joins only. It is
 * published beside the design search minimum so per-junction policies can hold
 * a 20 bp direct requirement and a 15 bp designed one at the same time.
 */
function directOverlapOption(args: {
  readonly rows: readonly FragmentRow[];
  readonly choice: Pick<
    PrimerDesignOptions,
    "overlapMode" | "fixedOverlapLength" | "overlapWindow"
  >;
  readonly overlapText: string;
}): { readonly directOverlapMinimum?: number } {
  const directRows = args.rows.filter((row) => row.sourceMode === "direct");
  const directMinimum =
    directRows.length === 0 ? null : assemblyMinimumOf(args.choice, directRows, args.overlapText);
  return directMinimum !== null && directMinimum.valid
    ? { directOverlapMinimum: directMinimum.minimum }
    : {};
}

/**
 * Run one built request through the science.
 *
 * The vector-free entry with a single row is GP11's single-fragment homology
 * closure, a pure science derivation rather than an engine operation; two or
 * more rows (and every vector entry) use the mode's engine operation exactly as
 * before. Both answers publish, select and create through the same pipeline.
 */
async function runBuiltAssembly(
  build: Extract<RunBuild, { ok: true }>,
  vectorFree: boolean,
  mode: AssemblyMode,
): Promise<AssemblyOutcome> {
  const only = build.drafts[0];
  if (vectorFree && build.drafts.length === 1 && only !== undefined) {
    return runSingleFragmentClosure(mode, only, build.options);
  }
  return runAssembly(assemblyScienceEngine(), mode, build.drafts, build.options);
}

/** The named refusal of the wizard's pre-science gate, in step order. */
/**
 * A cleared design is a stale choice, not a first-time ask: name the change so
 * the user knows the previous pair was invalidated rather than never made.
 */
function stalePrimerRefusal(refusal: ReadinessError, stale: boolean): ReadinessError {
  if (!stale || refusal.code !== "assembly.wizard.primers-required") return refusal;
  return {
    code: refusal.code,
    message:
      "The source, region or product topology changed, so the designed PCR pair is stale; redesign it",
    ...(refusal.remedyTarget === undefined ? {} : { remedyTarget: refusal.remedyTarget }),
    ...(refusal.rowKey === undefined ? {} : { rowKey: refusal.rowKey }),
  };
}

/** True when any row's design was cleared by a source, region or topology change. */
function hasStaleDesign(
  rows: readonly FragmentRow[],
  staleFor: (rowKey: string) => string | null,
): boolean {
  return rows.some((row) => staleFor(row.rowKey) !== null);
}

/** The first named error in precedence order, without a branch in the hook. */
function firstError(
  primary: NamedError | null,
  fallback: ReadinessError | null,
): ReadinessError | null {
  return primary ?? fallback;
}

/** A create projection that keeps its named refusal beside its message. */
type CreatePlanAttempt =
  | Extract<CreatePlan, { readonly ok: true }>
  | { readonly ok: false; readonly message: string; readonly code: string };

/** The named code an annotation refusal prefixes to its message, or null. */
function firstTokenBeforeColon(message: string): string | null {
  const match = /^([a-z0-9][a-z0-9.-]*):\s+/u.exec(message);
  return match?.[1] ?? null;
}

/** A valid plan whose answer has not landed yet is still calculating. */
function awaitingPlanAnswer(
  planKey: string | null,
  outcome: AssemblyOutcome | null,
  planError: NamedError | null,
): boolean {
  return planKey !== null && outcome === null && planError === null;
}

/** The one in-flight indicator: a busy dialog, a run, or an unanswered plan. */
function calculatingOf(args: {
  readonly busy: boolean;
  readonly running: boolean;
  readonly planKey: string | null;
  readonly outcome: AssemblyOutcome | null;
  readonly planError: NamedError | null;
}): boolean {
  return (
    args.busy || args.running || awaitingPlanAnswer(args.planKey, args.outcome, args.planError)
  );
}

/** The create projection's named refusal, or null when it is not failed. */
function createRefusalOf(plan: CreatePlanAttempt | null): ReadinessError | null {
  if (plan === null || plan.ok) return null;
  return { code: plan.code, message: plan.message };
}

function runGateRefusal(args: {
  readonly isTerminalHomology: boolean;
  readonly vectorRequiresPcr: boolean;
  readonly hasVectorDesign: boolean;
  readonly isGoldenGate: boolean;
  readonly overlapValid: boolean;
  readonly overlapText: string;
  readonly rows: readonly FragmentRow[];
  readonly planned: readonly PlannedRow[];
  readonly circularOnly: boolean;
  readonly vectorName: string;
}): ReadinessError | null {
  return (
    runPreconditionRefusal(args) ??
    circularTerminalRefusal(args) ??
    refusedRowRefusal(args.rows, args.isTerminalHomology) ??
    staleFlagRefusal(args.rows, args.isTerminalHomology, args.circularOnly) ??
    missingTailRefusal({
      rows: args.rows,
      isTerminalHomology: args.isTerminalHomology,
      circularOnly: args.circularOnly,
      vectorName: args.vectorName,
    })
  );
}

/** The vector step of a run build: the part the run assembles, or its refusal. */
type RunVectorStep =
  | {
      readonly ok: true;
      /** Null for a vector-free run; the substitution result otherwise. */
      readonly part: PlannedPart | null;
      /** The vector's declared preparation; undefined when there is none. */
      readonly preparation: VectorPreparationFacts | undefined;
    }
  | { readonly ok: false; readonly refusal: NamedError };

/**
 * The vector the run assembles: the Vector tab's own plan, with its PCR product
 * substituted when the preparation requires one. Planned once, here; the run
 * never plans the vector a second time. A vector-free run assembles no vector.
 */
function planRunVector(args: {
  readonly vectorFree: boolean;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorPrimerDesign: VectorPrimerDesign | null;
}): RunVectorStep {
  if (args.vectorFree) return { ok: true, part: null, preparation: undefined };
  if (!args.vectorPlan.ok) {
    return {
      ok: false,
      refusal: { code: args.vectorPlan.code, message: args.vectorPlan.message },
    };
  }
  const substituted: VectorPartOutcome = substituteVectorAmplicon(
    args.vectorPlan,
    vectorAmpliconForRun(args.vectorPrimerDesign, args.vectorPlan),
  );
  if (!substituted.ok) {
    return {
      ok: false,
      refusal: { code: substituted.code, message: substituted.message },
    };
  }
  return { ok: true, part: substituted.part, preparation: args.vectorPlan.facts };
}

/** The rows+assemble step of a run build: the final plan, or its refusal. */
type RunPlanStep =
  | { readonly ok: true; readonly plan: WizardPlan }
  | { readonly ok: false; readonly refusal: NamedError };

/**
 * The planned vector and the per-row parts into the final plan: the parts
 * assemble, and a vector run then must carry its PCR product when the plan's
 * preparation requires one. The first named refusal stops the run.
 */
function assembleRunPlan(args: {
  readonly vectorFree: boolean;
  readonly vector: PlannedPart | null;
  readonly preparation: VectorPreparationFacts | undefined;
  readonly rowParts: readonly PlannedPart[];
}): RunPlanStep {
  const assembled = assemblePlannedParts({
    vector: args.vector,
    fragments: args.rowParts,
    ...(args.preparation === undefined ? {} : { vectorPreparation: args.preparation }),
  });
  if (!assembled.ok) {
    return { ok: false, refusal: { code: assembled.code, message: assembled.message } };
  }
  const ampliconGate = args.vectorFree ? null : requireVectorAmplicon(assembled.plan);
  if (ampliconGate !== null) {
    return { ok: false, refusal: { code: ampliconGate.code, message: ampliconGate.message } };
  }
  return { ok: true, plan: assembled.plan };
}

/** The vector fields of the creation projection; inert for a vector-free run. */
interface GibsonVectorFields {
  readonly vectorName: string;
  readonly vector: MoleculeDocument | undefined;
  readonly vectorLength: number;
  readonly vectorRegion: GibsonCreationInput["vectorRegion"];
  readonly pcrJunction: number | null;
}

function gibsonVectorFields(args: {
  readonly vectorFree: boolean;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorSource: MoleculeDocument | undefined;
  readonly vectorLinearization: VectorLinearization;
  readonly site: VectorInsertionSite | null;
  readonly vectorSourceTopology: "linear" | "circular" | undefined;
}): GibsonVectorFields {
  if (args.vectorFree) {
    return {
      vectorName: "",
      vector: undefined,
      vectorLength: 0,
      vectorRegion: null,
      pcrJunction: null,
    };
  }
  return {
    vectorName: vectorPartNameOr(args.vectorPlan, "vector"),
    vector: args.vectorSource,
    vectorLength: vectorLengthOf(args.vectorPlan),
    vectorRegion: gibsonVectorRegion({
      mode: args.vectorLinearization,
      site: args.site,
      vector: args.vectorSource,
      vectorPlan: args.vectorPlan,
    }),
    pcrJunction: pcrJunctionInput({
      mode: args.vectorLinearization,
      topology: args.vectorSourceTopology,
      plan: args.vectorPlan,
    }),
  };
}

/* ------------------------------------------------------------------------- *
 * Product step
 *
 * One component per cluster: the preview, the per-mode summary, the candidate
 * table, the selected product and the validation column. Each renders exactly
 * the markup it replaced.
 * ------------------------------------------------------------------------- */

/**
 * GX2 preflight: a typed source range is a design interval. The transfer seam
 * validates its 1-based endpoints before a PCR design is emitted; an invalid
 * interval is refused by name instead of becoming a half-applied plan.
 */
function preflightTypedRange(
  rows: readonly FragmentRow[],
  documents: readonly MoleculeDocument[],
): { readonly ok: false; readonly code: string; readonly message: string } | null {
  for (const row of rows) {
    const selection = row.selection;
    if (row.sourceMode !== "template" || selection === null || selection.kind !== "range") continue;
    // A wrapped span (end < start) was already validated against a circular
    // source when it was applied by `validateRangeDraft`. Re-serializing it to
    // `start+1..end` text would produce `to < from`, which `draftSpan` refuses as
    // invalid text, so it would wrongly block a design the editor accepted.
    if (selection.end < selection.start) continue;
    const document = documents.find((entry) => entry.documentId === row.documentId);
    if (document === undefined) continue;
    const outcome = transferSourceRangeToPcrPlan({
      source: {
        documentId: document.documentId,
        name: document.name,
        residues: document.residues,
        topology: document.topology,
      },
      fromText: String(selection.start + 1),
      toText: String(selection.end),
      orientation: row.orientation,
      forwardTail: "",
      reverseTail: "",
    });
    if (!outcome.ok && outcome.code === "assembly.source-range.invalid-text") {
      return { ok: false, code: outcome.code, message: outcome.message };
    }
  }
  return null;
}

export type OverlappingDesignOutcome =
  | {
      readonly ok: true;
      readonly plan: WizardPlan;
      readonly drafts: readonly AssemblyFragmentDraft[];
      readonly pairs: readonly AssemblyPrimerPairView[];
      readonly targetIndexes?: readonly number[] | undefined;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * Vector-pair assurance for `Choose Primers`. The vector-free entry has no
 * preparation and no source, so there is no vector pair to design or keep;
 * vector-backed entries keep the preparation-driven assurance unchanged.
 */
async function ensureChosenVectorPair(args: {
  readonly vectorFree: boolean;
  readonly requiresPcr: boolean;
  readonly amplifyVector: boolean;
  readonly hasVectorDesign: boolean;
  readonly existingTargetTm: number | null;
  readonly targetTm: number;
  readonly design: (targetTm: number) => Promise<PrimerChoiceOutcome>;
  readonly clearDesign: () => void;
}): Promise<PrimerChoiceOutcome> {
  if (args.vectorFree) return { ok: true };
  return ensureVectorPair({
    requiresPcr: args.requiresPcr,
    amplifyVector: args.amplifyVector,
    hasVectorDesign: args.hasVectorDesign,
    existingTargetTm: args.existingTargetTm,
    targetTm: args.targetTm,
    design: args.design,
    clearDesign: args.clearDesign,
  });
}

/** Plan the assembly, then ask the science for one overlapping pair per draft. */
// eslint-disable-next-line complexity -- GX wave: One design transaction owns prerequisite, target selection and pair mapping; splitting would let a partial design publish.
export async function requestOverlappingDesign(args: {
  readonly vectorRequest: VectorPlanRequest;
  /** The `assemble` entry has no vector, so its rows are the whole plan. */
  readonly vectorFree: boolean;
  readonly rows: readonly FragmentRow[];
  readonly documents: readonly MoleculeDocument[];
  readonly selectionFor: (documentId: string) => Span | null;
  readonly choice: PrimerChoice;
  readonly overlapWindow: NonNullable<PrimerDesignOptions["overlapWindow"]> | null;
}): Promise<OverlappingDesignOutcome> {
  const rangeProblem = preflightTypedRange(args.rows, args.documents);
  if (rangeProblem !== null) return rangeProblem;
  const requests = args.rows.map((entry) =>
    fragmentRequest(entry, args.documents, args.selectionFor),
  );
  // Reason: the empty-vector refusal is a wizard prerequisite, not a biology
  // requirement. The vector-free entry plans its fragments alone; every other
  // entry keeps the vector-backed plan and its preparation identity gate.
  const basePlan = args.vectorFree
    ? planVectorFreeAssembly(requests)
    : planAssembly(args.vectorRequest, requests);
  if (!basePlan.ok) return { ok: false, code: basePlan.code, message: basePlan.message };
  const drafts = wizardDrafts(basePlan.plan);
  // Reason: the choice carries the numbers the user actually entered in the
  // primer dialog, so it is the one design policy. The mode row is only the
  // fallback for a caller that carries no window; preferring it would discard
  // an edited range and let the design disagree with the assembly minimum.
  const window = args.choice.overlapWindow ?? args.overlapWindow;
  // GX3: only rows that actually need PCR get an emitted pair. Direct rows and
  // the vector keep their neighbour homology but no overlapping design; the
  // vector's own inverse-PCR pair is designed by `designVectorPair` instead.
  const offset = args.vectorFree ? 0 : 1;
  const requiredTargets = args.rows
    .map((row, index) => (row.sourceMode === "template" ? index + offset : -1))
    .filter((index) => index >= 0);
  const design = await designOverlappingPrimers(assemblyScienceEngine(), drafts, {
    ...args.choice,
    ...(window === null || window === undefined ? {} : { overlapWindow: window }),
    ...(requiredTargets.length === 0 ? {} : { requiredTargets }),
  });
  if (!design.ok) return design;
  const answered = design.targetIndexes ?? drafts;
  if (design.pairs.length !== answered.length) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: `The overlapping-primer design returned ${String(
        design.pairs.length,
      )} pairs for ${String(answered.length)} requested targets`,
    };
  }
  return {
    ok: true,
    plan: basePlan.plan,
    drafts,
    pairs: design.pairs,
    ...(design.targetIndexes === undefined ? {} : { targetIndexes: design.targetIndexes }),
  };
}

/**
 * Design every template row against its own source molecule.
 *
 * The vector-backed plan puts the vector at draft 0, so row `index` is draft
 * and pair `index + 1`. The vector-free plan has no vector: row 0 is draft 0
 * and pair 0. Both are the positions the overlap design filled in declared
 * order, and a direct row keeps its neighbour's homology but no design.
 */
function designTemplateRows(args: {
  readonly rows: readonly FragmentRow[];
  readonly drafts: readonly AssemblyFragmentDraft[];
  readonly pairs: readonly AssemblyPrimerPairView[];
  /** GX3: draft indexes the pairs answer, when only PCR targets were designed. */
  readonly targetIndexes?: readonly number[] | undefined;
  readonly documents: readonly MoleculeDocument[];
  readonly selectionFor: (documentId: string) => Span | null;
  readonly circularAssembly: boolean;
  /** True for the `assemble` entry, whose drafts start at its first row. */
  readonly vectorFree: boolean;
  /** The requested annealing Tm, resolved by the dialog; forwarded to every row. */
  readonly targetTmCelsius: number;
}):
  | {
      readonly ok: true;
      readonly designs: readonly { readonly rowKey: string; readonly design: RowDesign }[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string } {
  const designs: { readonly rowKey: string; readonly design: RowDesign }[] = [];
  const offset = args.vectorFree ? 0 : 1;
  for (const [index, row] of args.rows.entries()) {
    if (row.sourceMode !== "template") continue;
    const source = insertPcrSource(row, args.documents, args.selectionFor);
    const draftIndex = index + offset;
    const pairPosition =
      args.targetIndexes === undefined ? draftIndex : args.targetIndexes.indexOf(draftIndex);
    const designed = designTemplateRow({
      row,
      index,
      pairNumber: pairPosition + 1,
      draft: args.drafts[draftIndex],
      pair: pairPosition < 0 ? undefined : args.pairs[pairPosition],
      source: source === null ? null : source.source,
      region: source === null ? null : source.span,
      circularAssembly: args.circularAssembly,
      targetTmCelsius: args.targetTmCelsius,
    });
    if (!designed.ok) return designed;
    designs.push({ rowKey: designed.rowKey, design: designed.design });
  }
  return { ok: true, designs };
}

type PrimerRowDesign =
  | { readonly ok: true; readonly rowKey: string; readonly design: RowDesign }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * The PCR row's pair, with the source-verified annealing values and footprint.
 *
 * The overlap design already chose the pair and its tails; planning the same
 * PCR against the source molecule re-measures the annealing duplex there and
 * returns the footprint in source coordinates. The homology tail and any
 * regenerated half-site stay the overlap design's, so the junction and History
 * keep reading the same split.
 */
function rowPrimer(
  planned: PlannedPrimer,
  original: AssemblyPrimerView,
  region: TemplateRegionFrame,
  orientation: Orientation,
): AssemblyPrimerView {
  const footprint = partRelativeFootprint(planned, region, orientation);
  return {
    ...original,
    // The overlap design named the pair for its row (`fragment_2_forward`);
    // the science's generic `insert_forward` would rename it in the product
    // and History, so the row-specific name is kept.
    name: original.name,
    sequence: planned.sequence,
    bindingRegion: planned.bindingRegion,
    tmCelsius: planned.tmCelsius,
    // The PCR plan's literal gcPercent is full-oligo GC (tail included), while
    // the workbench and binding inspector report binding-region GC. Keep the
    // overlap design's science-measured binding-site value for that site.
    gcPercent: original.gcPercent,
    bindingStart: footprint.start,
    bindingEnd: footprint.end,
  };
}

/**
 * The source region a template row amplifies, in the frame the create path
 * needs: its first base, its wrap-aware length, and the molecule's full length
 * (the wrap offset's modulus).
 */
interface TemplateRegionFrame {
  readonly start: number;
  /** The selected region's length, wrap-aware. */
  readonly length: number;
  /** The whole source molecule's length. */
  readonly moleculeLength: number;
}

/**
 * The science measures the pair on the source molecule; the product and
 * History write product coordinates relative to the row's part. The part runs
 * from the region's start to the molecule's end and continues at 0, so a source
 * coordinate below the region's start is one lap further: it gets the
 * molecule-length offset. That covers both a footprint in the wrapped region's
 * second arc and a primer whose own binding crosses the origin, so neither
 * provable location is dropped. A `-` row's part is the reverse complement of
 * the source region, so its footprint is reflected.
 */
function partRelativeFootprint(
  planned: PlannedPrimer,
  region: TemplateRegionFrame,
  orientation: Orientation,
): { readonly start: number | null; readonly end: number | null } {
  const forward = footprintInPart(planned, region);
  if (forward === null) return { start: null, end: null };
  return orientation === "+"
    ? forward
    : { start: region.length - forward.end, end: region.length - forward.start };
}

/** One source coordinate as an offset from the part's first base. */
function partOffsetOf(coordinate: number, region: TemplateRegionFrame): number {
  return coordinate < region.start
    ? region.moleculeLength - region.start + coordinate
    : coordinate - region.start;
}

/** The planned footprint in the part's frame, or null when it is not one span. */
function footprintInPart(
  planned: PlannedPrimer,
  region: TemplateRegionFrame,
): { readonly start: number; readonly end: number } | null {
  const start = planned.bindingStart ?? null;
  const end = planned.bindingEnd ?? null;
  if (start === null || end === null || end === start) return null;
  const forwardStart = partOffsetOf(start, region);
  const forwardEnd = partOffsetOf(end, region);
  if (forwardStart < 0 || forwardStart >= forwardEnd || forwardEnd > region.length) return null;
  return { start: forwardStart, end: forwardEnd };
}

function rowPrimerPair(
  planned: PlannedPrimerPair,
  original: AssemblyPrimerPairView,
  region: TemplateRegionFrame,
  orientation: Orientation,
): AssemblyPrimerPairView {
  return {
    forward: rowPrimer(planned.forward, original.forward, region, orientation),
    reverse: rowPrimer(planned.reverse, original.reverse, region, orientation),
  };
}

/** The open source molecule and region a template row amplifies, or null. */
function insertPcrSource(
  row: FragmentRow,
  documents: readonly MoleculeDocument[],
  selectionFor: (documentId: string) => Span | null,
): { readonly source: WizardSourceDocument; readonly span: Span } | null {
  const request = fragmentRequest(row, documents, selectionFor);
  const source = request.source;
  if (source === null) return null;
  if (request.region !== "selection") {
    return { source, span: { kind: "range", start: 0, end: source.residues.length } };
  }
  return request.selection === null ? null : { source, span: request.selection };
}

/**
 * The vector pair as the Vector tab's design shape.
 *
 * The planning seam has already amplified the original molecule and verified
 * the product against the planned backbone; this only refuses an unmeasured Tm
 * instead of printing a placeholder, so there is one identity authority.
 */
function vectorDesignFromPlan(
  plan: VectorPcrPlan,
  targetTmCelsius: number,
): VectorPrimerDesign | NamedError {
  const { forward, reverse } = plan.pair;
  if (forward.tmCelsius === null || reverse.tmCelsius === null) {
    return {
      code: "science.invalid-output",
      message: "The vector PCR design returned no measured annealing Tm",
    };
  }
  return {
    forward: {
      name: forward.name,
      sequence: forward.sequence,
      bindingStart: plan.binding.forward.start,
      bindingEnd: plan.binding.forward.end,
      tmCelsius: forward.tmCelsius,
      gcPercent: forward.gcPercent,
    },
    reverse: {
      name: reverse.name,
      sequence: reverse.sequence,
      bindingStart: plan.binding.reverse.start,
      bindingEnd: plan.binding.reverse.end,
      tmCelsius: reverse.tmCelsius,
      gcPercent: reverse.gcPercent,
    },
    amplicon: { residues: plan.amplicon.residues, length: plan.amplicon.length },
    targetTmCelsius,
    bestEffort: plan.bestEffort,
  };
}

/**
 * A vector pair after a successful revalidation of a typed edit.
 *
 * Only the science fields move; the user's names and the requested target stay,
 * and the amplicon is re-derived from the same revalidation. The same value
 * feeds the live design and its retained snapshot.
 */
function revalidatedVectorDesign(
  design: VectorPrimerDesign,
  outcome: Extract<PrimerEditOutcome, { readonly ok: true }>,
): VectorPrimerDesign {
  return {
    ...design,
    forward: {
      ...design.forward,
      sequence: outcome.pair.forward.sequence,
      bindingStart: outcome.pair.forward.bindingStart ?? design.forward.bindingStart,
      bindingEnd: outcome.pair.forward.bindingEnd ?? design.forward.bindingEnd,
      tmCelsius: outcome.pair.forward.tmCelsius ?? design.forward.tmCelsius,
      gcPercent: outcome.pair.forward.gcPercent,
    },
    reverse: {
      ...design.reverse,
      sequence: outcome.pair.reverse.sequence,
      bindingStart: outcome.pair.reverse.bindingStart ?? design.reverse.bindingStart,
      bindingEnd: outcome.pair.reverse.bindingEnd ?? design.reverse.bindingEnd,
      tmCelsius: outcome.pair.reverse.tmCelsius ?? design.reverse.tmCelsius,
      gcPercent: outcome.pair.reverse.gcPercent,
    },
    amplicon: { residues: outcome.amplicon.residues, length: outcome.amplicon.length },
  };
}

/** One template row's pair designed against its source molecule. */
export function designTemplateRow(args: {
  readonly row: FragmentRow;
  readonly index: number;
  /**
   * The 1-based position of this row's pair in the overlap design. Defaults to
   * the vector-backed numbering; a vector-free caller passes the row's own
   * position because there is no vector draft before it.
   */
  readonly pairNumber?: number;
  readonly draft: AssemblyFragmentDraft | undefined;
  readonly pair: AssemblyPrimerPairView | undefined;
  readonly source: WizardSourceDocument | null;
  readonly region: Span | null;
  readonly circularAssembly: boolean;
  /**
   * The requested annealing Tm from the primer dialog. The overlap design and
   * the source-template replanning must use one number; omitting it here was
   * how a non-default target was silently replaced by the science default.
   */
  readonly targetTmCelsius: number;
}): PrimerRowDesign {
  const { row, index, draft, pair } = args;
  if (draft === undefined || pair === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: `The overlapping-primer design did not return pair ${String(
        args.pairNumber ?? index + 2,
      )} for "${row.name}"`,
    };
  }
  if (args.source === null) {
    return {
      ok: false,
      code: "assembly.pcr.source-required",
      message: `"${row.name}" is set to use PCR, but a pasted row has no source molecule to amplify; open a DNA document for this row instead`,
    };
  }
  if (args.region === null) {
    return {
      ok: false,
      code: "assembly.pcr.region-required",
      message: `"${row.name}" has no selected source region to amplify; select the range it should contribute`,
    };
  }
  const sliced = sliceRegion(args.source.residues, args.region, args.source.topology);
  if (!sliced.ok) return { ok: false, code: sliced.code, message: sliced.message };
  // The overlap design publishes the homology tail and any regenerated half-site
  // separately; the synthesized 5' tail is the two together, and the expected
  // assembly input is the oriented region flanked by them.
  const forwardTail = `${pair.forward.tail}${pair.forward.siteExtension}`;
  const reverseTail = `${pair.reverse.tail}${pair.reverse.siteExtension}`;
  const planned = planInsertPcrForRow({
    source: args.source,
    span: args.region,
    orientation: row.orientation,
    forwardTail,
    reverseTail,
    expected: expectedInsertPcrProduct(sliced.residues, row.orientation, forwardTail, reverseTail),
    targetTmCelsius: args.targetTmCelsius,
  });
  if (!planned.ok) return planned;
  const moleculeLength = args.source.residues.length;
  const regionLength =
    args.region.end >= args.region.start
      ? args.region.end - args.region.start
      : moleculeLength - args.region.start + args.region.end;
  return {
    ok: true,
    rowKey: row.rowKey,
    design: {
      pair: rowPrimerPair(
        planned.plan.pair,
        pair,
        {
          start: args.region.start,
          length: regionLength,
          moleculeLength,
        },
        row.orientation,
      ),
      amplicon: planned.plan.amplicon,
      origin: "designed",
      refusal: null,
      circularAssembly: args.circularAssembly,
      targetTmCelsius: args.targetTmCelsius,
      bestEffort: planned.plan.bestEffort,
    },
  };
}

/**
 * The create path's own gate.
 *
 * Readiness already names why Assemble is unavailable; this narrows the values
 * the create call needs, so the handler cannot write a document from a stale
 * product or a failed projection even if a future caller forgets the phase
 * check.
 */
function readyCreateProjection(
  readiness: AssemblyReadiness,
  createPlan: CreatePlan | null,
  selectedProduct: AssemblySuccess["products"][number] | null,
):
  | {
      readonly ok: true;
      readonly plan: Extract<CreatePlan, { readonly ok: true }>;
      readonly product: AssemblySuccess["products"][number];
    }
  | { readonly ok: false; readonly message: string } {
  if (readiness.phase !== "ready") {
    return {
      ok: false,
      message: `${readiness.reason.message}: ${readiness.reason.nextAction}`,
    };
  }
  if (createPlan === null || !createPlan.ok) {
    return { ok: false, message: "The product is not ready to assemble" };
  }
  if (selectedProduct === null) {
    return { ok: false, message: "The product is not ready to assemble" };
  }
  return { ok: true, plan: createPlan, product: selectedProduct };
}

export type AssemblyWizardState = ReturnType<typeof useAssemblyWizardState>;

/**
 * True when this exact plan's product was already created from this dialog.
 * Both plan keys must exist: the initial null state is not a match.
 */
function planAlreadyCreated(createdPlanKey: string | null, planKey: string | null): boolean {
  return createdPlanKey !== null && createdPlanKey === planKey;
}

/** The versioned overlap meaning chosen by the dialog or inherited from storage. */
function effectiveOverlapSemantics(
  choice: PrimerChoice,
  settings: AssemblySettings,
): "v1-arm" | "v2-shared" {
  return choice.overlapSemantics ?? overlapSemanticsOf(settings);
}

export function useAssemblyWizardActions(props: AssemblyDialogProps, state: AssemblyWizardState) {
  const {
    mode,
    entry = "single",
    assemblySettings,
    onSaveAssemblyDefaults,
    onCreate,
    onClose,
  } = props;
  const {
    isTerminalHomology,
    vectorFree,
    modeInfo,
    historyNodeName,
    dnaDocuments,
    offerOrder,
    selectionFor,
    vectorDocumentId,
    vectorRegion,
    vectorPositionText,
    vectorLinearise,
    vectorOrientation,
    gibsonVectorMode,
    cutEnzyme,
    vectorPrimerDesign,
    setVectorPrimerDesign,
    setVectorPrimerLastValid,
    setVectorPrimerError,
    setVectorDesigning,
    vectorPrimerEditRefusal,
    setVectorPrimerEditRefusal,
    setVectorPrimerEdited,
    setVectorPrimerStaleReason,
    clearPrimerStale,
    setLastValidPairs,
    setPrimerDialogOpen,
    productTopology,
    circularOnly,
    primerChoice,
    setPrimerChoice,
    rows,
    setRows,
    overlapText,
    goldenGateEnzyme,
    goldenGateDigest,
    pasteText,
    setPasteText,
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
    selectedIndex,
    setSelectedIndex,
    runPartNames,
    setRunPartNames,
    productName,
    setProductName,
    autoProductNameRef,
    setCreateError,
    savePcrDocuments,
    createdPlanKey,
    setCreatedPlanKey,
    running,
    setRunning,
    activeRowKey,
    setActiveRowKey,
    rowSeq,
    runSeq,
    primerEditSeq,
    vectorDesignSeq,
    invalidate,
    rowListChanged,
    vectorRange,
    vectorSource,
    vectorSourceInput,
    selectedSite,
    cutSelection,
    regenerationTargets,
    primerStaleReason,
    pcrJunctionPosition,
    chooseVectorDocument,
  } = state;

  // The plan key of the newest dispatched request while it is unsettled, so
  // the automatic computation never sends the same plan twice; released when
  // that request publishes, refuses as undeclarable, or is dropped.
  const dispatchedPlanKeyRef = useRef<string | null>(null);
  const vectorRequest = vectorPlanRequest({
    isTerminalHomology,
    source: vectorSourceInput,
    range: vectorRange,
    junction: pcrJunctionPosition,
    orientation: vectorOrientation,
    linearization: gibsonVectorMode,
    cutSite: cutSelection,
    region: vectorRegion,
    position: positionValue(vectorPositionText),
    linearise: vectorLinearise,
  });
  const vectorPlan = planVector(vectorRequest);
  // The Vector tab's PCR copy must name the junction the plan actually opens
  // at. A caret is the user's chosen junction; the plan's own `cut` junction is
  // the restriction fallback, and the origin default (position 0) stays "no
  // position chosen" in the copy. A refused plan shows its own message instead
  // of a position it never resolved.
  const displayPcrJunction = displayJunctionOf(vectorPlan, pcrJunctionPosition);

  const planned = rows.map((row) => ({
    row,
    plan: rowPlan(row, dnaDocuments, selectionFor),
  }));

  const isGoldenGate = mode === "golden-gate";
  const goldenGateEnzymeDetails = goldenGateEnzymeOption(goldenGateEnzyme);
  const goldenGateDigestChoices = goldenGateDigestOptions(goldenGateEnzyme);
  const goldenGateDigestProblem = goldenGateDigestRefusal(goldenGateDigest, goldenGateEnzyme);
  const vectorSiteSummary = vectorSiteSummaryFor(isGoldenGate, vectorPlan, goldenGateEnzyme);
  const vectorRegionText = vectorRegionTextFor(vectorSiteSummary, goldenGateEnzyme);
  const insertParts = planned.flatMap((entry) =>
    entry.plan.part === null ? [] : [entry.plan.part],
  );
  const fragmentReports = fragmentReportsFor(isGoldenGate, insertParts, goldenGateEnzyme);
  const fragmentReportFor = (rowKey: string): GoldenGateFragmentReport | null =>
    fragmentReports.find((report) => report.rowKey === rowKey) ?? null;

  const addDocumentFragment = (): void => {
    const used = new Set(
      rows.filter((row) => row.kind === "document").map((row) => row.documentId),
    );
    const next = offerOrder.find(
      (document) => document.documentId !== vectorDocumentId && !used.has(document.documentId),
    );
    if (next === undefined) return;
    if (entry === "single" && rows.length === 1) {
      const replacement = singleSlotReplacement(rows, {
        kind: "document",
        documentId: next.documentId,
        name: next.name,
        pastedResidues: "",
      });
      setRows(() => replacement.rows);
      setActiveRowKey(replacement.activeRowKey);
      rowListChanged();
      return;
    }
    rowSeq.current += 1;
    setRows((current) => [
      ...current,
      newDocumentRow({
        rowKey: `row-${String(rowSeq.current)}`,
        documentId: next.documentId,
        name: next.name,
      }),
    ]);
    setActiveRowKey((current) => current ?? `row-${String(rowSeq.current)}`);
    rowListChanged();
  };

  /**
   * A resolved port pick becomes a real source. The vector goes through the same
   * path as the selector; a fragment reuses its own row when the document is
   * already a row rather than adding a duplicate, and otherwise appends one,
   * which clears every designed pair exactly like Add Document does.
   */
  const applySourceDocument = (scope: "vector" | "fragment", document: MoleculeDocument): void => {
    if (scope === "vector") {
      chooseVectorDocument(document.documentId);
      return;
    }
    const existing = rows.find(
      (row) => row.kind === "document" && row.documentId === document.documentId,
    );
    if (existing !== undefined) {
      setActiveRowKey(existing.rowKey);
      return;
    }
    if (entry === "single" && rows.length === 1) {
      const replacement = singleSlotReplacement(rows, {
        kind: "document",
        documentId: document.documentId,
        name: document.name,
        pastedResidues: "",
      });
      setRows(() => replacement.rows);
      setActiveRowKey(replacement.activeRowKey);
      rowListChanged();
      return;
    }
    rowSeq.current += 1;
    const rowKey = `row-${String(rowSeq.current)}`;
    setRows((current) => [
      ...current,
      newDocumentRow({
        rowKey,
        documentId: document.documentId,
        name: document.name,
      }),
    ]);
    setActiveRowKey(rowKey);
    rowListChanged();
  };

  /**
   * A port pick resolves to a document id before the new document reaches this
   * render's props, so the intent waits for it here instead of applying an id
   * nothing can resolve yet.
   */
  useEffect(() => {
    if (pendingSource === null) return;
    const document = dnaDocuments.find((entry) => entry.documentId === pendingSource.documentId);
    if (document === undefined) return;
    setPendingSource(null);
    setSourceListOpen(null);
    applySourceDocument(pendingSource.scope, document);
    // The handler closes over mutable rows and calls functions that the state
    // hook recreates on every render, so listing it would re-register this
    // effect on every render and stabilising it would need a `useCallback`
    // chain across the sibling hook. The body is guarded on a pending source,
    // so leaving the handler out cannot apply a stale one.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the handler is a component-scoped closure over mutable rows; it cannot be a dependency without a useCallback chain into assembly-wizard-state
  }, [pendingSource, dnaDocuments]);

  /** One pick at a time; a cancelled picker or a refusal changes nothing. */
  const pickSource = async (
    scope: "vector" | "fragment",
    open: () => Promise<string | null>,
    origin: "list" | "browse" | "drop",
  ): Promise<void> => {
    if (sourceBusy) return;
    // A list left open under the native picker (or the record chooser) would
    // keep Escape bound to the list; close it as the pick starts. A list
    // choice returns focus to its port when the busy state clears.
    if (sourceListOpen !== null) setSourceListOpen(null);
    if (origin === "list") sourceFocusRef.current = scope;
    setSourceBusy(true);
    const documentId = await open();
    setSourceBusy(false);
    if (documentId === null) return;
    setPendingSource({ scope, documentId });
  };

  const addPastedFragment = (): void => {
    rowSeq.current += 1;
    const parsed = parsePastedFragment(pasteText, { key: `row-${String(rowSeq.current)}` });
    if (!parsed.ok) {
      setPasteError({ code: parsed.code, message: parsed.message });
      return;
    }
    setPasteError(null);
    setPasteText("");
    if (entry === "single" && rows.length === 1) {
      const replacement = singleSlotReplacement(rows, {
        kind: "pasted",
        documentId: "",
        name: parsed.draft.name,
        pastedResidues: parsed.draft.residues,
      });
      setRows(() => replacement.rows);
      setActiveRowKey(replacement.activeRowKey);
      rowListChanged();
      return;
    }
    setRows((current) => [
      ...current,
      newPastedRow({
        rowKey: parsed.draft.key,
        name: parsed.draft.name,
        pastedResidues: parsed.draft.residues,
      }),
    ]);
    setActiveRowKey((current) => current ?? parsed.draft.key);
    rowListChanged();
  };

  const removeRow = (index: number): void => {
    const removed = rows[index];
    setRows((current) => current.filter((_, position) => position !== index));
    if (removed !== undefined && removed.rowKey === activeRowKey) {
      setActiveRowKey(rows[index + 1]?.rowKey ?? rows[index - 1]?.rowKey ?? null);
    }
    rowListChanged();
  };

  const moveRow = (index: number, delta: -1 | 1): void => {
    setRows((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const moved = next[index];
      const replaced = next[target];
      if (moved === undefined || replaced === undefined) return current;
      next[index] = replaced;
      next[target] = moved;
      return next;
    });
    rowListChanged();
  };

  /**
   * The `Number of Fragments…` dialog's Apply.
   *
   * Growing appends fresh, sourced-less rows with new keys, so the plan names
   * each one until a source is chosen. Shrinking removes rows from the end; the
   * dialog has already warned about any content it discards. Both end in
   * `rowListChanged`, because the neighbours of every remaining row moved.
   */
  const applyFragmentCount = (next: number): void => {
    if (
      !Number.isInteger(next) ||
      next < FRAGMENT_COUNT_MIN ||
      next > FRAGMENT_COUNT_MAX ||
      next === rows.length
    ) {
      return;
    }
    if (next > rows.length) {
      const appended: FragmentRow[] = [];
      // Default names are position-like (`Fragment N`), so a row left after a
      // non-last removal can already hold the name a position would mint. Skip
      // every used default label so the grown list stays readable; user-edited
      // duplicate names remain allowed and are disambiguated only in labels.
      const usedNames = new Set(rows.map((row) => row.name));
      let suffix = rows.length + 1;
      for (let number = rows.length + 1; number <= next; number += 1) {
        while (usedNames.has(`Fragment ${String(suffix)}`)) suffix += 1;
        const name = `Fragment ${String(suffix)}`;
        usedNames.add(name);
        suffix += 1;
        rowSeq.current += 1;
        appended.push(
          newDocumentRow({
            rowKey: `row-${String(rowSeq.current)}`,
            documentId: "",
            name,
          }),
        );
      }
      setRows((current) => [...current, ...appended]);
    } else {
      setRows((current) => current.slice(0, next));
      setActiveRowKey((current) => {
        const index = rows.findIndex((row) => row.rowKey === current);
        if (index < 0 || index < next) return current;
        return rows[next - 1]?.rowKey ?? null;
      });
    }
    rowListChanged();
  };

  /**
   * The `Order of Fragments…` dialog's Apply.
   *
   * The dialog hands back a permutation of the current row indices; the parent
   * rebuilds the list from it and, because every row's neighbours changed,
   * clears the designed pairs and the product. An unchanged order is not a
   * change, so it returns before clearing anything.
   */
  const applyFragmentOrder = (order: readonly number[]): void => {
    if (order.length !== rows.length) return;
    if (!order.every((index) => Number.isInteger(index) && index >= 0 && index < rows.length)) {
      return;
    }
    if (order.every((index, position) => index === position)) return;
    const reordered = order
      .map((index) => rows[index])
      .filter((row): row is FragmentRow => row !== undefined);
    if (reordered.length !== rows.length) return;
    setRows(reordered);
    rowListChanged();
  };

  /**
   * The plan as a science request.
   *
   * This is the wizard's own pre-science gate, kept out of the run so the
   * footer can name the same refusal and the computation can start by itself
   * when the plan is valid. Every refusal below is a plan the user has not
   * finished expressing, never an answer from the operation.
   */
  // GU1: one minimum for the request, the gate and the readiness readout. A
  // designed row makes the design policy authoritative; the Advanced field is
  // read only when the user authored the homology directly.
  const staleDesign = hasStaleDesign(rows, primerStaleReason);
  const assemblyMinimum = assemblyMinimumOf(
    primerChoice,
    rows.filter(
      (row) => row.sourceMode === "template" && row.design !== null && row.design.amplicon !== null,
    ),
    overlapText,
  );
  // The versioned meaning of the overlap number is part of the plan identity;
  // resolve it once so both the plan key and the design request agree.
  const resolvedOverlapSemantics = effectiveOverlapSemantics(primerChoice, assemblySettings);

  const buildRun = (): RunBuild => {
    const refusal = runGateRefusal({
      isTerminalHomology,
      vectorRequiresPcr: !vectorFree && vectorRequiresPcrOf(vectorPlan),
      hasVectorDesign: vectorPrimerDesign !== null,
      isGoldenGate,
      overlapValid: assemblyMinimum.valid,
      overlapText,
      rows,
      planned,
      circularOnly,
      // A vector-free circle wraps onto its own rows; the name is only used in
      // the refusal sentence, never as a homology partner.
      vectorName: vectorFree ? "the neighbouring fragment" : vectorTerminatorName(vectorPlan),
    });
    if (refusal !== null) return { ok: false, refusal: stalePrimerRefusal(refusal, staleDesign) };
    // The vector the run assembles: planned once, here; the run never plans the
    // vector a second time.
    const vectorStep = planRunVector({ vectorFree, vectorPlan, vectorPrimerDesign });
    if (!vectorStep.ok) {
      return { ok: false, refusal: stalePrimerRefusal(vectorStep.refusal, staleDesign) };
    }
    const rowParts: RunRowParts = runRowParts({
      rows,
      planned,
      documents: dnaDocuments,
      selectionFor,
      isTerminalHomology,
    });
    if (!rowParts.ok) {
      return {
        ok: false,
        refusal: stalePrimerRefusal(
          {
            code: rowParts.code,
            message: rowParts.message,
            ...(rowParts.rowKey === undefined ? {} : { rowKey: rowParts.rowKey }),
          },
          staleDesign,
        ),
      };
    }
    const planStep = assembleRunPlan({
      vectorFree,
      vector: vectorStep.part,
      preparation: vectorStep.preparation,
      rowParts: rowParts.parts,
    });
    if (!planStep.ok) {
      return { ok: false, refusal: stalePrimerRefusal(planStep.refusal, staleDesign) };
    }
    const digestRefusal = goldenGateDigestProblem;
    if (isGoldenGate && digestRefusal !== null) {
      return { ok: false, refusal: digestRefusal };
    }
    const finalPlan = attachPrimerDesigns(planStep.plan, runPrimerDesigns(rows));
    const drafts: readonly AssemblyFragmentDraft[] = wizardDrafts(finalPlan);
    const options = runOptions({
      isGoldenGate,
      enzyme: goldenGateEnzyme,
      overlapMinimum: assemblyMinimum.minimum,
      ...directOverlapOption({ rows, choice: primerChoice, overlapText }),
      productTopology,
    });
    // The plan key is the request itself: whoever publishes an answer under it
    // is answering exactly this plan, and any change to a residue, a topology,
    // a name, the overlap minimum, the circle flag or the versioned meaning of
    // the overlap number makes the old answer a different plan's. Whether the
    // plan's sources still correspond is the provenance key's question,
    // answered by `assemblyInputSignature`; the two keys never merge.
    return {
      ok: true,
      planKey: assemblyPlanKey({ mode, drafts, options, resolvedOverlapSemantics }),
      plan: finalPlan,
      drafts,
      options,
      partNames: finalPlan.parts.map((part) => part.name),
      vectorPlan,
      plannedRows: planned,
    };
  };

  /**
   * Run one built request and publish its answer under that request's
   * plan key. The plan computes itself, so every call is automatic and no
   * path changes the user's tab.
   */
  const executeRun = async (build: AssemblyRunResult): Promise<void> => {
    const sequence = runSeq.current + 1;
    runSeq.current = sequence;
    // The newest request owns the marker until it settles; a pending automatic
    // timer reads it so the same request is never sent twice.
    dispatchedPlanKeyRef.current = build.planKey;
    setPlanError(null);
    setRunning(true);
    const next = await runBuiltAssembly(build, vectorFree, mode);
    if (runSeq.current !== sequence) return;
    setRunning(false);
    if (latestPlanKeyRef.current !== build.planKey) {
      // The plan moved while this request was in flight, so the answer belongs
      // to another plan and is dropped rather than published under this one.
      // Clearing the dispatch marker lets a return to that plan compute again.
      releaseDispatch(build.planKey);
      return;
    }
    let declared = next.ok ? selectDeclaredProducts(build.plan, next.products) : null;
    if (declared !== null && !declared.ok) {
      // A request that resolves to nothing declarable is a refusal of this
      // plan, so nothing may stay published: the outcome and the plan key that
      // vouches for it are cleared together.
      setPublishedRun(null);
      setPlanError({ code: declared.code, message: declared.message });
      releaseDispatch(build.planKey);
      return;
    }
    if (declared !== null && declared.ok) {
      const candidates = candidatesForTopology(declared.products, productTopology);
      if (candidates.length === 0) {
        setPublishedRun(null);
        setPlanError({
          code: "assembly.product.topology-unavailable",
          message: `The science found no ${productTopology} product for this plan; choose the other topology or change the fragments`,
        });
        releaseDispatch(build.planKey);
        return;
      }
      declared = { ok: true, products: candidates };
    }
    const accepted = acceptedAssemblyOutcome(next, declared);
    setPublishedRun({ planKey: build.planKey, outcome: accepted });
    // This request has settled, so it no longer suppresses the plan's timer:
    // a later invalidate of the same plan (an edit and its undo) must be able
    // to compute that plan again.
    releaseDispatch(build.planKey);
    if (accepted.ok) {
      setRunPartNames(build.partNames);
      // The computation now runs while the user edits, so a name they typed
      // survives; see `adoptRunSelection`.
      adoptRunSelection(
        accepted.products,
        defaultAssemblyProductName(mode, build.partNames),
        autoProductNameRef.current,
        {
          selectIndex: setSelectedIndex,
          setProductName,
          rememberSuggestion: (name) => {
            autoProductNameRef.current = name;
          },
        },
      );
    }
  };

  /** Clear the dispatch marker only while it still names this request. */
  const releaseDispatch = (planKey: string): void => {
    if (dispatchedPlanKeyRef.current === planKey) {
      dispatchedPlanKeyRef.current = null;
    }
  };

  // One plan, one answer. The request is rebuilt every render; the answer is
  // current only while that request's plan key is still the plan's.
  const runBuild = buildRun();
  const planRefusal = planRefusalOf(runBuild);
  const planKey = planKeyOf(runBuild);
  const outcome: AssemblyOutcome | null = outcomeFor(publishedRun, planKey);

  /**
   * The product is the plan's answer, not a second action the user has to ask
   * for. As soon as the plan is expressible as a science request, the answer
   * follows by itself: the delay only coalesces a burst of edits, an answer
   * already published for this exact request is never recomputed, and the
   * plan key gate means only the newest plan's answer can land. Retrying by
   * hand stays on the footer's Run button.
   *
   * Reason: the timer needs the newest committed plan, and the effect's own
   * closure is the render that scheduled it, so the ref is refreshed on every
   * render rather than captured once.
   */
  const autoRunRef = useRef<() => void>(() => undefined);
  autoRunRef.current = () => {
    if (runBuild.ok) void executeRun(runBuild);
  };
  // The newest plan, the plan key already answered, and the one already sent,
  // are all read by the timer after its own render is gone, so they live in
  // refs rather than in the effect's closure.
  const latestPlanKeyRef = useRef<string | null>(null);
  latestPlanKeyRef.current = planKey;
  const latestPublishedPlanKeyRef = useRef<string | null>(null);
  latestPublishedPlanKeyRef.current = publishedPlanKeyOf(publishedRun);
  useEffect(() => {
    if (planKey === null) return;
    if (publishedRun?.planKey === planKey) return;
    const timer = window.setTimeout(() => {
      // A manual run or an earlier timer may have answered this exact plan
      // while the delay ran; sending it twice would compute one answer twice.
      // The dispatch itself claims the plan key in `executeRun`, from the plan
      // that is actually sent: a timer that fires after the plan moved to a
      // refusal must not leave a plan key marked as sent and never answered.
      if (latestPublishedPlanKeyRef.current === planKey) return;
      if (dispatchedPlanKeyRef.current === planKey) return;
      autoRunRef.current();
    }, AUTO_RUN_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [planKey, publishedRun]);

  /**
   * The direct vector-pair design: the flanking pair without Gibson extensions
   * and the full-length amplicon, both from the science operations. The unified
   * overlapping dialog calls this through `ensureChosenVectorPair` at its own
   * target; missing-vector controls reach the dialog when template rows exist,
   * and only vector-only or existing-pair states use this directly. An
   * already-linearised vector keeps its origin, so this adds a PCR step without
   * moving the cut the fragment tails were designed against.
   */
  const designVectorPair = async (targetTmCelsius: number): Promise<PrimerChoiceOutcome> => {
    if (!vectorPlan.ok) {
      return { ok: false, code: vectorPlan.code, message: vectorPlan.message };
    }
    const prepared = vectorPlan.facts;
    if (prepared === undefined) {
      return {
        ok: false,
        code: "assembly.pcr.preparation-required",
        message:
          "This vector has no resolved preparation, so there is no PCR pair to design; choose a preparation that amplifies the backbone",
      };
    }
    if (vectorSourceInput === null) {
      return {
        ok: false,
        code: "assembly.wizard.empty-vector",
        message: "The vector source document is not open, so its molecule cannot be amplified",
      };
    }
    setVectorDesigning(true);
    const token = vectorDesignSeq.current + 1;
    vectorDesignSeq.current = token;
    // The original circular molecule is the template: a replace-region
    // preparation is inverse PCR at the removed arc's edges, and a whole-vector
    // one is the same pair at the chosen junction.
    const outcome = planVectorPcr({
      source: vectorSourceInput,
      preparation: prepared,
      planned: vectorPlan.part,
      targetTmCelsius,
    });
    if (vectorDesignSeq.current !== token) {
      setVectorDesigning(false);
      return {
        ok: false,
        code: "assembly.wizard.stale-design",
        message: "The vector changed while its primers were being designed; design them again",
      };
    }
    setVectorDesigning(false);
    if (!outcome.ok) {
      setVectorPrimerError({ code: outcome.code, message: outcome.message });
      return outcome;
    }
    const design = vectorDesignFromPlan(outcome.plan, targetTmCelsius);
    if ("code" in design) {
      setVectorPrimerError(design);
      return { ok: false, code: design.code, message: design.message };
    }
    setVectorPrimerDesign(design);
    setVectorPrimerLastValid(design);
    setVectorPrimerError(null);
    // A fresh pair replaces the refused edit and the stale reason it belonged
    // to; the panel is now showing generated science, not the user's attempt.
    setVectorPrimerStaleReason(null);
    setVectorPrimerEditRefusal(null);
    setVectorPrimerEdited(false);
    return { ok: true };
  };

  /**
   * `Choose Overlapping PCR Primers…` designs one pair per ordered fragment
   * over the vector and every row, then amplifies each template row with its
   * own pair and ensures the required vector pair through the same dialog
   * target and overlap policy. The vector is sent first so every tail is copied
   * from the neighbour in the declared order, which is the order the Gibson
   * operation and the legacy `design_overlapping_primers` both expect. A direct
   * row is still part of the request (its ends are a neighbour's homology) but
   * keeps no design, because it is not amplified.
   */
  const choosePrimers = async (choice: PrimerChoice): Promise<PrimerChoiceOutcome> => {
    const refusal = primerChoiceRefusal(rows, isTerminalHomology);
    if (refusal !== null) return { ok: false, ...refusal };
    const request = await requestOverlappingDesign({
      vectorFree,
      vectorRequest,
      rows,
      documents: dnaDocuments,
      selectionFor,
      choice,
      overlapWindow: modeInfo.overlap,
    });
    if (!request.ok) return request;
    const rowDesigns = designTemplateRows({
      rows,
      drafts: request.drafts,
      pairs: request.pairs,
      targetIndexes: request.targetIndexes,
      documents: dnaDocuments,
      selectionFor,
      circularAssembly: choice.circularAssembly ?? true,
      vectorFree,
      // The same resolved target the overlap design used; a row replanned from
      // its own source must not fall back to the science default.
      targetTmCelsius: choice.targetTmCelsius ?? 60,
    });
    if (!rowDesigns.ok) return rowDesigns;
    const designs = rowDesigns.designs;
    // The vector-free entry has no vector pair to assure; the helper skips it
    // without changing the vector-backed preparation gate.
    const vectorChoice = await ensureChosenVectorPair({
      vectorFree,
      requiresPcr: vectorRequiresPcrOf(vectorPlan),
      amplifyVector: choice.amplifyVector,
      hasVectorDesign: vectorPrimerDesign !== null,
      existingTargetTm: vectorPrimerDesign?.targetTmCelsius ?? null,
      targetTm: choice.targetTmCelsius ?? 60,
      design: designVectorPair,
      clearDesign: () => {
        setVectorPrimerDesign(null);
        setVectorPrimerError(null);
      },
    });
    if (!vectorChoice.ok) return vectorChoice;
    primerEditSeq.current.clear();
    const byKey = new Map(designs.map((entry) => [entry.rowKey, entry.design] as const));
    designs.forEach((entry) => clearPrimerStale(entry.rowKey));
    setRows((current) =>
      current.map((entry) => {
        const next = byKey.get(entry.rowKey);
        return next === undefined ? entry : { ...entry, design: next };
      }),
    );
    // The fresh design is also the row's retained last-valid pair.
    setLastValidPairs((current) =>
      designs.reduce((next, entry) => withLastValidPair(next, entry.rowKey, entry.design), current),
    );
    invalidate();
    // The committed options are the ones that generated the current pairs, so
    // reopening the dialog must show them; Cancel never reaches here. Flags
    // sent by the dialog are kept verbatim; an older caller that only sent
    // `regenerateSites` is upgraded for reopen without changing the request.
    setPrimerChoice(committedPrimerChoiceOf(choice));
    setPrimerDialogOpen(false);
    return { ok: true };
  };

  /**
   * The half-sites a designed pair actually restored, for the History node. It
   * reads the published `siteExtension`, so an unchecked box or an edited pair
   * that carries none records nothing, and the site label comes from the same
   * derivation the dialog used.
   */
  const regeneratedSitesFor = (design: RowDesign | null): readonly GibsonRegeneratedSite[] => {
    if (design === null) return [];
    const entries: GibsonRegeneratedSite[] = [];
    for (const side of ["forward", "reverse"] as const) {
      const addedBases = design.pair[side].siteExtension;
      if (addedBases === "") continue;
      const target = regenerationTargets[side];
      entries.push({
        site: target.ok ? target.target.label : "unknown",
        primer: side,
        addedBases,
      });
    }
    return entries;
  };

  const selectedProduct = selectedProductFor(outcome, selectedIndex);

  // The primer records' date is fixed when the dialog opens: the projection is
  // rebuilt on every render so the preview and the create call share it, and a
  // clock read there would move the timestamp with each render. Primer ids do
  // not carry the date, so this cannot change an id between creates.
  const primerDateRef = useRef(new Date().toISOString());

  // R5: one create plan proves the product and every optional PCR document;
  // the vector PCR branch is a distinct deliverable, not hidden state.
  // eslint-disable-next-line complexity
  const buildCreatePlan = (result: RunBuild): CreatePlanAttempt | null => {
    if (!result.ok) return null;
    if (selectedProduct === null) return null;
    const productCount = productCountOf(outcome);
    const productSelection = { index: selectedIndex ?? 0, count: productCount };
    const vectorFields = gibsonVectorFields({
      vectorFree,
      vectorPlan: result.vectorPlan,
      vectorSource,
      vectorLinearization: gibsonVectorMode,
      site: selectedSite,
      vectorSourceTopology: vectorSourceInput?.topology,
    });
    const annotations = isTerminalHomology
      ? buildHomologyAnnotations({
          rows,
          planned: result.plannedRows,
          documents: dnaDocuments,
          vector: vectorFields.vector,
          vectorPlan: result.vectorPlan,
          vectorName: vectorFields.vectorName,
          vectorLength: vectorFields.vectorLength,
          vectorOrientation,
          vectorFree,
          productLength: selectedProduct.length,
          productTopology: selectedProduct.topology,
          composition: selectedProduct.composition,
          contributions: selectedProduct.contributions,
          dateAdded: primerDateRef.current,
        })
      : { ok: true as const, inputs: NO_ANNOTATIONS };
    if (!annotations.ok) {
      return {
        ok: false as const,
        code: firstTokenBeforeColon(annotations.message) ?? "assembly.wizard.create-invalid",
        message: annotations.message,
      };
    }
    const gibsonNode =
      isTerminalHomology && annotations.inputs.sources !== undefined
        ? gibsonCreation(
            gibsonCreationInput({
              mode,
              entry,
              vectorName: vectorFields.vectorName,
              vectorFree,
              vectorRegion: vectorFields.vectorRegion,
              vectorLinearization: gibsonVectorMode,
              cutEnzyme,
              site: gibsonSiteInput(selectedSite),
              vectorPrimers: vectorPrimersInput(vectorPrimerDesign),
              pcrJunction: vectorFields.pcrJunction,
              rows,
              planned: result.plannedRows,
              regenerate: regeneratedSitesFor,
              productLength: selectedProduct.length,
              productSelection,
              sources: annotations.inputs.sources,
              excluded: annotations.inputs.excluded,
              partial: annotations.inputs.partial,
              identities: annotations.inputs.identities,
              clipped: annotations.inputs.clipped,
              cdsFlags: annotations.inputs.cdsFlags,
            }),
          )
        : null;
    const creation = creationRecord({
      isGoldenGate,
      goldenGate: goldenGateCreationInput({
        enzyme: goldenGateEnzyme,
        vectorName: vectorFields.vectorName,
        vectorSiteSummary,
        reports: fragmentReports,
        productLength: selectedProduct.length,
        productSelection,
      }),
      isTerminalHomology,
      gibsonNode,
      pcrCreations: annotations.inputs.pcrCreations,
    });
    const provenance = gibsonHistoryProvenance(
      gibsonNode,
      annotations.inputs.pcrCreations,
      rows,
      vectorSource,
    );
    const payload = createPayload({
      product: selectedProduct.residues,
      topology: selectedProduct.topology,
      productName,
      mode,
      runPartNames,
      features: annotations.inputs.features,
      primers: annotations.inputs.primers,
      provenance,
      creation,
    });
    const problem = createPayloadProblem({
      payload,
      product: selectedProduct.residues,
      topology: selectedProduct.topology,
      isTerminalHomology,
      pcrCount: annotations.inputs.pcrCreations.length,
    });
    if (problem !== null) {
      return { ok: false as const, code: problem.code, message: problem.message };
    }
    // The optional PCR documents are projected from the same rows the product
    // was built from; they never change the product's own payload above. When the
    // vector opens by PCR, its own amplicon is an additional standalone document
    // proved by the same pure mapper (R5). An unmappable vector PCR is refused by
    // name in the status and never blocks the assembled product.
    const vectorAmplicon = vectorAmpliconForRun(vectorPrimerDesign, result.vectorPlan);
    const pcrProjection = isTerminalHomology
      ? buildPcrIntermediateDocuments({
          rows,
          documents: dnaDocuments,
          dateAdded: primerDateRef.current,
          ...(vectorAmplicon === null || vectorSource === undefined || vectorPrimerDesign === null
            ? {}
            : {
                vectorPcr: {
                  source: vectorSource,
                  design: vectorPrimerDesign,
                  amplicon: vectorAmplicon,
                  occurrenceId: "vector-pcr",
                  name: `${vectorPartNameOr(result.vectorPlan, "Vector")} PCR product`,
                  junction: pcrJunctionInput({
                    mode: "pcr",
                    topology: vectorSource.topology,
                    plan: result.vectorPlan,
                  }),
                },
              }),
        })
      : { documents: [] as const, refused: [] as const };
    return {
      ok: true as const,
      payload,
      pcrCreations: annotations.inputs.pcrCreations,
      features: annotations.inputs.features,
      primers: annotations.inputs.primers,
      excluded: annotations.inputs.excluded,
      partial: annotations.inputs.partial,
      clipped: annotations.inputs.clipped,
      identities: annotations.inputs.identities,
      pcrDocuments: pcrProjection.documents,
      pcrDocumentRefusals: pcrProjection.refused,
    };
  };

  const createPlan = buildCreatePlan(runBuild);

  /**
   * The one canonical readiness. It reads the resolved plan's facts (never the
   * linearisation radio), the current designs, the current science answer and
   * the create projection, and the shell renders exactly this value.
   */
  // GU6: the dialog's rows and wording are projected from the same resolved
  // preparation facts the Vector step and readiness read, never from the
  // linearisation radio or the optional amplification checkbox alone.
  const primerDialogFacts = primerDialogSections({
    facts: preparationFactsOfPlan(vectorPlan),
    vectorName: vectorPartNameOr(vectorPlan, ""),
    amplifyVector: primerChoice.amplifyVector,
    rows,
    planned,
    selectionFor,
    regeneration: regenerationTargets,
  });
  const preparation = preparationReadinessOf({
    source: readinessSourceOf(vectorSource),
    plan: vectorPlan,
    primerDesign: vectorPrimerDesign,
    overlaps: vectorOverlapsOf({
      rows,
      circularOnly,
      minimum: assemblyMinimum.minimum,
      hasProduct: outcome !== null && outcome.ok,
    }),
  });
  // Reason: the create already succeeded once for this exact plan, so the
  // dialog may not assemble it again until the design changes; a changed plan
  // has a new plan key and re-enables create by itself.
  const alreadyCreated = planAlreadyCreated(createdPlanKey, planKey);
  const readiness = assemblyReadinessOf({
    vectorEditRefusal: vectorPrimerEditRefusal,
    preparation,
    vectorFree,
    vectorLinearization: gibsonVectorMode,
    hasVectorSource: vectorFree || vectorSourceInput !== null,
    plan: vectorPlan,
    templateRows: rows.filter((row) => row.sourceMode === "template").length,
    designedTemplateRows: rows.filter(
      (row) =>
        row.sourceMode === "template" &&
        row.design?.amplicon !== null &&
        row.design?.amplicon !== undefined,
    ).length,
    overlapValid: assemblyMinimum.valid,
    overlapInputEditable: assemblyMinimum.source !== "design",
    staleDesign,
    hasProduct: outcome !== null && outcome.ok && outcome.products.length > 0,
    alreadyCreated,
    productChoice: {
      count: outcome !== null && outcome.ok ? outcome.products.length : 0,
      selectedLength: selectedProduct === null ? null : selectedProduct.length,
    },
    calculating: calculatingOf({ busy: props.busy, running, planKey, outcome, planError }),
    planError: firstError(planError, planRefusal),
    outcome,
    createPlan,
    createRefusal: createRefusalOf(createPlan),
  });

  /**
   * The PCR checkboxes' request. The footer disables the box whenever the
   * projection cannot write every PCR row, so a stored flag only counts while
   * the footer shows it as settable.
   */
  const pcrDocumentsRequested = (plan: Extract<CreatePlan, { readonly ok: true }>): boolean =>
    savePcrDocuments && pcrSaveOptionOf(plan).enabled;

  /**
   * After a successful Assemble: mark this plan spent, write the design
   * parameters the user chose, and close unless the stored keep-open choice
   * says otherwise.
   */
  const finishCreate = (): void => {
    // A second Assemble over the same plan would duplicate the product; any
    // design edit changes the plan key and re-enables the footer.
    if (planKey !== null) setCreatedPlanKey(planKey);
    // Reason: the product already exists, so a refused settings save must not
    // report it as failed; the next successful Assemble retries.
    const nextDefaults = assemblySettingsAfterAssemble(assemblySettings, primerChoice);
    if (!assemblySettingsEqual(nextDefaults, assemblySettings)) {
      void onSaveAssemblyDefaults(nextDefaults);
    }
    if (!assemblySettings.keepOpenAfterAssemble) onClose();
  };

  const createProgressRef = useRef<AssemblyCreateProgress | null>(null);
  // Any design edit changes the plan key; clear the retained partial result so
  // a later attempt starts clean instead of resuming another plan's steps.
  useEffect(() => {
    createProgressRef.current = null;
  }, [planKey]);

  const create = async (): Promise<void> => {
    const projection = readyCreateProjection(readiness, createPlan, selectedProduct);
    if (!projection.ok) {
      setCreateError(projection.message);
      return;
    }
    const { payload, pcrCreations, features, primers, excluded } = projection.plan;
    setCreateError(null);
    // The summary is the store's status line: the dialog closes on success so
    // the created product is the visible surface, and a message the dialog
    // alone could show would be lost with it.
    const summary = createdStatusText({
      payload,
      length: projection.product.length,
      isGoldenGate,
      isTerminalHomology,
      historyNodeName,
      pcrCount: pcrCreations.length,
      featureCount: features?.length ?? 0,
      primerCount: primers?.length ?? 0,
      excluded,
      partial: projection.plan.partial,
      vectorFree,
    });
    // The optional PCR documents go first and the product last, so the product
    // stays the active document and its summary is the final message.
    const steps = createDocumentSteps({
      savePcrDocuments: pcrDocumentsRequested(projection.plan),
      pcrDocuments: projection.plan.pcrDocuments,
      refusals: projection.plan.pcrDocumentRefusals,
      product: { payload, summary },
    });
    if (!steps.ok) {
      setCreateError(steps.message);
      return;
    }
    const result = await runAssemblyCreateSteps(
      steps.steps,
      (stepPayload, successMessage) => onCreate(stepPayload, successMessage),
      createdStepsForPlan(createProgressRef.current, planKey),
    );
    if (!result.ok) {
      createProgressRef.current = createProgressAfterFailure({ planKey, result });
      setCreateError(result.message);
      return;
    }
    createProgressRef.current = null;
    finishCreate();
  };

  const vectorEditSeq = useRef(0);

  /**
   * One vector primer edit. The typed sequence is stored immediately so the
   * attempt never disappears, then the science revalidates the pair against the
   * original vector template. A refusal blocks creation by name; a success
   * replaces only the science fields, keeping the user's names and target.
   */
  const editVectorPrimer = (
    side: "forward" | "reverse",
    patch: { readonly name?: string; readonly sequence?: string },
  ): void => {
    const current = vectorPrimerDesign;
    if (current === null) return;
    const next: VectorPrimerDesign = {
      ...current,
      [side]: { ...current[side], ...patch },
    };
    setVectorPrimerDesign(next);
    const sequenceChanged =
      patch.sequence !== undefined && patch.sequence !== current[side].sequence;
    // A name is display-only. It must not clear a refusal for a sequence that
    // is still on screen and nonbinding, or readiness would let create use the
    // old amplicon with the refused pair.
    if (!sequenceChanged) return;
    setVectorPrimerStaleReason(null);
    setVectorPrimerEdited(true);
    setVectorPrimerEditRefusal(null);
    if (vectorSourceInput === null) return;
    const token = vectorEditSeq.current + 1;
    vectorEditSeq.current = token;
    const template: AssemblyFragmentDraft = {
      key: "vector",
      name: vectorSourceInput.name,
      residues: vectorSourceInput.residues,
      topology: vectorSourceInput.topology,
    };
    void revalidatePrimerPair(
      assemblyScienceEngine(),
      template,
      { forward: next.forward.sequence, reverse: next.reverse.sequence },
      vectorSourceInput.topology === "circular",
    ).then((outcome) => {
      if (vectorEditSeq.current !== token) return;
      if (!outcome.ok) {
        setVectorPrimerEditRefusal({ code: outcome.code, message: outcome.message });
        return;
      }
      setVectorPrimerDesign((design) =>
        design === null ? design : revalidatedVectorDesign(design, outcome),
      );
      setVectorPrimerLastValid(revalidatedVectorDesign(next, outcome));
      setVectorPrimerEditRefusal(null);
    });
  };

  return {
    dispatchedPlanKeyRef,
    vectorRequest,
    vectorPlan,
    displayPcrJunction,
    planned,
    isGoldenGate,
    goldenGateEnzymeDetails,
    goldenGateDigestChoices,
    goldenGateDigestProblem,
    vectorSiteSummary,
    vectorRegionText,
    insertParts,
    fragmentReports,
    fragmentReportFor,
    addDocumentFragment,
    applySourceDocument,
    pickSource,
    addPastedFragment,
    removeRow,
    moveRow,
    applyFragmentCount,
    applyFragmentOrder,
    buildRun,
    executeRun,
    releaseDispatch,
    runBuild,
    planRefusal,
    planKey,
    outcome,
    autoRunRef,
    latestPlanKeyRef,
    latestPublishedPlanKeyRef,
    designVectorPair,
    editVectorPrimer,
    choosePrimers,
    regeneratedSitesFor,
    selectedProduct,
    primerDateRef,
    buildCreatePlan,
    createPlan,
    preparation,
    assemblyMinimum,
    primerDialogFacts,
    readiness,
    productRemedy: productRemedyOf(readiness),
    create,
  };
}
