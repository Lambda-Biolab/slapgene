/**
 * The creation seam: the planned windows, the terminal-homology and Golden Gate
 * creation inputs, the payload the create channel receives, and the History
 * note text.
 *
 * The annotation windows are built from the plans, never from the product
 * string; a feature the product cannot express refuses by name.
 */

import type { GibsonPartialFeature } from "../../annotation-remap";
import {
  type Feature,
  type MoleculeDocument,
  type Primer,
  type ProvenanceRecord,
} from "@slapgene/core";
import { goldenGateSiteSummary, type GibsonAssemblyContribution } from "@slapgene/science";
import type {
  ContributionPartInput,
  ContributionWindow,
  GibsonPartContribution,
  ResolvedGibsonContributions,
} from "../../assembly-contribution";
import { gibsonContributionWindows } from "../../assembly-contribution";
import { type CreateDocumentPayload, type DocumentCreateResponse } from "../../../../shared/ipc";
import { createPayloadFromProduct } from "../../../../shared/document-creation";
import {
  assemblyHistoryNameOf,
  defaultAssemblyProductName,
  disambiguatedDisplayNames,
  gibsonPairOverlaps,
  gibsonPcrCreation,
  gibsonPrimers,
  gibsonProvenanceRecord,
  goldenGateCreation,
  type AssemblyEntry,
  type AssemblyMode,
  type AssemblyOutcome,
  type AssemblyPrimerView,
  type GibsonCreation,
  type GibsonCreationInput,
  type GibsonProductSource,
  type GibsonRegeneratedSite,
  type GoldenGateCreation,
  type GoldenGateCreationInput,
  type GoldenGateFragmentReport,
  type VectorPrimerDesign,
} from "../../assembly-model";
import {
  gibsonProductSpans,
  type Orientation,
  type PartPlanOutcome,
  type PlannedAmplicon,
  type PlannedPart,
  type VectorInsertionSite,
  type VectorLinearization,
  type GibsonProductPartInput,
} from "../../assembly-wizard-model";
import {
  remapGibsonFeatures,
  type GibsonClippedFeatureWindow,
  type GibsonCdsPhaseFlag,
  type GibsonExcludedFeature,
  type GibsonFeatureIdentity,
  type GibsonFeatureWindow,
} from "../../annotation-remap";
import {
  composeGibsonProvenance,
  directPartRuns,
  pcrPartRuns,
  withOccurrenceIdentity,
  type ProvenancePartInput,
  type ProvenanceTopology,
  type RunsOutcome,
} from "../../assembly-provenance";
import {
  type FragmentRow,
  type RowDesign,
  type NamedError,
  type AssemblySuccess,
  type CreatePlan,
  type PcrIntermediateDocument,
  type PcrIntermediateRefusal,
  type PlannedRow,
} from "../assembly/assembly-helpers";
import {
  mapPcrIntermediate,
  type PcrMappingPrimer,
  type PcrMappingRefusal,
  type PcrMappingRequest,
  type PcrPreparedPrimer,
} from "../../pcr-intermediate-mapping";

export type PcrCreation = {
  readonly creation: GibsonCreation;
  readonly documentId: string;
};

/** One row's source document, plan, design and kept length. */
export interface RowContext {
  readonly row: FragmentRow;
  /** Collision-disambiguated display label for this row occurrence. */
  readonly displayName: string;
  readonly part: PlannedPart | null;
  readonly document: MoleculeDocument | undefined;
  readonly design: RowDesign | null;
  readonly designedKept: number | null;
}

/** A source window the feature remap can place on the product. */
export interface FeatureWindowPlacement {
  readonly sourceStart: number;
  readonly sourceLength: number;
  readonly productStart: number;
}

/** The vector's own features/primers projection, empty when nothing applies. */
export interface AnnotationInputs {
  readonly sources: readonly GibsonProductSource[] | undefined;
  readonly features: readonly Feature[] | undefined;
  readonly primers: readonly Primer[] | undefined;
  readonly excluded: readonly GibsonExcludedFeature[];
  /** Features kept clipped at a junction, with their surviving bases. */
  readonly partial: readonly GibsonPartialFeature[];
  /** Surviving product windows of every clipped feature, in product order. */
  readonly clipped: readonly GibsonClippedFeatureWindow[];
  /** Occurrence-scoped identity of every placed feature. */
  readonly identities: readonly GibsonFeatureIdentity[];
  /** Clipped CDS features whose translation frame was affected. */
  readonly cdsFlags: readonly GibsonCdsPhaseFlag[];
  readonly pcrCreations: readonly PcrCreation[];
}

export const NO_ANNOTATIONS: AnnotationInputs = {
  sources: undefined,
  features: undefined,
  primers: undefined,
  excluded: [],
  partial: [],
  clipped: [],
  identities: [],
  cdsFlags: [],
  pcrCreations: [],
};

/** The vector is the one part with this fixed occurrence id. */
const VECTOR_OCCURRENCE_ID = "vector";

/**
 * The per-row facts the three per-part projections share: where the planned
 * part sits in its source, how long the part and its source are, the plan's
 * orientation, and the row's planned-part index. Computed once per row so the
 * product, provenance, and contribution projections cannot drift apart.
 */
interface RowPartView {
  readonly context: RowContext;
  /** The planned-part index, vector first: the row index plus the vector offset. */
  readonly partIndex: number;
  /** 0-based source coordinate the planned residues start at; 0 when unresolved. */
  readonly origin: number;
  /** Length of the planned residues after orientation; 0 when unresolved. */
  readonly length: number;
  /** Full length of the row's source molecule. */
  readonly sourceLength: number;
  /** The plan's orientation for this row. */
  readonly orientation: Orientation;
}

/**
 * The vector's shared part facts. The vector-free readers ignore it; the
 * provenance entry adds its own topology, features, and runs on top.
 */
interface VectorPartView {
  readonly name: string;
  readonly occurrenceId: string;
  /** Empty when the vector document is unavailable. */
  readonly documentId: string;
  /** The source molecule's length, falling back to the planned length. */
  readonly sourceLength: number;
  /** The planned vector length. */
  readonly length: number;
  /** The kept contribution; null when the planned length is not positive. */
  readonly keptLength: number | null;
  readonly orientation: Orientation;
}

interface RowPartViews {
  readonly rows: readonly RowPartView[];
  readonly vector: VectorPartView;
}

/**
 * The shared per-row view: every row's origin, length, source length,
 * orientation, and planned-part index, plus the vector entry. The vector-free
 * offset (`vectorFree ? 0 : 1`) is applied to each row's part index here, the
 * one place the rule lives for the per-part projections.
 */
function rowPartViews(args: {
  readonly contexts: readonly RowContext[];
  readonly vector: MoleculeDocument | undefined;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  /** True for the vector-free entry: the parts are fragments only. */
  readonly vectorFree?: boolean;
}): RowPartViews {
  // A vector part occupies contribution index 0, so a row's planned-part index
  // is its row index plus one; vector-free, the rows are the whole plan.
  const partIndexOffset = args.vectorFree === true ? 0 : 1;
  const rows: RowPartView[] = args.contexts.map((context, index) => ({
    context,
    partIndex: index + partIndexOffset,
    origin: context.part?.origin ?? 0,
    length: context.part?.length ?? 0,
    sourceLength:
      context.row.kind === "pasted"
        ? context.row.pastedResidues.length
        : (context.document?.residues.length ?? context.part?.length ?? 0),
    orientation: context.row.orientation,
  }));
  return {
    rows,
    vector: {
      name: args.vectorName,
      occurrenceId: VECTOR_OCCURRENCE_ID,
      documentId: args.vector?.documentId ?? "",
      sourceLength: args.vector?.residues.length ?? args.vectorLength,
      length: args.vectorLength,
      keptLength: args.vectorLength > 0 ? args.vectorLength : null,
      orientation: args.vectorOrientation,
    },
  };
}

/* ------------------------------------------------------------------------- *
 * Create-plan derivation
 *
 * The Product tab's preview and the create call read one projection. Each step
 * is a pure function so the projection never carries the whole wizard's
 * branching in one body.
 * ------------------------------------------------------------------------- */
export function productCountOf(outcome: AssemblyOutcome | null): number {
  return outcome !== null && outcome.ok ? outcome.products.length : 1;
}

/** The number of candidates the footer reports, defaulting to the single one. */
export function buildRowContexts(
  rows: readonly FragmentRow[],
  planned: readonly PlannedRow[],
  documents: readonly MoleculeDocument[],
): readonly RowContext[] {
  const labels = disambiguatedDisplayNames(rows.map((row) => row.name));
  return rows.map((row, index) => ({
    row,
    displayName: labels[index] ?? row.name,
    part: planned[index]?.plan.part ?? null,
    document:
      row.kind === "document"
        ? documents.find((entry) => entry.documentId === row.documentId)
        : undefined,
    design: row.sourceMode === "template" ? (row.design ?? null) : null,
    designedKept: designedKeptLength(row.sourceMode === "template" ? (row.design ?? null) : null),
  }));
}

/** A designed row's kept length: its amplicon minus both homology tails. */
export function designedKeptLength(design: RowDesign | null): number | null {
  if (design === null || design.amplicon === null) return null;
  return design.amplicon.length - design.pair.forward.tail.length - design.pair.reverse.tail.length;
}

export function candidateKeptLengths(contexts: readonly RowContext[]): readonly (number | null)[] {
  return contexts.map((context) => context.designedKept ?? context.part?.length ?? null);
}

/**
 * A designed row publishes its kept length exactly. A direct row keeps its
 * whole planned part only when every kept length still tiles the science's
 * product; otherwise its overlap trim was not published and its span is
 * unknown, never guessed from productLength - vectorLength.
 */
export function partsTile(
  candidateKept: readonly (number | null)[],
  vectorLength: number,
  productLength: number,
  vectorFree = false,
): boolean {
  const base = vectorFree ? 0 : vectorLength;
  const allKnown =
    (vectorFree || vectorLength > 0) && candidateKept.every((kept) => kept !== null && kept > 0);
  const total = base + candidateKept.reduce<number>((sum, kept) => sum + (kept ?? 0), 0);
  return allKnown && total === productLength;
}

export function keptLengthFor(context: RowContext | undefined, tiles: boolean): number | null {
  if (context === undefined) return null;
  return context.designedKept ?? (tiles ? (context.part?.length ?? null) : null);
}

export function productPartInputs(args: {
  readonly contexts: readonly RowContext[];
  readonly vector: MoleculeDocument | undefined;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  readonly tiles: boolean;
  /** True for the vector-free entry: the parts are fragments only. */
  readonly vectorFree?: boolean;
}): readonly GibsonProductPartInput[] {
  const views = rowPartViews(args);
  const inserts: GibsonProductPartInput[] = views.rows.map((view) => ({
    name: view.context.row.name,
    role: "insert" as const,
    occurrenceId: view.context.row.rowKey,
    documentId: view.context.row.kind === "document" ? view.context.row.documentId : "",
    sourceLength: view.sourceLength,
    keptLength: keptLengthFor(view.context, args.tiles),
  }));
  if (args.vectorFree === true) return inserts;
  const vector = views.vector;
  return [
    {
      name: vector.name,
      role: "vector",
      occurrenceId: vector.occurrenceId,
      documentId: vector.documentId,
      sourceLength: vector.sourceLength,
      keptLength: vector.keptLength,
    },
    ...inserts,
  ];
}

/** An unplaceable product may not silently drop annotations or primers. */
export function hasAnnotationInput(
  vector: MoleculeDocument | undefined,
  contexts: readonly RowContext[],
): boolean {
  if ((vector?.features.length ?? 0) > 0) return true;
  if (contexts.some((context) => context.design !== null)) return true;
  return contexts.some((context) => (context.document?.features.length ?? 0) > 0);
}

export function designWindowFits(args: {
  readonly sourceStart: number;
  readonly sourceLength: number;
  readonly forwardExtension: number;
  readonly reverseExtension: number;
  readonly kept: number;
  readonly windowStart: number;
  readonly productLength: number;
  readonly documentLength: number;
}): boolean {
  if (args.sourceLength <= 0) return false;
  if (args.sourceStart < 0) return false;
  if (args.sourceStart + args.sourceLength > args.documentLength) return false;
  if (args.forwardExtension + args.sourceLength + args.reverseExtension !== args.kept) {
    return false;
  }
  return args.windowStart + args.sourceLength <= args.productLength;
}

export function partWindowFits(args: {
  readonly part: PlannedPart;
  readonly kept: number;
  readonly productStart: number;
  readonly productLength: number;
  readonly documentLength: number;
}): boolean {
  if (args.part.length <= 0) return false;
  if (args.part.length !== args.kept) return false;
  if (args.part.origin + args.part.length > args.documentLength) return false;
  return args.productStart + args.part.length <= args.productLength;
}

/**
 * A template row's window starts at its source region; the tails and any
 * restored half-sites were trimmed from the amplicon, so only the forward
 * extension shifts the source window's start.
 */
export function rowFeatureWindow(args: {
  readonly context: RowContext;
  readonly kept: number;
  readonly productStart: number;
  readonly productLength: number;
}): FeatureWindowPlacement | null {
  const document = args.context.document;
  if (document === undefined) return null;
  const design = args.context.design;
  if (design !== null && design.amplicon !== null) {
    const forwardExtension = design.pair.forward.siteExtension.length;
    const windowStart = args.productStart + forwardExtension;
    const fits = designWindowFits({
      sourceStart: design.amplicon.start,
      sourceLength: design.amplicon.sourceLength,
      forwardExtension,
      reverseExtension: design.pair.reverse.siteExtension.length,
      kept: args.kept,
      windowStart,
      productLength: args.productLength,
      documentLength: document.residues.length,
    });
    if (!fits) return null;
    return {
      sourceStart: design.amplicon.start,
      sourceLength: design.amplicon.sourceLength,
      productStart: windowStart,
    };
  }
  const part = args.context.part;
  if (part === null) return null;
  const fits = partWindowFits({
    part,
    kept: args.kept,
    productStart: args.productStart,
    productLength: args.productLength,
    documentLength: document.residues.length,
  });
  if (!fits) return null;
  return { sourceStart: part.origin, sourceLength: part.length, productStart: args.productStart };
}

/** A row whose window is unknown has its features listed as excluded, unclipped. */
export function rowExclusions(
  context: RowContext,
  window: FeatureWindowPlacement | null,
): readonly GibsonExcludedFeature[] {
  if (window !== null) return [];
  const document = context.document;
  if (document === undefined || document.features.length === 0) return [];
  return document.features.map((feature) => ({
    id: feature.id,
    name: feature.name,
    role: "insert" as const,
    partName: context.displayName,
    reason: "unknown-window" as const,
  }));
}

export function rowWindowEntry(
  context: RowContext,
  window: FeatureWindowPlacement | null,
  productLength: number,
): GibsonFeatureWindow | null {
  const document = context.document;
  if (window === null || document === undefined) return null;
  return {
    kind: "window",
    role: "insert",
    partName: context.displayName,
    documentId: document.documentId,
    features: document.features,
    productStart: window.productStart,
    windowLength: window.sourceLength,
    productLength,
    sourceStart: window.sourceStart,
    sourceEnd: window.sourceStart + window.sourceLength,
    reversed: context.row.orientation === "-",
  };
}

/** The designed pair and PCR creation for one template row, when it has one. */
export function rowPrimerCreation(
  context: RowContext,
  productStart: number,
  kept: number,
  dateAdded: string,
):
  | {
      readonly ok: true;
      readonly entry: { readonly primers: readonly Primer[]; readonly pcr: PcrCreation } | null;
    }
  | { readonly ok: false; readonly message: string } {
  const design = context.design;
  if (design === null || design.amplicon === null) return { ok: true, entry: null };
  const pair = gibsonPrimers({
    rowKey: context.row.rowKey,
    sourceDocumentId: context.row.documentId,
    insertProductStart: productStart,
    regionLength: kept,
    orientation: "forward",
    pair: design.pair,
    dateAdded,
  });
  if (!pair.ok) return { ok: false, message: `${pair.code}: ${pair.message}` };
  return {
    ok: true,
    entry: {
      // The occurrence id travels with each primer record, so the same document
      // used twice keeps two distinct primer identities through save/reopen.
      primers: pair.primers.map((primer) => withOccurrenceIdentity(primer, context.row.rowKey)),
      pcr: {
        documentId: context.row.documentId,
        creation: rowPcrCreationNode(context.row, design, design.amplicon, context.displayName),
      },
    },
  };
}

/**
 * The PCR amplification node one designed row's amplicon records.
 *
 * One construction serves both places that describe the same amplification:
 * the assembled product's History chain and the standalone amplicon document's
 * own root, so the two can never disagree about the template or the pair.
 */
function rowPcrCreationNode(
  row: FragmentRow,
  design: RowDesign,
  amplicon: PlannedAmplicon,
  templateName: string = row.name,
): GibsonCreation {
  return gibsonPcrCreation({
    sourceDocumentId: row.documentId,
    templateName,
    region: {
      start: amplicon.start,
      end: amplicon.start + amplicon.sourceLength,
    },
    pair: {
      forward: primerCreationFact(design.pair.forward),
      reverse: primerCreationFact(design.pair.reverse),
    },
    ampliconLength: amplicon.length,
    ...(design.targetTmCelsius === undefined ? {} : { targetTmCelsius: design.targetTmCelsius }),
    ...(design.bestEffort === undefined ? {} : { bestEffort: design.bestEffort }),
  });
}

/** The vector's rotated window, when the plan resolved one. */
export function vectorFeatureWindow(args: {
  readonly vector: MoleculeDocument | undefined;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  readonly productLength: number;
}): GibsonFeatureWindow | null {
  if (args.vector === undefined || !args.vectorPlan.ok) return null;
  return {
    kind: "rotated",
    role: "vector",
    partName: args.vectorName,
    documentId: args.vector.documentId,
    features: args.vector.features,
    productStart: 0,
    windowLength: args.vectorLength,
    productLength: args.productLength,
    sourceLength: args.vector.residues.length,
    rotation: args.vectorPlan.part.origin,
    reversed: args.vectorOrientation === "-",
  };
}

/** Where one insert row sits on the product, and where the next row starts. */
interface RowPlacement {
  readonly kept: number;
  readonly window: FeatureWindowPlacement | null;
  readonly nextProductStart: number;
}

/**
 * The row's kept length and source window.
 *
 * A designed row keeps its own amplicon-derived length. A direct row has no
 * designed kept length, so the science contribution is the authority; without
 * one the row (and every later row) is unplaceable, which the caller treats as
 * a stop rather than a guess.
 */
function rowPlacement(args: {
  readonly context: RowContext;
  readonly index: number;
  readonly productStart: number;
  readonly productLength: number;
  readonly tiles: boolean;
  /** 1 when a vector part occupies contribution index 0, 0 when vector-free. */
  readonly partIndexOffset: number;
  readonly contributionWindows?: readonly ContributionWindow[] | undefined;
  readonly resolvedContributions?: ResolvedGibsonContributions | undefined;
}): RowPlacement | null {
  // A direct row has no designed kept length; the science contribution is the
  // authority even when the tiling heuristic could guess one, because the
  // guessed length includes the trimmed overlap arms. Contribution window 0 is
  // the vector when there is one, so insert `index` reads `index + offset`.
  const partIndex = args.index + args.partIndexOffset;
  const contribution = args.contributionWindows?.[partIndex];
  if (args.context.design === null && contribution !== undefined) {
    return {
      kept: contribution.sourceLength,
      window: {
        sourceStart: contribution.sourceStart,
        sourceLength: contribution.sourceLength,
        productStart: contribution.productStart,
      },
      nextProductStart: contribution.productStart + contribution.sourceLength,
    };
  }
  if (args.context.design === null) {
    const raw = args.resolvedContributions?.contributions[partIndex];
    if (raw !== undefined) {
      const length = raw.sourceEnd - raw.sourceStart;
      return {
        kept: length,
        window: {
          sourceStart: raw.sourceStart,
          sourceLength: length,
          productStart: raw.productStart,
        },
        nextProductStart: raw.productEnd,
      };
    }
  }
  const designedKept = keptLengthFor(args.context, args.tiles);
  if (designedKept !== null) {
    return {
      kept: designedKept,
      window: rowFeatureWindow({
        context: args.context,
        kept: designedKept,
        productStart: args.productStart,
        productLength: args.productLength,
      }),
      nextProductStart: args.productStart + designedKept,
    };
  }
  return null;
}

export function annotateRows(
  input: {
    readonly contexts: readonly RowContext[];
    readonly vectorLength: number;
    readonly productLength: number;
    readonly tiles: boolean;
    readonly dateAdded: string;
    /** True for the vector-free entry: row parts start at index 0. */
    readonly vectorFree?: boolean;
    /** The science's kept windows; a direct row has no designed kept length. */
    readonly contributionWindows?: readonly ContributionWindow[] | undefined;
    /**
     * The create path's single resolution of the science contributions; a
     * direct row in a mixed run reads its kept span from here.
     */
    readonly resolvedContributions?: ResolvedGibsonContributions | undefined;
    /**
     * True when this call owns the feature windows. False when the provenance
     * projection already placed every part, so only the primers and PCR nodes
     * are produced here.
     */
    readonly placeWindows: boolean;
  },
  windows: GibsonFeatureWindow[],
):
  | {
      readonly ok: true;
      readonly excluded: readonly GibsonExcludedFeature[];
      readonly primers: readonly Primer[];
      readonly pcrCreations: readonly PcrCreation[];
    }
  | { readonly ok: false; readonly message: string } {
  const excluded: GibsonExcludedFeature[] = [];
  const primers: Primer[] = [];
  const pcrCreations: PcrCreation[] = [];
  const partIndexOffset = input.vectorFree === true ? 0 : 1;
  let productStart = input.vectorFree === true ? 0 : input.vectorLength;
  for (const [index, context] of input.contexts.entries()) {
    const placement = rowPlacement({
      context,
      index,
      productStart,
      productLength: input.productLength,
      tiles: input.tiles,
      partIndexOffset,
      contributionWindows: input.contributionWindows,
      resolvedContributions: input.resolvedContributions,
    });
    if (placement === null) break;
    if (input.placeWindows) {
      excluded.push(...rowExclusions(context, placement.window));
      const entry = rowWindowEntry(context, placement.window, input.productLength);
      if (entry !== null) windows.push(entry);
    }
    const primerPlan = rowPrimerCreation(context, productStart, placement.kept, input.dateAdded);
    if (!primerPlan.ok) return primerPlan;
    if (primerPlan.entry !== null) {
      primers.push(...primerPlan.entry.primers);
      pcrCreations.push(primerPlan.entry.pcr);
    }
    productStart = placement.nextProductStart;
  }
  return { ok: true, excluded, primers, pcrCreations };
}

/** The windows and remap the product's features and primers come from. */
function buildAnnotationWindows(input: {
  readonly contexts: readonly RowContext[];
  readonly vector: MoleculeDocument | undefined;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  readonly productLength: number;
  readonly productTopology: MoleculeDocument["topology"];
  readonly tiles: boolean;
  readonly dateAdded: string;
  /** True for the vector-free entry: there is no vector window to place. */
  readonly vectorFree?: boolean;
  /**
   * The create path's single resolution of the science contributions, from the
   * span builder. The provenance and contribution-window builders and the
   * direct-row placement read this instead of resolving the raw list again.
   */
  readonly resolvedContributions?: ResolvedGibsonContributions | undefined;
}):
  | { readonly ok: true; readonly inputs: AnnotationInputs }
  | { readonly ok: false; readonly message: string } {
  const provenance = provenanceWindowsOf(input);
  if (!provenance.ok) return provenance;
  const windows: GibsonFeatureWindow[] = [];
  let excluded: readonly GibsonExcludedFeature[] = [];
  if (provenance.windows === null) {
    const vectorWindow = input.vectorFree === true ? null : vectorFeatureWindow(input);
    if (vectorWindow !== null) windows.push(vectorWindow);
  } else {
    windows.push(...provenance.windows);
    excluded = provenanceExclusions(input.contexts, provenance.windows);
  }
  const contributionWindows = contributionWindowsOf(input);
  if (!contributionWindows.ok) return contributionWindows;
  const rows = annotateRows(
    {
      ...input,
      ...(contributionWindows.windows === undefined
        ? {}
        : { contributionWindows: contributionWindows.windows }),
      placeWindows: provenance.windows === null,
    },
    windows,
  );
  if (!rows.ok) return rows;
  const remap = remapGibsonFeatures(windows, input.productLength, input.productTopology);
  if (!remap.ok) return { ok: false, message: `${remap.code}: ${remap.message}` };
  return {
    ok: true,
    inputs: {
      sources: undefined,
      features: remap.features,
      primers: rows.primers.length > 0 ? rows.primers : undefined,
      excluded: [...excluded, ...rows.excluded, ...remap.excluded],
      partial: remap.partial,
      clipped: remap.clipped,
      identities: remap.identities,
      cdsFlags: remap.cdsFlags,
      pcrCreations: rows.pcrCreations,
    },
  };
}

/** The source molecule's length and annotations for one row's occurrence. */
function rowSource(context: RowContext): {
  readonly documentId: string;
  readonly sourceLength: number;
  readonly features: readonly Feature[];
} {
  const document = context.document;
  if (document !== undefined) {
    return {
      documentId: document.documentId,
      sourceLength: document.residues.length,
      features: document.features,
    };
  }
  return {
    documentId: "",
    sourceLength: context.row.pastedResidues.length,
    features: [],
  };
}

/**
 * One row's prepared runs: the designed amplicon's tail/source/tail runs for a
 * template row, the source slice or circular rotation for a direct row.
 *
 * Returns null when the row's plan or source is unresolved, so the caller can
 * keep the shipped windows instead of refusing a plan that has no product.
 */
function rowProvenancePart(context: RowContext, part: number): ProvenancePartInput | null {
  const planned = context.part;
  if (planned === null) return null;
  const source = rowSource(context);
  if (source.sourceLength <= 0) return null;
  const topology = context.document?.topology ?? "linear";
  const orientation = context.row.orientation;
  const amplicon = context.design?.amplicon ?? null;
  // The prepared part a template row consumes is its designed amplicon, not the
  // planned source slice: the run sends the amplicon, so its length is the
  // prepared length and the row's features come from the amplified region.
  const preparedLength = amplicon === null ? planned.length : amplicon.length;
  const runs = rowRuns({
    context,
    planned,
    source,
    topology,
    orientation,
    amplicon,
    preparedLength,
  });
  if (!runs.ok) return null;
  return {
    part,
    occurrenceId: context.row.rowKey,
    name: context.displayName,
    role: "insert",
    documentId: source.documentId,
    sourceLength: source.sourceLength,
    topology,
    orientation,
    preparedLength,
    runs: runs.runs,
    features: source.features,
  };
}

/** One row's prepared runs: the designed amplicon, or the source slice. */
function rowRuns(input: {
  readonly context: RowContext;
  readonly planned: PlannedPart;
  readonly source: { readonly sourceLength: number };
  readonly topology: ProvenanceTopology;
  readonly orientation: Orientation;
  readonly amplicon: PlannedAmplicon | null;
  readonly preparedLength: number;
}): RunsOutcome {
  if (input.amplicon === null) {
    return directPartRuns({
      origin: input.planned.origin,
      length: input.planned.length,
      sourceLength: input.source.sourceLength,
      topology: input.topology,
      orientation: input.orientation,
    });
  }
  const flanks = pairFlanks(input.context.design?.pair);
  return pcrPartRuns({
    sourceStart: input.amplicon.start,
    sourceEnd: input.amplicon.end,
    sourceLength: input.source.sourceLength,
    topology: input.topology,
    orientation: input.orientation,
    forwardFlank: flanks.forward,
    reverseFlank: flanks.reverse,
    preparedLength: input.preparedLength,
  });
}

/** A designed pair's synthetic 5' and 3' flank lengths, in the primer frame. */
function pairFlanks(pair: RowDesign["pair"] | undefined): {
  readonly forward: number;
  readonly reverse: number;
} {
  if (pair === undefined) return { forward: 0, reverse: 0 };
  return {
    forward: pair.forward.tail.length + pair.forward.siteExtension.length,
    reverse: pair.reverse.tail.length + pair.reverse.siteExtension.length,
  };
}

/**
 * Every planned part's provenance input, vector first.
 *
 * Returns null when any part's source or plan is unresolved, which keeps the
 * shipped windows rather than refusing a run that already has a product.
 */
function provenancePartsOf(input: {
  readonly contexts: readonly RowContext[];
  readonly vector: MoleculeDocument | undefined;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  readonly vectorFree?: boolean;
}): readonly ProvenancePartInput[] | null {
  const views = rowPartViews(input);
  const parts: ProvenancePartInput[] = [];
  if (input.vectorFree !== true) {
    const vector = input.vector;
    if (vector === undefined || !input.vectorPlan.ok) return null;
    const runs = directPartRuns({
      origin: input.vectorPlan.part.origin,
      length: input.vectorLength,
      sourceLength: vector.residues.length,
      topology: vector.topology,
      orientation: input.vectorOrientation,
    });
    if (!runs.ok) return null;
    // The guarded vector is present, so the view's documentId and sourceLength
    // are exactly this document's; topology, features, and runs stay provenance's.
    const vectorView = views.vector;
    parts.push({
      part: 0,
      occurrenceId: vectorView.occurrenceId,
      name: vectorView.name,
      role: "vector",
      documentId: vectorView.documentId,
      sourceLength: vectorView.sourceLength,
      topology: vector.topology,
      orientation: vectorView.orientation,
      preparedLength: vectorView.length,
      runs: runs.runs,
      features: vector.features,
    });
  }
  for (const view of views.rows) {
    const part = rowProvenancePart(view.context, view.partIndex);
    if (part === null) return null;
    parts.push(part);
  }
  return parts;
}

/** True when every row reaches the assembly through its designed amplicon. */
function allDesignedRows(contexts: readonly RowContext[]): boolean {
  return contexts.every((context) => context.design !== null);
}

/**
 * The provenance windows for the run, or null when the shipped windows apply.
 *
 * The science's contributions are the authority whenever any part is direct,
 * because a direct row has no designed kept length for the tiling to use. A run
 * whose every row is a designed amplicon keeps the shipped designed-kept tiling:
 * pydna assigns the overlaps of a circular product its own (equally valid)
 * window boundaries, and the designed tiling is what the product content and
 * the shipped readouts describe. A refusal is named rather than silently
 * falling back to a different derivation.
 */
function provenanceWindowsOf(input: {
  readonly contexts: readonly RowContext[];
  readonly vector: MoleculeDocument | undefined;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  readonly productLength: number;
  readonly vectorFree?: boolean;
  readonly resolvedContributions?: ResolvedGibsonContributions | undefined;
}):
  | { readonly ok: true; readonly windows: readonly GibsonFeatureWindow[] | null }
  | { readonly ok: false; readonly message: string } {
  if (input.resolvedContributions === undefined) return { ok: true, windows: null };
  if (allDesignedRows(input.contexts)) return { ok: true, windows: null };
  const parts = provenancePartsOf(input);
  if (parts === null) return { ok: true, windows: null };
  const outcome = composeGibsonProvenance({
    resolved: input.resolvedContributions,
    parts,
    productLength: input.productLength,
  });
  if (!outcome.ok) return { ok: false, message: `${outcome.code}: ${outcome.message}` };
  const windows: GibsonFeatureWindow[] = [];
  for (const part of outcome.parts) {
    if (part.featureWindow !== null) windows.push(part.featureWindow);
  }
  return { ok: true, windows };
}

/**
 * The features of a provenance part that kept no source bases: every one is
 * excluded because the product carries only that part's synthetic tail.
 */
function provenanceExclusions(
  contexts: readonly RowContext[],
  windows: readonly GibsonFeatureWindow[],
): readonly GibsonExcludedFeature[] {
  const placed = new Set(
    windows.map((window) => window.occurrenceId).filter((id) => id !== undefined),
  );
  const excluded: GibsonExcludedFeature[] = [];
  for (const context of contexts) {
    if (placed.has(context.row.rowKey)) continue;
    const document = context.document;
    if (document === undefined || document.features.length === 0) continue;
    excluded.push(
      ...document.features.map((feature) => ({
        id: feature.id,
        name: feature.name,
        role: "insert" as const,
        partName: context.displayName,
        occurrenceId: context.row.rowKey,
        reason: "outside-window" as const,
      })),
    );
  }
  return excluded;
}

/** The science's kept windows as the feature builder reads them, or a named
 * refusal. Without them a direct insert has no kept length and its annotations
 * would be dropped silently. */
function contributionWindowsOf(input: {
  readonly contexts: readonly RowContext[];
  readonly vector: MoleculeDocument | undefined;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  readonly productLength: number;
  readonly vectorFree?: boolean;
  readonly resolvedContributions?: ResolvedGibsonContributions | undefined;
}):
  | { readonly ok: true; readonly windows: readonly ContributionWindow[] | undefined }
  | { readonly ok: false; readonly message: string } {
  if (input.resolvedContributions === undefined) return { ok: true, windows: undefined };
  // A designed row's science draft is its amplicon, whose kept window is not a
  // source slice; its own design path places it. The window builder validates a
  // source slice per part, so it runs only when every row is direct. A mixed
  // run keeps the designed tiling and refuses the direct row's unknown kept
  // length rather than fabricating a window.
  if (input.contexts.some((context) => context.design !== null)) {
    return { ok: true, windows: undefined };
  }
  const parts = contributionPartInputs(input);
  const outcome = gibsonContributionWindows({
    resolved: input.resolvedContributions,
    parts,
    productLength: input.productLength,
  });
  if (!outcome.ok) return { ok: false, message: `${outcome.code}: ${outcome.message}` };
  return { ok: true, windows: outcome.windows };
}

/** The planned parts as the contribution window builder reads them. */
function contributionPartInputs(input: {
  readonly contexts: readonly RowContext[];
  readonly vector: MoleculeDocument | undefined;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  readonly vectorFree?: boolean;
}): readonly ContributionPartInput[] {
  const views = rowPartViews(input);
  const rows: ContributionPartInput[] = views.rows.map((view) => ({
    part: view.partIndex,
    name: view.context.displayName,
    origin: view.origin,
    length: view.length,
    sourceLength: view.sourceLength,
    orientation: view.orientation,
  }));
  if (input.vectorFree === true) return rows;
  // The vector's own feature window is the rotated `vectorFeatureWindow`, not a
  // contribution slice; this entry exists so the contribution set tiles the
  // product. Reporting the rotated part's origin would look like a part that
  // runs past the source at a circular origin, which the window builder refuses.
  const vector = views.vector;
  return [
    {
      part: 0,
      name: vector.name,
      origin: 0,
      length: vector.length,
      sourceLength: vector.sourceLength,
      orientation: vector.orientation,
    },
    ...rows,
  ];
}

/**
 * The science's contributions as the span resolver reads them: its `fragment`
 * index is the planned-part index, vector first, and its `1 | -1` orientation is
 * the plan's `+`/`-` (the plan already oriented the residues).
 */
function partContributionsOf(
  contributions: readonly GibsonAssemblyContribution[],
): readonly GibsonPartContribution[] {
  return contributions.map((entry) => ({
    part: entry.fragment,
    orientation: entry.orientation > 0 ? "+" : "-",
    sourceStart: entry.sourceStart,
    sourceEnd: entry.sourceEnd,
    productStart: entry.productStart,
    productEnd: entry.productEnd,
  }));
}

/** The terminal-homology projection: sources, features, primers and PCR nodes. */
export function buildHomologyAnnotations(args: {
  readonly rows: readonly FragmentRow[];
  readonly planned: readonly PlannedRow[];
  readonly documents: readonly MoleculeDocument[];
  readonly vector: MoleculeDocument | undefined;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorName: string;
  readonly vectorLength: number;
  readonly vectorOrientation: Orientation;
  /** True for the vector-free entry: the parts are fragments only. */
  readonly vectorFree?: boolean;
  readonly productLength: number;
  readonly productTopology: MoleculeDocument["topology"];
  readonly composition: AssemblySuccess["products"][number]["composition"];
  /** The science's kept/trimmed windows, in product order. */
  readonly contributions?: readonly GibsonAssemblyContribution[] | undefined;
  readonly dateAdded: string;
}):
  | { readonly ok: true; readonly inputs: AnnotationInputs }
  | { readonly ok: false; readonly message: string } {
  const contexts = buildRowContexts(args.rows, args.planned, args.documents);
  const candidateKept = candidateKeptLengths(contexts);
  const vectorFree = args.vectorFree === true;
  const tiles = partsTile(candidateKept, args.vectorLength, args.productLength, vectorFree);
  const parts = productPartInputs({
    contexts,
    vector: args.vector,
    vectorName: args.vectorName,
    vectorLength: args.vectorLength,
    vectorOrientation: args.vectorOrientation,
    tiles,
    vectorFree,
  });
  // The science's contribution windows place a direct, pre-overlapped fragment
  // exactly, so they are the authority as soon as any row is direct. A run whose
  // every row is a designed amplicon keeps the shipped designed-kept tiling.
  const contributions = allDesignedRows(contexts) ? undefined : args.contributions;
  const spans = gibsonProductSpans({
    composition: args.composition,
    parts,
    productLength: args.productLength,
    vectorFree,
    ...(contributions === undefined ? {} : { contributions: partContributionsOf(contributions) }),
  });
  if (!spans.ok) {
    if (hasAnnotationInput(args.vector, contexts)) {
      return { ok: false, message: `${spans.code}: ${spans.message}` };
    }
    return { ok: true, inputs: NO_ANNOTATIONS };
  }
  const plan = buildAnnotationWindows({
    contexts,
    vector: args.vector,
    resolvedContributions: spans.resolvedContributions,
    vectorPlan: args.vectorPlan,
    vectorName: args.vectorName,
    vectorLength: args.vectorLength,
    vectorOrientation: args.vectorOrientation,
    vectorFree,
    productLength: args.productLength,
    productTopology: args.productTopology,
    tiles,
    dateAdded: args.dateAdded,
  });
  if (!plan.ok) return plan;
  return { ok: true, inputs: { ...plan.inputs, sources: spans.sources } };
}

export function gibsonSiteInput(
  site: VectorInsertionSite | null,
): { readonly label: string; readonly cut: number } | null {
  if (site === null || site.endCut !== null) return null;
  return { label: site.label, cut: site.cut };
}

export function gibsonVectorRegion(args: {
  readonly mode: VectorLinearization;
  readonly site: VectorInsertionSite | null;
  readonly vector: MoleculeDocument | undefined;
  readonly vectorPlan: PartPlanOutcome;
}): { readonly start: number; readonly end: number; readonly length: number } | null {
  if (args.mode === "replace-region") {
    return replacedRegion(args.vectorPlan, args.vector);
  }
  return insertedRegion(args.site, args.vector, args.vectorPlan);
}

export function replacedRegion(
  plan: PartPlanOutcome,
  source: MoleculeDocument | undefined,
): { readonly start: number; readonly end: number; readonly length: number } | null {
  if (!plan.ok) return null;
  const removed = plan.facts?.removed ?? null;
  if (removed === null) return null;
  return {
    start: removed.start,
    end: removed.end,
    length: source === undefined ? 0 : source.residues.length - plan.part.length,
  };
}

export function insertedRegion(
  site: VectorInsertionSite | null,
  source: MoleculeDocument | undefined,
  plan: PartPlanOutcome,
): { readonly start: number; readonly end: number; readonly length: number } | null {
  if (site === null || site.endCut === null) return null;
  if (source === undefined || !plan.ok) return null;
  return {
    start: site.cut,
    end: site.endCut,
    length: source.residues.length === 0 ? 0 : source.residues.length - plan.part.length,
  };
}

export function vectorPrimersInput(
  design: VectorPrimerDesign | null,
): GibsonCreationInput["vectorPrimers"] {
  if (design === null) return null;
  return {
    forward: primerCreationFact(design.forward),
    reverse: primerCreationFact(design.reverse),
    ampliconLength: design.amplicon.length,
    ...(design.targetTmCelsius === undefined ? {} : { targetTmCelsius: design.targetTmCelsius }),
    ...(design.bestEffort === undefined ? {} : { bestEffort: design.bestEffort }),
  };
}

export function pcrJunctionInput(args: {
  readonly mode: VectorLinearization;
  readonly topology: MoleculeDocument["topology"] | undefined;
  readonly plan: PartPlanOutcome;
}): number | null {
  if (args.mode !== "pcr") return null;
  if (args.topology !== "circular") return null;
  if (!args.plan.ok) return null;
  return args.plan.part.origin;
}

/** One primer's History record, with the achieved annealing Tm when known. */
function primerCreationFact(primer: {
  readonly name: string;
  readonly sequence: string;
  readonly tmCelsius: number | null;
}): { readonly name: string; readonly sequence: string; readonly annealingTmCelsius?: number } {
  return {
    name: primer.name,
    sequence: primer.sequence,
    ...(primer.tmCelsius === null ? {} : { annealingTmCelsius: primer.tmCelsius }),
  };
}

export function primerNamesInput(
  design: RowDesign | null,
): GibsonCreationInput["fragments"][number]["primers"] {
  if (design === null) return null;
  return {
    forward: primerCreationFact(design.pair.forward),
    reverse: primerCreationFact(design.pair.reverse),
  };
}

export function ampliconLengthOf(design: RowDesign | null): number | null {
  return design?.amplicon?.length ?? null;
}

export function gibsonFragmentInput(
  row: FragmentRow,
  part: PlannedPart | null,
  regenerate: (design: RowDesign | null) => readonly GibsonRegeneratedSite[],
): GibsonCreationInput["fragments"][number] {
  const design = row.sourceMode === "template" ? row.design : null;
  return {
    name: row.name,
    orientation: row.orientation === "-" ? "reverse" : "forward",
    region:
      part === null
        ? null
        : { start: part.origin, end: part.origin + part.length, length: part.length },
    ampliconLength: ampliconLengthOf(design),
    primers: primerNamesInput(design),
    ...(design?.targetTmCelsius === undefined ? {} : { targetTmCelsius: design.targetTmCelsius }),
    ...(design?.bestEffort === undefined ? {} : { bestEffort: design.bestEffort }),
    overlaps:
      design === null
        ? []
        : gibsonPairOverlaps(design.pair).map((callout) => ({
            length: callout.length,
            tmCelsius: callout.tmCelsius,
          })),
    regeneratedSites: regenerate(design),
  };
}

/** The GIBSON/HIFI History node's input for this plan. */
/** A field present only when its list has entries; keeps the caller flat. */
function present<T>(values: readonly T[], key: string): Record<string, readonly T[]> {
  return values.length === 0 ? {} : { [key]: values };
}

export function gibsonCreationInput(args: {
  readonly mode: AssemblyMode;
  readonly entry?: AssemblyEntry;
  readonly vectorName: string;
  /** True for the vector-free entry: the History node records no vector. */
  readonly vectorFree?: boolean;
  readonly vectorRegion: GibsonCreationInput["vectorRegion"];
  readonly vectorLinearization: VectorLinearization;
  readonly cutEnzyme: string;
  readonly site: GibsonCreationInput["site"];
  readonly vectorPrimers: GibsonCreationInput["vectorPrimers"];
  readonly pcrJunction: number | null;
  readonly rows: readonly FragmentRow[];
  readonly planned: readonly PlannedRow[];
  readonly regenerate: (design: RowDesign | null) => readonly GibsonRegeneratedSite[];
  readonly productLength: number;
  readonly productSelection: { readonly index: number; readonly count: number };
  readonly sources: readonly GibsonProductSource[] | undefined;
  readonly excluded: readonly GibsonExcludedFeature[];
  readonly partial: readonly GibsonPartialFeature[];
  /** Additive GP6 facts; a caller that does not project provenance omits them. */
  readonly identities?: readonly GibsonFeatureIdentity[];
  readonly clipped?: readonly GibsonClippedFeatureWindow[];
  readonly cdsFlags?: readonly GibsonCdsPhaseFlag[];
}): GibsonCreationInput {
  const sources = args.sources;
  const excluded = args.excluded;
  const partial = args.partial;
  const identities = args.identities ?? [];
  const clipped = args.clipped ?? [];
  const cdsFlags = args.cdsFlags ?? [];
  const historyName = assemblyHistoryNameOf(args.mode, args.entry ?? "single");
  const operation = args.mode === "in-fusion" ? "in-fusion-assembly" : "gibson-assembly";
  return {
    vectorName: args.vectorName,
    vectorFree: args.vectorFree === true,
    ...(historyName === null ? {} : { historyName }),
    operation,
    vectorLinearization: args.vectorLinearization,
    enzyme: args.cutEnzyme === "" ? null : args.cutEnzyme,
    site: args.site,
    vectorRegion: args.vectorRegion,
    vectorPrimers: args.vectorPrimers,
    pcrJunction: args.pcrJunction,
    fragments: args.rows.map((row, index) =>
      gibsonFragmentInput(row, args.planned[index]?.plan.part ?? null, args.regenerate),
    ),
    productLength: args.productLength,
    productSelection: args.productSelection,
    ...(sources === undefined ? {} : { sources }),
    ...present(excluded, "excludedFeatures"),
    ...present(partial, "partialFeatures"),
    ...present(identities, "featureIdentities"),
    ...present(clipped, "clippedFeatures"),
    ...present(cdsFlags, "cdsPhaseFlags"),
  };
}

export function goldenGateInsertInput(
  report: GoldenGateFragmentReport,
): GoldenGateCreationInput["inserts"][number] {
  return {
    name: report.name,
    orientation: report.orientation === "-" ? "reverse" : "forward",
    piece:
      report.pieceStart === null || report.pieceEnd === null || report.pieceLength === null
        ? null
        : {
            pieceStart: report.pieceStart,
            pieceEnd: report.pieceEnd,
            pieceLength: report.pieceLength,
          },
    overhangs:
      report.left === null || report.right === null
        ? null
        : { left: report.left, right: report.right },
  };
}

/** The GOLDEN GATE History node's input for this plan. */
export function goldenGateCreationInput(args: {
  readonly enzyme: GoldenGateCreationInput["enzyme"];
  readonly vectorName: string;
  readonly vectorSiteSummary: ReturnType<typeof goldenGateSiteSummary> | null;
  readonly reports: readonly GoldenGateFragmentReport[];
  readonly productLength: number;
  readonly productSelection: { readonly index: number; readonly count: number };
}): GoldenGateCreationInput {
  return {
    enzyme: args.enzyme,
    vectorName: args.vectorName,
    vectorRegion:
      args.vectorSiteSummary !== null && args.vectorSiteSummary.ok
        ? args.vectorSiteSummary.region
        : null,
    inserts: args.reports.map(goldenGateInsertInput),
    productLength: args.productLength,
    productSelection: args.productSelection,
  };
}

/** The one creation record the product document carries. */
export function creationRecord(args: {
  readonly isGoldenGate: boolean;
  readonly goldenGate: GoldenGateCreationInput;
  readonly isTerminalHomology: boolean;
  readonly gibsonNode: GibsonCreation | null;
  readonly pcrCreations: readonly PcrCreation[];
}): GibsonCreation | GoldenGateCreation | null {
  if (args.isGoldenGate) return goldenGateCreation(args.goldenGate);
  if (!args.isTerminalHomology) return null;
  return args.pcrCreations[0]?.creation ?? args.gibsonNode;
}

/**
 * The GIBSON node's provenance: the first PCR node is the creation root, every
 * later PCR is appended under it in row order, then the GIBSON node becomes the
 * branch head. With no PCR step the GIBSON node is the creation root itself.
 */
export function gibsonHistoryProvenance(
  gibsonNode: GibsonCreation | null,
  pcrCreations: readonly PcrCreation[],
  rows: readonly FragmentRow[],
  vector: MoleculeDocument | undefined,
): readonly ProvenanceRecord[] | undefined {
  if (gibsonNode === null || pcrCreations.length === 0) return undefined;
  const documentIds = [
    vector?.documentId,
    ...rows.filter((row) => row.kind === "document").map((row) => row.documentId),
  ].filter((id): id is string => id !== undefined && id !== "");
  const laterPcrs: ProvenanceRecord[] = pcrCreations.slice(1).map((entry, index) => ({
    id: `pcr-amplification:${String(index + 1)}`,
    source: "pcr-amplification",
    timestamp: null,
    detail: {
      operation: "pcr-amplification",
      history: {
        label: entry.creation.label,
        parameters: entry.creation.parameters,
      },
      sourceDocumentIds: entry.documentId === "" ? [] : [entry.documentId],
    },
  }));
  return [...laterPcrs, gibsonProvenanceRecord(gibsonNode, documentIds)];
}

export function createPayload(args: {
  readonly product: string;
  readonly topology: MoleculeDocument["topology"];
  readonly productName: string;
  readonly mode: AssemblyMode;
  readonly runPartNames: readonly string[];
  readonly features: readonly Feature[] | undefined;
  readonly primers: readonly Primer[] | undefined;
  readonly provenance: readonly ProvenanceRecord[] | undefined;
  readonly creation: GibsonCreation | GoldenGateCreation | null;
}): CreateDocumentPayload {
  const features = args.features;
  const primers = args.primers;
  const provenance = args.provenance;
  const creation = args.creation;
  return createPayloadFromProduct({
    product: args.product,
    name:
      args.productName.trim().length === 0
        ? defaultAssemblyProductName(args.mode, args.runPartNames)
        : args.productName,
    topology: args.topology,
    ...(features === undefined ? {} : { features }),
    ...(primers === undefined ? {} : { primers }),
    ...(provenance === undefined ? {} : { provenance }),
    ...(creation === null ? {} : { creation }),
  });
}

/* ------------------------------------------------------------------------- *
 * Optional PCR intermediate documents
 *
 * A row amplified by PCR has an amplicon of its own. When the user asks, that
 * amplicon is created beside the assembled product: its residues, the source
 * features remapped onto them, the pair in amplicon coordinates and the PCR
 * amplification as its History root. Nothing here changes the product's
 * payload; the product is created last and stays the active document.
 * ------------------------------------------------------------------------- */

/** The deterministic name of one PCR row's amplicon document. */
function pcrIntermediateName(displayName: string): string {
  return `${displayName} PCR product`;
}

/**
 * The wizard's primer view as the pure mapper's primer. `sequence` stays in the
 * physical oligo's frame while `tail`/`siteExtension` stay in the assembly
 * frame. The row's `bindingStart`/`bindingEnd` are part-relative footprints
 * (`partRelativeFootprint`), not source coordinates, so they are deliberately
 * NOT passed as the mapper's claimed source binding: doing so makes a real
 * region-selected row look like a contradiction. The mapper proves each
 * annealer's source footprint from the amplicon template instead (R2 contract:
 * omit the claim when only part-relative coordinates are available).
 */
function mappingPrimer(view: AssemblyPrimerView): PcrMappingPrimer {
  return {
    name: view.name,
    sequence: view.sequence,
    bindingRegion: view.bindingRegion,
    tail: view.tail,
    siteExtension: view.siteExtension ?? "",
  };
}

/** The synthesis facts a primer record must carry through a save/reopen. */
interface PcrPrimerFacts {
  readonly phosphorylated5Prime: boolean;
  readonly overlapLength: number;
  readonly annealingTmCelsius?: number;
  readonly overlapTmCelsius?: number;
  readonly gcPercent: number;
}

/**
 * The assembly side whose 5' extension a prepared primer physically carries.
 * The assembly-forward extension always leads the prepared amplicon and the
 * assembly-reverse extension always closes it, whichever way the row is
 * oriented; on a reversed row the physical primer is the opposite pair side.
 */
function physicalExtensionSide(position: PcrPreparedPrimer["position"]): "forward" | "reverse" {
  return position === "leading" ? "forward" : "reverse";
}

/**
 * Synthesis facts for one mapped PCR primer. The tail's overlap length/Tm, GC
 * and 5' phosphorylation describe the physical extension the prepared primer
 * carries, so they come from that extension's assembly side. Sequence, annealer
 * and annealing Tm stay on the physical pair side (`prepared.side`), which the
 * mapper proved.
 */
function pcrPrimerFacts(design: RowDesign, prepared: PcrPreparedPrimer): PcrPrimerFacts {
  const extension = design.pair[physicalExtensionSide(prepared.position)];
  const physical = design.pair[prepared.side];
  return {
    phosphorylated5Prime: extension.phosphorylated5Prime === true,
    overlapLength: prepared.tail.length,
    ...(physical.tmCelsius === null ? {} : { annealingTmCelsius: physical.tmCelsius }),
    ...(extension.overlapTmCelsius === null
      ? {}
      : { overlapTmCelsius: extension.overlapTmCelsius }),
    gcPercent: extension.gcPercent,
  };
}

/** One mapper-prepared primer as a document Primer with occurrence identity. */
function pcrPrimerRecord(
  prepared: PcrPreparedPrimer,
  args: {
    readonly occurrenceId: string;
    readonly dateAdded: string;
    readonly facts: PcrPrimerFacts;
  },
): Primer {
  const strand = prepared.strand === "+" ? "forward" : "reverse";
  const primer: Primer = {
    id: `gibson:${args.occurrenceId}:${prepared.side}`,
    name: prepared.name,
    sequence: prepared.sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: args.facts.phosphorylated5Prime,
    dateAdded: args.dateAdded,
    metadata: {
      // 0-based half-open amplicon coordinates, as the row path recorded them.
      binding: { start: prepared.footprintSpan.start, end: prepared.footprintSpan.end, strand },
      snapgene: {
        parsedName: prepared.name,
        parsedSequence: prepared.sequence,
        bindingSite: {
          location: `${String(prepared.footprintSpan.start)}-${String(
            prepared.footprintSpan.end - 1,
          )}`,
          boundStrand: strand === "forward" ? "0" : "1",
        },
      },
      gibson: {
        role: prepared.side,
        tail: prepared.tail,
        siteExtension: prepared.siteExtension,
        annealer: prepared.bindingRegion,
        overlapLength: args.facts.overlapLength,
        ...(args.facts.annealingTmCelsius === undefined
          ? {}
          : { annealingTmCelsius: args.facts.annealingTmCelsius }),
        ...(args.facts.overlapTmCelsius === undefined
          ? {}
          : { overlapTmCelsius: args.facts.overlapTmCelsius }),
        gcPercent: args.facts.gcPercent,
      },
    },
  };
  return withOccurrenceIdentity(primer, args.occurrenceId);
}

/**
 * The optional vector PCR document's inputs. `occurrenceId` must be distinct
 * from every fragment row's key. `amplicon` is normally the value of
 * `vectorAmpliconForRun(vectorDesign, vectorPlan)`; only its residues and length
 * are read, because the mapper derives the footprint from the pair's own source
 * coordinates instead of the plan's rotation.
 */
interface VectorPcrIntermediateInput {
  readonly source: MoleculeDocument | null;
  readonly design: VectorPrimerDesign;
  readonly amplicon: { readonly residues: string; readonly length: number };
  readonly occurrenceId: string;
  readonly name: string;
  readonly junction?: number | null;
}

type ResolvedVectorPcrInput = Omit<VectorPcrIntermediateInput, "source"> & {
  readonly source: MoleculeDocument;
};

/**
 * Express a vector PCR as a mapper request without guessing a coordinate. The
 * pair already publishes the top-strand footprint edges: the forward annealer
 * starts the retained arc and the reverse annealer ends it. `sourceStart`,
 * `sourceEnd` and `wraps` follow the science's own `insertAmplicon` rule.
 */
// R5: one vector PCR names its footprint, topology and removed arc from the
// pair's own source coordinates; each guard is a distinct named refusal.
// eslint-disable-next-line complexity
function vectorPcrMappingRequest(
  input: ResolvedVectorPcrInput,
): PcrMappingRequest | PcrMappingRefusal {
  const refuse = (code: string, message: string): PcrMappingRefusal => ({
    ok: false,
    code,
    message,
    occurrenceId: input.occurrenceId,
    name: input.name,
  });
  const { source, design } = input;
  const size = source.residues.length;
  const start = design.forward.bindingStart;
  const rawEnd = design.reverse.bindingEnd;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(rawEnd) ||
    start < 0 ||
    start >= size ||
    rawEnd < 0 ||
    rawEnd > size * 2
  ) {
    return refuse(
      "assembly.pcr.vector-binding",
      `The vector pair's footprint ${String(start)}..${String(rawEnd)} does not name an arc of the ${String(size)} bp source`,
    );
  }
  const wraps = rawEnd <= start || rawEnd > size;
  const end = rawEnd > size ? rawEnd - size : rawEnd;
  const sourceLength = wraps ? size - start + end : end - start;
  const whole = sourceLength === size;
  return {
    source: {
      documentId: source.documentId,
      name: source.name,
      residues: source.residues,
      topology: source.topology,
      features: source.features,
    },
    design: {
      kind: whole ? "whole-vector-pcr" : "inverse-pcr",
      orientation: "+",
      pair: {
        forward: {
          name: design.forward.name,
          sequence: design.forward.sequence,
          // The vector pair has no Gibson extensions: the whole oligo anneals.
          bindingRegion: design.forward.sequence,
          tail: "",
          siteExtension: "",
          bindingStart: start,
          bindingEnd: design.forward.bindingEnd,
        },
        reverse: {
          name: design.reverse.name,
          sequence: design.reverse.sequence,
          bindingRegion: design.reverse.sequence,
          tail: "",
          siteExtension: "",
          bindingStart: design.reverse.bindingStart,
          bindingEnd: rawEnd,
        },
      },
      amplicon: {
        residues: input.amplicon.residues,
        length: input.amplicon.length,
        start,
        end: rawEnd,
        sourceLength,
        wraps,
      },
      ...(whole ? {} : { removed: { start: rawEnd, end: rawEnd > start ? size + start : start } }),
      junction: input.junction ?? start,
    },
    occurrenceId: input.occurrenceId,
    name: input.name,
  };
}

/** The vector PCR's one amplification History node. */
function vectorPcrCreationNode(
  input: ResolvedVectorPcrInput,
  footprint: { readonly start: number; readonly sourceLength: number },
  ampliconLength: number,
): GibsonCreation {
  return gibsonPcrCreation({
    sourceDocumentId: input.source.documentId,
    templateName: input.source.name,
    region: {
      start: footprint.start,
      end: footprint.start + footprint.sourceLength,
    },
    pair: {
      forward: {
        name: input.design.forward.name,
        sequence: input.design.forward.sequence,
        annealingTmCelsius: input.design.forward.tmCelsius,
      },
      reverse: {
        name: input.design.reverse.name,
        sequence: input.design.reverse.sequence,
        annealingTmCelsius: input.design.reverse.tmCelsius,
      },
    },
    ampliconLength,
    ...(input.design.targetTmCelsius === undefined
      ? {}
      : { targetTmCelsius: input.design.targetTmCelsius }),
    ...(input.design.bestEffort === undefined ? {} : { bestEffort: input.design.bestEffort }),
  });
}

function vectorFacts(input: VectorPrimerDesign, side: "forward" | "reverse"): PcrPrimerFacts {
  const primer = input[side];
  return {
    phosphorylated5Prime: false,
    overlapLength: 0,
    annealingTmCelsius: primer.tmCelsius,
    gcPercent: primer.gcPercent,
  };
}

/** One vector PCR document, or the named reason it cannot be written. */
function vectorPcrIntermediateOf(
  input: VectorPcrIntermediateInput,
  dateAdded: string,
): { readonly document: PcrIntermediateDocument } | { readonly refusal: PcrIntermediateRefusal } {
  const refusalOf = (code: string, message: string) => ({
    refusal: { rowKey: input.occurrenceId, name: input.name, code, message },
  });
  if (input.source === null) {
    return refusalOf(
      "assembly.pcr.vector-source",
      "The vector PCR product has no source document, so its pair cannot be proven against a molecule",
    );
  }
  const resolved: ResolvedVectorPcrInput = { ...input, source: input.source };
  const request = vectorPcrMappingRequest(resolved);
  if ("ok" in request) return refusalOf(request.code, request.message);
  const outcome = mapPcrIntermediate(request);
  if (!outcome.ok) return refusalOf(outcome.code, outcome.message);
  const mapping = outcome.mapping;
  return {
    document: {
      rowKey: input.occurrenceId,
      name: input.name,
      payload: createPayloadFromProduct({
        product: mapping.residues,
        name: input.name,
        topology: "linear",
        ...(mapping.annotations.features.length === 0
          ? {}
          : { features: mapping.annotations.features }),
        primers: mapping.primers.map((prepared) =>
          pcrPrimerRecord(prepared, {
            occurrenceId: input.occurrenceId,
            dateAdded,
            facts: vectorFacts(input.design, prepared.side),
          }),
        ),
        creation: vectorPcrCreationNode(
          resolved,
          { start: mapping.footprint.start, sourceLength: mapping.footprint.length },
          mapping.length,
        ),
      }),
    },
  };
}

/** One row's amplicon payload, or the named reason it cannot be written. */
function pcrIntermediateOf(args: {
  readonly row: FragmentRow;
  /** Collision-disambiguated row label, defaulting to the raw row name. */
  readonly displayName?: string;
  readonly design: RowDesign;
  readonly amplicon: PlannedAmplicon;
  readonly source: MoleculeDocument | null;
  readonly dateAdded: string;
}): { readonly document: PcrIntermediateDocument } | { readonly refusal: PcrIntermediateRefusal } {
  const row = args.row;
  const displayName = args.displayName ?? row.name;
  const name = pcrIntermediateName(displayName);
  const refuse = (code: string, message: string) => ({
    refusal: { rowKey: row.rowKey, name, code, message },
  });
  if (args.amplicon.length !== args.amplicon.residues.length) {
    return refuse(
      "assembly.pcr.document-length",
      `The amplicon is described as ${String(args.amplicon.length)} bp but carries ${String(
        args.amplicon.residues.length,
      )} residues, so its document cannot be written from this projection`,
    );
  }
  // A pasted row has no source document; its own validated residues are the
  // only source the mapper can prove against. Feature annotation is empty there.
  const source =
    args.source ??
    (row.kind === "pasted"
      ? {
          documentId: row.documentId,
          name: displayName,
          residues: row.pastedResidues,
          topology: "linear" as const,
          features: [],
        }
      : null);
  if (source === null || source.residues.length === 0) {
    return refuse(
      "assembly.pcr.document-source",
      `The amplicon of ${JSON.stringify(displayName)} has no source molecule to prove its pair or place its annotations`,
    );
  }
  const outcome = mapPcrIntermediate({
    source: {
      documentId: source.documentId,
      name: source.name,
      residues: source.residues,
      topology: source.topology,
      features: source.features,
    },
    design: {
      kind: "insert-pcr",
      orientation: row.orientation,
      pair: {
        forward: mappingPrimer(args.design.pair.forward),
        reverse: mappingPrimer(args.design.pair.reverse),
      },
      amplicon: args.amplicon,
    },
    occurrenceId: row.rowKey,
    name,
  });
  if (!outcome.ok) {
    return { refusal: { rowKey: row.rowKey, name, code: outcome.code, message: outcome.message } };
  }
  const mapping = outcome.mapping;
  return {
    document: {
      rowKey: row.rowKey,
      name,
      payload: createPayloadFromProduct({
        product: mapping.residues,
        name,
        topology: "linear",
        ...(mapping.annotations.features.length === 0
          ? {}
          : { features: mapping.annotations.features }),
        primers: mapping.primers.map((prepared) =>
          pcrPrimerRecord(prepared, {
            occurrenceId: row.rowKey,
            dateAdded: args.dateAdded,
            facts: pcrPrimerFacts(args.design, prepared),
          }),
        ),
        // The mapper owns residues and annotations; the History node still
        // comes from the same creation builder the product's chain reads.
        creation: rowPcrCreationNode(row, args.design, args.amplicon, displayName),
      }),
    },
  };
}

/** The PCR rows' amplicon documents, and the rows that cannot be written. */
interface PcrIntermediateProjection {
  readonly documents: readonly PcrIntermediateDocument[];
  readonly refused: readonly PcrIntermediateRefusal[];
}

/**
 * Project one amplicon document per PCR-sourced row, in row order.
 *
 * A row with no design, or a design with no amplicon, contributes nothing: it
 * is not amplified, so it has no PCR product to save. A row whose design the
 * mapper cannot prove is refused by name and listed, never silently dropped
 * and never given a guessed span. The optional `vectorPcr` adds the vector's
 * own amplicon when the vector opens by PCR; absent, it contributes nothing.
 */
// R5: one projection proves each optional PCR row and the vector row in source
// order; the extra branch is the vector PCR document, a distinct deliverable.
// eslint-disable-next-line complexity
export function buildPcrIntermediateDocuments(args: {
  readonly rows: readonly FragmentRow[];
  readonly documents: readonly MoleculeDocument[];
  readonly dateAdded: string;
  readonly vectorPcr?: VectorPcrIntermediateInput | null;
}): PcrIntermediateProjection {
  const documents: PcrIntermediateDocument[] = [];
  const refused: PcrIntermediateRefusal[] = [];
  const labels = disambiguatedDisplayNames(args.rows.map((row) => row.name));
  for (const [index, row] of args.rows.entries()) {
    const design = row.sourceMode === "template" ? (row.design ?? null) : null;
    const amplicon = design?.amplicon ?? null;
    if (design === null || amplicon === null) continue;
    const built = pcrIntermediateOf({
      row,
      displayName: labels[index] ?? row.name,
      design,
      amplicon,
      source: args.documents.find((entry) => entry.documentId === row.documentId) ?? null,
      dateAdded: args.dateAdded,
    });
    if ("refusal" in built) {
      refused.push(built.refusal);
      continue;
    }
    documents.push(built.document);
  }
  if (args.vectorPcr != null) {
    const built = vectorPcrIntermediateOf(args.vectorPcr, args.dateAdded);
    if ("refusal" in built) refused.push(built.refusal);
    else documents.push(built.document);
  }
  return { documents, refused };
}

/** The History sentence for one saved PCR product. */
function pcrDocumentStatusText(document: PcrIntermediateDocument): string {
  return `Created ${document.name} as a new linear DNA document with ${document.payload.residues.length.toLocaleString(
    "en-US",
  )} bp and one PCR amplification History node.`;
}

/** One document a create call hands to the store, in order. */
interface AssemblyCreateStep {
  readonly payload: CreateDocumentPayload;
  readonly summary: string;
}

/** One document a successful step created, with its content identity. */
interface AssemblyCreatedStep {
  readonly index: number;
  readonly name: string;
  readonly documentId: string;
  /** Content identity of the step, so a changed step list cannot reuse an index. */
  readonly signature: string;
}

/** The partial create progress retained for one plan key. */
export interface AssemblyCreateProgress {
  readonly planKey: string;
  readonly createdSteps: readonly AssemblyCreatedStep[];
}

/**
 * The runner's result. A failure records every document already created for
 * the plan, the step that failed, and a message that names the partial result
 * and states how a retry resumes without duplicating those documents.
 */
type AssemblyCreateRunResult =
  | {
      readonly ok: true;
      readonly createdSteps: readonly AssemblyCreatedStep[];
    }
  | {
      readonly ok: false;
      readonly createdSteps: readonly AssemblyCreatedStep[];
      readonly failedStep: number;
      readonly failedName: string;
      readonly canResume: boolean;
      readonly message: string;
    };

function assemblyCreateStepSignature(step: AssemblyCreateStep): string {
  return JSON.stringify(step.payload);
}

function orderedCreatedSteps(
  completed: ReadonlyMap<number, AssemblyCreatedStep>,
): readonly AssemblyCreatedStep[] {
  return [...completed.values()].sort((left, right) => left.index - right.index);
}

function isMatchingCreatedStep(
  steps: readonly AssemblyCreateStep[],
  entry: AssemblyCreatedStep,
): boolean {
  if (!Number.isInteger(entry.index) || entry.index < 0 || entry.index >= steps.length)
    return false;
  const step = steps[entry.index];
  if (step === undefined) return false;
  return entry.name === step.payload.name && entry.signature === assemblyCreateStepSignature(step);
}

function retainedCreatedSteps(
  steps: readonly AssemblyCreateStep[],
  alreadyCreated: readonly AssemblyCreatedStep[],
): Map<number, AssemblyCreatedStep> {
  const completed = new Map<number, AssemblyCreatedStep>();
  for (const entry of alreadyCreated) {
    if (isMatchingCreatedStep(steps, entry)) completed.set(entry.index, entry);
  }
  return completed;
}

function failedRunResult(args: {
  readonly steps: readonly AssemblyCreateStep[];
  readonly completed: ReadonlyMap<number, AssemblyCreatedStep>;
  readonly index: number;
  readonly step: AssemblyCreateStep;
  readonly response: Extract<DocumentCreateResponse, { readonly ok: false }> | null;
}): AssemblyCreateRunResult {
  const createdSteps = orderedCreatedSteps(args.completed);
  const failure = createFailureMessage(args.response);
  const message =
    createdSteps.length === 0
      ? failure
      : createPartialFailureMessage({
          failure,
          createdSteps,
          remainingCount: args.steps.length - createdSteps.length,
        });
  return {
    ok: false,
    createdSteps,
    failedStep: args.index,
    failedName: args.step.payload.name,
    canResume: true,
    message,
  };
}

/**
 * Run the already-built create steps in order, skipping documents already
 * created for this plan. A failure stops at the first failed step, records the
 * document ids already open, and leaves the product uncreated so a retry can
 * resume the remaining steps without duplicating earlier intermediates.
 */
export async function runAssemblyCreateSteps(
  steps: readonly AssemblyCreateStep[],
  create: (
    payload: CreateDocumentPayload,
    summary: string,
  ) => Promise<DocumentCreateResponse | null>,
  alreadyCreated: readonly AssemblyCreatedStep[] = [],
): Promise<AssemblyCreateRunResult> {
  const completed = retainedCreatedSteps(steps, alreadyCreated);
  for (let index = 0; index < steps.length; index += 1) {
    if (completed.has(index)) continue;
    const step = steps[index];
    if (step === undefined) continue;
    const response = await create(step.payload, step.summary);
    if (response === null || !response.ok) {
      return failedRunResult({ steps, completed, index, step, response });
    }
    completed.set(index, {
      index,
      name: step.payload.name,
      documentId: response.documentId,
      signature: assemblyCreateStepSignature(step),
    });
  }
  return { ok: true, createdSteps: orderedCreatedSteps(completed) };
}

function createPartialFailureMessage(args: {
  readonly failure: string;
  readonly createdSteps: readonly AssemblyCreatedStep[];
  readonly remainingCount: number;
}): string {
  const listed = args.createdSteps.map((step) => `${step.name} (${step.documentId})`).join(", ");
  const remaining =
    args.remainingCount === 1 ? "1 document" : `${String(args.remainingCount)} documents`;
  return `${args.failure}. Already created and left open: ${listed}. Retry Assemble to create the remaining ${remaining} without recreating these documents.`;
}

/**
 * The partial progress that belongs to the current plan key. A changed plan
 * key or an absent key starts with no completed steps, so a design edit never
 * inherits an earlier plan's progress.
 */
export function createdStepsForPlan(
  progress: AssemblyCreateProgress | null,
  planKey: string | null,
): readonly AssemblyCreatedStep[] {
  if (progress === null || planKey === null || progress.planKey !== planKey) return [];
  return progress.createdSteps;
}

/** Record the completed steps after a failed run, or null when nothing exists yet. */
export function createProgressAfterFailure(args: {
  readonly planKey: string | null;
  readonly result: Extract<AssemblyCreateRunResult, { readonly ok: false }>;
}): AssemblyCreateProgress | null {
  if (args.planKey === null || args.result.createdSteps.length === 0) return null;
  return { planKey: args.planKey, createdSteps: args.result.createdSteps };
}

/**
 * The documents one create hands to the store, in order.
 *
 * Off, or with no PCR row, this is exactly the shipped single create. On, every
 * PCR document is created first and the assembled product last, so the product
 * stays the active document and its summary is the final message. A requested
 * run with a refused row stops before anything is written rather than saving a
 * partial set.
 */
export function createDocumentSteps(args: {
  readonly savePcrDocuments: boolean;
  readonly pcrDocuments: readonly PcrIntermediateDocument[];
  readonly refusals: readonly PcrIntermediateRefusal[];
  readonly product: AssemblyCreateStep;
}):
  | { readonly ok: true; readonly steps: readonly AssemblyCreateStep[] }
  | { readonly ok: false; readonly message: string } {
  if (!args.savePcrDocuments) {
    return { ok: true, steps: [args.product] };
  }
  // GX10: an unsupported *optional* intermediate is its own named limitation.
  // It disables the checkbox in the footer but must never block creation of an
  // otherwise valid assembled product. The limitation travels in the product's
  // final status message so the operator sees exactly what was not written.
  const skipped = args.refusals.map((refusal) => `${refusal.name}: ${refusal.message}`);
  const product: AssemblyCreateStep =
    skipped.length === 0
      ? args.product
      : {
          ...args.product,
          summary: `${args.product.summary} Unavailable PCR intermediates: ${skipped.join("; ")}.`,
        };
  if (args.pcrDocuments.length === 0) {
    return { ok: true, steps: [product] };
  }
  return {
    ok: true,
    steps: [
      ...args.pcrDocuments.map((document) => ({
        payload: document.payload,
        summary: pcrDocumentStatusText(document),
      })),
      product,
    ],
  };
}

/** Whether the footer's "save each PCR product" checkbox can be used, and why not. */
export function pcrSaveOptionOf(plan: CreatePlan | null): {
  readonly enabled: boolean;
  readonly reason: string | null;
} {
  if (plan === null || !plan.ok) return { enabled: false, reason: null };
  const refusal = plan.pcrDocumentRefusals[0];
  if (refusal !== undefined) {
    return {
      enabled: false,
      reason: `${refusal.name} cannot be saved as its own PCR product: ${refusal.message}`,
    };
  }
  if (plan.pcrDocuments.length === 0) {
    return {
      enabled: false,
      reason: "This assembly has no PCR-sourced row, so there is no separate PCR product to save.",
    };
  }
  return { enabled: true, reason: null };
}

export function historyNodesText(args: {
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly pcrCount: number;
  readonly historyNodeName: string;
}): string {
  if (args.isGoldenGate) return "one GOLDEN GATE ASSEMBLY History node";
  if (!args.isTerminalHomology) return "no History";
  if (args.pcrCount === 0) return `one ${args.historyNodeName} History node`;
  if (args.pcrCount === 1) {
    return `two History nodes: the PCR amplification of the insert and the ${args.historyNodeName} that used it`;
  }
  return `${String(
    args.pcrCount + 1,
  )} History nodes: the PCR amplifications of the inserts and the ${args.historyNodeName} that used them`;
}

export function annotationNoteText(args: {
  readonly isTerminalHomology: boolean;
  readonly featureCount: number;
  readonly primerCount: number;
  readonly excluded: readonly { readonly name: string }[];
  readonly partial: readonly { readonly name: string }[];
}): string {
  if (!args.isTerminalHomology) return "";
  const carried = ` ${String(args.featureCount)} feature(s) and ${String(
    args.primerCount,
  )} primer(s) were carried onto the product`;
  const parts = [carried];
  if (args.partial.length > 0) {
    parts.push(
      `${String(args.partial.length)} feature(s) cross a fusion junction and are kept on the product clipped at the junction, marked partial (${args.partial
        .map((entry) => entry.name)
        .join(", ")})`,
    );
  }
  if (args.excluded.length > 0) {
    parts.push(
      `${String(args.excluded.length)} source feature(s) could not be placed on the kept product window and were excluded (${args.excluded
        .map((entry) => entry.name)
        .join(", ")})`,
    );
  }
  return `${parts.join("; ")}.`;
}

/** The status line the Product tab prints after a successful create. */
export function createdStatusText(args: {
  readonly payload: CreateDocumentPayload;
  readonly length: number;
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly historyNodeName: string;
  readonly pcrCount: number;
  readonly featureCount: number;
  readonly primerCount: number;
  readonly excluded: readonly { readonly name: string }[];
  readonly partial: readonly { readonly name: string }[];
  readonly vectorFree?: boolean;
}): string {
  const historyText = historyNodesText({
    isGoldenGate: args.isGoldenGate,
    isTerminalHomology: args.isTerminalHomology,
    pcrCount: args.pcrCount,
    historyNodeName: args.historyNodeName,
  });
  const annotationText = annotationNoteText({
    isTerminalHomology: args.isTerminalHomology,
    featureCount: args.featureCount,
    primerCount: args.primerCount,
    excluded: args.excluded,
    partial: args.partial,
  });
  return `Created ${args.payload.name} as a new ${args.payload.topology} DNA document with ${args.length.toLocaleString("en-US")} bp and ${historyText}.${annotationText} ${
    args.vectorFree === true
      ? "The fragments are unchanged."
      : "The vector and fragments are unchanged."
  }`;
}

export function createFailureMessage(
  response: Extract<DocumentCreateResponse, { readonly ok: false }> | null,
): string {
  return response === null
    ? "The document service did not respond"
    : `${response.code}: ${response.message}`;
}

/**
 * The create payload's own validation, after the projection is built.
 *
 * The projection is derived from the selected product and the plans, so these
 * checks catch a seam that drifted (a stale product, a lost History node)
 * rather than a user mistake. A failed check keeps Assemble unavailable with
 * its own sentence instead of writing a document that misrepresents the plan.
 */
export function createPayloadProblem(args: {
  readonly payload: CreateDocumentPayload;
  readonly product: string;
  readonly topology: MoleculeDocument["topology"];
  readonly isTerminalHomology: boolean;
  readonly pcrCount: number;
}): NamedError | null {
  return payloadShapeProblem(args) ?? payloadHistoryProblem(args);
}

function payloadShapeProblem(args: {
  readonly payload: CreateDocumentPayload;
  readonly product: string;
  readonly topology: MoleculeDocument["topology"];
}): NamedError | null {
  if (args.payload.residues !== args.product) {
    return {
      code: "assembly.wizard.create-residues",
      message: `The create payload carries ${String(
        args.payload.residues.length,
      )} bp that are not the selected product; the plan changed while the product was built`,
    };
  }
  if (args.payload.topology !== args.topology) {
    return {
      code: "assembly.wizard.create-topology",
      message: `The create payload is ${args.payload.topology} but the selected product is ${args.topology}`,
    };
  }
  if (args.payload.name.trim() === "") {
    return {
      code: "assembly.wizard.create-name",
      message: "The product has no name; type one on the Product tab",
    };
  }
  return null;
}

function payloadHistoryProblem(args: {
  readonly payload: CreateDocumentPayload;
  readonly isTerminalHomology: boolean;
  readonly pcrCount: number;
}): NamedError | null {
  if (args.isTerminalHomology && args.pcrCount > 0 && args.payload.creation === undefined) {
    return {
      code: "assembly.wizard.create-history",
      message:
        "The product records a PCR step but carries no assembly History node, so its origin would be lost",
    };
  }
  if (args.pcrCount > 0 && (args.payload.provenance?.length ?? 0) === 0) {
    return {
      code: "assembly.wizard.create-provenance",
      message: "The product carries no PCR provenance record for its amplified insert",
    };
  }
  return null;
}
