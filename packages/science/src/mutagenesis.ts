/**
 * Site-directed mutagenesis: mutagenic primer design and the edited product.
 *
 * `mutagenesis-primer-design` ports
 * `opengene.services.cloning.design_mutagenic_primer` (the QuikChange-style
 * forward/reverse pair centred on one codon substitution) and
 * `design_mutagenic_primers_multi` (one independent pair per mutation, all
 * designed against the original template). `mutagenesis-apply` ports
 * `opengene.services.pcr.mutagenize` as one simultaneous edit of codon-sized
 * rows, which is what `views/document.py:mutagenize` computes when every row
 * replaces exactly three bases.
 *
 * Honest limits of this slice:
 * - only codon-sized rows are applied. `_MutationRow` is an editable combo box,
 *   so the legacy dialog can send any length; `DocumentView.mutagenize` then
 *   deletes exactly three bases at each row's original position on the
 *   already-mutated string, which shifts every later row. That order-dependent
 *   splice is not a simultaneous edit and is refused by name instead of copied;
 * - the polymerase selector, the Q5 Advanced group (`Extension Tm`,
 *   `Primer conc.`), the transformation strain and "use a PCR product" have no
 *   reader outside the legacy dialog and change no result, so they are not
 *   parameters here;
 * - the kit selector only chooses a primer-length default. The residue edit is
 *   kit-independent in the legacy service, and the legacy `Mutagenesis.kit`
 *   field is a record of the choice, not an algorithm input;
 * - the legacy `tm()` 0.0 sentinel for an ambiguous span is never published: an
 *   ambiguous Tm is a named rejection.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  MutagenesisApplyOutput,
  MutagenesisApplyParameters,
  MutagenesisKit,
  MutagenesisMutation,
  MutagenesisPrimerDesignOutput,
  MutagenesisPrimerDesignParameters,
  MutagenesisPrimerPair,
} from "./operations.js";
import { PRIMER_TM_NA_MILLIMOLAR, PRIMER_TM_OLIGO_NANOMOLAR } from "./primer-binding-sites.js";
import { runMeltingTemperature } from "./thermo.js";

/** Legacy `design_mutagenic_primer` default `min_flank`. */
export const MUTAGENESIS_MIN_FLANK = 10;
/** Legacy `target_length` default for `site_directed` (Phusion/Pfu mid-length). */
export const MUTAGENESIS_SITE_DIRECTED_TARGET_LENGTH = 35;
/** Legacy `target_length` default for `q5` (shorter primers at a higher Tm). */
export const MUTAGENESIS_Q5_TARGET_LENGTH = 25;
/** Legacy clamp applied to an explicit `target_length`. */
export const MUTAGENESIS_TARGET_LENGTH_MIN = 25;
export const MUTAGENESIS_TARGET_LENGTH_MAX = 45;
/** A codon-sized row: the legacy document splice replaces exactly three bases. */
export const MUTAGENESIS_CODON_LENGTH = 3;

const ACGT_ONLY = /^[ACGT]+$/;

function requireDnaTemplate(inputs: readonly ScienceSequenceInput[], operation: string): string {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      `science.${operation}.input-count`,
      `Mutagenesis expects exactly one template input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const template = inputs[0];
  if (template === undefined) {
    throw new ScienceHandlerRejection(
      `science.${operation}.input-count`,
      "Mutagenesis expects exactly one template input",
      "$.inputs",
    );
  }
  if (template.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      `science.${operation}.unsupported-molecule`,
      `Mutagenesis requires a DNA template, received ${template.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  const residues = template.residues.toUpperCase();
  if (residues.length === 0) {
    throw new ScienceHandlerRejection(
      `science.${operation}.empty-template`,
      "Mutagenesis requires a non-empty DNA template",
      "$.inputs[0].residues",
    );
  }
  return residues;
}

function requireMutations(mutations: readonly MutagenesisMutation[], operation: string): void {
  if (mutations.length === 0) {
    throw new ScienceHandlerRejection(
      `science.${operation}.no-mutations`,
      "Mutagenesis requires at least one mutation row",
      "$.parameters.mutations",
    );
  }
}

/**
 * The legacy splice deletes exactly three bases per row, so a row whose new
 * bases are not a codon is an insertion or deletion whose later rows move under
 * the already-mutated string. That sequence of splices has no simultaneous
 * equivalent, so it is refused by name.
 */
function requireCodonRows(mutations: readonly MutagenesisMutation[], operation: string): void {
  mutations.forEach((mutation, index) => {
    if (mutation.bases.length !== MUTAGENESIS_CODON_LENGTH) {
      throw new ScienceHandlerRejection(
        `science.${operation}.non-codon-row`,
        `Mutation row ${String(index)} replaces three template bases with ${JSON.stringify(
          mutation.bases,
        )} (${String(
          mutation.bases.length,
        )} bases). The legacy document splice deletes exactly three bases per row and applies later rows at their original positions on the already-mutated string, so a non-codon row is order-dependent and is not reproduced`,
        `$.parameters.mutations[${String(index)}].bases`,
      );
    }
  });
}

function requirePositions(
  residues: string,
  mutations: readonly MutagenesisMutation[],
  operation: string,
): void {
  mutations.forEach((mutation, index) => {
    if (mutation.position < 0) {
      throw new ScienceHandlerRejection(
        `science.${operation}.negative-position`,
        `Mutation row ${String(index)} has position ${String(mutation.position)}; the template is 0-based and a negative index has no meaning`,
        `$.parameters.mutations[${String(index)}].position`,
      );
    }
    if (mutation.position + mutation.bases.length > residues.length) {
      throw new ScienceHandlerRejection(
        `science.${operation}.mutation-out-of-range`,
        `Mutation row ${String(index)} (position ${String(mutation.position)}, length ${String(
          mutation.bases.length,
        )}) exceeds the ${String(residues.length)}-base template`,
        `$.parameters.mutations[${String(index)}].position`,
      );
    }
  });
}

/** Legacy `sequence_ops.gc_content_pct`: literal G/C over the full length, 0-100. */
function gcPercent(sequence: string): number {
  let gc = 0;
  for (const base of sequence) {
    if (base === "G" || base === "C") {
      gc += 1;
    }
  }
  return (gc / sequence.length) * 100;
}

/**
 * The shared nearest-neighbour Tm at the primer conditions the legacy `tm()`
 * uses (DNA_NN4, Na 50 mM, oligo 250 nM, dnac2 0). A span containing a non-ACGT
 * symbol would be the legacy 0.0 sentinel, so it is refused before this call.
 */
function annealingTm(span: string): number {
  return runMeltingTemperature(
    {
      naMillimolar: PRIMER_TM_NA_MILLIMOLAR,
      oligoNanomolar: PRIMER_TM_OLIGO_NANOMOLAR,
    },
    [
      {
        kind: "sequence",
        molecule: "dna",
        topology: "linear",
        strandedness: "single",
        residues: span,
      },
    ],
  ).celsius;
}

/** Both template flanks must already hold the minimum primer flank. */
function requireAvailableFlanks(
  mutation: MutagenesisMutation,
  residues: string,
  minFlank: number,
  index: number,
  path: string,
): { readonly left: number; readonly right: number } {
  const left = mutation.position;
  const right = residues.length - (mutation.position + mutation.bases.length);
  // Reason: `mutation-out-of-range` is checked by the caller, so both flanks are
  // non-negative here; the two messages are the legacy ones, which name the side.
  if (left < minFlank) {
    throw new ScienceHandlerRejection(
      `science.mutagenesis-primer-design.flank-too-short`,
      `Mutation row ${String(index)} at position ${String(
        mutation.position,
      )} has only ${String(left)} bp of upstream template; need at least ${String(minFlank)} bp`,
      `${path}.position`,
    );
  }
  if (right < minFlank) {
    throw new ScienceHandlerRejection(
      `science.mutagenesis-primer-design.flank-too-short`,
      `Mutation row ${String(index)} at position ${String(
        mutation.position,
      )} has only ${String(right)} bp of downstream template; need at least ${String(minFlank)} bp`,
      `${path}.position`,
    );
  }
  return { left, right };
}

/**
 * Kit default, overridden by an explicit target length and then clamped to the
 * legacy 25-45 bp window. The kit default is a thermocycling choice: Q5 tolerates
 * shorter primers at a higher Tm, standard QuikChange (Phusion/Pfu) suits
 * mid-length primers.
 */
function primerTargetLength(parameters: MutagenesisPrimerDesignParameters): number {
  const kit: MutagenesisKit = parameters.kit ?? "site_directed";
  const requested =
    parameters.targetLength ??
    (kit === "q5" ? MUTAGENESIS_Q5_TARGET_LENGTH : MUTAGENESIS_SITE_DIRECTED_TARGET_LENGTH);
  return Math.max(
    MUTAGENESIS_TARGET_LENGTH_MIN,
    Math.min(MUTAGENESIS_TARGET_LENGTH_MAX, requested),
  );
}

/** The two flank widths inside the target window, or the named refusal. */
function flankWidths(
  available: { readonly left: number; readonly right: number },
  mutationLength: number,
  targetLength: number,
  minFlank: number,
  index: number,
  path: string,
): { readonly left: number; readonly right: number } {
  const half = Math.floor(targetLength / 2);
  const usableLeft = Math.min(available.left, half);
  const usableRight = Math.min(available.right, half);
  let left = Math.max(minFlank, Math.min(usableLeft, half - Math.floor(mutationLength / 2)));
  const right = Math.max(minFlank, Math.min(usableRight, targetLength - left - mutationLength));
  if (left + right + mutationLength > targetLength) {
    left = targetLength - right - mutationLength;
  }

  if (left < minFlank || right < minFlank || left > available.left || right > available.right) {
    throw new ScienceHandlerRejection(
      `science.mutagenesis-primer-design.flank-too-short`,
      `Cannot design a primer with ${String(minFlank)} bp flank for mutation row ${String(
        index,
      )}: need at least ${String(minFlank)} bp on each side of the mutation (available ${String(
        available.left,
      )} upstream, ${String(available.right)} downstream)`,
      path,
    );
  }
  return { left, right };
}

/** SnapGene reports the annealed-duplex Tm; a degenerate primer falls back to the template span. */
function tmSpanFor(
  forward: string,
  residues: string,
  mutation: MutagenesisMutation,
  flanks: { readonly left: number; readonly right: number },
): string {
  if (ACGT_ONLY.test(forward)) {
    return forward;
  }
  return residues.slice(
    mutation.position - flanks.left,
    mutation.position + mutation.bases.length + flanks.right,
  );
}

/** A Tm span that is not A/C/G/T would publish the legacy 0.0 sentinel, so it is refused. */
function requireConcreteTmSpan(tmSpan: string, index: number, path: string): void {
  if (!ACGT_ONLY.test(tmSpan)) {
    throw new ScienceHandlerRejection(
      `science.mutagenesis-primer-design.ambiguous-tm`,
      `Mutation row ${String(index)} anneals over ${JSON.stringify(
        tmSpan,
      )}, which is not A/C/G/T; the legacy tm() would return its 0.0 sentinel, so no Tm is published`,
      path,
    );
  }
}

function designPair(
  residues: string,
  mutation: MutagenesisMutation,
  parameters: MutagenesisPrimerDesignParameters,
  index: number,
): MutagenesisPrimerPair {
  const path = `$.parameters.mutations[${String(index)}]`;
  const minFlank = parameters.minFlank ?? MUTAGENESIS_MIN_FLANK;

  const mutatedBases = mutation.bases.toUpperCase();
  const mutationLength = mutatedBases.length;
  const available = requireAvailableFlanks(mutation, residues, minFlank, index, path);
  const targetLength = primerTargetLength(parameters);
  const flanks = flankWidths(available, mutationLength, targetLength, minFlank, index, path);

  const forward =
    residues.slice(mutation.position - flanks.left, mutation.position) +
    mutatedBases +
    residues.slice(
      mutation.position + mutationLength,
      mutation.position + mutationLength + flanks.right,
    );

  const tmSpan = tmSpanFor(forward, residues, mutation, flanks);
  requireConcreteTmSpan(tmSpan, index, path);

  return {
    forward,
    reverse: reverseComplement(forward),
    mutationOffset: flanks.left,
    tmCelsius: annealingTm(tmSpan),
    gcPercent: gcPercent(forward),
  };
}

/**
 * Handler for `mutagenesis-primer-design`: one independent pair per mutation,
 * designed against the original template in request order.
 */
export function runMutagenesisPrimerDesign(
  parameters: MutagenesisPrimerDesignParameters,
  inputs: readonly ScienceSequenceInput[],
): MutagenesisPrimerDesignOutput {
  const residues = requireDnaTemplate(inputs, "mutagenesis-primer-design");
  requireMutations(parameters.mutations, "mutagenesis-primer-design");
  requireCodonRows(parameters.mutations, "mutagenesis-primer-design");
  requirePositions(residues, parameters.mutations, "mutagenesis-primer-design");

  const pairs = parameters.mutations.map((mutation, index) =>
    designPair(residues, mutation, parameters, index),
  );
  return { pairs };
}

/**
 * Handler for `mutagenesis-apply`: one simultaneous codon substitution per row.
 *
 * With every row three bases long the edit does not change the template length,
 * so applying the rows left to right on the original coordinates is the same
 * string as the legacy sequential splice in `views/document.py`, and the result
 * does not depend on row order. Overlapping rows have no single simultaneous
 * reading, so they are refused rather than ordered.
 */
export function runMutagenesisApply(
  parameters: MutagenesisApplyParameters,
  inputs: readonly ScienceSequenceInput[],
): MutagenesisApplyOutput {
  const operation = "mutagenesis-apply";
  const residues = requireDnaTemplate(inputs, operation);
  requireMutations(parameters.mutations, operation);
  requireCodonRows(parameters.mutations, operation);
  requirePositions(residues, parameters.mutations, operation);

  const ordered = [...parameters.mutations].sort((left, right) => left.position - right.position);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous === undefined || current === undefined) continue;
    if (current.position < previous.position + MUTAGENESIS_CODON_LENGTH) {
      throw new ScienceHandlerRejection(
        `science.${operation}.overlapping-rows`,
        `Mutation rows at positions ${String(previous.position)} and ${String(
          current.position,
        )} overlap; two simultaneous edits cannot share template bases, and the legacy sequential splice would read the second row off the already-mutated string`,
        "$.parameters.mutations",
      );
    }
  }

  let product = "";
  let cursor = 0;
  for (const mutation of ordered) {
    product += residues.slice(cursor, mutation.position);
    product += mutation.bases.toUpperCase();
    cursor = mutation.position + MUTAGENESIS_CODON_LENGTH;
  }
  product += residues.slice(cursor);

  const rows = ordered.length;
  return {
    residues: product,
    length: product.length,
    inserted: rows * MUTAGENESIS_CODON_LENGTH,
    deleted: rows * MUTAGENESIS_CODON_LENGTH,
  };
}
