/**
 * PCR handlers: amplification, overlap extension and inverse PCR.
 *
 * The semantics mirror the legacy `opengene.services.pcr` wrappers and its
 * `pydna.amplify.pcr` oracle: a product exists only when the primer pair gives
 * exactly one amplicon; otherwise the request is rejected with a named
 * diagnostic instead of an empty or guessed product.
 *
 * Annealing is exact over the primer's 3' end: the longest 3'-terminal region of
 * each primer that occurs on its template strand is the annealing footprint, and
 * the 5' bases that do not occur are a non-annealing tail. The legacy oracle
 * requires a 13-base 3' annealing footprint, so an annealing region shorter than
 * that is refused by name. A tail is kept in the product: the forward tail as
 * written, the reverse tail as its reverse complement at the product's 3' end.
 * The model has no mismatch tolerance and no primer thermodynamics: a base
 * difference inside the annealing footprint prevents that footprint from being
 * found at all.
 *
 * The 3'-anchored search itself is `findPrimerAnnealingSites` in
 * `primer-annealing.ts`, shared with the Add Primer analysis. This module keeps
 * the PCR-specific reduction: the globally longest suffix wins and its
 * occurrences are the binding positions.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { occurrences, reverseComplement, sliceRegion } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  DnaEnd,
  InversePcrParameters,
  OverlapExtensionParameters,
  PcrAmplificationParameters,
  PcrAnnealing,
  PcrOutput,
  PcrParameters,
  PcrPolymeraseEnds,
  PcrPrimerAnnealing,
} from "./operations.js";
import { findPrimerAnnealingSites } from "./primer-annealing.js";

/** pydna's default `limit`: minimum annealing footprint of one primer. */
export const MINIMUM_ANNEALING_BASES = 13;

/**
 * A polymerase the operation can apply to a product. Only the non-templated 3'
 * addition is modelled; `threePrimeAddition: ""` is a blunt end, which is what
 * the proofreading enzymes leave when no extra base is added.
 */
export interface PcrPolymerase {
  readonly id: string;
  readonly name: string;
  /**
   * The base appended to each product strand's 3' end, read 5' to 3' on the
   * protruding strand, or "" when the end stays blunt.
   */
  readonly threePrimeAddition: string;
}

/** The polymerase set this operation supports; `taq` is the A-overhang one. */
export const PCR_POLYMERASES: readonly PcrPolymerase[] = [
  { id: "taq", name: "Taq", threePrimeAddition: "A" },
  { id: "pfu", name: "Pfu", threePrimeAddition: "" },
  { id: "phusion", name: "Phusion", threePrimeAddition: "" },
  { id: "q5", name: "Q5", threePrimeAddition: "" },
];

function requirePolymerase(id: string): PcrPolymerase {
  const polymerase = PCR_POLYMERASES.find((entry) => entry.id === id);
  if (polymerase === undefined) {
    throw new ScienceHandlerRejection(
      "science.pcr.unsupported-polymerase",
      `The polymerase ${JSON.stringify(id)} is not supported; this operation offers ${PCR_POLYMERASES.map(
        (entry) => `${entry.name} (${entry.id})`,
      ).join(", ")}`,
      "$.parameters.polymerase",
    );
  }
  return polymerase;
}

function polymeraseEnds(polymerase: PcrPolymerase): PcrPolymeraseEnds {
  const end: DnaEnd =
    polymerase.threePrimeAddition === ""
      ? { kind: "blunt", sequence: "" }
      : { kind: "3'", sequence: polymerase.threePrimeAddition };
  return {
    id: polymerase.id,
    name: polymerase.name,
    left: end,
    right: end,
  };
}

function requireDnaTemplate(inputs: readonly ScienceSequenceInput[]): ScienceSequenceInput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.pcr.template-count",
      `PCR expects exactly one template input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const template = inputs[0];
  if (template === undefined) {
    throw new ScienceHandlerRejection(
      "science.pcr.template-count",
      "PCR expects exactly one template input",
      "$.inputs",
    );
  }
  if (template.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      "science.pcr.unsupported-molecule",
      `PCR requires a DNA template, received ${template.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  return template;
}

function requirePrimerLength(primer: string, label: string): void {
  if (primer.length < MINIMUM_ANNEALING_BASES) {
    throw new ScienceHandlerRejection(
      "science.pcr.primer-too-short",
      `${label} is ${String(primer.length)} bases; the legacy oracle requires at least ${String(MINIMUM_ANNEALING_BASES)} annealing bases`,
      "$.parameters",
    );
  }
}

interface PrimerPair {
  readonly forwardPrimer: string;
  readonly reversePrimer: string;
}

/**
 * Where one primer's 3'-terminal region anneals. `footprintLength` is the
 * annealing region and `tailLength` the 5' bases that do not anneal. Every
 * position is a 0-based start on the template top strand in the stamp strand's
 * orientation; the reverse primer is searched as its reverse complement.
 */
interface PrimerSite {
  readonly footprintLength: number;
  readonly tailLength: number;
  readonly positions: readonly number[];
}

/**
 * The longest 3'-terminal region of `primer` that occurs on its template strand,
 * as the shared matcher reports it. PCR keeps the pydna rule the matcher does not
 * impose: only the globally longest suffix qualifies, and every site reporting
 * that length is one occurrence of the footprint. A region shorter than the
 * legacy 13-base limit never qualifies, so it is not a tail but a failed
 * annealing.
 */
function anchoredSite(
  primer: string,
  template: string,
  circular: boolean,
  strand: 1 | -1,
): PrimerSite | null {
  const sites = findPrimerAnnealingSites({
    primer,
    template,
    topology: circular ? "circular" : "linear",
    strands: strand === 1 ? "forward" : "reverse",
    minimumAnnealedBases: MINIMUM_ANNEALING_BASES,
    matchMode: "exact",
  });
  const footprintLength = sites.reduce(
    (longest, site) => Math.max(longest, site.annealedLength),
    0,
  );
  if (footprintLength === 0) {
    return null;
  }
  return {
    footprintLength,
    tailLength: primer.length - footprintLength,
    positions: sites
      .filter((site) => site.annealedLength === footprintLength)
      .map((site) => site.start),
  };
}

interface Amplicon {
  readonly product: string;
  readonly forward: PcrPrimerAnnealing;
  readonly reverse: PcrPrimerAnnealing;
}

interface Amplification {
  readonly amplicons: readonly Amplicon[];
  readonly forwardSite: PrimerSite | null;
  readonly reverseSite: PrimerSite | null;
}

function primerAnnealing(
  primer: string,
  site: PrimerSite,
  position: number,
  size: number,
  circular: boolean,
): PcrPrimerAnnealing {
  const rawEnd = position + site.footprintLength;
  return {
    primerLength: primer.length,
    annealedLength: site.footprintLength,
    tailLength: site.tailLength,
    bindingStart: position,
    bindingEnd: circular && rawEnd > size ? rawEnd - size : rawEnd,
  };
}

/**
 * All distinct amplicons the primer pair can form. The legacy oracle refuses a
 * reaction unless exactly one product forms, so the caller keeps the whole set.
 * A tail is carried through verbatim: the forward primer's whole sequence opens
 * the product and the reverse primer's whole reverse complement closes it.
 */
/** Everything one primer-pair placement reads: the template and both resolved sites. */
interface AmpliconContext {
  readonly template: string;
  readonly circular: boolean;
  readonly size: number;
  readonly forwardPrimer: string;
  readonly reversePrimer: string;
  readonly forwardTail: string;
  readonly reverseTail: string;
  readonly forwardSite: PrimerSite;
  readonly reverseSite: PrimerSite;
}

/** The product this placement would form, or `null` when the sites do not span one. */
function ampliconAt(
  context: AmpliconContext,
  start: number,
  bindingStart: number,
): Amplicon | null {
  const { circular, size, template } = context;
  const forwardLength = context.forwardSite.footprintLength;
  const reverseLength = context.reverseSite.footprintLength;
  const reverseStart =
    circular && bindingStart + reverseLength <= start ? bindingStart + size : bindingStart;
  if (reverseStart < start + forwardLength) {
    return null;
  }
  const span = reverseStart + reverseLength - start;
  if (span < 1 || (circular && span > size)) {
    return null;
  }
  const core = sliceRegion(template, start, span, circular);
  return {
    product: context.forwardTail + core + context.reverseTail,
    forward: primerAnnealing(context.forwardPrimer, context.forwardSite, start, size, circular),
    reverse: primerAnnealing(
      context.reversePrimer,
      context.reverseSite,
      bindingStart,
      size,
      circular,
    ),
  };
}

/**
 * All distinct amplicons the primer pair can form. The legacy oracle refuses a
 * reaction unless exactly one product forms, so the caller keeps the whole set.
 * A tail is carried through verbatim: the forward primer's whole sequence opens
 * the product and the reverse primer's whole reverse complement closes it.
 */
function amplificationSites(template: string, pair: PrimerPair, circular: boolean): Amplification {
  const forwardPrimer = pair.forwardPrimer.toUpperCase();
  const reversePrimer = pair.reversePrimer.toUpperCase();
  const size = template.length;
  const forwardSite = anchoredSite(forwardPrimer, template, circular, 1);
  const reverseSite = anchoredSite(reversePrimer, template, circular, -1);
  if (forwardSite === null || reverseSite === null) {
    return { amplicons: [], forwardSite, reverseSite };
  }

  const context: AmpliconContext = {
    template,
    circular,
    size,
    forwardPrimer,
    reversePrimer,
    forwardTail: forwardPrimer.slice(0, forwardSite.tailLength),
    reverseTail: reverseComplement(reversePrimer.slice(0, reverseSite.tailLength)),
    forwardSite,
    reverseSite,
  };
  const products = new Map<string, Amplicon>();
  for (const start of forwardSite.positions) {
    for (const bindingStart of reverseSite.positions) {
      const amplicon = ampliconAt(context, start, bindingStart);
      if (amplicon !== null && !products.has(amplicon.product)) {
        products.set(amplicon.product, amplicon);
      }
    }
  }
  return {
    amplicons: [...products.values()],
    forwardSite,
    reverseSite,
  };
}

/** The published output for the one amplicon a valid reaction forms. */
function singleAmpliconOutput(amplicon: Amplicon): PcrOutput {
  const output: PcrOutput = { product: amplicon.product, length: amplicon.product.length };
  if (amplicon.forward.tailLength > 0 || amplicon.reverse.tailLength > 0) {
    const annealing: PcrAnnealing = { forward: amplicon.forward, reverse: amplicon.reverse };
    return { ...output, annealing };
  }
  return output;
}

/** A forward primer that anneals only as its reverse complement is a reversed request. */
function requireForwardSite(
  site: PrimerSite | null,
  template: string,
  forwardPrimer: string,
): void {
  if (site !== null) {
    return;
  }
  if (occurrences(template, reverseComplement(forwardPrimer.toUpperCase())).length > 0) {
    throw new ScienceHandlerRejection(
      "science.pcr.primer-orientation-mismatch",
      "The forward primer matches the template only as its reverse complement; the primer orientation is reversed",
      "$.parameters.forwardPrimer",
    );
  }
  throw new ScienceHandlerRejection(
    "science.pcr.forward-primer-not-annealed",
    "The forward primer has no exact binding site on the template top strand",
    "$.parameters.forwardPrimer",
  );
}

/** A reverse primer that anneals only in its forward orientation is a reversed request. */
function requireReverseSite(
  site: PrimerSite | null,
  template: string,
  reversePrimer: string,
): void {
  if (site !== null) {
    return;
  }
  if (occurrences(template, reversePrimer.toUpperCase()).length > 0) {
    throw new ScienceHandlerRejection(
      "science.pcr.primer-orientation-mismatch",
      "The reverse primer matches the template only in its forward orientation; the primer orientation is reversed",
      "$.parameters.reversePrimer",
    );
  }
  throw new ScienceHandlerRejection(
    "science.pcr.reverse-primer-not-annealed",
    "The reverse primer has no exact binding site on the template bottom strand",
    "$.parameters.reversePrimer",
  );
}

function amplification(template: string, pair: PrimerPair, circular: boolean): PcrOutput {
  requirePrimerLength(pair.forwardPrimer, "forward primer");
  requirePrimerLength(pair.reversePrimer, "reverse primer");

  const { amplicons, forwardSite, reverseSite } = amplificationSites(template, pair, circular);
  const only = amplicons[0];
  if (only !== undefined) {
    if (amplicons.length > 1) {
      throw new ScienceHandlerRejection(
        "science.pcr.ambiguous-product",
        `Primer pair produced ${String(amplicons.length)} distinct amplicons; the legacy oracle requires a unique product`,
        "$.parameters",
      );
    }
    return singleAmpliconOutput(only);
  }

  requireForwardSite(forwardSite, template, pair.forwardPrimer);
  requireReverseSite(reverseSite, template, pair.reversePrimer);
  throw new ScienceHandlerRejection(
    "science.pcr.amplicon-out-of-range",
    circular
      ? "No primer pair spans at most one full template turn"
      : "The primer binding sites are out of order or do not span a positive template region",
    "$.parameters",
  );
}

export function runPcrAmplification(
  parameters: PcrAmplificationParameters,
  inputs: readonly ScienceSequenceInput[],
): PcrOutput {
  const polymerase =
    parameters.polymerase === undefined ? null : requirePolymerase(parameters.polymerase);
  const template = requireDnaTemplate(inputs);
  const output = amplification(template.residues, parameters, parameters.circular);
  return polymerase === null ? output : { ...output, polymerase: polymeraseEnds(polymerase) };
}

export function runOverlapExtension(
  parameters: OverlapExtensionParameters,
  inputs: readonly ScienceSequenceInput[],
): PcrOutput {
  if (inputs.length !== parameters.fragments.length) {
    throw new ScienceHandlerRejection(
      "science.pcr.fragment-count-mismatch",
      `Overlap extension declares ${String(parameters.fragments.length)} fragments but received ${String(inputs.length)} template inputs`,
      "$.inputs",
    );
  }

  const products: string[] = [];
  parameters.fragments.forEach((fragment: PcrParameters, index: number) => {
    const template = inputs[index];
    if (template === undefined) {
      throw new ScienceHandlerRejection(
        "science.pcr.fragment-count-mismatch",
        `No template input at fragment ${String(index)}`,
        "$.inputs",
      );
    }
    if (template.molecule !== "dna") {
      throw new ScienceHandlerRejection(
        "science.pcr.unsupported-molecule",
        `Fragment ${String(index)} requires a DNA template, received ${template.molecule}`,
        `$.inputs[${String(index)}].molecule`,
      );
    }
    products.push(amplification(template.residues, fragment, fragment.circular).product);
  });

  const first = products[0];
  if (first === undefined) {
    throw new ScienceHandlerRejection(
      "science.pcr.fragment-count-mismatch",
      "Overlap extension requires at least one fragment",
      "$.parameters.fragments",
    );
  }

  // Legacy definition: fuse each next product at the longest exact terminal
  // overlap; a zero-length overlap is a plain concatenation.
  let result = first;
  for (const product of products.slice(1)) {
    const maximum = Math.min(result.length, product.length);
    let overlap = 0;
    for (let length = maximum; length > 0; length -= 1) {
      if (result.endsWith(product.slice(0, length))) {
        overlap = length;
        break;
      }
    }
    result += product.slice(overlap);
  }
  return { product: result, length: result.length };
}

export function runInversePcr(
  parameters: InversePcrParameters,
  inputs: readonly ScienceSequenceInput[],
): PcrOutput {
  const template = requireDnaTemplate(inputs);
  if (template.topology !== "circular") {
    throw new ScienceHandlerRejection(
      "science.pcr.template-not-circular",
      `Inverse PCR requires a circular template, received ${template.topology}`,
      "$.inputs[0].topology",
    );
  }
  return amplification(template.residues, { ...parameters }, true);
}
