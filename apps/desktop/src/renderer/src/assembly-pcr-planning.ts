/**
 * The wizard's Gibson PCR planning seam.
 *
 * Every PCR preparation is planned against the molecule the user actually
 * holds, never against the planned part's pre-sliced residues:
 *
 * - the vector's plan is amplified from the original circular source and its
 *   primer footprints are published in source coordinates;
 * - an insert's plan is amplified from its source document at the selected
 *   region, with the assembly's 5' homology tails carried into the product.
 *
 * `VectorPreparationFacts.requiresPcr` is the single authority for whether a
 * vector PCR step exists. This module never reads the Vector tab's declared
 * mode (`gibsonVectorMode`, the linearise radio): a `replace-region`
 * preparation is planned exactly like a whole-vector PCR because both report
 * `requiresPcr`, and a restriction or direct preparation is refused by name.
 *
 * The science lives in `@slapgene/science`'s `gibson-pcr-planning`; this module
 * only maps its typed answer onto the wizard's `PlannedPrimerPair` and
 * `PlannedAmplicon`, and passes every named refusal through verbatim so the
 * dialog can show the science's own code and sentence.
 */
import type { Span } from "@slapgene/core";
import {
  planGibsonVectorPcr,
  planInsertPcr,
  verifyGibsonPcrProduct,
  type GibsonPcrPrimer,
  type GibsonVectorPcrPlan,
} from "@slapgene/science";

import type {
  NamedRefusal,
  Orientation,
  PlannedAmplicon,
  PlannedPart,
  PlannedPrimer,
  PlannedPrimerPair,
  WizardSourceDocument,
} from "./assembly-wizard-model";
import type { VectorPreparationFacts } from "./vector-preparation";

/** One primer footprint in the original source molecule's frame. */
interface PrimerSourceBinding {
  readonly start: number;
  readonly end: number;
  readonly strand: "+" | "-";
}

/** The vector preparation planned from the original template. */
export interface VectorPcrPlan {
  readonly pair: PlannedPrimerPair;
  /** The oriented amplicon; its residues equal the planned vector's residues. */
  readonly amplicon: PlannedAmplicon;
  /** The physical PCR product's top strand, before the row's orientation. */
  readonly product: string;
  readonly binding: {
    readonly forward: PrimerSourceBinding;
    readonly reverse: PrimerSourceBinding;
  };
  readonly preparation: "inverse-pcr" | "whole-vector-pcr";
  readonly removed: Span | null;
  readonly retainedLength: number;
  readonly templateLength: number;
  /** True when the binding window fell back to the nearest Tm candidate. */
  readonly bestEffort: boolean;
}

type VectorPcrOutcome = { readonly ok: true; readonly plan: VectorPcrPlan } | NamedRefusal;

/** The insert PCR planned from its source document. */
interface InsertPcrPlan {
  readonly pair: PlannedPrimerPair;
  /** The oriented amplicon; its residues equal the assembly input. */
  readonly amplicon: PlannedAmplicon;
  /** The physical PCR product's top strand, before the row's orientation. */
  readonly product: string;
  readonly binding: {
    readonly forward: PrimerSourceBinding;
    readonly reverse: PrimerSourceBinding;
  };
  readonly orientation: Orientation;
  readonly bestEffort: boolean;
}

type InsertPcrOutcome = { readonly ok: true; readonly plan: InsertPcrPlan } | NamedRefusal;

interface VectorPcrPlanningRequest {
  /** The open vector document: the source molecule, before any slicing. */
  readonly source: WizardSourceDocument;
  /** The resolved preparation; `requiresPcr` decides whether this runs. */
  readonly preparation: VectorPreparationFacts;
  /** The vector part the assembly will consume. */
  readonly planned: PlannedPart;
  /** The requested annealing target; science keeps its 60 °C default when omitted. */
  readonly targetTmCelsius?: number;
  /** The shortest anneal length the science may choose; omitted keeps its default. */
  readonly bindingLengthMin?: number;
  /** The longest anneal length the science may choose; omitted keeps its default. */
  readonly bindingLengthMax?: number;
}

interface InsertPcrPlanningRequest {
  /** The open document the row's region belongs to. */
  readonly source: WizardSourceDocument;
  /** The row's region in source coordinates. */
  readonly span: Span;
  readonly orientation: Orientation;
  /** The assembly-frame 5' homology tail that must lead the amplicon. */
  readonly forwardTail: string;
  /** The assembly-frame 5' homology tail that must close the amplicon. */
  readonly reverseTail: string;
  /** The assembly input the oriented product must equal. */
  readonly expected: string;
  /** The requested annealing target; science keeps its 60 °C default when omitted. */
  readonly targetTmCelsius?: number;
  /** The shortest anneal length the science may choose; omitted keeps its default. */
  readonly bindingLengthMin?: number;
  /** The longest anneal length the science may choose; omitted keeps its default. */
  readonly bindingLengthMax?: number;
}

function refusal(code: string, message: string): NamedRefusal {
  return { ok: false, code, message };
}

function plannedPrimer(primer: GibsonPcrPrimer): PlannedPrimer {
  return {
    name: primer.name,
    sequence: primer.sequence,
    bindingRegion: primer.bindingRegion,
    tail: primer.tail,
    overlapLength: primer.tail.length,
    tmCelsius: primer.tmCelsius,
    overlapTmCelsius: primer.overlapTmCelsius,
    gcPercent: primer.gcPercent,
    bindingStart: primer.bindingStart,
    bindingEnd: primer.bindingEnd,
    strand: primer.strand,
  };
}

function primerPair(plan: {
  readonly forward: GibsonPcrPrimer;
  readonly reverse: GibsonPcrPrimer;
}): PlannedPrimerPair {
  return { forward: plannedPrimer(plan.forward), reverse: plannedPrimer(plan.reverse) };
}

function bindingOf(plan: {
  readonly forward: GibsonPcrPrimer;
  readonly reverse: GibsonPcrPrimer;
}): { readonly forward: PrimerSourceBinding; readonly reverse: PrimerSourceBinding } {
  return {
    forward: {
      start: plan.forward.bindingStart,
      end: plan.forward.bindingEnd,
      strand: plan.forward.strand,
    },
    reverse: {
      start: plan.reverse.bindingStart,
      end: plan.reverse.bindingEnd,
      strand: plan.reverse.strand,
    },
  };
}

/**
 * Why the vector part cannot be a PCR source for this preparation, or null.
 * Every guard reads resolved facts, not the tab's controls.
 */
function vectorPcrGuard(request: VectorPcrPlanningRequest): NamedRefusal | null {
  const { preparation, planned, source } = request;
  if (!preparation.requiresPcr) {
    return refusal(
      "assembly.pcr.not-required",
      `The ${preparation.preparation.kind} preparation is not amplified by PCR, so it has no vector primer pair`,
    );
  }
  if (preparation.junction === null) {
    return refusal(
      "assembly.pcr.junction-required",
      "A PCR preparation needs the source position the backbone opens at, and the resolved facts do not name one",
    );
  }
  if (source.topology !== "circular") {
    return refusal(
      "assembly.pcr.requires-circular-source",
      "Vector PCR amplifies the original circular molecule; this source is linear, so it is used directly",
    );
  }
  if (planned.length !== preparation.retainedLength) {
    return refusal(
      "assembly.pcr.retained-length-mismatch",
      `The planned vector is ${String(planned.length)} bp but the preparation keeps ${String(
        preparation.retainedLength,
      )} bp; the PCR product and the assembly input must be the same length`,
    );
  }
  return null;
}

function vectorPlanFromScience(
  request: VectorPcrPlanningRequest,
  plan: GibsonVectorPcrPlan,
): VectorPcrPlan {
  const removed = request.preparation.removed;
  return {
    pair: primerPair(plan),
    amplicon: {
      residues: plan.amplicon.residues,
      length: plan.amplicon.length,
      start: plan.amplicon.sourceStart,
      end: plan.amplicon.sourceEnd,
      sourceLength: plan.retainedLength,
      wraps: plan.amplicon.wraps,
    },
    product: plan.product,
    binding: bindingOf(plan),
    preparation: plan.kind,
    removed: removed === null ? null : { kind: "range", start: removed.start, end: removed.end },
    retainedLength: plan.retainedLength,
    templateLength: plan.templateLength,
    bestEffort: plan.bestEffort,
  };
}

/**
 * Plan the vector's PCR pair from the original circular template.
 *
 * `replace-region` (inverse PCR) and `pcr-whole` take the same path because
 * both report `requiresPcr`; the removed span, when present, comes from the
 * resolved facts, and the amplification is verified against the source before
 * any pair is published.
 */
export function planVectorPcr(request: VectorPcrPlanningRequest): VectorPcrOutcome {
  const blocked = vectorPcrGuard(request);
  if (blocked !== null) return blocked;
  const junction = request.preparation.junction?.position;
  const outcome = planGibsonVectorPcr({
    template: { residues: request.source.residues, topology: request.source.topology },
    retained: request.planned.residues,
    removed:
      request.preparation.removed === null
        ? null
        : { start: request.preparation.removed.start, end: request.preparation.removed.end },
    ...(junction === undefined ? {} : { junction }),
    orientation: request.planned.orientation,
    ...(request.targetTmCelsius === undefined ? {} : { targetTmCelsius: request.targetTmCelsius }),
    ...(request.bindingLengthMin === undefined
      ? {}
      : { bindingLengthMin: request.bindingLengthMin }),
    ...(request.bindingLengthMax === undefined
      ? {}
      : { bindingLengthMax: request.bindingLengthMax }),
  });
  if (!outcome.ok) return outcome;
  // The science already compared its own product; this repeats the identity at
  // the seam where the planned part is substituted, so a mapping error cannot
  // publish a pair for a different molecule.
  const identity = verifyGibsonPcrProduct(request.planned.residues, outcome.plan.amplicon.residues);
  if (!identity.ok) return identity;
  return { ok: true, plan: vectorPlanFromScience(request, outcome.plan) };
}

/**
 * The region an insert row selects, as the science request needs it.
 *
 * A range is at least one base; `end < start` is the core circular-origin wrap
 * convention and is passed through so the science (not this seam) decides
 * whether the source topology can express it.
 */
function insertRegion(span: Span): Span | null {
  if (span.kind !== "range" || span.end === span.start) return null;
  return span;
}

function insertPlanFromScience(
  sourceLength: number,
  outcome: ReturnType<typeof planInsertPcr>,
): InsertPcrPlan | NamedRefusal {
  if (!outcome.ok) return outcome;
  const plan = outcome.plan;
  return {
    pair: primerPair(plan),
    amplicon: {
      residues: plan.amplicon.residues,
      length: plan.amplicon.length,
      start: plan.amplicon.sourceStart,
      end: plan.amplicon.sourceEnd,
      sourceLength,
      wraps: plan.amplicon.wraps,
    },
    product: plan.product,
    binding: bindingOf(plan),
    orientation: plan.orientation,
    bestEffort: plan.bestEffort,
  };
}

/**
 * Plan an insert row's PCR pair from its source document.
 *
 * The row's region is a source coordinate span, so the binding sites are
 * chosen where they really are, and the assembly-frame tails are carried into
 * the product. `expected` is the planned assembly input; a product that differs
 * from it, even at equal length, is the science's named identity refusal.
 */
export function planInsertPcrForRow(request: InsertPcrPlanningRequest): InsertPcrOutcome {
  const region = insertRegion(request.span);
  if (region === null) {
    return refusal(
      "assembly.pcr.region-required",
      "An insert PCR row needs a selected range of at least one base; a caret is an insertion point, not a region",
    );
  }
  const outcome = planInsertPcr({
    template: { residues: request.source.residues, topology: request.source.topology },
    region: { start: region.start, end: region.end },
    orientation: request.orientation,
    forwardTail: request.forwardTail,
    reverseTail: request.reverseTail,
    expected: request.expected,
    ...(request.targetTmCelsius === undefined ? {} : { targetTmCelsius: request.targetTmCelsius }),
    ...(request.bindingLengthMin === undefined
      ? {}
      : { bindingLengthMin: request.bindingLengthMin }),
    ...(request.bindingLengthMax === undefined
      ? {}
      : { bindingLengthMax: request.bindingLengthMax }),
  });
  const plan = insertPlanFromScience(
    region.end > region.start
      ? region.end - region.start
      : request.source.residues.length - region.start + region.end,
    outcome,
  );
  return "ok" in plan ? plan : { ok: true, plan };
}
