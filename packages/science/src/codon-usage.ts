/**
 * Codon-usage scoring and deterministic protein recoding.
 *
 * The caller supplies the codon table; this package ships only the uniform
 * table derived from the standard genetic code. The Kazusa-derived TSVs in the
 * legacy `opengene.data.codon_usage` package are deliberately not embedded:
 * their redistribution terms need the same owner decision as REBASE data.
 *
 * Behaviour mirrors `opengene.services.codon_usage` for valid input:
 * - CAI is the Sharp & Li geometric mean, stripping one trailing stop codon;
 * - the preferred codon is the highest supplied fraction, with the legacy
 *   standard-code order as the tie-break.
 *
 * Invalid input is rejected by name instead of returning the legacy `0.0`
 * sentinel or leaving an unknown codon untouched.
 */
import type { ScienceSequenceInput } from "@slapgene/core";

import { codonTableById } from "./codon-tables.js";
import { ScienceHandlerRejection } from "./engine.js";
import type {
  CodonOptimisationOutput,
  CodonUsageOutput,
  CodonUsageParameters,
  CodonUsageTableParameter,
} from "./operations.js";

const CONCRETE_CODON = /^[ACGT]{3}$/;

interface CodonGroups {
  /** Residue to its synonymous codons in canonical standard-code order. */
  readonly byResidue: ReadonlyMap<string, readonly string[]>;
  /** Codon to its residue. */
  readonly byCodon: ReadonlyMap<string, string>;
}

function standardGroups(): CodonGroups {
  const table = codonTableById(1);
  if (table === undefined) {
    throw new Error("the standard genetic code is unavailable");
  }
  const byResidue = new Map<string, string[]>();
  const byCodon = new Map<string, string>();
  for (const [codon, residue] of Object.entries(table.codons)) {
    const codons = byResidue.get(residue) ?? [];
    codons.push(codon);
    byResidue.set(residue, codons);
    byCodon.set(codon, residue);
  }
  return { byResidue, byCodon };
}

const CODON_GROUPS = standardGroups();

function uniformFractions(): Readonly<Record<string, number>> {
  const fractions: Record<string, number> = {};
  for (const codons of CODON_GROUPS.byResidue.values()) {
    for (const codon of codons) {
      fractions[codon] = 1 / codons.length;
    }
  }
  return fractions;
}

/**
 * The only table this package ships: every synonymous codon has equal weight.
 * It is the same table as the legacy `uniform_table()` fallback and contains all
 * 64 standard codons, including the three stops.
 */
export const UNIFORM_CODON_USAGE: CodonUsageTableParameter = {
  name: "uniform",
  fractions: uniformFractions(),
};

interface ValidatedTable {
  readonly fractions: Readonly<Record<string, number>>;
  readonly maxByResidue: ReadonlyMap<string, number>;
}

/** Shape problems with a table's codon keys and fractions. */
function invalidCodonEntries(fractions: CodonUsageTableParameter["fractions"]): string[] {
  const invalid: string[] = [];
  for (const [codon, fraction] of Object.entries(fractions)) {
    if (!CONCRETE_CODON.test(codon)) {
      invalid.push(`${JSON.stringify(codon)} is not a three-base A/C/G/T codon`);
      continue;
    }
    if (!CODON_GROUPS.byCodon.has(codon)) {
      invalid.push(`${JSON.stringify(codon)} is not a standard genetic-code codon`);
      continue;
    }
    if (!Number.isFinite(fraction) || fraction < 0) {
      invalid.push(
        `${JSON.stringify(codon)} has fraction ${String(fraction)}; a non-negative finite value is required`,
      );
    }
  }
  return invalid;
}

/** Every partially supplied residue group must sum to 1. */
function groupSumIssues(table: CodonUsageTableParameter): string[] {
  const sumIssues: string[] = [];
  for (const [residue, codons] of CODON_GROUPS.byResidue) {
    const supplied = codons.filter((codon) => Object.hasOwn(table.fractions, codon));
    if (supplied.length === 0) {
      continue;
    }
    const sum = supplied.reduce((total, codon) => total + (table.fractions[codon] ?? 0), 0);
    if (Math.abs(sum - 1) > 1e-6) {
      sumIssues.push(`${JSON.stringify(residue)} (${sum.toFixed(8)})`);
    }
  }
  return sumIssues;
}

/** The largest supplied fraction per residue, for relative adaptiveness. */
function maximaByResidue(table: CodonUsageTableParameter): ReadonlyMap<string, number> {
  const maxByResidue = new Map<string, number>();
  for (const [residue, codons] of CODON_GROUPS.byResidue) {
    const supplied = codons.filter((codon) => Object.hasOwn(table.fractions, codon));
    if (supplied.length > 0) {
      maxByResidue.set(residue, Math.max(...supplied.map((codon) => table.fractions[codon] ?? 0)));
    }
  }
  return maxByResidue;
}

function validateTable(table: CodonUsageTableParameter): ValidatedTable {
  const entries = Object.entries(table.fractions);
  if (entries.length === 0) {
    throw new ScienceHandlerRejection(
      "science.codon-usage.empty-table",
      `Codon usage table ${JSON.stringify(table.name)} has no codon fractions; a caller-supplied table is required`,
      "$.parameters.table.fractions",
    );
  }

  const invalid = invalidCodonEntries(table.fractions);
  if (invalid.length > 0) {
    throw new ScienceHandlerRejection(
      "science.codon-usage.invalid-codon",
      `Codon usage table ${JSON.stringify(table.name)} has invalid entries: ${invalid.join("; ")}`,
      "$.parameters.table.fractions",
    );
  }

  const sumIssues = groupSumIssues(table);
  if (sumIssues.length > 0) {
    throw new ScienceHandlerRejection(
      "science.codon-usage.table-group-sum",
      `Codon usage table ${JSON.stringify(table.name)} has residue groups that do not sum to 1: ${sumIssues.join(", ")}`,
      "$.parameters.table.fractions",
    );
  }

  return { fractions: table.fractions, maxByResidue: maximaByResidue(table) };
}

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
  return input;
}

function isStopCodon(codon: string): boolean {
  return CODON_GROUPS.byResidue.get("*")?.includes(codon) ?? false;
}

function caiForCodons(codons: readonly string[], table: ValidatedTable): number {
  let logSum = 0;
  for (const codon of codons) {
    const residue = CODON_GROUPS.byCodon.get(codon);
    if (residue === undefined) {
      throw new ScienceHandlerRejection(
        "science.codon-usage.unknown-codon",
        `Codon ${JSON.stringify(codon)} is not in the standard genetic code`,
        "$.inputs[0].residues",
      );
    }
    const maximum = table.maxByResidue.get(residue) ?? 0;
    if (maximum <= 0) {
      throw new ScienceHandlerRejection(
        "science.codon-usage.zero-group",
        `Residue ${JSON.stringify(residue)} has no positive fraction in the supplied table`,
        "$.parameters.table.fractions",
      );
    }
    const weight = (table.fractions[codon] ?? 0) / maximum;
    if (weight <= 0) {
      throw new ScienceHandlerRejection(
        "science.codon-usage.zero-fraction",
        `Codon ${JSON.stringify(codon)} has a zero fraction in the supplied table`,
        "$.parameters.table.fractions",
      );
    }
    logSum += Math.log(weight);
  }
  return Math.exp(logSum / codons.length);
}

function codingCodons(residues: string): readonly string[] {
  const normalized = residues.toUpperCase().replaceAll("U", "T");
  if (normalized.length === 0) {
    throw new ScienceHandlerRejection(
      "science.codon-usage.empty-sequence",
      "Codon usage scoring requires a non-empty coding sequence",
      "$.inputs[0].residues",
    );
  }

  const codons: string[] = [];
  for (let index = 0; index < normalized.length; index += 3) {
    codons.push(normalized.slice(index, index + 3));
  }
  const trailing = codons[codons.length - 1];
  if (trailing !== undefined && trailing.length !== 3) {
    throw new ScienceHandlerRejection(
      "science.codon-usage.incomplete-codon",
      `Coding sequence length ${String(normalized.length)} is not a multiple of three; the trailing ${JSON.stringify(trailing)} is not a complete codon`,
      "$.inputs[0].residues",
    );
  }
  if (trailing !== undefined && isStopCodon(trailing)) {
    codons.pop();
  }
  if (codons.length === 0) {
    throw new ScienceHandlerRejection(
      "science.codon-usage.empty-sequence",
      "Coding sequence contains only a stop codon and cannot be scored",
      "$.inputs[0].residues",
    );
  }
  return codons;
}

export interface CodonUsageCount {
  readonly codon: string;
  readonly count: number;
  /** Count over the residue's observed total; synonyms sum to 1. */
  readonly frequency: number;
}

export interface CodonUsageGroup {
  readonly residue: string;
  readonly total: number;
  /** Every synonymous codon in standard-code order, including zero counts. */
  readonly codons: readonly CodonUsageCount[];
}

/**
 * Group whole codons by residue for a usage view. The standard-code groups and
 * their order come from this module's table, never from the caller; only the
 * observation arithmetic lives here. A partial trailing codon is ignored, which
 * matches the view's explicit trailing-base hand-off.
 */
export function codonUsageGroups(coding: string): readonly CodonUsageGroup[] {
  const normalized = coding.toUpperCase().replaceAll("U", "T");
  const counts = new Map<string, number>();
  for (let index = 0; index + 3 <= normalized.length; index += 3) {
    const codon = normalized.slice(index, index + 3);
    counts.set(codon, (counts.get(codon) ?? 0) + 1);
  }
  const groups: CodonUsageGroup[] = [];
  for (const [residue, codons] of CODON_GROUPS.byResidue) {
    const total = codons.reduce((sum, codon) => sum + (counts.get(codon) ?? 0), 0);
    if (total === 0) continue;
    groups.push({
      residue,
      total,
      codons: codons.map((codon) => {
        const count = counts.get(codon) ?? 0;
        return { codon, count, frequency: count / total };
      }),
    });
  }
  const unknown = [...counts].filter(([codon]) => !CODON_GROUPS.byCodon.has(codon));
  if (unknown.length > 0) {
    const total = unknown.reduce((sum, [, count]) => sum + count, 0);
    groups.push({
      residue: "X",
      total,
      codons: unknown.map(([codon, count]) => ({
        codon,
        count,
        frequency: count / total,
      })),
    });
  }
  return groups;
}

/**
 * Build the empirical target table from observed groups, filling every residue
 * the scope does not contain from the shipped uniform fractions so a short CDS
 * still has a codon for every residue. This is a reduction of the observed
 * codons, not a second genetic code.
 */
export function documentCodonTable(groups: readonly CodonUsageGroup[]): CodonUsageTableParameter {
  const fractions: Record<string, number> = { ...UNIFORM_CODON_USAGE.fractions };
  for (const group of groups) {
    if (group.total === 0 || !CODON_GROUPS.byResidue.has(group.residue)) continue;
    for (const entry of group.codons) {
      fractions[entry.codon] = entry.count / group.total;
    }
  }
  return { name: "document", fractions };
}

export function runCodonUsage(
  parameters: CodonUsageParameters,
  inputs: readonly ScienceSequenceInput[],
): CodonUsageOutput {
  const table = validateTable(parameters.table);
  const input = requireSingleInput(inputs, "codon usage", "science.codon-usage");
  if (input.molecule !== "dna" && input.molecule !== "rna") {
    throw new ScienceHandlerRejection(
      "science.codon-usage.unsupported-molecule",
      `Codon usage scoring requires a nucleotide input, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }

  const codons = codingCodons(input.residues);
  const ambiguous: string[] = [];
  const unknown: string[] = [];
  const scored: string[] = [];
  codons.forEach((codon, index) => {
    if (!CONCRETE_CODON.test(codon)) {
      ambiguous.push(`${codon} (codon ${String(index + 1)})`);
      return;
    }
    const residue = CODON_GROUPS.byCodon.get(codon);
    if (residue === undefined) {
      unknown.push(`${codon} (codon ${String(index + 1)})`);
      return;
    }
    if (!Object.hasOwn(table.fractions, codon)) {
      unknown.push(`${codon} (${residue}, codon ${String(index + 1)})`);
      return;
    }
    scored.push(codon);
  });

  if (ambiguous.length > 0 || unknown.length > 0) {
    const details = [...ambiguous, ...unknown].join("; ");
    const code =
      ambiguous.length > 0
        ? "science.codon-usage.ambiguous-codon"
        : "science.codon-usage.unknown-codon";
    throw new ScienceHandlerRejection(
      code,
      `Coding sequence has codons that cannot be scored against the supplied table: ${details}`,
      "$.inputs[0].residues",
    );
  }

  return { cai: caiForCodons(scored, table) };
}

function requireProtein(input: ScienceSequenceInput): string {
  if (input.molecule !== "protein") {
    throw new ScienceHandlerRejection(
      "science.codon-optimisation.unsupported-molecule",
      `Codon optimisation requires a protein input, received ${input.molecule}`,
      "$.inputs[0].molecule",
    );
  }
  const residues = input.residues.toUpperCase();
  if (residues.length === 0) {
    throw new ScienceHandlerRejection(
      "science.codon-optimisation.empty-protein",
      "Codon optimisation requires a non-empty protein sequence",
      "$.inputs[0].residues",
    );
  }
  return residues;
}

export function runCodonOptimisation(
  parameters: CodonUsageParameters,
  inputs: readonly ScienceSequenceInput[],
): CodonOptimisationOutput {
  const table = validateTable(parameters.table);
  const input = requireSingleInput(inputs, "codon optimisation", "science.codon-optimisation");
  const protein = requireProtein(input);

  const unknown = [
    ...new Set([...protein].filter((residue) => !CODON_GROUPS.byResidue.has(residue))),
  ];
  if (unknown.length > 0) {
    throw new ScienceHandlerRejection(
      "science.codon-optimisation.unknown-residue",
      `Protein contains residues outside the standard genetic code: ${unknown.map((residue) => JSON.stringify(residue)).join(", ")}`,
      "$.inputs[0].residues",
    );
  }

  const missing: string[] = [];
  const codons: string[] = [];
  [...protein].forEach((residue, index) => {
    const synonyms = CODON_GROUPS.byResidue.get(residue) ?? [];
    const supplied = synonyms.filter((codon) => Object.hasOwn(table.fractions, codon));
    if (supplied.length === 0) {
      missing.push(`${JSON.stringify(residue)} (position ${String(index + 1)})`);
      return;
    }
    let preferred = supplied[0] ?? "";
    for (const codon of supplied.slice(1)) {
      if ((table.fractions[codon] ?? 0) > (table.fractions[preferred] ?? 0)) {
        preferred = codon;
      }
    }
    codons.push(preferred);
  });

  if (missing.length > 0) {
    throw new ScienceHandlerRejection(
      "science.codon-optimisation.residue-without-codons",
      `The supplied codon table has no codons for: ${missing.join(", ")}`,
      "$.parameters.table.fractions",
    );
  }

  return { residues: codons.join(""), cai: caiForCodons(codons, table) };
}
