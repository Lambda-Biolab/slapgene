/**
 * Base-level binding context for a designed Gibson insert pair.
 *
 * The wizard already shows each primer's 5'→3' split as text. SnapGene's
 * create-primer page also lets the reader inspect the primer sitting on the
 * template, which is what the OVE-backed `PrimerHybridizationPreview` draws.
 * That component consumes the science `PrimerHybridizationOutput`; this module
 * builds exactly that value from the pair's *published* fields and the planned
 * template, and does no search, design, Tm calculation or base matching.
 *
 * Everything that is a measurement (Tm, GC, the annealed region, the published
 * footprint) is copied from `AssemblyPrimerView`. The template is the row's own
 * planned part, which is the oriented source region the design received
 * (`wizardDrafts` plans the same parts); no residue is re-derived and the open
 * document is never read or mutated.
 */
import {
  moleculeDocumentFromDraft,
  reverseComplementResidues,
  type Feature,
  type MoleculeDocument,
} from "@slapgene/core";
import type { PrimerHybridizationOutput, PrimerHybridizationSite } from "@slapgene/science";

import type { AssemblyPrimerPairView, AssemblyPrimerView } from "../../assembly-model";
import type { PlannedPart } from "../../assembly-wizard-model";

export type PrimerBindingSide = "forward" | "reverse";

/** Which template strand each side of the pair reads, as the science reports it. */
const STRAND_BY_SIDE = { forward: 1, reverse: -1 } as const;

/** The nonannealing 5' prefix: the homology tail plus any restored half-site. */
function primerExtension(primer: AssemblyPrimerView): string {
  const annealed = primer.bindingRegion.length;
  if (annealed <= 0 || annealed > primer.sequence.length) return "";
  return primer.sequence.slice(0, primer.sequence.length - annealed);
}

/** The primer's 3' annealed region, exactly as the science published it. */
function annealedRegion(primer: AssemblyPrimerView): string {
  return primer.bindingRegion;
}

/** The footprint as it reads 5'→3' on the template's top strand. */
function topStrandFootprint(primer: AssemblyPrimerView, side: PrimerBindingSide): string {
  const annealed = annealedRegion(primer);
  return side === "forward" ? annealed : reverseComplementResidues(annealed, "dna");
}

/**
 * The science output for one designed primer, or null when the pair has no
 * published footprint to draw.
 *
 * `bindingStart`/`bindingEnd` are the top-strand half-open span from the
 * science; a reverse primer's `bindingRegion` is the reverse complement of
 * that span, so its footprint is reversed back here rather than guessed. A
 * footprint that wraps the origin (`end <= start`) has no single linear run,
 * so it is refused with the caller's own named reason instead of being drawn
 * as a shortened, false arc.
 */
function designedPrimerHybridization(
  primer: AssemblyPrimerView,
  side: PrimerBindingSide,
): PrimerHybridizationOutput | null {
  const start = primer.bindingStart;
  const end = primer.bindingEnd;
  const annealed = annealedRegion(primer);
  if (start === null || end === null || start < 0 || end <= start) return null;
  if (annealed.length === 0 || annealed.length !== end - start) return null;
  const extension = primerExtension(primer);
  const footprint = topStrandFootprint(primer, side);
  const site: PrimerHybridizationSite = {
    start,
    end,
    strand: STRAND_BY_SIDE[side],
    annealedSequence: annealed,
    annealedLength: annealed.length,
    extensionSequence: extension,
    extensionLength: extension.length,
    footprint,
    tmCelsius: primer.tmCelsius,
    tmStatus: primer.tmCelsius === null ? "unknown" : "evaluated",
    mismatches: [],
    preferred: true,
  };
  return {
    primer: primer.sequence,
    length: primer.sequence.length,
    gcPercent: primer.gcPercent,
    sites: [site],
    preferredSiteMatched: true,
  };
}

/**
 * The template the pair was designed against.
 *
 * Primer design is planned from the row's own part (`wizardDrafts`), which is
 * the source region after orientation, and the Fragments tab receives the same
 * plan. The row's planned residues are therefore the template the published
 * footprint coordinates refer to; the amplicon is not needed and not used.
 */
function primerTemplateResidues(part: PlannedPart): string | null {
  return part.residues.length === 0 ? null : part.residues;
}

/** One side's drawable window: the template document and its hybridization. */
export interface PrimerBindingContext {
  readonly document: MoleculeDocument;
  readonly hybridization: PrimerHybridizationOutput;
}

/** The frame sentence the view shows above the window, per side. */
export function primerBindingFrameText(side: PrimerBindingSide): string {
  // The extension is unpaired and has no template coordinate, so the preview
  // draws only the annealed footprint on the template and names the extension
  // beside it. The side matches the top-strand reading order for each primer.
  return side === "reverse"
    ? "Reverse primer read on the template's top strand: the unpaired 5′ extension lies to the right of the 3′ annealing footprint; it has no template coordinate, so only the annealed footprint is drawn on the template."
    : "Forward primer read on the template's top strand: the unpaired 5′ extension lies to the left of the 3′ annealing footprint; it has no template coordinate, so only the annealed footprint is drawn on the template.";
}

/**
 * The named reason one primer has no base-level window, or null when it has one.
 *
 * This is the single-primer form the distinct binding inspector uses; the pair
 * form below keeps its own pair-level sentence first. The sentence is the
 * caller's only copy, so it states the published fact.
 */
export function primerBindingPrimerReason(
  part: PlannedPart | null,
  primer: AssemblyPrimerView,
  side: PrimerBindingSide,
): string | null {
  if (part === null)
    return "This row has no planned sequence yet, so there is no template to draw.";
  if (designedPrimerHybridization(primer, side) === null) {
    return "The science published no single-line binding footprint for this primer, so no base-level window is drawn.";
  }
  if (primerTemplateResidues(part) === null) {
    return "The planned row has no template residues, so the base-level window has nothing to draw.";
  }
  return null;
}

/**
 * The named reason one side has no base-level window, or null when it has one.
 * The sentence is the caller's only copy, so it states the published fact.
 */
export function primerBindingContextReason(
  part: PlannedPart | null,
  pair: AssemblyPrimerPairView | null,
  side: PrimerBindingSide,
): string | null {
  if (part === null)
    return "This row has no planned sequence yet, so there is no template to draw.";
  if (pair === null) return "No designed pair is attached to this row yet.";
  return primerBindingPrimerReason(part, pair[side], side);
}

/**
 * The drawable window for one published primer, or null with its named reason.
 *
 * `templateFeatures` is an optional view-only overlay already mapped into the
 * planned template's own coordinates and orientation; it never changes the
 * template residues or the published hybridization.
 */
export function primerBindingPrimerContext(
  part: PlannedPart | null,
  primer: AssemblyPrimerView,
  side: PrimerBindingSide,
  templateFeatures: readonly Feature[] = [],
): PrimerBindingContext | null {
  if (part === null) return null;
  const hybridization = designedPrimerHybridization(primer, side);
  if (hybridization === null) return null;
  const residues = primerTemplateResidues(part);
  if (residues === null) return null;
  return {
    document: moleculeDocumentFromDraft({
      documentId: `assembly-primer-template:${part.rowKey}:${side}`,
      name: `${part.name} · template`,
      molecule: "dna",
      topology: part.topology,
      residues,
      features: templateFeatures,
    }),
    hybridization,
  };
}

/** The drawable side, or null with `primerBindingContextReason` naming why not. */
export function primerBindingContext(
  part: PlannedPart | null,
  pair: AssemblyPrimerPairView | null,
  side: PrimerBindingSide,
): PrimerBindingContext | null {
  if (pair === null) return null;
  return primerBindingPrimerContext(part, pair[side], side);
}
