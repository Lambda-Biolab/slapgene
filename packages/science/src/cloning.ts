/**
 * Restriction digest and ligation handlers.
 *
 * Semantics, and why they differ from the legacy wrappers:
 * - `cloning-digest` mirrors `opengene.services.restriction` for cut positions
 *   and fragment ordering, and adds the cohesive-end model that the legacy
 *   `cloning.digest` reports only as a bare sticky string. An end is declared as
 *   the strand that protrudes and its 5'->3' sequence, derived from the enzyme's
 *   top and bottom nicks.
 * - `cloning-ligation` mirrors `opengene.services.cloning.ligate` for the
 *   product (the ordered concatenation of the declared fragment residues) and
 *   adds the junction compatibility rule that legacy only applies for named
 *   enzymes in `ligate_multi`. An incompatible junction is a named rejection,
 *   never an empty product.
 *
 * No algorithm here reads a document, the filesystem, Electron or a DOM.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { reverseComplement, sliceRegion } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  CloningDigestOutput,
  DigestFragment,
  DnaEnd,
  DnaEndKind,
  LigationOutput,
  LigationParameters,
  RestrictionDigestParameters,
} from "./operations.js";
import { digestFragments, findSites, geometryOf, type RestrictionGeometry } from "./restriction.js";

const BLUNT_END: DnaEnd = { kind: "blunt", sequence: "" };

/**
 * Describe one fragment end for a diagnostic. A blunt end has no overhang to
 * print, so it is named by kind alone; a cohesive end carries the protrusion
 * sequence the user would see on the left-hand fragment.
 */
function describeEnd(end: DnaEnd): string {
  const kind: DnaEndKind = end.kind;
  return kind === "blunt" ? "blunt" : `${kind} ${end.sequence}`;
}

/**
 * The two fragment ends produced by one cut: the right end of the fragment that
 * ends there and the left end of the fragment that starts there. Both sides have
 * the same overhang kind; their sequences are reverse complements of each other.
 */
export function endsAt(
  geometry: RestrictionGeometry,
  residues: string,
  circular: boolean,
): { readonly right: DnaEnd; readonly left: DnaEnd } {
  const { top, bottom } = geometry;
  if (top === bottom) {
    return { right: BLUNT_END, left: BLUNT_END };
  }
  if (top < bottom) {
    const overhang = sliceRegion(residues, top, bottom - top, circular);
    return {
      right: { kind: "5'", sequence: reverseComplement(overhang) },
      left: { kind: "5'", sequence: overhang },
    };
  }
  const overhang = sliceRegion(residues, bottom, top - bottom, circular);
  return {
    right: { kind: "3'", sequence: overhang },
    left: { kind: "3'", sequence: reverseComplement(overhang) },
  };
}

/** The single DNA template a digest reads, with its cleaned residues and topology. */
function requireDigestTemplate(inputs: readonly ScienceSequenceInput[]): {
  readonly residues: string;
  readonly size: number;
  readonly topology: "linear" | "circular";
  readonly circular: boolean;
} {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.digest.template-count",
      `Digest expects exactly one template input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const template = inputs[0];
  if (template === undefined) {
    throw new ScienceHandlerRejection(
      "science.digest.template-count",
      "Digest expects exactly one template input",
      "$.inputs",
    );
  }
  if (template.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      "science.digest.unsupported-molecule",
      `Digest requires a DNA template, received ${template.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  const residues = template.residues.toUpperCase();
  const size = residues.length;
  if (size === 0) {
    throw new ScienceHandlerRejection(
      "science.digest.empty-template",
      "Digest requires a non-empty template",
      "$.inputs[0].residues",
    );
  }
  const topology = template.topology === "circular" ? "circular" : "linear";
  return { residues, size, topology, circular: topology === "circular" };
}

interface CutEnds {
  readonly right: DnaEnd;
  readonly left: DnaEnd;
  readonly enzyme: string;
}

/** A linear template cannot hold a cut outside its span. */
function requireCutInsideTemplate(
  site: { readonly enzyme: string; readonly position: number },
  geometry: RestrictionGeometry,
  size: number,
): void {
  if (geometry.top < 0 || geometry.top > size || geometry.bottom < 0 || geometry.bottom > size) {
    throw new ScienceHandlerRejection(
      "science.digest.cut-out-of-range",
      `The ${site.enzyme} cut at ${String(site.position)} falls outside a linear template of ${String(size)} bases`,
      "$.parameters.enzymes",
    );
  }
}

/** Two enzymes may share a cut only when they leave the same ends there. */
function requireUnambiguousCut(
  existing: CutEnds,
  site: { readonly enzyme: string },
  ends: { readonly right: DnaEnd; readonly left: DnaEnd },
  cut: number,
): void {
  if (existing.right.kind !== ends.right.kind || existing.right.sequence !== ends.right.sequence) {
    throw new ScienceHandlerRejection(
      "science.digest.ambiguous-cut",
      `Two enzymes cut at position ${String(cut)} with different ends: ${existing.enzyme} (${describeEnd(existing.left)}) and ${site.enzyme} (${describeEnd(ends.left)})`,
      "$.parameters.enzymes",
    );
  }
}

/** The ends at every distinct cut, keyed by cut position. */
function collectCutEnds(
  residues: string,
  size: number,
  circular: boolean,
  enzymes: RestrictionDigestParameters["enzymes"],
  sites: ReturnType<typeof findSites>,
): ReadonlyMap<number, CutEnds> {
  const enzymesByName = new Map(enzymes.map((enzyme) => [enzyme.name, enzyme]));
  const endsByCut = new Map<number, CutEnds>();
  for (const site of sites) {
    const enzyme = enzymesByName.get(site.enzyme);
    if (enzyme === undefined) {
      continue;
    }
    const geometry = geometryOf(site, enzyme);
    if (!circular) {
      requireCutInsideTemplate(site, geometry, size);
    }
    const ends = endsAt(geometry, residues, circular);
    const existing = endsByCut.get(site.cut);
    if (existing !== undefined) {
      requireUnambiguousCut(existing, site, ends, site.cut);
      continue;
    }
    endsByCut.set(site.cut, { ...ends, enzyme: site.enzyme });
  }
  return endsByCut;
}

/** The left end at a cut, or a blunt end when no enzyme cut there. */
function leftEndAt(cut: number, endsByCut: ReadonlyMap<number, CutEnds>): DnaEnd {
  return endsByCut.get(cut)?.left ?? BLUNT_END;
}

/** The right end at a cut, or a blunt end when no enzyme cut there. */
function rightEndAt(cut: number, endsByCut: ReadonlyMap<number, CutEnds>): DnaEnd {
  return endsByCut.get(cut)?.right ?? BLUNT_END;
}

/** The two fragment ends for one span: a circle reads both, a line skips the outer ones. */
function digestFragmentEnds(
  start: number,
  end: number,
  size: number,
  circular: boolean,
  endsByCut: ReadonlyMap<number, CutEnds>,
): { readonly leftEnd: DnaEnd; readonly rightEnd: DnaEnd } {
  if (circular) {
    return { leftEnd: leftEndAt(start, endsByCut), rightEnd: rightEndAt(end, endsByCut) };
  }
  return {
    leftEnd: start === 0 ? BLUNT_END : leftEndAt(start, endsByCut),
    rightEnd: end === size ? BLUNT_END : rightEndAt(end, endsByCut),
  };
}

function digestOutputFragments(
  residues: string,
  size: number,
  circular: boolean,
  uniqueCuts: readonly number[],
  endsByCut: ReadonlyMap<number, CutEnds>,
): DigestFragment[] {
  return digestFragments(size, uniqueCuts, circular ? "circular" : "linear").map((fragment) => ({
    start: fragment.start,
    end: fragment.end,
    length: fragment.length,
    residues: sliceRegion(residues, fragment.start, fragment.length, circular),
    ...digestFragmentEnds(fragment.start, fragment.end, size, circular, endsByCut),
  }));
}

export function runCloningDigest(
  parameters: RestrictionDigestParameters,
  inputs: readonly ScienceSequenceInput[],
): CloningDigestOutput {
  const { residues, size, topology, circular } = requireDigestTemplate(inputs);

  const sites = findSites(residues, parameters.enzymes);
  const endsByCut = collectCutEnds(residues, size, circular, parameters.enzymes, sites);
  const cuts = [...sites];
  const uniqueCuts = [...new Set(cuts.map((site) => site.cut))].sort((left, right) => left - right);
  const fragments = digestOutputFragments(residues, size, circular, uniqueCuts, endsByCut);

  return {
    topology,
    cuts: cuts.map((site) => ({
      enzyme: site.enzyme,
      position: site.position,
      strand: site.strand,
      cut: site.cut,
    })),
    fragments,
  };
}

/** Two cohesive ends ligate when both are the same kind and reverse complements. */
export function endsCompatible(right: DnaEnd, left: DnaEnd): boolean {
  return right.kind === left.kind && reverseComplement(right.sequence) === left.sequence;
}

/**
 * Reporting-only metadata for one junction of a ligation.
 *
 * This carries facts the compatibility check already established; it computes no
 * chemistry. It is not a compatibility verdict and never attributes an enzyme:
 * it names the two prepared ends the join united and where the join sits.
 */
export type LigationJunctionMetadata = {
  /** The right end of the fragment left of this join, exactly as prepared. */
  readonly leftEnd: DnaEnd;
  /** The left end of the fragment right of this join, exactly as prepared. */
  readonly rightEnd: DnaEnd;
  /** True only for the explicit circular closing join (last fragment back to first). */
  readonly closing: boolean;
  /**
   * The measured product offset of this join, or null for the closing join,
   * which the operation validates but does not publish an offset for.
   */
  readonly offset: number | null;
};

/**
 * Run `cloning-ligation` and report, alongside the serialized output, the
 * prepared-end metadata of every junction the successful compatibility check
 * validated.
 *
 * The junction metadata is collected *inside* the same loop that validates each
 * join, so the reported ends are exactly the pair the check authority united;
 * there is no second traversal that could drift from it. Each internal join is
 * then paired with the published `junctions` offset the product loop computed
 * (the closing join publishes none). No chemistry is recomputed, no eligibility
 * changes, and the refusals, product and offsets are identical to
 * `runCloningLigation`.
 */
export function runCloningLigationWithJunctions(parameters: LigationParameters): {
  readonly output: LigationOutput;
  readonly junctionEnds: readonly LigationJunctionMetadata[];
} {
  const fragments = parameters.fragments;
  const count = fragments.length;
  const junctionCount = parameters.circular ? count : count - 1;
  const pairs: {
    readonly leftEnd: DnaEnd;
    readonly rightEnd: DnaEnd;
    readonly closing: boolean;
  }[] = [];
  for (let index = 0; index < junctionCount; index += 1) {
    const left = fragments[index];
    const right = fragments[(index + 1) % count];
    if (left === undefined || right === undefined) {
      throw new ScienceHandlerRejection(
        "science.ligation.fragment-count",
        `No fragment at junction ${String(index)}`,
        "$.parameters.fragments",
      );
    }
    if (!endsCompatible(left.rightEnd, right.leftEnd)) {
      throw new ScienceHandlerRejection(
        "science.ligation.incompatible-ends",
        `Junction ${String(index)} joins a ${left.rightEnd.kind} end ${JSON.stringify(left.rightEnd.sequence)} to a ${right.leftEnd.kind} end ${JSON.stringify(right.leftEnd.sequence)}, which are not cohesive`,
        `$.parameters.fragments[${String(index)}]`,
      );
    }
    // Collect the validated pair in the very iteration that validated it.
    pairs.push({
      leftEnd: left.rightEnd,
      rightEnd: right.leftEnd,
      closing: parameters.circular && index === count - 1,
    });
  }

  const product = fragments.map((fragment) => fragment.residues.toUpperCase()).join("");
  const junctions: number[] = [];
  let position = 0;
  for (const fragment of fragments.slice(0, -1)) {
    position += fragment.residues.length;
    junctions.push(position);
  }
  return {
    output: {
      product,
      length: product.length,
      topology: parameters.circular ? "circular" : "linear",
      junctions,
    },
    // Pair each validated join with its published offset; the closing join is
    // the only one past the last internal offset, so it publishes none.
    junctionEnds: pairs.map((pair, index) => ({ ...pair, offset: junctions[index] ?? null })),
  };
}

/**
 * The public `cloning-ligation` handler. Unchanged signature and serialized
 * result: it delegates to the reporting API and unwraps its output.
 */
export function runCloningLigation(parameters: LigationParameters): LigationOutput {
  return runCloningLigationWithJunctions(parameters).output;
}
