/**
 * Sequence-analysis handlers: reverse complement, translation and ORF finding.
 *
 * These mirror `opengene.services.sequence_ops` exactly:
 * - reverse complement is IUPAC-aware and emits DNA (U complements to A);
 * - translation drops a partial trailing codon; table 1 maps an unrecognised
 *   codon to `X` from the legacy local dictionary, while every other table
 *   resolves IUPAC degenerate codons exactly as Biopython does;
 * - ORF finding scans the forward strand first, then the reverse complement, and
 *   preserves the legacy frame/strand order instead of sorting by coordinate.
 *
 * Every genetic code NCBI defines in the 1-33 range is implemented. An
 * unassigned id is rejected by name so a caller never receives a protein from
 * a code NCBI does not define.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import {
  aminoAcidFor,
  codonTableById,
  UNASSIGNED_CODON_TABLE_IDS,
  type CodonTableDefinition,
} from "./codon-tables.js";
import { reverseComplement } from "./dna.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  EmptyParameters,
  Orf,
  OrfParameters,
  OrfOutput,
  SequenceOutput,
  TranslationParameters,
} from "./operations.js";

function requireSingleInput(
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
  if (input.molecule === "protein") {
    throw new ScienceHandlerRejection(
      `${codePrefix}.unsupported-molecule`,
      `${operation} requires a nucleotide input, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  return input;
}

function supportedTable(id: number, codePrefix: string): CodonTableDefinition {
  const table = codonTableById(id);
  if (table !== undefined) {
    return table;
  }
  const reason = UNASSIGNED_CODON_TABLE_IDS.includes(id)
    ? `NCBI does not define genetic code ${String(id)}; unassigned ids in the 1-33 range are ${UNASSIGNED_CODON_TABLE_IDS.join(", ")}`
    : `NCBI genetic code ${String(id)} is outside the 1-33 range`;
  throw new ScienceHandlerRejection(
    `${codePrefix}.unsupported-codon-table`,
    `${reason}; this engine ships every defined code (1-6, 9-16 and 21-33)`,
    "$.parameters.codonTable",
  );
}

function requireDna(inputs: readonly ScienceSequenceInput[]): ScienceSequenceInput {
  if (inputs.length !== 1) {
    throw new ScienceHandlerRejection(
      "science.reverse-complement.input-count",
      `Reverse complement expects exactly one sequence input, received ${String(inputs.length)}`,
      "$.inputs",
    );
  }
  const input = inputs[0];
  if (input === undefined) {
    throw new ScienceHandlerRejection(
      "science.reverse-complement.input-count",
      "Reverse complement expects exactly one sequence input",
      "$.inputs",
    );
  }
  if (input.molecule === "protein") {
    throw new ScienceHandlerRejection(
      "science.reverse-complement.unsupported-molecule",
      `Reverse complement requires a nucleotide input, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  return input;
}

export function runReverseComplement(
  _parameters: EmptyParameters,
  inputs: readonly ScienceSequenceInput[],
): SequenceOutput {
  const input = requireDna(inputs);
  return { residues: reverseComplement(input.residues) };
}

export function runTranslation(
  parameters: TranslationParameters,
  inputs: readonly ScienceSequenceInput[],
): SequenceOutput {
  const table = supportedTable(parameters.codonTable, "science.translation");
  const input = requireSingleInput(inputs, "Translation", "science.translation");
  const coding = input.residues.toUpperCase().replaceAll("U", "T").slice(parameters.frame);
  const end = coding.length - (coding.length % 3);
  let residues = "";
  for (let index = 0; index < end; index += 3) {
    residues += aminoAcidFor(coding.slice(index, index + 3), table);
  }
  return { residues };
}

interface FoundOrf {
  readonly start: number;
  readonly end: number;
}

function nextStop(coding: string, start: number, stops: ReadonlySet<string>): number {
  for (let index = start; index + 3 <= coding.length; index += 3) {
    if (stops.has(coding.slice(index, index + 3))) {
      return index;
    }
  }
  return -1;
}

function orfsInFrame(
  coding: string,
  frame: number,
  minAminoAcids: number,
  starts: ReadonlySet<string> | undefined,
  stops: ReadonlySet<string>,
): readonly FoundOrf[] {
  const found: FoundOrf[] = [];
  let index = frame;
  const limit = coding.length - 3;
  while (index <= limit) {
    const codon = coding.slice(index, index + 3);
    if (starts === undefined || starts.has(codon)) {
      const stop = nextStop(coding, index + 3, stops);
      if (stop !== -1) {
        if ((stop - index) / 3 >= minAminoAcids) {
          found.push({ start: index, end: stop + 3 });
        }
        index = stop + 3;
        continue;
      }
    }
    index += 3;
  }
  return found;
}

function findOrfs(
  coding: string,
  minAminoAcids: number,
  table: CodonTableDefinition,
  requireStart: boolean,
): readonly FoundOrf[] {
  const starts = requireStart ? new Set(table.startCodons) : undefined;
  const stops = new Set(table.stopCodons);
  const found: FoundOrf[] = [];
  for (let frame = 0; frame < 3; frame += 1) {
    found.push(...orfsInFrame(coding, frame, minAminoAcids, starts, stops));
  }
  return found;
}

export function runOrfFinding(
  parameters: OrfParameters,
  inputs: readonly ScienceSequenceInput[],
): OrfOutput {
  const table = supportedTable(parameters.codonTable, "science.orf");
  const input = requireSingleInput(inputs, "ORF finding", "science.orf");
  const coding = input.residues.toUpperCase().replaceAll("U", "T");
  const length = coding.length;

  const orfs: Orf[] = findOrfs(
    coding,
    parameters.minAminoAcids,
    table,
    parameters.requireStart,
  ).map((orf) => ({ start: orf.start, end: orf.end, strand: 1 }));

  // Legacy parity: reverse-strand ORFs are found on the reverse complement and
  // mapped back onto the forward axis, in reverse-complement scan order.
  const reverse = findOrfs(
    reverseComplement(coding),
    parameters.minAminoAcids,
    table,
    parameters.requireStart,
  );
  for (const orf of reverse) {
    orfs.push({ start: length - orf.end, end: length - orf.start, strand: -1 });
  }

  return { orfs };
}
