/**
 * Mutagenesis view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never splices a
 * template, computes a Tm or counts G/C. It maps the dialog's rows into one
 * `mutagenesis-primer-design` request per row (the operation designs each pair
 * independently against the original template, which is exactly the legacy
 * `design_mutagenic_primers_multi` contract) and, when every row is valid, one
 * `mutagenesis-apply` request for the product.
 *
 * Scope rules the UI owns:
 * - the template is the whole active DNA document, as in the legacy dialog,
 *   which opened on one `Sequence`;
 * - the kit selector crosses unchanged because it chooses the primer-length
 *   default; the polymerase, the Q5 Advanced group, the transformation strain
 *   and the PCR-product checkbox are inert in the legacy dialog and are not sent;
 * - a row with no bases is not a mutation row (the legacy `mutations()` filters
 *   them), and a row is judged by the operation, never by a local rule, except
 *   for the character set, which is input hygiene rather than science;
 * - every refusal is the science diagnostic by code and message; this module
 *   never substitutes a blank or guessed pair.
 *
 * Provenance of the quick insert: the legacy `_best_codon` picks the codon with
 * the highest usage fraction for the residue in the dialog's table, first in the
 * standard-code order on a tie. This module reads the same two published values
 * the `codon-usage` family owns, `codonTableById(1)` and `UNIFORM_CODON_USAGE`,
 * instead of keeping a second codon table.
 */
import type {
  JsonObject,
  MoleculeDocument,
  ScienceEngine,
  ScienceResult,
  ScienceSequenceInput,
} from "@slapgene/core";
import {
  codonTableById,
  UNIFORM_CODON_USAGE,
  type MutagenesisApplyOutput,
  type MutagenesisPrimerDesignOutput,
  type MutagenesisPrimerPair,
} from "@slapgene/science";

import { createPayloadFromProduct } from "../../shared/document-creation";
import type { CreateDocumentPayload } from "../../shared/ipc";
import { pcrScienceEngine } from "./pcr-model";

/** The two kits the legacy dialog offers; only the primer-length default differs. */
export type MutagenesisKit = "site_directed" | "q5";

/** One mutation row: a 0-based position and the bases that replace three there. */
export interface MutagenesisRow {
  readonly id: string;
  readonly position: number;
  readonly bases: string;
}

/** A published pair plus the presentation flags the dialog derives from it. */
export interface MutagenesisPair extends MutagenesisPrimerPair {
  /** True when the row's bases contain an IUPAC ambiguity code. */
  readonly degenerate: boolean;
}

/** The row input an operation's diagnostic names, for field association. */
export type MutagenesisField = "position" | "bases";

export type MutagenesisRowEvaluation =
  | {
      readonly row: MutagenesisRow;
      readonly ok: true;
      readonly pair: MutagenesisPair;
      readonly code: null;
      readonly message: null;
      readonly field: null;
    }
  | {
      readonly row: MutagenesisRow;
      readonly ok: false;
      readonly pair: null;
      readonly code: string;
      readonly message: string;
      /**
       * The row input the diagnostic's path names, or null when the refusal is
       * about the whole row or the template rather than one field.
       */
      readonly field: MutagenesisField | null;
    };

export interface MutagenesisEvaluation {
  /** One entry per non-blank row, in row order. */
  readonly rows: readonly MutagenesisRowEvaluation[];
  /** Rows with bases; the legacy dialog's `mutations()` count. */
  readonly mutationCount: number;
  readonly validCount: number;
  /** The applied product, only when every mutation row is valid. */
  readonly product: MutagenesisApplyOutput | null;
  /** Why the product is absent although every row designed, or null. */
  readonly applyCode: string | null;
  readonly applyMessage: string | null;
}

/** Common degenerate and codon presets, the legacy combo box's list. */
export const MUTAGENESIS_BASE_PRESETS: readonly string[] = [
  "NNK",
  "NNN",
  "NDT",
  "NNS",
  "VNS",
  "NNB",
  "ACG",
  "TGG",
  "ATG",
];

const IUPAC_DNA = /^[ACGTRYSWKMBDHVN]+$/u;
const CONCRETE_DNA = /^[ACGT]+$/u;

/** Three-letter display names, the legacy `_AA_NAMES` list, stop included. */
export const MUTAGENESIS_AMINO_ACIDS: readonly {
  readonly residue: string;
  readonly label: string;
}[] = [
  { residue: "A", label: "Ala (A)" },
  { residue: "R", label: "Arg (R)" },
  { residue: "N", label: "Asn (N)" },
  { residue: "D", label: "Asp (D)" },
  { residue: "C", label: "Cys (C)" },
  { residue: "Q", label: "Gln (Q)" },
  { residue: "E", label: "Glu (E)" },
  { residue: "G", label: "Gly (G)" },
  { residue: "H", label: "His (H)" },
  { residue: "I", label: "Ile (I)" },
  { residue: "L", label: "Leu (L)" },
  { residue: "K", label: "Lys (K)" },
  { residue: "M", label: "Met (M)" },
  { residue: "F", label: "Phe (F)" },
  { residue: "P", label: "Pro (P)" },
  { residue: "S", label: "Ser (S)" },
  { residue: "T", label: "Thr (T)" },
  { residue: "W", label: "Trp (W)" },
  { residue: "Y", label: "Tyr (Y)" },
  { residue: "V", label: "Val (V)" },
  { residue: "*", label: "Stop (*)" },
];

/** Base upper bound on a displayed sequence; the operation's value is untouched. */
export const MUTAGENESIS_PREVIEW_BASES = 120;

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function mutagenesisScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = pcrScienceEngine();
  }
  return sharedEngine;
}

export function mutagenesisTemplate(document: MoleculeDocument): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    residues: document.residues,
  };
}

/** The legacy dialog's opening row: one row, the first codon, `NNK`. */
export function initialMutagenesisRow(residues: string, id = "row-1"): MutagenesisRow {
  const position = Math.max(0, Math.min(10, residues.length - 3));
  return { id, position, bases: "NNK" };
}

/** Trim and upper-case the typed bases; the legacy row did the same. */
export function normalizeBases(text: string): string {
  return text.trim().toUpperCase();
}

/**
 * A row's bases are letters only; this is input hygiene, not a science rule.
 * The operation owns the codon-length, range and flank rules.
 */
export function rowBasesProblem(bases: string): string | null {
  if (bases.length === 0) return null;
  if (!IUPAC_DNA.test(bases)) {
    return `"${bases}" is not IUPAC DNA; use the letters A C G T (or an ambiguity code such as N, K, S)`;
  }
  return null;
}

/** True when the bases carry a symbol whose Tm the primer cannot define. */
export function isDegenerateCodon(bases: string): boolean {
  return bases.length > 0 && !CONCRETE_DNA.test(bases);
}

/**
 * The best codon for a residue under the shipped uniform usage table.
 *
 * The uniform table gives every synonymous codon the same fraction, so the
 * highest-fraction codon is the first one in NCBI table-1 order, which is the
 * legacy `_best_codon` tie-break exactly. An unknown residue yields an empty
 * string rather than a guessed codon.
 */
export function preferredCodon(residue: string): string {
  const table = codonTableById(1);
  if (table === undefined) return "";
  let best = "";
  let bestFraction = -1;
  for (const [codon, coded] of Object.entries(table.codons)) {
    if (coded !== residue) continue;
    const fraction = UNIFORM_CODON_USAGE.fractions[codon] ?? 0;
    if (fraction > bestFraction) {
      bestFraction = fraction;
      best = codon;
    }
  }
  return best;
}

function capabilityVersion(engine: ScienceEngine, operation: string): string {
  const capability = engine.capabilities().find((entry) => entry.operation === operation);
  if (capability === undefined) {
    throw new Error(`The science engine does not advertise ${operation}`);
  }
  return capability.version;
}

/** The field a diagnostic's JSON path points at, when it names exactly one. */
function fieldFromPath(path: string | undefined): MutagenesisField | null {
  if (path === undefined) return null;
  if (path.endsWith(".position")) return "position";
  if (path.endsWith(".bases")) return "bases";
  return null;
}

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): {
  readonly code: string;
  readonly message: string;
  readonly field: MutagenesisField | null;
} {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
    field: fieldFromPath(diagnostic?.path),
  };
}

function outputOf<T>(result: Extract<ScienceResult, { status: "ok" }>): T | null {
  const value = result.outputs[0]?.value as unknown as T | undefined;
  return value ?? null;
}

/** The rows the legacy `mutations()` would send: bases present. */
export function mutationRows(rows: readonly MutagenesisRow[]): readonly MutagenesisRow[] {
  return rows.filter((row) => row.bases.length > 0);
}

async function designRow(
  engine: ScienceEngine,
  template: ScienceSequenceInput,
  row: MutagenesisRow,
  kit: MutagenesisKit,
): Promise<MutagenesisRowEvaluation> {
  const problem = rowBasesProblem(row.bases);
  if (problem !== null) {
    return {
      row,
      ok: false,
      pair: null,
      code: "mutagenesis.invalid-bases",
      message: problem,
      field: "bases",
    };
  }
  const result = await engine.run({
    schemaVersion: 1,
    requestId: `mutagenesis-design-${row.id}`,
    operation: "mutagenesis-primer-design",
    capabilityVersion: capabilityVersion(engine, "mutagenesis-primer-design"),
    parameters: {
      mutations: [{ position: row.position, bases: row.bases }],
      kit,
    },
    inputs: [template],
  });
  if (result.status !== "ok") {
    const failure = failureFrom(result);
    return { row, ok: false, pair: null, ...failure };
  }
  const output = outputOf<MutagenesisPrimerDesignOutput>(result);
  const pair = output?.pairs[0];
  if (pair === undefined) {
    return {
      row,
      ok: false,
      pair: null,
      code: "mutagenesis.invalid-output",
      message: "The primer-design operation returned no pair for the row",
      field: null,
    };
  }
  return {
    row,
    ok: true,
    pair: { ...pair, degenerate: isDegenerateCodon(row.bases) },
    code: null,
    message: null,
    field: null,
  };
}

/**
 * Evaluate every non-blank row and, when all of them are valid, apply the whole
 * request. One design request per row is the operation's own semantics: the
 * legacy multi wrapper designs each pair against the original template, so a
 * row is judged on its own and a bad row cannot hide a good one.
 */
export async function evaluateMutagenesis(
  engine: ScienceEngine,
  template: ScienceSequenceInput,
  rows: readonly MutagenesisRow[],
  kit: MutagenesisKit,
): Promise<MutagenesisEvaluation> {
  const evaluated = await Promise.all(
    mutationRows(rows).map(async (row) => designRow(engine, template, row, kit)),
  );
  const validCount = evaluated.filter((entry) => entry.ok).length;
  if (validCount !== evaluated.length || evaluated.length === 0) {
    return {
      rows: evaluated,
      mutationCount: evaluated.length,
      validCount,
      product: null,
      applyCode: null,
      applyMessage: null,
    };
  }
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "mutagenesis-apply-view",
    operation: "mutagenesis-apply",
    capabilityVersion: capabilityVersion(engine, "mutagenesis-apply"),
    parameters: {
      mutations: evaluated.map((entry) => ({
        position: entry.row.position,
        bases: entry.row.bases,
      })),
    },
    inputs: [template],
  });
  if (result.status !== "ok") {
    const failure = failureFrom(result);
    return {
      rows: evaluated,
      mutationCount: evaluated.length,
      validCount,
      product: null,
      applyCode: failure.code,
      applyMessage: failure.message,
    };
  }
  return {
    rows: evaluated,
    mutationCount: evaluated.length,
    validCount,
    product: outputOf<MutagenesisApplyOutput>(result),
    applyCode: null,
    applyMessage: null,
  };
}

/** The source codon a row would replace, for the dialog's "Cur" column. */
export function sourceCodon(residues: string, position: number): string {
  if (position < 0 || position + 3 > residues.length) return "---";
  return residues.slice(position, position + 3);
}

/** A bounded preview of the operation's residues, never a re-assembly. */
export function previewResidues(residues: string): {
  readonly text: string;
  readonly truncated: boolean;
  readonly total: number;
} {
  if (residues.length <= MUTAGENESIS_PREVIEW_BASES) {
    return { text: residues, truncated: false, total: residues.length };
  }
  return {
    text: residues.slice(0, MUTAGENESIS_PREVIEW_BASES),
    truncated: true,
    total: residues.length,
  };
}

/**
 * Default product name. Provenance is in the name because a new document has no
 * description field: which workflow produced it, from which template, at what
 * length, with which kit. The user may edit it before creating the document.
 */
export function defaultMutagenesisName(
  sourceName: string,
  length: number,
  mutationCount: number,
  kit: MutagenesisKit,
): string {
  const name = sourceName.trim().length === 0 ? "Mutagenesis" : sourceName;
  const kitLabel = kit === "q5" ? "Q5" : "site-directed";
  return `${name} mutagenesis ${String(mutationCount)} mut ${String(length)} bp (${kitLabel})`;
}

/** The kit label the legacy History line records. */
export function kitLabel(kit: MutagenesisKit): string {
  return kit === "q5" ? "Q5" : "site-directed";
}

/**
 * One mutation row's recorded facts: the exact 0-based position and bases the
 * science operation was asked to apply.
 */
type MutagenesisMutation = Pick<MutagenesisRow, "position" | "bases">;

/**
 * The provenance record a created mutagenesis product carries.
 *
 * The record's `detail.history` asks the main creation path for one History
 * node naming the source document, the applied mutation rows, the kit and the
 * product length. The operation publishes no source-to-product contribution
 * spans, so no span is inferred here and the occurrence contribution stays
 * null through the existing creation path.
 */
function mutagenesisProvenanceRecord(
  source: MoleculeDocument,
  mutations: readonly MutagenesisMutation[],
  kit: MutagenesisKit,
  product: MutagenesisApplyOutput,
): {
  readonly label: string;
  readonly parameters: JsonObject;
  readonly record: {
    readonly id: string;
    readonly source: string;
    readonly timestamp: null;
    readonly detail: JsonObject;
  };
} {
  const mutationFacts = mutations.map((mutation) => ({
    position: mutation.position,
    bases: mutation.bases,
  }));
  const mutationSummary = mutations
    .map((mutation) => `${String(mutation.position)}:${mutation.bases}`)
    .join(", ");
  const label = [
    `Site-directed mutagenesis: ${source.name}`,
    ...(mutationSummary.length === 0 ? [] : [mutationSummary]),
    kitLabel(kit),
    `${String(product.length)} bp`,
  ].join(" · ");
  const parameters: JsonObject = {
    operation: "mutagenesis-apply",
    source: {
      documentId: source.documentId,
      documentName: source.name,
      revision: source.revision,
      molecule: source.molecule,
      topology: source.topology,
      length: source.residues.length,
    },
    mutations: mutationFacts,
    kit,
    productLength: product.length,
    inserted: product.inserted,
    deleted: product.deleted,
  };
  return {
    label,
    parameters,
    record: {
      id: `mutagenesis:${source.documentId}:${String(product.length)}`,
      source: label,
      timestamp: null,
      detail: {
        ...parameters,
        history: { label, parameters },
      },
    },
  };
}

/**
 * The create payload for the applied product. The topology is the source
 * document's, exactly as `views/document.py:mutagenize` copies
 * `self.sequence.topology`; the residues are the operation's verbatim. The
 * provenance record names the actual source and applied mutation rows without
 * fabricating contribution spans.
 */
export function mutagenesisPayload(
  source: MoleculeDocument,
  name: string,
  mutations: readonly MutagenesisMutation[],
  kit: MutagenesisKit,
  product: MutagenesisApplyOutput,
): CreateDocumentPayload {
  const { record } = mutagenesisProvenanceRecord(source, mutations, kit, product);
  return createPayloadFromProduct({
    product: product.residues,
    name,
    topology: source.topology,
    provenance: [record],
  });
}
