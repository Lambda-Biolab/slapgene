/**
 * CRISPR guide enumeration and the explicit off-target boundary.
 *
 * This mirrors `opengene.services.crispr` where that service is executable
 * without external tools:
 * - guides are found on the forward strand first and then on the reverse
 *   complement, preserving the legacy order and coordinate convention;
 * - the PAM is an IUPAC DNA motif (default SpCas9 `NGG`) and the guide length is
 *   configurable (default 20);
 * - the efficacy breakdown is the legacy simplified heuristic, not a Doench
 *   2016 / Azimuth prediction;
 * - each guide is checked against the declared length and PAM before return.
 *
 * Genome-wide off-target scanning is *not* implemented. The legacy
 * `scan_off_targets` is a Cas-OFFinder subprocess wrapper, so the operation
 * rejects with a named reason and never fabricates an off-target count.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  CrisprEfficacy,
  CrisprGuide,
  CrisprGuideOutput,
  CrisprGuideParameters,
  CrisprOffTargetOutput,
  CrisprOffTargetParameters,
} from "./operations.js";

export const DEFAULT_CRISPR_PAM = "NGG";
export const DEFAULT_CRISPR_GUIDE_LENGTH = 20;

const IUPAC_PATTERN = /^[ACGTRYSWKMBDHVN]+$/;
const CONCRETE_DNA = /^[ACGT]+$/;

/** IUPAC pattern code to the concrete bases it matches. */
const IUPAC_BASES: Readonly<Record<string, string>> = {
  A: "A",
  C: "C",
  G: "G",
  T: "T",
  R: "AG",
  Y: "CT",
  S: "CG",
  W: "AT",
  K: "GT",
  M: "AC",
  B: "CGT",
  D: "AGT",
  H: "ACT",
  V: "ACG",
  N: "ACGT",
};

function requireDnaInput(
  inputs: readonly ScienceSequenceInput[],
  operation: string,
  codePrefix: string,
): ScienceSequenceInput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      `${codePrefix}.input-count`,
      `${operation} expects exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      `${codePrefix}.input-count`,
      `${operation} expects exactly one sequence input`,
      "$.inputs",
    );
  }
  if (input.molecule !== "dna") {
    throw new ScienceHandlerRejection(
      `${codePrefix}.unsupported-molecule`,
      `${operation} requires a DNA input, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  return input;
}

function validatePam(pam: string): string {
  const upper = pam.toUpperCase();
  if (!IUPAC_PATTERN.test(upper)) {
    throw new ScienceHandlerRejection(
      "science.crispr.invalid-pam",
      `PAM pattern ${JSON.stringify(pam)} is not an IUPAC DNA motif; only A, C, G, T and the IUPAC ambiguity codes are accepted`,
      "$.parameters.pam",
    );
  }
  return upper;
}

function matchIupac(sequence: string, pattern: string): boolean {
  if (sequence.length !== pattern.length) {
    return false;
  }
  for (let index = 0; index < pattern.length; index += 1) {
    const allowed = IUPAC_BASES[pattern[index] ?? ""];
    if (allowed === undefined || !allowed.includes(sequence[index] ?? "")) {
      return false;
    }
  }
  return true;
}

function gcContentOf(sequence: string): number {
  if (sequence.length === 0) {
    return 0;
  }
  let gc = 0;
  for (const base of sequence) {
    if (base === "G" || base === "C") {
      gc += 1;
    }
  }
  return gc / sequence.length;
}

function hasPolyT(sequence: string): boolean {
  return sequence.includes("TTTT");
}

function hasHomopolymer(sequence: string, maxRepeat = 4): boolean {
  let count = 1;
  for (let index = 1; index < sequence.length; index += 1) {
    if (sequence[index] === sequence[index - 1]) {
      count += 1;
      if (count > maxRepeat) {
        return true;
      }
    } else {
      count = 1;
    }
  }
  return false;
}

function hasSelfComplementary(sequence: string, minLength = 6): boolean {
  for (let start = 0; start + minLength <= sequence.length; start += 1) {
    const subsequence = sequence.slice(start, start + minLength);
    const reverse = reverseComplement(subsequence);
    const found = sequence.indexOf(reverse);
    if (found !== -1 && Math.abs(found - start) >= minLength) {
      return true;
    }
  }
  return false;
}

/**
 * The legacy simplified on-target heuristic. Values are intentionally not
 * rounded here: the golden tolerance is the legacy's published four decimals.
 */
export function onTargetEfficacy(guide: string): CrisprEfficacy {
  const sequence = guide.toUpperCase().trim();
  const gcFraction = gcContentOf(sequence);
  const gcScore = Math.max(0, 1 - Math.abs(gcFraction - 0.5) * 2);
  const seedScore =
    [...sequence.slice(0, 4)].filter((base) => base === "G" || base === "C").length * 0.1;
  const pamProximal = sequence.length >= 4 ? sequence.slice(-4) : sequence;
  const pamProximalScore =
    [...pamProximal].filter((base) => base === "A" || base === "T").length * 0.1;
  const polyTPenalty = hasPolyT(sequence) ? -0.5 : 0;
  const selfComplementPenalty = hasSelfComplementary(sequence) ? -0.2 : 0;
  const homopolymerPenalty = hasHomopolymer(sequence) ? -0.2 : 0;

  let total =
    gcScore +
    seedScore +
    pamProximalScore +
    polyTPenalty +
    selfComplementPenalty +
    homopolymerPenalty;
  if (gcFraction < 0.2 || gcFraction > 0.8) {
    total = Math.min(total, 0.3);
  }
  total = Math.max(0, Math.min(1, total));

  return {
    gcScore,
    polyTPenalty,
    seedScore,
    pamProximalScore,
    selfComplementPenalty,
    homopolymerPenalty,
    total,
  };
}

function guideAt(
  spacer: string,
  pam: string,
  pamStart: number,
  spacerStart: number,
  strand: "+" | "-",
): CrisprGuide {
  return {
    spacer,
    pam,
    pamStart,
    spacerStart,
    strand,
    gcContent: gcContentOf(spacer),
    polyT: hasPolyT(spacer),
    efficacy: onTargetEfficacy(spacer),
  };
}

/** A sequence to scan, its strand, and how a hit maps back to the forward axis. */
interface StrandScan {
  readonly sequence: string;
  readonly strand: "+" | "-";
  /** Forward-axis start of a `span`-base feature that starts at `start` here. */
  readonly mapStart: (start: number, span: number) => number;
}

/** The sequence must hold at least one guide plus its PAM. */
function requireGuideWindow(residues: string, guideLength: number, pamPattern: string): void {
  const minimumLength = guideLength + pamPattern.length;
  if (residues.length < minimumLength) {
    throw new ScienceHandlerRejection(
      "science.crispr.sequence-too-short",
      `A ${String(residues.length)}-base sequence cannot contain a ${String(guideLength)}-base guide with a ${String(pamPattern.length)}-base PAM; at least ${String(minimumLength)} bases are required`,
      "$.inputs[0].residues",
    );
  }
}

/** Every PAM-adjacent guide on one strand. */
function strandGuides(scan: StrandScan, guideLength: number, pamPattern: string): CrisprGuide[] {
  const minimumLength = guideLength + pamPattern.length;
  const guides: CrisprGuide[] = [];
  for (let start = 0; start + minimumLength <= scan.sequence.length; start += 1) {
    const pamSequence = scan.sequence.slice(start + guideLength, start + minimumLength);
    if (!matchIupac(pamSequence, pamPattern)) {
      continue;
    }
    guides.push(
      guideAt(
        scan.sequence.slice(start, start + guideLength),
        pamSequence,
        scan.mapStart(start + guideLength, pamPattern.length),
        scan.mapStart(start, guideLength),
        scan.strand,
      ),
    );
  }
  return guides;
}

/** Every enumerated guide must honour the declared length and PAM. */
function requireGuidesMatchParameters(
  guides: readonly CrisprGuide[],
  guideLength: number,
  pamPattern: string,
): void {
  for (const guide of guides) {
    if (guide.spacer.length !== guideLength || !matchIupac(guide.pam, pamPattern)) {
      throw new ScienceHandlerRejection(
        "science.crispr.guide-parameter-mismatch",
        `Enumerated guide ${JSON.stringify(guide.spacer)} does not satisfy the declared ${String(guideLength)}-base length and ${JSON.stringify(pamPattern)} PAM`,
        "$.parameters",
      );
    }
  }
}

export function runCrisprGuideFinding(
  parameters: CrisprGuideParameters,
  inputs: readonly ScienceSequenceInput[],
): CrisprGuideOutput {
  const input = requireDnaInput(inputs, "CRISPR guide finding", "science.crispr");
  const pamPattern = validatePam(parameters.pam ?? DEFAULT_CRISPR_PAM);
  const guideLength = parameters.guideLength ?? DEFAULT_CRISPR_GUIDE_LENGTH;
  const residues = input.residues.toUpperCase();
  requireGuideWindow(residues, guideLength, pamPattern);

  // Legacy parity: reverse-strand guides are found on the reverse complement,
  // then mapped back onto the forward axis.
  const reverse = reverseComplement(residues);
  const guides = [
    ...strandGuides(
      { sequence: residues, strand: "+", mapStart: (start) => start },
      guideLength,
      pamPattern,
    ),
    ...strandGuides(
      {
        sequence: reverse,
        strand: "-",
        mapStart: (start, span) => residues.length - start - span,
      },
      guideLength,
      pamPattern,
    ),
  ];

  requireGuidesMatchParameters(guides, guideLength, pamPattern);
  return { pam: pamPattern, guideLength, guides };
}

export function runCrisprOffTargetScan(
  parameters: CrisprOffTargetParameters,
  inputs: readonly ScienceSequenceInput[],
): CrisprOffTargetOutput {
  const input = requireDnaInput(inputs, "CRISPR off-target scanning", "science.crispr");
  const guideLength = parameters.guideLength ?? DEFAULT_CRISPR_GUIDE_LENGTH;
  validatePam(parameters.pam ?? DEFAULT_CRISPR_PAM);

  parameters.guides.forEach((guide, index) => {
    const normalized = guide.toUpperCase();
    if (normalized.length !== guideLength) {
      throw new ScienceHandlerRejection(
        "science.crispr.guide-length-mismatch",
        `Guide ${String(index + 1)} has ${String(normalized.length)} bases; the declared guideLength is ${String(guideLength)}`,
        `$.parameters.guides[${String(index)}]`,
      );
    }
    if (!CONCRETE_DNA.test(normalized)) {
      throw new ScienceHandlerRejection(
        "science.crispr.ambiguous-guide",
        `Guide ${String(index + 1)} contains a non-ACGT base; an off-target guide must be a concrete DNA sequence`,
        `$.parameters.guides[${String(index)}]`,
      );
    }
  });

  // The reference input is validated so a later implementation can use it, but
  // the scan itself needs Cas-OFFinder and a genome file the engine never owns.
  if (input.residues.length === 0) {
    throw new ScienceHandlerRejection(
      "science.crispr.empty-reference",
      "CRISPR off-target scanning requires a non-empty reference sequence",
      "$.inputs[0].residues",
    );
  }

  throw new ScienceHandlerRejection(
    "science.crispr.off-target-scan-unavailable",
    "CRISPR off-target scanning requires the Cas-OFFinder binary and a reference genome; this engine does not run external binaries or scan genomes, so no off-target count is produced",
    "$.parameters",
  );
}
