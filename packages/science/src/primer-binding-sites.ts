/**
 * Primer binding-site mapping: exact, IUPAC-aware matching on both strands.
 *
 * This is the value-only counterpart of `opengene.services.primers.binding_sites`
 * without primer3. The legacy service is a two-strand `sequence_ops.iupac_find`
 * scan; the same semantics are reproduced here:
 * - the primer is the IUPAC pattern and the template is treated as plain bases;
 * - both strands are scanned, top first then bottom, and the reverse strand is
 *   skipped for a palindromic primer because its sites duplicate the top ones;
 * - sites are stable-sorted by `start`, so equal starts keep top before bottom.
 *
 * Differences from the legacy wrapper are explicit:
 * - empty, non-DNA and too-long primers are named rejections instead of an
 *   empty list or a silently literal character match;
 * - a circular template reports origin-spanning sites, which the legacy linear
 *   `iupac_find` cannot see;
 * - a primer whose Tm the nearest-neighbour model cannot evaluate (an IUPAC
 *   ambiguity code or fewer than two bases) reports `tm: null` instead of the
 *   legacy `0.0` sentinel.
 *
 * There is deliberately no mismatch-tolerant search. Primer-pair design still
 * needs primer3 and is not implemented; hairpin, homodimer and heterodimer
 * thermodynamics live in `oligo-structure.ts` and import no primer3.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { iupacOccurrences, reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  PrimerBindingSite,
  PrimerBindingSiteParameters,
  PrimerBindingSitesOutput,
} from "./operations.js";
import { runMeltingTemperature } from "./thermo.js";

/** The primer Tm assumptions used by legacy `services.tm.tm` and SnapGene. */
export const PRIMER_TM_NA_MILLIMOLAR = 50;
export const PRIMER_TM_OLIGO_NANOMOLAR = 250;

const IUPAC_DNA = /^[ACGTRYSWKMBDHVN]+$/;
const CONCRETE_DNA = /^[ACGT]+$/;

interface BindingSpan {
  readonly start: number;
  readonly end: number;
}

function requireTemplate(inputs: readonly ScienceSequenceInput[]): ScienceSequenceInput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.primer-binding-sites.input-count",
      `Primer binding-site mapping expects exactly one template input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const template = inputs[0];
  if (template === undefined) {
    throw new ScienceHandlerRejection(
      "science.primer-binding-sites.input-count",
      "Primer binding-site mapping expects exactly one template input",
      "$.inputs",
    );
  }
  if (template.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      "science.primer-binding-sites.unsupported-molecule",
      `Primer binding-site mapping requires a DNA template, received ${template.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  return template;
}

function requirePrimer(raw: string, templateLength: number): string {
  if (raw.length === 0) {
    throw new ScienceHandlerRejection(
      "science.primer-binding-sites.empty-primer",
      "Primer binding-site mapping requires a non-empty primer",
      "$.parameters.primer",
    );
  }
  const primer = raw.toUpperCase();
  if (!IUPAC_DNA.test(primer)) {
    throw new ScienceHandlerRejection(
      "science.primer-binding-sites.non-dna-primer",
      `Primer ${JSON.stringify(raw)} contains a non-DNA character; only A, C, G, T and the IUPAC ambiguity codes are accepted`,
      "$.parameters.primer",
    );
  }
  if (primer.length > templateLength) {
    throw new ScienceHandlerRejection(
      "science.primer-binding-sites.primer-longer-than-template",
      `Primer is ${String(primer.length)} bases but the template is ${String(templateLength)} bases`,
      "$.parameters.primer",
    );
  }
  return primer;
}

/**
 * Every half-open span where `pattern` matches the template.
 *
 * A linear template uses plain 0-based coordinates. A circular span stays in
 * `[0, size]`: `end < start` means the site crosses the origin (the core
 * `splitCircularRange` convention), and a primer as long as the template is the
 * single full-circle span `[0, size)`.
 */
function bindingSpans(
  template: string,
  pattern: string,
  circular: boolean,
): readonly BindingSpan[] {
  const size = template.length;
  const length = pattern.length;
  if (length === 0) {
    return [];
  }
  if (!circular) {
    return iupacOccurrences(template, pattern).map((start) => ({
      start,
      end: start + length,
    }));
  }
  if (length === size) {
    return iupacOccurrences(template, pattern).length === 0 ? [] : [{ start: 0, end: size }];
  }
  const extended = template + template.slice(0, length - 1);
  return iupacOccurrences(extended, pattern)
    .filter((start) => start < size)
    .map((start) => ({
      start,
      end: start + length <= size ? start + length : start + length - size,
    }));
}

/** Legacy `sequence_ops.gc_content_pct`: literal G/C over the full primer length. */
function gcPercent(primer: string): number {
  let gc = 0;
  for (const base of primer) {
    if (base === "G" || base === "C") {
      gc += 1;
    }
  }
  return (gc / primer.length) * 100;
}

/**
 * The nearest-neighbour Tm, or `null` when the existing model cannot evaluate
 * the primer. `services.tm.tm` returns `0.0` in that case; the science Tm
 * contract already refuses that sentinel, so this operation does not publish it.
 */
function primerTm(primer: string): number | null {
  if (primer.length < 2 || !CONCRETE_DNA.test(primer)) {
    return null;
  }
  const { celsius } = runMeltingTemperature(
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
        residues: primer,
      },
    ],
  );
  return celsius;
}

export function runPrimerBindingSites(
  parameters: PrimerBindingSiteParameters,
  inputs: readonly ScienceSequenceInput[],
): PrimerBindingSitesOutput {
  const template = requireTemplate(inputs);
  const primer = requirePrimer(parameters.primer, template.residues.length);
  const circular = template.topology === "circular";
  const melting = primerTm(primer);
  const gc = gcPercent(primer);
  const reverse = reverseComplement(primer);

  const sites: PrimerBindingSite[] = [
    ...bindingSpans(template.residues, primer, circular).map((span) => ({
      ...span,
      strand: 1 as const,
      sequence: primer,
      gcPercent: gc,
      tm: melting,
    })),
  ];
  if (reverse !== primer) {
    sites.push(
      ...bindingSpans(template.residues, reverse, circular).map((span) => ({
        ...span,
        strand: -1 as const,
        sequence: reverse,
        gcPercent: gc,
        tm: melting,
      })),
    );
  }
  sites.sort((left, right) => left.start - right.start);
  return { sites };
}
