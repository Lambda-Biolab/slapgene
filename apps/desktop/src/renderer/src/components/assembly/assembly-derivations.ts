/**
 * Values the container derives from the wizard's state: the initial selection
 * and rows, the vector and product views, the published run's plan key, and the gesture
 * mappings the workspace hands back.
 *
 * Every function is pure; the container passes the state it already holds.
 */

import { moleculeDocumentFromDraft, type MoleculeDocument, type Span } from "@slapgene/core";
import { reverseComplement, goldenGateSiteSummary, type DnaEnd } from "@slapgene/science";
import { parseMinimumOverlap } from "../../assembly-overlap";
import type { JunctionEvidenceProjection, RemedyTarget } from "../../assembly-contracts";
import { modulo } from "../../annotation-remap";
import type { VectorPreparationFacts } from "../../vector-preparation";
import {
  FRAGMENT_ADD_TARGET,
  FRAGMENT_NAME_TARGET,
  FRAGMENT_ORDER_TARGET,
  FRAGMENT_PREPARATION_TARGET,
  FRAGMENT_PRIMER_DESIGN_TARGET,
  FRAGMENT_RANGE_TARGET,
  FRAGMENT_SOURCE_TARGET,
  GOLDEN_GATE_DIGEST_TARGET,
  OVERLAP_INPUT_TARGET,
  PRODUCT_LIST_TARGET,
  PRODUCT_TOPOLOGY_TARGET,
  VECTOR_CUTS_TARGET,
  VECTOR_MODE_TARGET,
  VECTOR_PRIMER_DESIGN_TARGET,
  VECTOR_RANGE_EDITOR_TARGET,
  VECTOR_RANGE_TARGET,
  VECTOR_SOURCE_TARGET,
  remedyFocusSelectorFor,
  remedyLabelFor,
  remedyTabFor,
  remedyTargetFor,
} from "../../assembly-readiness";
import {
  ASSEMBLY_MODES,
  assemblyHistoryNameOf,
  describeGoldenGateRegion,
  disambiguatedDisplayNames,
  gibsonJunctionCallouts,
  goldenGateFragmentReports,
  goldenGateJunctionReadouts,
  type AssemblyEntry,
  type AssemblyMode,
  type AssemblyOutcome,
  type GibsonJunctionCallout,
  type GoldenGateCreationInput,
  type GoldenGateFragmentReport,
  type PrimerDesignOptions,
  type VectorPrimerDesign,
  usesTerminalHomologyWorkflow,
} from "../../assembly-model";
import {
  matchVectorSelection,
  vectorCutSites,
  vectorInsertionSites,
  type FragmentRegionChoice,
  type Orientation,
  type PartPlanOutcome,
  type PlannedAmplicon,
  type PlannedPart,
  type VectorCutSelection,
  type VectorCutSite,
  type VectorInsertionSite,
  type VectorLinearization,
  type VectorPlanRequest,
  type VectorRegionChoice,
} from "../../assembly-wizard-model";
import {
  junctionView,
  projectGibsonJunctionEvidence,
  resolvedGibsonJunctions,
  siteRow,
  type GibsonProductJunction,
  type WorkspaceRow,
} from "../../assembly-workspace-model";
import type { ReactionSchematicView } from "../wizard/ReactionSchematic";
import { PREVIEW_TOKENS } from "../wizard/gibson-preview-model";
import {
  VECTOR_PRIMERS_REQUIRED_CODE,
  resolveReadiness,
  type AssemblyReadiness,
  type ReadinessError,
  type ReadinessInput,
  type ReadinessRemedy,
  type OverlapReadiness,
  type PreparationReadiness,
} from "../../assembly-readiness";
import {
  type NamedError,
  type FragmentRow,
  type RunBuild,
  type CreatePlan,
  type PrimerChoiceOutcome,
  type RegenerationAvailability,
  regionLabel,
  type AssemblySuccess,
  enzymeOrNull,
  type PlannedRow,
} from "../assembly/assembly-helpers";

export function positionValue(text: string): number | null {
  if (text.trim() === "") return null;
  return Number(text);
}

/**
 * One row with no source yet: the single-insert slot and a multi-insert row.
 *
 * The plan names the row that still needs a source, so the science is never
 * asked to guess a fragment.
 */
function emptyFragmentRow(index: number): FragmentRow {
  return {
    rowKey: `row-${String(index)}`,
    kind: "document",
    documentId: "",
    name: `Fragment ${String(index)}`,
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "direct",
    design: null,
  };
}

/**
 * The Fragments tab's initial rows.
 *
 * The single-insert entry opens with exactly one empty, editable slot so the
 * source is the first decision; `rowSeq` starts at 1 so a replacement keeps
 * `row-1`. The multi-fragment entry opens with its documented two rows and
 * `rowSeq` starts at 2 so the add path keeps minting `row-3`, `row-4`, …
 */
function defaultMultiRows(): readonly FragmentRow[] {
  return [emptyFragmentRow(1), emptyFragmentRow(2)];
}

/**
 * The row patch a region choice applies.
 *
 * A terminal-homology row that narrows to a selected range amplifies by PCR by
 * default: the selected region has to gain the neighbour homology tails, and a
 * direct use of that region carries none. The map gesture and the Region control
 * both go through this one rule, so the row's mode cannot depend on how the
 * same region was chosen.
 */
export function regionPatch(
  isTerminalHomology: boolean,
  region: FragmentRegionChoice,
): Partial<FragmentRow> {
  if (isTerminalHomology && region === "selection") return { region, sourceMode: "template" };
  return { region };
}

/** The linearisation a workspace gesture declares before any explicit choice. */
export function gestureLinearization(span: Span | null): VectorLinearization | null {
  if (span === null) return null;
  return span.kind === "range" ? "replace-region" : "pcr";
}

/**
 * The mode a gesture adopts while no radio has been chosen. A gesture never
 * overrides an explicit choice, and null means the current mode stands.
 */
export function gestureModeAdopted(
  isTerminalHomology: boolean,
  modeChosen: boolean,
  current: VectorLinearization,
  span: Span | null,
): VectorLinearization | null {
  if (!isTerminalHomology || modeChosen) return null;
  const intent = gestureLinearization(span);
  if (intent === null || intent === current) return null;
  return intent;
}

/** True when a gesture leaves the designed pairs stale in the current mode. */
export function gestureStalesDesigns(
  isTerminalHomology: boolean,
  mode: VectorLinearization,
  pcrJunctionMoved: boolean,
): boolean {
  if (!isTerminalHomology) return false;
  if (mode === "replace-region") return true;
  return mode === "pcr" && pcrJunctionMoved;
}

/** Apply the region a non-terminal-homology gesture declares. */
export function applyVectorRegion(
  span: Span,
  onRegion: (region: VectorRegionChoice) => void,
  onPositionText: (text: string) => void,
): void {
  if (span.kind === "range") {
    onRegion("selection");
    return;
  }
  onRegion("insertion");
  onPositionText(String(span.start));
}

/** Adopt the restriction site the gesture landed on, when it is a new one. */
export function applyRestrictionMatch(
  match: ReturnType<typeof matchVectorSelection>,
  cutEnzyme: string,
  cutKey: string,
  apply: {
    readonly enzyme: (name: string) => void;
    readonly secondEnzyme: (name: string) => void;
    readonly key: (key: string) => void;
    readonly clearDesigns: () => void;
  },
): void {
  if (match === null) return;
  const key = `${match.site.enzyme}:${String(match.site.cut)}`;
  if (match.enzyme === cutEnzyme && key === cutKey) return;
  apply.enzyme(match.enzyme);
  apply.secondEnzyme("");
  apply.key(key);
  apply.clearDesigns();
}

/**
 * The science outcome with the declarable subset attached when that filter
 * kept some products; the summary still reports the science's own count.
 */
export function acceptedAssemblyOutcome(
  next: AssemblyOutcome,
  declared:
    | { readonly ok: true; readonly products: AssemblySuccess["products"] }
    | { readonly ok: false }
    | null,
): AssemblyOutcome {
  if (!next.ok) return next;
  if (declared === null || !declared.ok) return next;
  return {
    ...next,
    products: declared.products,
    returnedProductCount: next.products.length,
  };
}

/**
 * One product is the default; several are an explicit choice and stay
 * unselected. A name the user typed survives: only an empty field or this
 * dialog's own last suggestion moves.
 */
export function adoptRunSelection(
  products: readonly unknown[],
  suggestion: string,
  autoName: string,
  apply: {
    readonly selectIndex: (index: number | null) => void;
    readonly setProductName: (update: (current: string) => string) => void;
    readonly rememberSuggestion: (name: string) => void;
  },
): void {
  if (products.length !== 1) {
    apply.selectIndex(null);
    apply.setProductName((current) => (current === autoName ? "" : current));
    return;
  }
  apply.selectIndex(0);
  apply.setProductName((current) =>
    current === "" || current === autoName ? suggestion : current,
  );
  apply.rememberSuggestion(suggestion);
}

/** The vector as the wizard's request shape; null when none is chosen. */
export interface WizardSourceDocument {
  readonly documentId: string;
  readonly name: string;
  readonly residues: string;
  readonly topology: "linear" | "circular";
}

export function wizardSourceDocument(
  source: MoleculeDocument | undefined,
): WizardSourceDocument | null {
  if (source === undefined) return null;
  return {
    documentId: source.documentId,
    name: source.name,
    residues: source.residues,
    topology: source.topology,
  };
}

/** The cuts the current enzyme pair leaves; only a homology run reads them. */
export function vectorCaptureSites(
  isTerminalHomology: boolean,
  source: WizardSourceDocument | null,
  first: string,
  second: string,
): readonly VectorInsertionSite[] {
  if (!isTerminalHomology || source === null) return [];
  return vectorInsertionSites(source.residues, enzymeOrNull(first), enzymeOrNull(second));
}

/** The site the cut key names, or the pair's first one. */
export function selectedInsertionSite(
  sites: readonly VectorInsertionSite[],
  cutKey: string,
): VectorInsertionSite | null {
  return sites.find((site) => site.key === cutKey) ?? sites[0] ?? null;
}

export function cutSelectionOf(site: VectorInsertionSite | null): VectorCutSelection | null {
  if (site === null) return null;
  return {
    enzyme: site.enzyme,
    secondEnzyme: site.secondEnzyme,
    cut: site.cut,
    endCut: site.endCut,
  };
}

/** How the Vector tab describes the linearisation this plan ran. */
export function gibsonVectorDetailText(args: {
  readonly isTerminalHomology: boolean;
  readonly mode: VectorLinearization;
  readonly site: VectorInsertionSite | null;
  readonly design: VectorPrimerDesign | null;
  readonly junction: number | null;
}): string {
  if (!args.isTerminalHomology) return "";
  if (args.mode === "restriction") return restrictionDetail(args.site);
  if (args.mode === "replace-region") return "replace the selected region";
  if (args.mode !== "pcr") return "whole molecule, used directly";
  const position = String((args.junction ?? 0) + 1);
  if (args.design === null) {
    return `PCR linearisation at ${position}, vector primers not designed`;
  }
  return `PCR linearised at ${position} with ${args.design.forward.name}/${args.design.reverse.name}`;
}

export function restrictionDetail(site: VectorInsertionSite | null): string {
  if (site === null) return "restriction linearisation, no site chosen";
  if (site.endCut !== null) return `replace ${site.label}`;
  return `cut at ${site.label}`;
}

/** The Vector validation column's facts sentence. */
export function vectorFactsText(args: {
  readonly plan: PartPlanOutcome;
  readonly isTerminalHomology: boolean;
  readonly detail: string;
  readonly region: VectorRegionChoice;
}): string | null {
  if (!args.plan.ok) return null;
  const part = args.plan.part;
  const regionText = args.isTerminalHomology ? args.detail : vectorRegionText(part, args.region);
  return `${part.name}: ${part.length.toLocaleString("en-US")} bp · ${part.topology} · ${part.orientation === "+" ? "forward" : "reverse complement"} · ${regionText}`;
}

export function vectorRegionText(part: PlannedPart, region: VectorRegionChoice): string {
  if (region === "insertion") return `insertion point ${String(part.origin + 1)}`;
  if (region === "selection") {
    const span = part.source?.span ?? null;
    // A wrapped selection's kept residues are `origin … end of molecule`, then
    // `1 … end`, so naming `origin + length` would point past the molecule.
    if (span !== null && span.kind === "range" && span.end < span.start) {
      return `residues ${String(span.start + 1)}–${String(span.end)} (wraps origin)`;
    }
    return `residues ${String(part.origin + 1)}–${String(part.origin + part.length)}`;
  }
  return "whole molecule";
}

export function primerDialogFragmentsOf(
  rows: readonly FragmentRow[],
  planned: readonly PlannedRow[],
  selectionFor: (documentId: string) => Span | null,
): readonly { readonly name: string; readonly region: string }[] {
  const labels = disambiguatedDisplayNames(rows.map((row) => row.name));
  return rows.map((row, index) => {
    const part = planned[index]?.plan.part ?? null;
    const region = regionLabel(row.region, row.selection ?? selectionFor(row.documentId));
    return {
      name: labels[index] ?? row.name,
      region: part === null ? region : `${region} · ${part.length.toLocaleString("en-US")} bp`,
    };
  });
}

/**
 * One callout per junction, in planned order: each insert's forward tail, then
 * the last insert's reverse tail for a circular product. A direct row has no
 * pair and contributes none.
 */
/** One row of the primer dialog's "amplify" or "used directly" list. */
interface PrimerDialogSectionRow {
  readonly name: string;
  readonly region: string;
  readonly role: "vector" | "fragment";
}

/** The one preparation-facts view the Vector, Product and dialog read. */
export interface PrimerDialogSections {
  readonly amplificationRows: readonly PrimerDialogSectionRow[];
  readonly directRows: readonly PrimerDialogSectionRow[];
  readonly vectorAmplification: "required" | "optional" | "none";
  readonly showVectorSection: boolean;
  readonly showRegeneration: boolean;
  readonly regeneration: RegenerationAvailability;
}

/** Inputs already resolved by the wizard; nothing here re-derives a fact. */
interface PrimerDialogSectionsArgs {
  /** The resolved vector preparation; null for a vector-free assembly. */
  readonly facts: VectorPreparationFacts | null;
  readonly vectorName: string;
  /** The optional extra-amplification request; required PCR ignores it. */
  readonly amplifyVector: boolean;
  readonly rows: readonly FragmentRow[];
  readonly planned: readonly PlannedRow[];
  readonly selectionFor: (documentId: string) => Span | null;
  readonly regeneration: RegenerationAvailability;
}

/**
 * Split the dialog's rows by what is actually amplified and say whether the
 * vector's PCR is required, optional or absent. Vector-free flows carry no
 * vector row and no regeneration notice at all.
 */
function vectorAmplificationOf(
  facts: VectorPreparationFacts | null,
): PrimerDialogSections["vectorAmplification"] {
  if (facts === null) return "none";
  return facts.requiresPcr ? "required" : "optional";
}

function vectorSectionRowOf(facts: VectorPreparationFacts, name: string): PrimerDialogSectionRow {
  if (!facts.requiresPcr) return { name, region: "used directly", role: "vector" };
  const region =
    facts.preparation.kind === "replace-region"
      ? "kept backbone (inverse PCR)"
      : "whole molecule (required PCR)";
  // Reason: `requiresPcr` is the authority. An inverse-PCR replacement stays a
  // required PCR even when the optional amplification box is unchecked.
  return { name, region, role: "vector" };
}

function regenerationRelevantOf(args: PrimerDialogSectionsArgs): boolean {
  if (args.facts === null) return false;
  if (!args.facts.sitePolicies.some((policy) => policy.disposition === "regeneratable")) {
    return false;
  }
  return args.regeneration.forward.ok || args.regeneration.reverse.ok;
}

/** The resolved preparation facts of a plan, or null before it resolves. */
export function preparationFactsOfPlan(plan: PartPlanOutcome): VectorPreparationFacts | null {
  return plan.ok ? (plan.facts ?? null) : null;
}

export function primerDialogSections(args: PrimerDialogSectionsArgs): PrimerDialogSections {
  const fragments = primerDialogFragmentsOf(args.rows, args.planned, args.selectionFor);
  const amplificationRows: PrimerDialogSectionRow[] = [];
  const directRows: PrimerDialogSectionRow[] = [];
  const vectorAmplification = vectorAmplificationOf(args.facts);
  const showVectorSection = args.facts !== null;

  if (args.facts !== null) {
    const vectorRow = vectorSectionRowOf(args.facts, args.vectorName);
    if (vectorAmplification === "required" || args.amplifyVector) amplificationRows.push(vectorRow);
    else directRows.push(vectorRow);
  }

  args.rows.forEach((row, index) => {
    const view = fragments[index];
    if (view === undefined) return;
    if (row.sourceMode === "template") amplificationRows.push({ ...view, role: "fragment" });
    else directRows.push({ ...view, role: "fragment" });
  });

  return {
    amplificationRows,
    directRows,
    vectorAmplification,
    showVectorSection,
    showRegeneration: regenerationRelevantOf(args),
    regeneration: args.regeneration,
  };
}

export function gibsonCalloutsFor(
  isTerminalHomology: boolean,
  vectorName: string,
  rows: readonly FragmentRow[],
  circularOnly: boolean,
): readonly GibsonJunctionCallout[] {
  if (!isTerminalHomology) return [];
  return gibsonJunctionCallouts(
    [
      { name: vectorName, pair: null },
      ...rows.map((row) => ({
        name: row.name,
        pair: row.sourceMode === "template" ? (row.design?.pair ?? null) : null,
      })),
    ],
    circularOnly,
  );
}

/** Why the primer dialog cannot open, if it cannot. */
export function gibsonPrimerNoticeFor(
  isTerminalHomology: boolean,
  rows: readonly FragmentRow[],
): NamedError | null {
  if (!isTerminalHomology) return null;
  if (rows.length === 0) {
    return {
      code: "assembly.wizard.no-fragment",
      message: "Add one fragment row on the Fragments tab before choosing overlapping PCR primers",
    };
  }
  if (rows.some((row) => row.sourceMode === "template")) return null;
  return {
    code: "assembly.wizard.direct-fragment",
    message:
      rows.length === 1
        ? "Set the fragment row to Use as a template for PCR before choosing primers"
        : "Set at least one fragment row to Use as a template for PCR before choosing primers",
  };
}

/** The vector's cuts, as the science reported them. */
export function vectorCutSitesFor(
  isTerminalHomology: boolean,
  source: WizardSourceDocument | null,
  cutEnzyme: string,
  cutEnzyme2: string,
): readonly VectorCutSite[] {
  if (!isTerminalHomology || source === null) return [];
  return vectorCutSites(
    source.residues,
    [cutEnzyme, cutEnzyme2].filter((name) => name !== ""),
  );
}

export function vectorEnzymeRowsFor(sites: readonly VectorCutSite[]): readonly WorkspaceRow[] {
  return sites.map((site) =>
    siteRow({
      key: `${site.enzyme}:${String(site.cut)}`,
      label: site.label,
      siteStart: site.siteStart,
      cut: site.cut,
      strand: site.strand,
    }),
  );
}

export function vectorSitesReasonFor(
  isTerminalHomology: boolean,
  cutEnzyme: string,
  rowCount: number,
): string | null {
  if (!isTerminalHomology) {
    return "this workflow has no enzyme selection; select a region in the map instead";
  }
  if (cutEnzyme === "") return "choose the enzyme that linearises the vector to list its cut sites";
  if (rowCount === 0) return `${cutEnzyme} has no cut on this vector`;
  return null;
}

/**
 * The product's junction readouts, once a candidate is chosen.
 *
 * The science's `terminalJunctions` are the only source of the shared sequence,
 * its length and the two terminal matches; composition only supplies captions.
 * Designed tails and planned lengths are not inputs, so a 40 bp tail can no
 * longer be reported as an 80 bp match.
 *
 * One derivation serves every reader. When the caller supplies a
 * `candidateKey`, the same resolved junctions are also projected onto the
 * CU06 evidence facade and attached to each view, so the schematic reads the
 * science's authoritative closure, placement and occurrence identity instead of
 * guessing from a label or a window; without a key the output stays the
 * shipped views-only default.
 */
export function selectedProductJunctionsFor(args: {
  readonly isTerminalHomology: boolean;
  readonly product: AssemblySuccess["products"][number] | null;
  readonly candidateKey?: string;
}): readonly GibsonProductJunction[] {
  if (!args.isTerminalHomology || args.product === null) return [];
  const product = {
    residues: args.product.residues,
    circular: args.product.topology === "circular",
  };
  // The occurrence identity the parts carry is the same stable contribution key
  // the result schematic reads, so an evidence join names its two sides without
  // a second identity or a guess.
  const labels = disambiguatedDisplayNames(args.product.composition.map((entry) => entry.name));
  const parts = args.product.composition.map((entry, index) => ({
    fragment: entry.part,
    name: labels[index] ?? entry.name,
    orientation: entry.orientation,
    occurrenceId: `part-${String(entry.part)}`,
  }));
  const resolved = resolvedGibsonJunctions({
    product,
    parts,
    junctions: args.product.terminalJunctions,
  });
  const evidence =
    args.candidateKey === undefined
      ? []
      : projectGibsonJunctionEvidence({ candidateKey: args.candidateKey, junctions: resolved });
  return resolved.map((junction, index) => ({
    ...junctionView(junction, product),
    ...(evidence[index] === undefined ? {} : { evidence: evidence[index] }),
  }));
}

/** Half the display context around a published Golden Gate product join. */
const GOLDEN_GATE_JOIN_WINDOW_HALF = 30;

function goldenGateJoinWindows(
  position: number,
  closing: boolean,
  productLength: number,
): readonly { readonly start: number; readonly end: number }[] {
  if (productLength <= 0 || !Number.isFinite(position)) return [];
  if (closing) {
    return [
      {
        start: Math.max(0, productLength - GOLDEN_GATE_JOIN_WINDOW_HALF),
        end: productLength,
      },
      { start: 0, end: Math.min(productLength, position + GOLDEN_GATE_JOIN_WINDOW_HALF) },
    ].filter((window) => window.end > window.start);
  }
  const start = Math.max(0, position - GOLDEN_GATE_JOIN_WINDOW_HALF);
  const end = Math.min(productLength, position + GOLDEN_GATE_JOIN_WINDOW_HALF);
  return end > start ? [{ start, end }] : [];
}

function goldenGateJoinSequence(residues: string, position: number, closing: boolean): string {
  if (residues.length === 0) return "";
  if (closing) {
    const tail = residues.slice(Math.max(0, residues.length - GOLDEN_GATE_JOIN_WINDOW_HALF));
    const head = residues.slice(0, Math.min(residues.length, GOLDEN_GATE_JOIN_WINDOW_HALF));
    return `${tail}|${head}`;
  }
  const clamped = Math.min(Math.max(position, 0), residues.length);
  return `${residues.slice(
    Math.max(0, clamped - GOLDEN_GATE_JOIN_WINDOW_HALF),
    clamped,
  )}|${residues.slice(clamped, Math.min(residues.length, clamped + GOLDEN_GATE_JOIN_WINDOW_HALF))}`;
}

/**
 * The Golden Gate product's junctions, projected from the science's resolved
 * `junctions`, composition and overhang readouts.
 *
 * Each science junction names the piece that starts at its position; the
 * cohesive end is the right piece's left 5' overhang, and the left piece's
 * complementary right end is its reverse complement (`endsCompatible` already
 * validated the pair in the science result). No site, cut, overhang or enzyme
 * is re-derived here, and a product without resolved junctions projects none.
 * Index 0 sits at the circular origin joining the last piece back to the
 * vector, so it is the closing join; every later index is an internal join.
 */
export function selectedGoldenGateProductJunctionsFor(args: {
  readonly product: AssemblySuccess["products"][number] | null;
  readonly candidateKey?: string;
}): readonly GibsonProductJunction[] {
  const product = args.product;
  if (product === null || product.composition.length === 0 || product.junctions.length === 0) {
    return [];
  }
  const count = product.composition.length;
  const labels = disambiguatedDisplayNames(product.composition.map((entry) => entry.name));
  const readouts = goldenGateJunctionReadouts(
    product.junctions,
    product.composition.map((entry, index) => ({
      ...entry,
      name: labels[index] ?? entry.name,
    })),
  );
  const candidateKey = args.candidateKey ?? "golden-gate-product";
  return readouts.map((readout, index) => {
    const closing = index === 0;
    const leftIndex = (index - 1 + count) % count;
    const rightIndex = index % count;
    const leftName = readout.leftName;
    const rightName = readout.rightName;
    const position = readout.position;
    const overhang = readout.overhang;
    const leftEnd: DnaEnd = { kind: "5'", sequence: reverseComplement(overhang) };
    const rightEnd: DnaEnd = { kind: "5'", sequence: overhang };
    const leftOccurrence = `part-${String(leftIndex)}`;
    const rightOccurrence = `part-${String(rightIndex)}`;
    const leftOrientation = product.composition[leftIndex]?.orientation ?? null;
    const rightOrientation = product.composition[rightIndex]?.orientation ?? null;
    const evidence: JunctionEvidenceProjection = {
      candidateKey,
      junctionKey: `junction-${String(index)}`,
      status: "resolved",
      fusionBoundary: closing ? 0 : position,
      closure: closing,
      wraps: null,
      evidence: { kind: "physical-ends", left: leftEnd, right: rightEnd },
      overlapTm: {
        kind: "unavailable",
        reason: "No overlap Tm is published for Golden Gate cohesive-end joins.",
      },
      sides: [],
      terminalSides: [
        {
          occurrenceId: leftOccurrence,
          partName: leftName,
          junctionSide: "left",
          partEnd: "right",
          orientation: leftOrientation,
          sequence: leftEnd.sequence,
          physicalEnd: leftEnd,
          preparedStart: null,
          preparedEnd: null,
          wraps: null,
        },
        {
          occurrenceId: rightOccurrence,
          partName: rightName,
          junctionSide: "right",
          partEnd: "left",
          orientation: rightOrientation,
          sequence: rightEnd.sequence,
          physicalEnd: rightEnd,
          preparedStart: null,
          preparedEnd: null,
          wraps: null,
        },
      ],
      compatible: true,
    };
    return {
      id: `junction-${String(index)}`,
      index,
      position,
      positionLabel: `+${String(position)}`,
      overlapLength: null,
      tmCelsius: null,
      overlap: "",
      leftLabel: leftName,
      rightLabel: rightName,
      windows: goldenGateJoinWindows(position, closing, product.residues.length),
      sequence: goldenGateJoinSequence(product.residues, position, closing),
      evidence,
    };
  });
}

/**
 * The proportional product placements of a Golden Gate product: the vector
 * backbone occupies the product bases not covered by the resolved insert
 * pieces, then each insert piece follows in declared order. Null when the
 * reports do not resolve every inserted piece or the lengths do not tile the
 * published product; the caller then keeps the truthful equal-layout fallback.
 */
function goldenGateSchematicContributions(
  product: AssemblySuccess["products"][number],
  reports: readonly GoldenGateFragmentReport[],
):
  | readonly {
      readonly length: number;
      readonly placement: { readonly start: number; readonly end: number };
    }[]
  | null {
  const count = product.composition.length;
  if (count === 0 || reports.length !== count - 1) return null;
  const pieceLengths: number[] = [];
  for (const report of reports) {
    if (report.pieceLength === null || report.pieceLength <= 0) return null;
    pieceLengths.push(report.pieceLength);
  }
  const insertTotal = pieceLengths.reduce((sum, length) => sum + length, 0);
  const backboneLength = product.length - insertTotal;
  if (backboneLength <= 0) return null;
  const lengths = product.composition.map((_, index) =>
    index === 0 ? backboneLength : (pieceLengths[index - 1] ?? 0),
  );
  if (lengths.some((length) => length <= 0)) return null;
  let cursor = 0;
  return lengths.map((length) => {
    const placement = { start: cursor, end: cursor + length };
    cursor += length;
    return { length, placement };
  });
}

/** The row whose document the Fragment step shows: the active one, else the first. */
export function workspaceActiveRowFor(
  rows: readonly FragmentRow[],
  activeRowKey: string | null,
): FragmentRow | null {
  const index = rows.findIndex((row) => row.rowKey === activeRowKey);
  if (index >= 0) return rows[index] ?? null;
  return rows[0] ?? null;
}

/** A pasted row's read-only projection, so its workspace has a document. */
export function pastedDocumentFor(row: FragmentRow | null): MoleculeDocument | null {
  if (row === null || row.kind !== "pasted" || row.pastedResidues.length === 0) return null;
  return moleculeDocumentFromDraft({
    documentId: `pasted:${row.rowKey}`,
    name: row.name,
    molecule: "dna",
    topology: "linear",
    residues: row.pastedResidues,
  });
}

/** True while a source document is free to add as a new row. */
export function canAddDocumentFor(
  offerOrder: readonly MoleculeDocument[],
  vectorDocumentId: string,
  rows: readonly FragmentRow[],
): boolean {
  const used = new Set(rows.filter((row) => row.kind === "document").map((row) => row.documentId));
  return offerOrder.some(
    (document) => document.documentId !== vectorDocumentId && !used.has(document.documentId),
  );
}

/** The published answer, but only while it belongs to the current plan. */
export function outcomeFor(
  publishedRun: { readonly planKey: string; readonly outcome: AssemblyOutcome } | null,
  planKey: string | null,
): AssemblyOutcome | null {
  return publishedRun !== null && publishedRun.planKey === planKey ? publishedRun.outcome : null;
}

export function selectedProductFor(
  outcome: AssemblyOutcome | null,
  selectedIndex: number | null,
): AssemblySuccess["products"][number] | null {
  if (outcome === null || !outcome.ok || selectedIndex === null) return null;
  return outcome.products[selectedIndex] ?? null;
}

/**
 * The closing-junction intent is a design request for every assembly whose
 * product topology is a choice (Gibson, HiFi and In-Fusion). Golden Gate's
 * topology is fixed by the enzyme's ligation product, so the control is hidden
 * there rather than filtering the only valid product.
 */
export function showsClosingIntent(args: {
  readonly isGoldenGate: boolean;
  readonly productTopology?: "circular" | "linear" | undefined;
  readonly onProductTopologyChange?: ((topology: "circular" | "linear") => void) | undefined;
}): boolean {
  return (
    !args.isGoldenGate &&
    args.productTopology !== undefined &&
    args.onProductTopologyChange !== undefined
  );
}

export function isTerminalHomologyMode(
  mode: AssemblyMode,
  entry: AssemblyEntry = "single",
): boolean {
  return usesTerminalHomologyWorkflow(mode, entry);
}

export function overlapWindowOf(
  mode: AssemblyMode,
): NonNullable<PrimerDesignOptions["overlapWindow"]> | null {
  return ASSEMBLY_MODES[mode].overlap;
}

/** `15–25` for the mode's own window; null when the mode designs no primers. */
export function overlapWindowTextOf(mode: AssemblyMode): string | null {
  const overlap = overlapWindowOf(mode);
  if (overlap === null) return null;
  return `${String(overlap.min)}–${String(overlap.max)}`;
}

export function operationNameOf(mode: AssemblyMode): string {
  const modeInfo = ASSEMBLY_MODES[mode];
  return mode === "hifi" ? modeInfo.label : modeInfo.operation;
}

export function activeDocumentIdOf(document: MoleculeDocument | null): string {
  return document?.documentId ?? "";
}

/** The seed span a dialog captured: exactly one span, or none. */
export function openedSpanOf(selection: readonly Span[]): Span | null {
  return selection.length === 1 ? (selection[0] ?? null) : null;
}

/** The captured range, when it covers more than one base. */
export function openedRangeOf(span: Span | null): Span | null {
  if (span === null || span.kind !== "range") return null;
  return span.end > span.start ? span : null;
}

export function openedCaretOf(span: Span | null): Span | null {
  return span !== null && span.kind === "caret" ? span : null;
}

/** The active document's caret, as a span, when the shell reported one. */
export function caretSpanOf(caret: number | null): Span | null {
  return caret === null ? null : { kind: "caret", start: caret, end: caret };
}

/**
 * Resolve a source port's captured selection: only the active document keeps
 * one, and a range wins over a caret.
 */
export function selectionResolver(args: {
  readonly activeDocumentId: string;
  readonly range: Span | null;
  readonly caret: Span | null;
  readonly fromPosition: Span | null;
}): (documentId: string) => Span | null {
  return (documentId) => {
    if (documentId === "" || documentId !== args.activeDocumentId) return null;
    return args.range ?? args.caret ?? args.fromPosition;
  };
}

export function initialVectorIdOf(
  document: MoleculeDocument | null,
  documents: readonly MoleculeDocument[],
): string {
  return document?.documentId ?? documents[0]?.documentId ?? "";
}

export function initialVectorRegion(
  document: MoleculeDocument | null,
  range: Span | null,
): VectorRegionChoice {
  return document !== null && range !== null ? "selection" : "whole";
}

export function initialPositionText(span: Span | null): string {
  return String(span?.start ?? 0);
}

export function initialRows(
  entry: AssemblyEntry,
  isTerminalHomology: boolean,
): readonly FragmentRow[] {
  if (!isTerminalHomology) return [];
  return entry === "single" ? [emptyFragmentRow(1)] : defaultMultiRows();
}

export function initialRowSeq(entry: AssemblyEntry, isTerminalHomology: boolean): number {
  if (!isTerminalHomology) return 0;
  return entry === "single" ? 1 : 2;
}

/**
 * The overlap minimum is a request parameter, so it is validated before one
 * exists. It must be a positive safe integer; the parser names every other
 * shape, and the science is never asked to interpret a fraction or a zero.
 */
export function overlapIsValid(text: string): boolean {
  return parseMinimumOverlap(text).ok;
}

export function anyNestedDialogOpen(
  primerDialog: boolean,
  countDialog: boolean,
  orderDialog: boolean,
): boolean {
  return primerDialog || countDialog || orderDialog;
}

/** A nested dialog owns focus while it is open; the parent trap parks. */
export function dialogFocusActive(suspended: boolean, nestedDialogOpen: boolean): boolean {
  return !(suspended || nestedDialogOpen);
}

export function historyNodeNameOf(mode: AssemblyMode, entry: AssemblyEntry = "single"): string {
  const historyName = assemblyHistoryNameOf(mode, entry);
  return historyName ?? ASSEMBLY_MODES[mode].label;
}

/** The primer dialog's own window, spread only when the mode ships one. */
export function primerChoiceWindow(
  mode: AssemblyMode,
):
  | { readonly overlapWindow: NonNullable<PrimerDesignOptions["overlapWindow"]> }
  | Record<string, never> {
  const window = overlapWindowOf(mode);
  return window === null ? {} : { overlapWindow: window };
}

/** The vector as a science request, with the mode's own region vocabulary. */
export function vectorPlanRequest(args: {
  readonly isTerminalHomology: boolean;
  readonly source: WizardSourceDocument | null;
  readonly range: Span | null;
  readonly junction: number | null;
  readonly orientation: Orientation;
  readonly linearization: VectorLinearization;
  readonly cutSite: VectorCutSelection | null;
  readonly region: VectorRegionChoice;
  readonly position: number | null;
  readonly linearise: boolean;
}): VectorPlanRequest {
  if (args.isTerminalHomology) {
    return {
      source: args.source,
      region: "whole",
      selection: args.range,
      position: args.junction,
      linearise: false,
      orientation: args.orientation,
      linearization: args.linearization,
      cutSite: args.cutSite,
    };
  }
  return {
    source: args.source,
    region: args.region,
    selection: args.range,
    position: args.position,
    linearise: args.linearise,
    orientation: args.orientation,
    legacyRegionPath: true,
  };
}

/**
 * The junction the copy names: a caret is the user's own choice, the plan's
 * `cut` junction is the restriction fallback, and the origin default stays
 * "no position chosen".
 */
export function displayJunctionOf(plan: PartPlanOutcome, chosen: number | null): number | null {
  if (chosen !== null) return chosen;
  const planned = plannedJunctionOf(plan);
  if (planned === null || planned.kind !== "cut") return null;
  return planned.position;
}

export function plannedJunctionOf(
  plan: PartPlanOutcome,
): { readonly kind: string; readonly position: number } | null {
  if (!plan.ok || plan.facts === undefined) return null;
  return plan.facts.junction ?? null;
}

export function vectorSiteSummaryFor(
  isGoldenGate: boolean,
  plan: PartPlanOutcome,
  enzyme: GoldenGateCreationInput["enzyme"],
): ReturnType<typeof goldenGateSiteSummary> | null {
  if (!isGoldenGate || !plan.ok) return null;
  return goldenGateSiteSummary(plan.part.residues, plan.part.topology, enzyme);
}

export function vectorRegionTextFor(
  summary: ReturnType<typeof goldenGateSiteSummary> | null,
  enzyme: GoldenGateCreationInput["enzyme"],
): string | null {
  if (summary === null) return null;
  return describeGoldenGateRegion(summary, enzyme);
}

export function fragmentReportsFor(
  isGoldenGate: boolean,
  parts: readonly PlannedPart[],
  enzyme: GoldenGateCreationInput["enzyme"],
): readonly GoldenGateFragmentReport[] {
  if (!isGoldenGate) return [];
  return goldenGateFragmentReports(
    parts.map((part) => ({
      rowKey: part.rowKey,
      name: part.name,
      residues: part.residues,
      topology: part.topology,
      orientation: part.orientation,
    })),
    enzyme,
  );
}

/** The truthful state of one Golden Gate preparation projection. */
type GoldenGatePreparationState = "pending" | "refused" | "resolved";

/** One Golden Gate recognition site, projected from the science summary. */
interface GoldenGateCutSite {
  /** 0-based recognition-site start. */
  readonly position: number;
  readonly strand: 1 | -1;
  /** 0-based top-strand nick, straight from `goldenGateSiteSummary`. */
  readonly cut: number;
  /** Display label, e.g. `BsaI · cut 16`. */
  readonly label: string;
}

/** One half-open source arc projected from published cut positions. */
interface GoldenGateArc {
  readonly start: number;
  readonly end: number;
  readonly length: number;
}

/** The vector's authoritative Golden Gate preparation, ready to render. */
export interface GoldenGateVectorPreparation {
  readonly state: GoldenGatePreparationState;
  readonly enzyme: string;
  readonly sourceLength: number | null;
  readonly sites: readonly GoldenGateCutSite[];
  /** The guide's replacement interval (between the two site starts), or null. */
  readonly region: {
    readonly start: number;
    readonly end: number;
    readonly length: number;
  } | null;
  /** The cut-delimited retained backbone arc, or null while unresolved. */
  readonly retained: GoldenGateArc | null;
  /** The cut-delimited excluded arc, or null while unresolved. */
  readonly excluded: GoldenGateArc | null;
  readonly description: string | null;
  readonly pendingReason: string | null;
  readonly refusal: { readonly code: string; readonly message: string } | null;
}

function cyclicArc(start: number, end: number, size: number): GoldenGateArc | null {
  if (size <= 0) return null;
  const from = modulo(start, size);
  const length = modulo(end - start, size);
  if (length <= 0) return null;
  return { start: from, end: from + length, length };
}

/** The site order the science uses for the region reading: reverse start to forward. */
function goldenGateRegionSites(
  sites: readonly GoldenGateCutSite[],
): { readonly startSite: GoldenGateCutSite; readonly endSite: GoldenGateCutSite } | null {
  if (sites.length !== 2) return null;
  const startIndex = sites.findIndex((site) => site.strand === -1);
  const startSite = sites[startIndex >= 0 ? startIndex : 0];
  if (startSite === undefined) return null;
  const forwardIndex = sites.findIndex(
    (site, index) => site.strand === 1 && index !== (startIndex >= 0 ? startIndex : 0),
  );
  const endIndex = forwardIndex >= 0 ? forwardIndex : sites.findIndex((site) => site !== startSite);
  const endSite = sites[endIndex];
  return endSite === undefined || endSite === startSite ? null : { startSite, endSite };
}

function pendingGoldenGateVector(args: {
  readonly enzyme: string;
  readonly sourceLength: number | null;
  readonly sites: readonly GoldenGateCutSite[];
  readonly region: GoldenGateVectorPreparation["region"];
  readonly description: string | null;
  readonly pendingReason: string;
}): GoldenGateVectorPreparation {
  return {
    state: "pending",
    enzyme: args.enzyme,
    sourceLength: args.sourceLength,
    sites: args.sites,
    region: args.region,
    retained: null,
    excluded: null,
    description: args.description,
    pendingReason: args.pendingReason,
    refusal: null,
  };
}

function resolvedGoldenGateVector(args: {
  readonly enzyme: string;
  readonly sourceLength: number | null;
  readonly sites: readonly GoldenGateCutSite[];
  readonly region: NonNullable<GoldenGateVectorPreparation["region"]>;
  readonly description: string | null;
}): GoldenGateVectorPreparation {
  const ordered = goldenGateRegionSites(args.sites);
  const size = args.sourceLength;
  const retained =
    ordered === null || size === null
      ? null
      : cyclicArc(ordered.endSite.cut, ordered.startSite.cut, size);
  const excluded =
    ordered === null || size === null
      ? null
      : cyclicArc(ordered.startSite.cut, ordered.endSite.cut, size);
  if (retained === null || excluded === null) {
    return pendingGoldenGateVector({
      enzyme: args.enzyme,
      sourceLength: args.sourceLength,
      sites: args.sites,
      region: args.region,
      description: args.description,
      pendingReason:
        size === null
          ? "The vector length is unavailable, so the retained and excluded arcs cannot be placed."
          : "The two Golden Gate cut sites do not bound a retained backbone arc on this vector.",
    });
  }
  return {
    state: "resolved",
    enzyme: args.enzyme,
    sourceLength: args.sourceLength,
    sites: args.sites,
    region: args.region,
    retained,
    excluded,
    description: args.description,
    pendingReason: null,
    refusal: null,
  };
}

/**
 * Project the vector's Golden Gate sites, replacement interval and cut-delimited
 * retained/excluded arcs from `goldenGateSiteSummary`. Nothing is scanned or
 * predicted here: the two sites, their nicks and the region come from science.
 * State is explicit: no vector is `pending`, a refused summary is `refused`,
 * a resolved summary is `resolved`, and an otherwise valid sequence whose site
 * count is not two stays `pending` with the guide's own explanation.
 */
export function goldenGateVectorPreparationFor(
  summary: ReturnType<typeof goldenGateSiteSummary> | null,
  enzyme: string,
  sourceLength: number | null,
): GoldenGateVectorPreparation {
  if (summary === null) {
    return pendingGoldenGateVector({
      enzyme,
      sourceLength,
      sites: [],
      region: null,
      description: null,
      pendingReason: "Choose a vector source to resolve the Golden Gate sites.",
    });
  }
  if (!summary.ok) {
    return {
      state: "refused",
      enzyme,
      sourceLength,
      sites: [],
      region: null,
      retained: null,
      excluded: null,
      description: describeGoldenGateRegion(summary, enzyme),
      pendingReason: null,
      refusal: { code: summary.code, message: summary.message },
    };
  }
  const sites: readonly GoldenGateCutSite[] = summary.sites.map((site) => ({
    position: site.position,
    strand: site.strand,
    cut: site.cut,
    label: `${enzyme} · cut ${site.cut + 1}`,
  }));
  const description = describeGoldenGateRegion(summary, enzyme);
  if (summary.region === null) {
    return pendingGoldenGateVector({
      enzyme,
      sourceLength,
      sites,
      region: null,
      description,
      pendingReason:
        description ??
        `Region to replace unavailable: Golden Gate needs exactly two ${enzyme} sites on the vector.`,
    });
  }
  return resolvedGoldenGateVector({
    enzyme,
    sourceLength,
    sites,
    region: summary.region,
    description,
  });
}

/** The vector's Golden Gate sites as accessible workspace rows. */
export function goldenGateVectorSiteRows(
  prep: GoldenGateVectorPreparation,
): readonly WorkspaceRow[] {
  return prep.sites.map((site) =>
    siteRow({
      key: `goldengate:${prep.enzyme}:${String(site.cut)}:${String(site.position)}`,
      label: `${prep.enzyme} site (${String(site.position + 1)})`,
      siteStart: site.position,
      cut: site.cut,
      strand: site.strand,
    }),
  );
}

/** Why the Golden Gate vector workspace has no site layer, or null when it does. */
export function goldenGateSitesReasonFor(
  enzyme: string,
  prep: GoldenGateVectorPreparation,
): string | null {
  if (prep.state === "resolved") return null;
  if (prep.refusal !== null) return prep.refusal.message;
  return prep.pendingReason ?? `Choose the ${enzyme} sites on this vector`;
}

/** The insert's Golden Gate preparation, projected from its fragment report. */
export interface GoldenGateInsertPreparation {
  readonly state: GoldenGatePreparationState;
  readonly kept: readonly { readonly start: number; readonly end: number }[];
  readonly excluded: readonly { readonly start: number; readonly end: number }[];
  readonly pieceStart: number | null;
  readonly pieceEnd: number | null;
  readonly pieceLength: number | null;
  readonly left: string | null;
  readonly right: string | null;
  readonly overhangText: string | null;
  readonly pendingReason: string | null;
  readonly refusal: { readonly code: string; readonly message: string } | null;
}

export function goldenGateInsertPreparationFor(
  report: GoldenGateFragmentReport | null,
): GoldenGateInsertPreparation {
  if (report === null) {
    return {
      state: "pending",
      kept: [],
      excluded: [],
      pieceStart: null,
      pieceEnd: null,
      pieceLength: null,
      left: null,
      right: null,
      overhangText: null,
      pendingReason: "Choose a fragment source to resolve its Golden Gate preparation.",
      refusal: null,
    };
  }
  if (report.error !== null) {
    return {
      state: "refused",
      kept: [],
      excluded: [],
      pieceStart: null,
      pieceEnd: null,
      pieceLength: null,
      left: null,
      right: null,
      overhangText: report.overhangText,
      pendingReason: null,
      refusal: { code: report.error.code, message: report.error.message },
    };
  }
  if (report.pieceStart === null || report.pieceEnd === null || report.pieceLength === null) {
    return {
      state: "pending",
      kept: [],
      excluded: [],
      pieceStart: null,
      pieceEnd: null,
      pieceLength: null,
      left: report.left,
      right: report.right,
      overhangText: report.overhangText,
      pendingReason: "The kept piece is not resolved for this fragment.",
      refusal: null,
    };
  }
  const excluded: { readonly start: number; readonly end: number }[] = [];
  if (report.pieceStart > 0) excluded.push({ start: 0, end: report.pieceStart });
  if (report.pieceEnd < report.length) {
    excluded.push({ start: report.pieceEnd, end: report.length });
  }
  return {
    state: "resolved",
    kept: [{ start: report.pieceStart, end: report.pieceEnd }],
    excluded,
    pieceStart: report.pieceStart,
    pieceEnd: report.pieceEnd,
    pieceLength: report.pieceLength,
    left: report.left,
    right: report.right,
    overhangText: report.overhangText,
    pendingReason: null,
    refusal: null,
  };
}

/** One preparation marker, distinct from the catalog/session cut-site layer. */
interface GoldenGateOverlayMarker {
  readonly position: number;
  readonly token: string;
  readonly className: string;
  readonly id: string;
  readonly label: string;
  readonly priority: true;
  readonly priorityRank: number;
  readonly kind: "site";
  readonly selected: true;
}

interface GoldenGateOverlayGroup {
  readonly spans: readonly { readonly start: number; readonly end: number }[];
  readonly token: string;
  readonly className: string;
}

export interface GoldenGateOverlay {
  readonly markers: readonly GoldenGateOverlayMarker[];
  readonly highlightGroups: readonly GoldenGateOverlayGroup[];
}

function goldenGateCutMarker(enzyme: string, cut: number, index: number): GoldenGateOverlayMarker {
  return {
    position: cut,
    token: PREVIEW_TOKENS.junction,
    className: "golden-gate-preview--cut",
    id: `goldengate-cut-${String(index)}`,
    label: `${enzyme} · cut ${String(cut + 1)}`,
    priority: true,
    priorityRank: 0,
    kind: "site",
    selected: true,
  };
}

/** The separate preparation layer for the vector source map. */
export function goldenGateVectorOverlay(prep: GoldenGateVectorPreparation): GoldenGateOverlay {
  if (prep.state !== "resolved") return { markers: [], highlightGroups: [] };
  const markers = prep.sites.map((site, index) =>
    goldenGateCutMarker(prep.enzyme, site.cut, index),
  );
  const highlightGroups: GoldenGateOverlayGroup[] = [];
  if (prep.retained !== null) {
    highlightGroups.push({
      spans: [{ start: prep.retained.start, end: prep.retained.end }],
      token: PREVIEW_TOKENS.kept,
      className: "golden-gate-preview--retained",
    });
  }
  if (prep.excluded !== null) {
    highlightGroups.push({
      spans: [{ start: prep.excluded.start, end: prep.excluded.end }],
      token: PREVIEW_TOKENS.removed,
      className: "golden-gate-preview--excluded",
    });
  }
  return { markers, highlightGroups };
}

/** The separate preparation layer for an insert source map. */
export function goldenGateInsertOverlay(
  prep: GoldenGateInsertPreparation,
  enzyme: string,
): GoldenGateOverlay {
  if (prep.state !== "resolved" || prep.pieceStart === null || prep.pieceEnd === null) {
    return { markers: [], highlightGroups: [] };
  }
  const markers = [
    goldenGateCutMarker(enzyme, prep.pieceStart, 0),
    goldenGateCutMarker(enzyme, prep.pieceEnd, 1),
  ];
  const highlightGroups: GoldenGateOverlayGroup[] = [];
  if (prep.kept.length > 0) {
    highlightGroups.push({
      spans: prep.kept,
      token: PREVIEW_TOKENS.kept,
      className: "golden-gate-preview--retained",
    });
  }
  if (prep.excluded.length > 0) {
    highlightGroups.push({
      spans: prep.excluded,
      token: PREVIEW_TOKENS.removed,
      className: "golden-gate-preview--excluded",
    });
  }
  return { markers, highlightGroups };
}

export function planRefusalOf(build: RunBuild): ReadinessError | null {
  return build.ok ? null : build.refusal;
}

export function planKeyOf(build: RunBuild): string | null {
  return build.ok ? build.planKey : null;
}

export function publishedPlanKeyOf(published: { readonly planKey: string } | null): string | null {
  return published?.planKey ?? null;
}

/** The plan's part name, or the empty string when it resolved nothing. */
export function vectorPartName(plan: PartPlanOutcome): string {
  return plan.ok ? plan.part.name : "";
}

export function vectorNameOrFallback(plan: PartPlanOutcome): string {
  return plan.ok ? plan.part.name : "the vector";
}

export function selectedLengthOf(
  product: AssemblySuccess["products"][number] | null,
): number | null {
  return product?.length ?? null;
}

export function shellSuspended(suspended: boolean, nestedDialogOpen: boolean): boolean {
  return suspended || nestedDialogOpen;
}

/* ------------------------------------------------------------------------- *
 * Canonical readiness
 *
 * The orchestrator derives this once per render from the resolved plan and the
 * current primer design. The Vector and Product presentations render it; no
 * component may re-infer a prerequisite from a control's value.
 * ------------------------------------------------------------------------- */

/** The retained backbone's length, or 0 while the plan has not resolved. */
export function vectorLengthOf(plan: PartPlanOutcome): number {
  return plan.ok ? plan.part.length : 0;
}

/** The plan's part name, or the caller's fallback. */
export function vectorPartNameOr(plan: PartPlanOutcome, fallback: string): string {
  return plan.ok ? plan.part.name : fallback;
}

/**
 * `VectorPreparationFacts.requiresPcr`, or false before the plan resolves.
 *
 * Every caller that decides whether a vector PCR pair is required reads this,
 * never the linearisation radio: `replace-region` is an inverse-PCR
 * preparation and can only be realised by PCR.
 */
export function vectorRequiresPcrOf(plan: PartPlanOutcome): boolean {
  return plan.ok && (plan.facts?.requiresPcr ?? false);
}

/** The source document's readiness coordinates: identity and revision. */
export function readinessSourceOf(
  document:
    | {
        readonly documentId: string;
        readonly revision: number;
        readonly topology: "linear" | "circular";
      }
    | null
    | undefined,
): PreparationReadinessArgs["source"] {
  if (document === null || document === undefined) return null;
  return {
    documentId: document.documentId,
    revision: document.revision,
    topology: document.topology,
  };
}

interface PreparationReadinessArgs {
  readonly source: {
    readonly documentId: string;
    readonly revision: number;
    readonly topology: "linear" | "circular";
  } | null;
  readonly plan: PartPlanOutcome;
  readonly primerDesign: VectorPrimerDesign | null;
  readonly overlaps: readonly OverlapReadiness[];
}

/**
 * The presentation summary of the resolved preparation.
 *
 * `requiresPcr` and everything it implies come from `VectorPreparationFacts`;
 * `ampliconIdentity` compares the designed product with the planned assembly
 * input byte for byte, so an equal-length but different amplicon is `differs`.
 */
export function preparationReadinessOf(args: PreparationReadinessArgs): PreparationReadiness {
  const facts = preparationFactsOf(args.plan);
  return {
    ...sourceCoordinatesOf(args.source),
    removed: facts.removed,
    retainedLength: facts.retainedLength,
    requiresPcr: facts.requiresPcr,
    primerDesign: args.primerDesign,
    amplicon: ampliconOf(args.plan, args.primerDesign),
    ampliconIdentity: ampliconIdentityOf({
      requiresPcr: facts.requiresPcr,
      design: args.primerDesign,
      plannedResidues: plannedResiduesOf(args.plan),
    }),
    overlaps: args.overlaps,
  };
}

/** The resolved facts, or nulls before the plan resolves. */
function preparationFactsOf(plan: PartPlanOutcome): {
  readonly removed: Span | null;
  readonly retainedLength: number | null;
  readonly requiresPcr: boolean;
} {
  const facts = plan.ok ? (plan.facts ?? null) : null;
  if (facts === null) return { removed: null, retainedLength: null, requiresPcr: false };
  return {
    removed: facts.removed,
    retainedLength: facts.retainedLength,
    requiresPcr: facts.requiresPcr,
  };
}

function plannedResiduesOf(plan: PartPlanOutcome): string | null {
  return plan.ok ? plan.part.residues : null;
}

/** The source document's identity, or nulls when none is chosen. */
function sourceCoordinatesOf(
  source: PreparationReadinessArgs["source"],
): Pick<PreparationReadiness, "sourceDocumentId" | "sourceRevision" | "topology"> {
  if (source === null) {
    return { sourceDocumentId: null, sourceRevision: null, topology: null };
  }
  return {
    sourceDocumentId: source.documentId,
    sourceRevision: source.revision,
    topology: source.topology,
  };
}

/** The designed product as the run's amplicon shape, or null without a design. */
function ampliconOf(
  plan: PartPlanOutcome,
  design: VectorPrimerDesign | null,
): PlannedAmplicon | null {
  if (design === null) return null;
  const span = ampliconSourceSpanOf(plan);
  return {
    residues: design.amplicon.residues,
    length: design.amplicon.length,
    start: span.start,
    end: span.end,
    sourceLength: design.amplicon.length,
  };
}

/**
 * The source arc a PCR-prepared vector's amplicon covers, from the resolved
 * facts (the coordinate authority), not from the designed product length.
 *
 * Inverse PCR covers the kept complement: it starts at the removed span's end
 * and ends at its start, so a normal removal reads as an origin crossing and a
 * removal across the origin reads as one contiguous arc. Whole-vector PCR is
 * the whole circle opened at its junction; its start and end are the same
 * position, which the presentation renders as the whole molecule from there.
 */
function ampliconSourceSpanOf(plan: PartPlanOutcome): {
  readonly start: number;
  readonly end: number;
} {
  if (!plan.ok || plan.facts === undefined) return zeroAmpliconSpan(plan);
  const preparation = plan.facts.preparation;
  if (preparation.kind === "replace-region") {
    return { start: preparation.removed.end, end: preparation.removed.start };
  }
  if (preparation.kind === "pcr-whole") {
    return { start: preparation.junction.position, end: preparation.junction.position };
  }
  return zeroAmpliconSpan(plan);
}

/** The plan's opening point as an empty span, before facts name a wider one. */
function zeroAmpliconSpan(plan: PartPlanOutcome): { readonly start: number; readonly end: number } {
  const origin = plan.ok ? plan.part.origin : 0;
  return { start: origin, end: origin };
}

/**
 * `matches` is byte identity with the assembly input, not equal length: an
 * amplicon of the right size with a different base must not pass.
 */
function ampliconIdentityOf(args: {
  readonly requiresPcr: boolean;
  readonly design: VectorPrimerDesign | null;
  readonly plannedResidues: string | null;
}): PreparationReadiness["ampliconIdentity"] {
  if (!args.requiresPcr) return "not-required";
  if (args.design === null) return "missing";
  const matches =
    args.plannedResidues !== null && args.design.amplicon.residues === args.plannedResidues;
  return matches ? "matches" : "differs";
}

/**
 * The homology tails the vector's junctions depend on, one entry per designed
 * tail. A direct fragment has no designed tail, so it contributes none: its
 * overlap is the science's own answer and shows up as a run refusal instead.
 */
export function vectorOverlapsOf(args: {
  readonly rows: readonly FragmentRow[];
  readonly circularOnly: boolean;
  /** The design policy's minimum for designed junctions, else the Advanced one. */
  readonly minimum: number;
  /** Once a product exists its verified junction, not a tail, owns validity. */
  readonly hasProduct?: boolean;
}): readonly OverlapReadiness[] {
  const labels = disambiguatedDisplayNames(args.rows.map((row) => row.name));
  return args.rows.flatMap((row, index) => overlapEntriesOf(args, row, index, labels));
}

function overlapEntriesOf(
  args: {
    readonly rows: readonly FragmentRow[];
    readonly circularOnly: boolean;
    readonly minimum: number;
    readonly hasProduct?: boolean;
  },
  row: FragmentRow,
  index: number,
  labels: readonly string[],
): readonly OverlapReadiness[] {
  const design = row.design;
  if (row.sourceMode !== "template" || design === null) return [];
  const displayName = labels[index] ?? row.name;
  const informational = args.hasProduct === true;
  const entries: OverlapReadiness[] = [
    overlapEntry(
      `${displayName} 5' homology`,
      design.pair.forward.tail.length,
      neighbourName(args.rows, index - 1, labels),
      args.minimum,
      informational,
    ),
  ];
  const atLastRow = index === args.rows.length - 1;
  if (args.circularOnly || !atLastRow) {
    entries.push(
      overlapEntry(
        `${displayName} 3' homology`,
        design.pair.reverse.tail.length,
        neighbourName(args.rows, index + 1, labels),
        args.minimum,
        informational,
      ),
    );
  }
  return entries;
}

/**
 * One requested/achieved readout. Before a product the tail length is the only
 * available evidence, so a shortfall is named. Once the science published a
 * product the actual junction is the authority: a short tail with a longer
 * shared match stays valid and the per-tail number is informational only.
 */
function overlapEntry(
  name: string,
  length: number,
  neighbour: string,
  minimum: number,
  informational: boolean,
): OverlapReadiness {
  return {
    name,
    valid: informational || length >= minimum,
    detail: `${String(length)} bp from ${neighbour} (minimum ${String(minimum)})`,
  };
}

/** `"the vector"` outside the row list, otherwise the neighbour's quoted name. */
function neighbourName(
  rows: readonly FragmentRow[],
  index: number,
  labels: readonly string[],
): string {
  if (index < 0 || index >= rows.length) return "the vector";
  return `"${labels[index] ?? rows[index]?.name ?? "the vector"}"`;
}

/** A product's verified topology facts, independent of the declared intent. */
export interface ProductTopologySummary {
  readonly topology: "circular" | "linear";
  readonly joins: number;
  readonly freeEnds: number;
  readonly closingJoin: boolean;
}

/** The product/composition/junction facts the summary reads. */
export interface ProductTopologyInput {
  readonly topology: "linear" | "circular";
  readonly composition: readonly unknown[];
  readonly terminalJunctions?: readonly { readonly closure: boolean }[];
}

/**
 * Describe the selected molecule from its own verified joins. The declared
 * topology is a design intent and never appears here, so a control change can
 * invalidate future primers but cannot relabel an existing product.
 */
export function productTopologySummary(
  product: ProductTopologyInput | null,
): ProductTopologySummary {
  if (product === null || product.composition.length === 0) {
    return { topology: "linear", joins: 0, freeEnds: 0, closingJoin: false };
  }
  const verified = product.terminalJunctions ?? [];
  // Verified joins are the authority when the science published them; a
  // Golden Gate answer (or an older record) has no terminal joins, so the
  // science's own topology flag and composition fill the same facts.
  const closingJoin =
    verified.length > 0
      ? verified.some((junction) => junction.closure)
      : product.topology === "circular";
  const topology = closingJoin ? "circular" : "linear";
  return {
    topology,
    joins:
      verified.length > 0 ? verified.length : product.composition.length - (closingJoin ? 0 : 1),
    freeEnds: topology === "circular" ? 0 : 2,
    closingJoin,
  };
}

/**
 * The projected ready view of the selected candidate for the shared result
 * schematic (CU07).
 *
 * This computes nothing and starts no second pipeline: the contributions come
 * from the product's published composition (with the science's own kept
 * lengths when it published contribution windows, and a truthful absence
 * otherwise), and the joins are the very junctions `selectedProductJunctionsFor`
 * already derived once for this candidate, carrying their candidate-scoped
 * evidence projections when the caller requested them. The closure, the fusion
 * boundary and each join's attachment to a contribution are the attached
 * evidence's own authoritative facts, never a guess from a position label or a
 * window: a join with no attached evidence reports truthful absence (unknown
 * closure, no attachment) instead. A closing join the science proved to close
 * is never drawn on a linear product; an unproven one is kept and rendered
 * without a closure claim.
 */
export function productSchematicView(args: {
  readonly product: AssemblySuccess["products"][number] | null;
  readonly junctions: readonly GibsonProductJunction[];
}): ReactionSchematicView | null {
  const product = args.product;
  if (product === null) return null;
  const summary = productTopologySummary({
    topology: product.topology,
    composition: product.composition,
    ...(product.terminalJunctions === undefined
      ? {}
      : { terminalJunctions: product.terminalJunctions }),
  });
  const visible =
    summary.topology === "linear"
      ? args.junctions.filter((junction) => junction.evidence?.closure !== true)
      : args.junctions;
  const labels = disambiguatedDisplayNames(product.composition.map((entry) => entry.name));
  return {
    state: "ready",
    note: null,
    topology: summary.topology,
    productLength: product.length,
    contributions: product.composition.map((entry, index) => ({
      key: `part-${String(entry.part)}`,
      name: labels[index] ?? entry.name,
      length: keptLengthOf(product, entry.part),
      orientation: entry.orientation,
      placement: contributionPlacementOf(product, entry.part),
    })),
    joins: visible.map((junction) => schematicJoinOf(junction)),
  };
}

/**
 * The projected ready view of the selected Golden Gate candidate for the shared
 * result schematic. It uses the same single junction list
 * `selectedGoldenGateProductJunctionsFor` already derived, and places the
 * vector backbone plus the reported insert pieces proportionally when those
 * lengths tile the published product; otherwise the schematic's equal-layout
 * fallback stays truthful rather than inventing a placement.
 */
export function goldenGateProductSchematicView(args: {
  readonly product: AssemblySuccess["products"][number] | null;
  readonly junctions: readonly GibsonProductJunction[];
  readonly reports: readonly GoldenGateFragmentReport[];
}): ReactionSchematicView | null {
  const product = args.product;
  if (product === null) return null;
  const summary = productTopologySummary({
    topology: product.topology,
    composition: product.composition,
  });
  const placements = goldenGateSchematicContributions(product, args.reports);
  const labels = disambiguatedDisplayNames(product.composition.map((entry) => entry.name));
  return {
    state: "ready",
    note: null,
    topology: summary.topology,
    productLength: product.length,
    contributions: product.composition.map((entry, index) => {
      const placed = placements?.[index];
      return {
        key: `part-${String(entry.part)}`,
        name: labels[index] ?? entry.name,
        length: placed?.length ?? null,
        orientation: entry.orientation,
        placement: placed?.placement ?? null,
      };
    }),
    joins: args.junctions.map((junction) => schematicJoinOf(junction)),
  };
}

/**
 * One published join as the schematic sees it. The status, the closure, the
 * fusion boundary and the attachment are the attached evidence projection's
 * own facts. The marker attaches after the contribution the evidence names as
 * the join's left side; with no attached evidence the join reports the
 * `unavailable` status the CU06 contract reserves for a junction without
 * authoritative evidence, an unknown closure, and no attachment, so the
 * component renders it as a separate named marker rather than force-fitting it
 * between contributions.
 */
function schematicJoinAttachment(evidence: JunctionEvidenceProjection | undefined): string | null {
  const side = evidence?.sides[0] ?? evidence?.terminalSides[0];
  return side?.occurrenceId ?? null;
}

function schematicJoinOf(junction: GibsonProductJunction): ReactionSchematicView["joins"][number] {
  const evidence = junction.evidence;
  return {
    key: junction.id,
    number: junction.index + 1,
    status: evidence?.status ?? "unavailable",
    closure: evidence?.closure ?? null,
    afterKey: schematicJoinAttachment(evidence),
    fusionBoundary: evidence?.fusionBoundary ?? junction.position,
    detail: schematicJoinDetail(junction),
  };
}

/** The kept length the science's contribution window publishes, or null. */
function keptLengthOf(product: AssemblySuccess["products"][number], part: number): number | null {
  const contribution = product.contributions?.find((entry) => entry.fragment === part);
  return contribution === undefined ? null : contribution.productEnd - contribution.productStart;
}

/**
 * The contribution's own published product window, or null when the science
 * did not publish contribution windows for this answer. The schematic only
 * draws these facts; it never derives a placement from a label or a length.
 */
function contributionPlacementOf(
  product: AssemblySuccess["products"][number],
  part: number,
): { readonly start: number; readonly end: number } | null {
  const contribution = product.contributions?.find((entry) => entry.fragment === part);
  return contribution === undefined
    ? null
    : { start: contribution.productStart, end: contribution.productEnd };
}

/**
 * The join's fact line, composed only from the published junction readout:
 * the shared match length and the tagged overlap Tm, each with a truthful
 * absence when the science published none. Nothing is measured here.
 */
function schematicJoinDetail(junction: GibsonProductJunction): string {
  const evidence = junction.evidence?.evidence;
  if (evidence?.kind === "physical-ends") {
    const end = (value: typeof evidence.left): string =>
      value.kind === "blunt" ? "blunt" : `${value.kind} ${value.sequence}`;
    return `prepared ends ${end(evidence.left)} → ${end(evidence.right)}`;
  }
  const overlap =
    junction.overlapLength === null
      ? "overlap unavailable"
      : `${String(junction.overlapLength)} bp overlap`;
  const tm =
    junction.tmCelsius === null
      ? "Tm unavailable"
      : `Tm ${String(Math.round(junction.tmCelsius))} °C`;
  return `${overlap} · ${tm}`;
}

/**
 * The candidates a declared topology may offer.
 *
 * `circular: false` lets the science report linear **and** circular candidates;
 * this filter is the user's declared product topology, and it never changes the
 * molecular answer. A circular request is filtered too, so the rule is one
 * sentence rather than relying on the request flag.
 */
export function candidatesForTopology<T extends { readonly topology: "linear" | "circular" }>(
  products: readonly T[],
  topology: "circular" | "linear",
): readonly T[] {
  return products.filter((product) => product.topology === topology);
}

/**
 * A typed 1-based inclusive range as the core's 0-based half-open span.
 *
 * The wizard shows positions as SnapGene does (1-based, inclusive); the plan
 * works in core coordinates. Anything that is not a whole, ordered range inside
 * the molecule is rejected rather than clamped, so the typed value and the
 * plan can never disagree.
 */
export function rangeSpanFromText(
  fromText: string,
  toText: string,
  maxLength: number,
): Span | null {
  const start = Number(fromText);
  const end = Number(toText);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 1 ||
    end < start ||
    end > maxLength
  ) {
    return null;
  }
  return { kind: "range", start: start - 1, end };
}

/** The first unmet prerequisite, in step order, as the reason a step shows. */
function blockedReadinessOf(args: {
  readonly vectorFree?: boolean;
  readonly hasVectorSource: boolean;
  readonly plan: PartPlanOutcome;
  readonly preparation: PreparationReadiness;
  readonly templateRows: number;
  readonly designedTemplateRows: number;
  readonly overlapValid: boolean;
  /** True when the Product step renders an editable overlap field. */
  readonly overlapInputEditable?: boolean;
  /** True when a source/region change invalidated an earlier design. */
  readonly staleDesign?: boolean;
  /** The declared vector linearisation, for step-aware vector remedies. */
  readonly vectorLinearization?: VectorLinearization | undefined;
  readonly hasProduct: boolean;
  /** How many valid products the science returned, and the chosen one's length. */
  readonly productChoice: { readonly count: number; readonly selectedLength: number | null };
  /** True when this exact plan's product was already created. */
  readonly alreadyCreated?: boolean;
}): ReadinessRemedy | null {
  // A vector-free assembly has no vector prerequisite and no Vector step, so
  // the vector readiness is skipped rather than faked with an inert source.
  const vector = args.vectorFree ? null : vectorReadinessOf(args);
  return vector ?? fragmentReadinessOf(args) ?? productReadinessOf(args);
}

function isReplaceRegionEmpty(code: string): boolean {
  return (
    code === "assembly.wizard.empty-replaced-region" ||
    code === "assembly.vector.empty-replaced-region"
  );
}

/** The Vector step control that clears a vector-plan refusal. */
const VECTOR_PLAN_TARGETS: Readonly<Record<string, RemedyTarget>> = {
  "assembly.wizard.empty-vector": VECTOR_SOURCE_TARGET,
  "assembly.vector.empty-vector": VECTOR_SOURCE_TARGET,
  "assembly.wizard.preparation-needed": VECTOR_MODE_TARGET,
  "assembly.wizard.direct-requires-linear": VECTOR_MODE_TARGET,
  "assembly.wizard.restriction-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.restriction-requires-circular": VECTOR_MODE_TARGET,
  "assembly.wizard.pcr-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.pcr-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.whole-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.insertion-requires-circular": VECTOR_MODE_TARGET,
  "assembly.vector.replacement-requires-circular": VECTOR_MODE_TARGET,
  "assembly.wizard.caret-requires-circular": VECTOR_MODE_TARGET,
  "assembly.wizard.rotate-requires-circular": VECTOR_MODE_TARGET,
  "assembly.wizard.no-cut-site": VECTOR_CUTS_TARGET,
  "assembly.vector.cut-required": VECTOR_CUTS_TARGET,
  "assembly.vector.cut-pair-required": VECTOR_CUTS_TARGET,
  "assembly.wizard.invalid-cut-site": VECTOR_CUTS_TARGET,
  "assembly.vector.invalid-cut-site": VECTOR_CUTS_TARGET,
  "assembly.vector.ambiguous-cut": VECTOR_CUTS_TARGET,
  "assembly.wizard.empty-replaced-region": VECTOR_CUTS_TARGET,
  "assembly.vector.empty-replaced-region": VECTOR_CUTS_TARGET,
  "assembly.wizard.no-selection": VECTOR_RANGE_TARGET,
  "assembly.wizard.empty-region": VECTOR_RANGE_TARGET,
  "assembly.wizard.region-outside-document": VECTOR_RANGE_TARGET,
  "assembly.wizard.region-wraps-linear-source": VECTOR_RANGE_TARGET,
  "assembly.wizard.no-insertion-point": VECTOR_RANGE_TARGET,
  "assembly.wizard.invalid-position": VECTOR_RANGE_TARGET,
  "assembly.vector.invalid-position": VECTOR_RANGE_TARGET,
  "assembly.vector.position-required": VECTOR_RANGE_TARGET,
  "assembly.vector.junction-required": VECTOR_RANGE_TARGET,
  "assembly.vector.region-outside-document": VECTOR_RANGE_TARGET,
  "assembly.vector.region-required": VECTOR_RANGE_TARGET,
};

function vectorPlanTargetFor(
  code: string,
  linearization?: VectorLinearization | null,
): RemedyTarget | null {
  if (isReplaceRegionEmpty(code) && linearization === "replace-region") {
    return VECTOR_RANGE_EDITOR_TARGET;
  }
  return VECTOR_PLAN_TARGETS[code] ?? null;
}

function vectorReadinessOf(args: {
  readonly hasVectorSource: boolean;
  readonly plan: PartPlanOutcome;
  readonly preparation: PreparationReadiness;
  readonly vectorLinearization?: VectorLinearization | undefined;
}): ReadinessRemedy | null {
  if (!args.hasVectorSource) {
    return {
      code: "assembly.wizard.vector-source-missing",
      message: "No vector document is chosen for this assembly",
      tab: "vector",
      nextAction: "Choose the vector document on the Vector tab",
      target: VECTOR_SOURCE_TARGET,
    };
  }
  if (!args.plan.ok) {
    const replaceRangeEmpty =
      isReplaceRegionEmpty(args.plan.code) && args.vectorLinearization === "replace-region";
    return {
      code: args.plan.code,
      message: args.plan.message,
      tab: "vector",
      nextAction: replaceRangeEmpty
        ? "Edit the vector range so at least one base remains on the Vector tab"
        : "Fix the vector preparation on the Vector tab",
      target: vectorPlanTargetFor(args.plan.code, args.vectorLinearization),
    };
  }
  if (args.preparation.ampliconIdentity === "missing") {
    return {
      code: VECTOR_PRIMERS_REQUIRED_CODE,
      message: "The vector backbone is opened by PCR, but no vector primer pair is designed",
      tab: "vector",
      nextAction: "Design the required vector and template PCR primers",
      target: VECTOR_PRIMER_DESIGN_TARGET,
    };
  }
  if (args.preparation.ampliconIdentity === "differs") {
    return {
      code: "assembly.wizard.vector-pcr-identity",
      message: "The vector PCR product does not match the retained backbone",
      tab: "vector",
      nextAction: "Redesign the vector PCR primers so their product equals the retained backbone",
      target: VECTOR_PRIMER_DESIGN_TARGET,
    };
  }
  return null;
}

function fragmentReadinessOf(args: {
  readonly templateRows: number;
  readonly designedTemplateRows: number;
  readonly overlapValid: boolean;
  readonly overlapInputEditable?: boolean;
  readonly staleDesign?: boolean;
}): ReadinessRemedy | null {
  const missingRows = args.templateRows - args.designedTemplateRows;
  if (missingRows > 0) {
    const stale = args.staleDesign === true;
    return {
      code: "assembly.wizard.primers-required",
      message: stale
        ? "The source or region changed, so the designed PCR pair is stale; redesign it"
        : `${String(missingRows)} template fragment${
            missingRows === 1 ? "" : "s"
          } still need${missingRows === 1 ? "s" : ""} a designed PCR pair`,
      // One overlapping primer dialog on the Product tab designs every required
      // PCR pair; naming Fragments sent the user to a step that cannot design a
      // pair for a template row.
      tab: "product",
      nextAction: stale
        ? "Redesign the PCR primers on the Product tab"
        : "Choose overlapping PCR primers on the Product tab to design all required PCR pairs",
      target: FRAGMENT_PRIMER_DESIGN_TARGET,
    };
  }
  if (!args.overlapValid) {
    if (args.overlapInputEditable === false) {
      return {
        code: "assembly.wizard.overlap-invalid",
        message: "The overlap policy has no usable fixed length or range for this design",
        tab: "product",
        nextAction: "Fix the overlap policy in the primer design dialog",
        target: FRAGMENT_PRIMER_DESIGN_TARGET,
      };
    }
    return {
      code: "assembly.wizard.overlap-invalid",
      message: "The minimum overlap is not a number of base pairs",
      tab: "product",
      nextAction: "Enter a whole-number minimum overlap on the Product tab",
      target: OVERLAP_INPUT_TARGET,
    };
  }
  return null;
}

function productReadinessOf(args: {
  readonly hasProduct: boolean;
  readonly productChoice: { readonly count: number; readonly selectedLength: number | null };
  readonly alreadyCreated?: boolean;
}): ReadinessRemedy | null {
  if (args.alreadyCreated === true) {
    return {
      code: "assembly.wizard.product-created",
      message: "This plan's product was already created and the dialog is still open",
      tab: "product",
      nextAction: "Change the assembly design to assemble another product",
      target: null,
    };
  }
  if (!args.hasProduct) {
    return {
      code: "assembly.wizard.product-missing",
      message: "No assembly product is available for this plan yet",
      tab: "product",
      nextAction: "Complete the vector and fragment inputs so the product is computed",
      target: null,
    };
  }
  if (args.productChoice.selectedLength === null) {
    return {
      code: "assembly.product.choice-required",
      message:
        args.productChoice.count === 1
          ? "Choose the product row before assembling"
          : `${String(args.productChoice.count)} products are valid; choose exactly one before assembling`,
      tab: "product",
      nextAction: "Select one product in the product list",
      target: PRODUCT_LIST_TARGET,
    };
  }
  if (args.productChoice.selectedLength === 0) {
    return {
      code: "assembly.assemble.empty-product",
      message: "The chosen product has no residues",
      tab: "product",
      nextAction: "Choose a product with a sequence",
      target: PRODUCT_LIST_TARGET,
    };
  }
  return null;
}

/** The Vector step owns these plan refusals when they arrive as plan errors. */
const VECTOR_PLAN_ERROR_CODES: ReadonlySet<string> = new Set([
  "assembly.wizard.preparation-needed",
  "assembly.wizard.direct-requires-linear",
  "assembly.wizard.restriction-requires-circular",
  "assembly.vector.restriction-requires-circular",
  "assembly.wizard.pcr-requires-circular",
  "assembly.vector.pcr-requires-circular",
  "assembly.vector.whole-requires-circular",
  "assembly.vector.insertion-requires-circular",
  "assembly.vector.replacement-requires-circular",
  "assembly.wizard.caret-requires-circular",
  "assembly.wizard.rotate-requires-circular",
  "assembly.wizard.no-cut-site",
  "assembly.vector.cut-required",
  "assembly.vector.cut-pair-required",
  "assembly.wizard.invalid-cut-site",
  "assembly.vector.invalid-cut-site",
  "assembly.vector.ambiguous-cut",
  "assembly.wizard.empty-replaced-region",
  "assembly.vector.empty-replaced-region",
  "assembly.wizard.no-insertion-point",
]);

interface PlanRefusalMapping {
  readonly tab: "vector" | "fragments" | "product";
  readonly nextAction: string;
  readonly target: RemedyTarget | null;
}

const PLAN_REFUSAL_MAPPINGS: Readonly<Record<string, PlanRefusalMapping>> = {
  "assembly.wizard.empty-fragment": {
    tab: "fragments",
    nextAction: "Choose an open DNA document or paste a sequence for this fragment row",
    target: FRAGMENT_SOURCE_TARGET,
  },
  "assembly.wizard.no-selection": {
    tab: "fragments",
    nextAction: "Select the region this fragment row should contribute",
    target: FRAGMENT_RANGE_TARGET,
  },
  "assembly.wizard.empty-region": {
    tab: "fragments",
    nextAction: "Select the region this fragment row should contribute",
    target: FRAGMENT_RANGE_TARGET,
  },
  "assembly.wizard.region-outside-document": {
    tab: "fragments",
    nextAction: "Select the region this fragment row should contribute",
    target: FRAGMENT_RANGE_TARGET,
  },
  "assembly.wizard.region-wraps-linear-source": {
    tab: "fragments",
    nextAction: "Select the region this fragment row should contribute",
    target: FRAGMENT_RANGE_TARGET,
  },
  "assembly.wizard.primers-required": {
    tab: "product",
    nextAction:
      "Choose overlapping PCR primers on the Product tab to design all required PCR pairs",
    target: FRAGMENT_PRIMER_DESIGN_TARGET,
  },
  "assembly.wizard.circular-terminal-row": {
    tab: "fragments",
    nextAction:
      "Prepare this fragment row as a PCR template or choose a prepared linear source on the Fragments tab",
    target: FRAGMENT_PREPARATION_TARGET,
  },
  "assembly.wizard.preparation-required": {
    tab: "fragments",
    nextAction:
      "Prepare this fragment row as a PCR template or choose a prepared linear source on the Fragments tab",
    target: FRAGMENT_PREPARATION_TARGET,
  },
  "assembly.wizard.range-not-prepared-declared": {
    tab: "fragments",
    nextAction:
      "Prepare this fragment row as a PCR template or choose a prepared linear source on the Fragments tab",
    target: FRAGMENT_PREPARATION_TARGET,
  },
  "assembly.wizard.declaration-requires-linear-source": {
    tab: "fragments",
    nextAction:
      "Prepare this fragment row as a PCR template or choose a prepared linear source on the Fragments tab",
    target: FRAGMENT_PREPARATION_TARGET,
  },
  "assembly.wizard.duplicate-fragment": {
    tab: "fragments",
    nextAction: "Rename one of the duplicate fragment rows on the Fragments tab",
    target: FRAGMENT_NAME_TARGET,
  },
  "assembly.wizard.too-few-parts": {
    tab: "fragments",
    nextAction: "Add a fragment row on the Fragments tab",
    target: FRAGMENT_ADD_TARGET,
  },
  "assembly.wizard.tail-missing": {
    tab: "product",
    nextAction:
      "Redesign the PCR primers so each required tail carries homology on the Product tab",
    target: FRAGMENT_PRIMER_DESIGN_TARGET,
  },
  "assembly.wizard.circular-flag-mismatch": {
    tab: "product",
    nextAction: "Redesign the PCR primers for the declared product topology on the Product tab",
    target: FRAGMENT_PRIMER_DESIGN_TARGET,
  },
  "assembly.wizard.vector-source-missing": {
    tab: "vector",
    nextAction: "Choose the vector document on the Vector tab",
    target: VECTOR_SOURCE_TARGET,
  },
  "assembly.wizard.vector-primers-required": {
    tab: "vector",
    nextAction: "Design the required vector and template PCR primers",
    target: VECTOR_PRIMER_DESIGN_TARGET,
  },
  "assembly.wizard.vector-pcr-identity": {
    tab: "vector",
    nextAction: "Redesign the vector PCR primers so their product equals the retained backbone",
    target: VECTOR_PRIMER_DESIGN_TARGET,
  },
  "assembly.wizard.overlap-invalid": {
    tab: "product",
    nextAction: "Fix the minimum overlap on the Product tab",
    target: OVERLAP_INPUT_TARGET,
  },
  "assembly.product.topology-unavailable": {
    tab: "fragments",
    nextAction: "Choose the other Product topology or change the fragments",
    target: PRODUCT_TOPOLOGY_TARGET,
  },
  "science.golden-gate-assembly.pcr-then-digest-unsupported": {
    tab: "vector",
    nextAction: "Choose the supported Golden Gate digestion path on the Vector tab",
    target: GOLDEN_GATE_DIGEST_TARGET,
  },
  "science.golden-gate-assembly.non-type-iis-cut-unsupported": {
    tab: "vector",
    nextAction: "Choose the supported Golden Gate digestion path on the Vector tab",
    target: GOLDEN_GATE_DIGEST_TARGET,
  },
  "science.golden-gate-assembly.incompatible-junction": {
    tab: "fragments",
    nextAction: "Reorder or reverse the fragments on the Fragments tab",
    target: FRAGMENT_ORDER_TARGET,
  },
  "assembly.wizard.candidate-not-declarable": {
    tab: "fragments",
    nextAction:
      "Change the fragment order or orientation, or the minimum overlap, so the science returns the declared parts in order.",
    target: null,
  },
};

const ACTION_REFUSAL_FALLBACKS: Readonly<
  Record<string, { readonly tab: "fragments"; readonly nextAction: string }>
> = {
  "fragment-preparation": {
    tab: "fragments",
    nextAction: "Prepare this fragment row on the Fragments tab",
  },
  "fragment-name": {
    tab: "fragments",
    nextAction: "Rename the duplicate fragment row on the Fragments tab",
  },
};

/** A refusal whose caller-supplied target names an owning control shape. */
function withRemedyRowKey(
  target: RemedyTarget | null,
  rowKey: string | undefined,
): RemedyTarget | null {
  if (target === null || rowKey === undefined) return target;
  if (
    target.kind === "source-picker" ||
    target.kind === "range-editor" ||
    target.kind === "action"
  ) {
    if (target.rowKey !== undefined) return target;
    return { ...target, rowKey };
  }
  return target;
}

function dynamicPlanRefusal(
  error: ReadinessError,
  supplied: RemedyTarget | null,
): ReadinessRemedy | null {
  if (supplied === null) return null;
  const base = { code: error.code, message: error.message } as const;
  if (VECTOR_PLAN_ERROR_CODES.has(error.code)) {
    return {
      ...base,
      tab: "vector",
      nextAction: "Fix the vector preparation on the Vector tab",
      target: supplied,
    };
  }
  if (supplied.kind === "action") {
    const fallback = ACTION_REFUSAL_FALLBACKS[supplied.actionId];
    if (fallback !== undefined) return { ...base, ...fallback, target: supplied };
    return null;
  }
  if (supplied.kind === "primer-design" && supplied.occurrenceId === "fragment") {
    return {
      ...base,
      tab: "product",
      nextAction: "Redesign the PCR primers on the Product tab",
      target: supplied,
    };
  }
  if (supplied.kind === "source-picker" && supplied.occurrenceId === "fragment") {
    return {
      ...base,
      tab: "fragments",
      nextAction: "Choose the insert source on the Fragments tab",
      target: supplied,
    };
  }
  return null;
}

/**
 * The remedy for a pre-science plan refusal.
 *
 * A row-shaped refusal belongs to the Fragments step and names its own control;
 * a pair refusal is chosen on the Product step. A refusal with no known
 * executable control stays a named refusal with no fake button.
 */
function planErrorReadiness(
  error: ReadinessError,
  vectorLinearization?: VectorLinearization | null,
): ReadinessRemedy {
  if (isReplaceRegionEmpty(error.code) && vectorLinearization === "replace-region") {
    return {
      code: error.code,
      message: error.message,
      tab: "vector",
      nextAction: "Edit the vector range so at least one base remains on the Vector tab",
      target: VECTOR_RANGE_EDITOR_TARGET,
    };
  }
  const supplied = withRemedyRowKey(error.remedyTarget ?? remedyTargetFor(error), error.rowKey);
  const mapping = PLAN_REFUSAL_MAPPINGS[error.code];
  if (mapping !== undefined) {
    return {
      code: error.code,
      message: error.message,
      tab: mapping.tab,
      nextAction: mapping.nextAction,
      target: supplied ?? mapping.target,
    };
  }
  return (
    dynamicPlanRefusal(error, supplied) ?? {
      code: error.code,
      message: error.message,
      tab: "product",
      nextAction: "Adjust the plan inputs the message names.",
      target: null,
    }
  );
}

function outcomeReadiness(
  outcome: Extract<AssemblyOutcome, { readonly ok: false }>,
): ReadinessRemedy {
  if (
    outcome.code === "science.golden-gate-assembly.pcr-then-digest-unsupported" ||
    outcome.code === "science.golden-gate-assembly.non-type-iis-cut-unsupported"
  ) {
    return {
      code: outcome.code,
      message: outcome.message,
      tab: "vector",
      nextAction: "Choose the supported Golden Gate digestion path on the Vector tab",
      target: GOLDEN_GATE_DIGEST_TARGET,
    };
  }
  if (outcome.code === "science.golden-gate-assembly.incompatible-junction") {
    return {
      code: outcome.code,
      message: outcome.message,
      tab: "fragments",
      nextAction: "Reorder or reverse the fragments on the Fragments tab",
      target: FRAGMENT_ORDER_TARGET,
    };
  }
  return {
    code: outcome.code,
    message: outcome.message,
    tab: "product",
    nextAction:
      "Change the fragments, their orientation, or the overlap threshold the message names",
    target: null,
  };
}

function createRefusalReadiness(error: ReadinessError): ReadinessRemedy {
  if (error.code === "assembly.wizard.create-name") {
    return {
      code: error.code,
      message: error.message,
      tab: "product",
      nextAction: "Type a product name in the footer",
      target: null,
    };
  }
  return {
    code: error.code,
    message: error.message,
    tab: "product",
    nextAction: "Fix the product composition the message names",
    target: null,
  };
}

interface AssemblyReadinessArgs {
  readonly preparation: PreparationReadiness;
  /** True for the vector-free entry: there is no vector prerequisite. */
  readonly vectorFree?: boolean;
  readonly hasVectorSource: boolean;
  readonly plan: PartPlanOutcome;
  readonly templateRows: number;
  readonly designedTemplateRows: number;
  readonly overlapValid: boolean;
  /** True when the Product step renders an editable overlap field. */
  readonly overlapInputEditable?: boolean;
  /** True when a source/region change invalidated an earlier design. */
  readonly staleDesign?: boolean;
  /** The declared vector linearisation, for step-aware vector remedies. */
  readonly vectorLinearization?: VectorLinearization | undefined;
  readonly hasProduct: boolean;
  readonly productChoice: { readonly count: number; readonly selectedLength: number | null };
  readonly calculating: boolean;
  /** A pre-science or candidate refusal for the current plan. */
  readonly planError?: ReadinessError | null;
  /** The current science answer; a refusal is the wizard's error state. */
  readonly outcome: AssemblyOutcome | null;
  /** The current create projection; a failed one cannot Assemble. */
  readonly createPlan: CreatePlan | null;
  /** The create projection's own named refusal, when it carries one. */
  readonly createRefusal?: ReadinessError | null;
  /** A refused manual vector-primer edit; it blocks create by name. */
  readonly vectorEditRefusal?: NamedError | null;
  /**
   * True when this exact plan's product was already created and the dialog is
   * still open. A second Assemble would duplicate the product, so create stays
   * blocked until the plan (and with it the plan key) changes.
   */
  readonly alreadyCreated?: boolean;
}

/**
 * A refused manual vector-primer edit outranks plan and science refusals: the
 * visible pair is the one the user typed, so it blocks create by name.
 */
function vectorEditRemedy(refusal: NamedError | null | undefined): ReadinessRemedy | null {
  if (refusal === null || refusal === undefined) return null;
  return {
    code: refusal.code,
    message: refusal.message,
    tab: "vector",
    nextAction: "Correct the edited vector primers or redesign the pair on the Vector tab",
    target: VECTOR_PRIMER_DESIGN_TARGET,
  };
}

/**
 * The one readiness the shell and every step render.
 *
 * A science refusal or a failed create projection is an error, the first unmet
 * prerequisite is blocked, an in-flight computation or an unfinished create
 * projection is calculating, and only a validated product is ready.
 */
/** The first named error before the editable-input refinement. */
function baseReadinessErrorOf(args: AssemblyReadinessArgs): ReadinessRemedy | null {
  const vectorEdit = vectorEditRemedy(args.vectorEditRefusal);
  if (vectorEdit !== null) return vectorEdit;
  if (args.planError) return planErrorReadiness(args.planError, args.vectorLinearization);
  if (args.outcome?.ok === false) return outcomeReadiness(args.outcome);
  if (args.createPlan?.ok === false) {
    return createRefusalReadiness(
      args.createRefusal ?? {
        code: "assembly.wizard.create-invalid",
        message: args.createPlan.message,
      },
    );
  }
  return null;
}

/** The current named error, in the frozen precedence order. */
function readinessErrorOf(args: AssemblyReadinessArgs): ReadinessRemedy | null {
  const error = baseReadinessErrorOf(args);
  if (error?.code === "assembly.wizard.overlap-invalid" && args.overlapInputEditable === false) {
    return {
      code: error.code,
      message: "The overlap policy has no usable fixed length or range for this design",
      tab: "product",
      nextAction: "Fix the overlap policy in the primer design dialog",
      target: FRAGMENT_PRIMER_DESIGN_TARGET,
    };
  }
  return error;
}

export function assemblyReadinessOf(args: AssemblyReadinessArgs): AssemblyReadiness {
  const createReady = args.createPlan !== null && args.createPlan.ok;
  const blocked = blockedReadinessOf(args);
  // A product that has not been computed yet is an in-flight state, not a
  // blocker: while the plan is calculating, keep the calculating sentence
  // instead of a transient "No assembly product is available" block.
  const effectiveBlocked =
    args.calculating && blocked?.code === "assembly.wizard.product-missing" ? null : blocked;
  const rawError = readinessErrorOf(args);
  // A pre-science refusal that names the same unmet prerequisite the blocked
  // derivation already owns keeps the blocked phase and that more specific
  // target; a different named refusal is the current error.
  const error =
    rawError !== null && effectiveBlocked !== null && rawError.code === effectiveBlocked.code
      ? null
      : rawError;
  const input: ReadinessInput = {
    preparation: args.preparation,
    calculating: args.calculating,
    error,
    blocked: effectiveBlocked,
    createReady,
  };
  return resolveReadiness(input);
}

/**
 * Design the vector pair when the preparation requires PCR, when the user
 * asked for it, or not at all. Otherwise a pair from an earlier attempt must
 * not survive into the History node.
 *
 * `requiresPcr` is the authoritative fact (`VectorPreparationFacts.requiresPcr`),
 * not the linearisation radio: `replace-region` removes a span and can only be
 * realised by inverse PCR, so it needs the pair exactly like `pcr-whole`.
 */
/** The one visible Product blocker and the control that clears it. */
export interface ProductRemedy {
  readonly code: string;
  readonly label: string;
  readonly target: RemedyTarget;
}

/**
 * Project the canonical readiness into a Product action. There is no second
 * status derivation here: a ready phase has no blocker, and a reason whose
 * target only returns to the Product tab has no actionable remedy.
 */
export function productRemedyOf(
  readiness: AssemblyReadiness | null | undefined,
): ProductRemedy | null {
  if (readiness === null || readiness === undefined || readiness.phase === "ready") return null;
  const reason = readiness.reason;
  // The reason's own target wins when it names an occurrence; the frozen code
  // map is the fallback for reasons that name only their tab.
  const target = reason.target ?? remedyTargetFor(reason);
  if (target === null) return null;
  // A tab/action target with no focus selector only moves to its tab. The
  // Product panel is already on that tab, so the control would do nothing; the
  // sentence and Details still state the blocker.
  if (remedyFocusSelectorFor(target) === null && remedyTabFor(target) === "product") return null;
  return { code: reason.code, label: remedyLabelFor(reason, target), target };
}

/** How a primer-design remedy or control routes in the current wizard state. */
type PrimerDesignRoute =
  | { readonly kind: "dialog" }
  | { readonly kind: "direct-vector"; readonly targetTm: number }
  | { readonly kind: "focus-fragment" };

/**
 * Choose the one primer-design destination for a terminal-homology control.
 *
 * With at least one template row, `OverlappingPrimerDialog` designs every
 * required vector and template PCR pair in one transaction, so a missing vector
 * pair routes there. With no template rows (empty or all direct) the dialog has
 * no insert pair to plan and the required vector pair keeps the direct path at
 * the current resolved target. An existing vector pair (identity mismatch or an
 * explicit vector redesign) also keeps the direct vector path so valid insert
 * pairs are never overwritten just to redesign the vector.
 */
export function primerDesignRouteOf(args: {
  readonly isTerminalHomology: boolean;
  readonly target: RemedyTarget;
  readonly hasTemplateRows: boolean;
  readonly hasVectorDesign: boolean;
  readonly targetTmCelsius?: number | null | undefined;
}): PrimerDesignRoute | null {
  if (!args.isTerminalHomology || args.target.kind !== "primer-design") return null;
  if (args.target.occurrenceId === "fragment") {
    return args.hasTemplateRows ? { kind: "dialog" } : { kind: "focus-fragment" };
  }
  if (args.target.occurrenceId !== "vector") return null;
  if (!args.hasVectorDesign && args.hasTemplateRows) return { kind: "dialog" };
  return { kind: "direct-vector", targetTm: args.targetTmCelsius ?? 60 };
}

export async function ensureVectorPair(args: {
  readonly requiresPcr: boolean;
  readonly amplifyVector: boolean;
  readonly hasVectorDesign: boolean;
  /** The target the existing pair was designed against, or null when unknown. */
  readonly existingTargetTm?: number | null;
  readonly targetTm: number;
  readonly design: (targetTm: number) => Promise<PrimerChoiceOutcome>;
  readonly clearDesign: () => void;
}): Promise<PrimerChoiceOutcome> {
  if (args.requiresPcr) {
    // A required pair is never left to the request's optional amplify box. It is
    // only kept when it was designed against the same target: a changed target
    // must reach the vector pair instead of silently keeping the old arm.
    if (args.hasVectorDesign && !args.amplifyVector && args.existingTargetTm === args.targetTm) {
      return { ok: true };
    }
    return await args.design(args.targetTm);
  }
  if (args.amplifyVector) return await args.design(args.targetTm);
  if (args.hasVectorDesign) args.clearDesign();
  return { ok: true };
}
