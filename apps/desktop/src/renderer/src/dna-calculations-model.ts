/**
 * DNA-calculations view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module does not count bases,
 * sum residue masses, divide a weight or choose an A260 constant. It chooses the
 * scope (the whole molecule, or exactly one range selection), maps the dialog's
 * parameters onto the existing in-process `dna-calculations` operation, and
 * formats the validated output for display.
 *
 * Conventions this module owns, defined once for the UI:
 * - a scope of `molecule` sends the document's residues and its topology; a
 *   scope of `selection` sends the selected sub-range and declares it linear,
 *   because a fragment cut out of a circular molecule has two free ends and the
 *   legacy dialog computed a selection with `circular=False` as well;
 * - `doubleStranded` defaults from the document's strandedness and is forced
 *   off for RNA, which the operation always treats as one strand;
 * - a `0` molecular weight is the legacy statement for a residue the mass table
 *   cannot evaluate (an IUPAC ambiguity code). It is displayed as Unavailable
 *   with that reason, never as `0 Da` or a fabricated mass;
 * - precision: molecular weight to 0.01 Da, GC to 0.01 %, and the two mass
 *   conversions to six significant digits, so a real difference (strandedness,
 *   topology, one base) stays visible instead of being rounded away. The A260
 *   unit is a published constant and is shown as its integer value.
 */
import type { MoleculeDocument, ScienceEngine, ScienceResult, Span } from "@slapgene/core";
import {
  createSlapGeneScienceEngine,
  type DnaCalculationsOutput,
  type DnaCalculationsParameters,
} from "@slapgene/science";
import type { SequenceContent } from "./document-content";

export type CalculationsScope = "molecule" | "selection";

/** The subsequence actually sent to `dna-calculations`, with document coordinates. */
export interface CalculationWindow {
  readonly residues: string;
  readonly source: CalculationsScope;
  /** 0-based inclusive start in the document. */
  readonly documentStart: number;
  /** 0-based exclusive end in the document. */
  readonly documentEnd: number;
  /** How many range spans the selection carried. */
  readonly selectionRanges: number;
}

/** The parameters the dialog resolves and the operation receives. */
export interface CalculationsParameterView {
  readonly doubleStranded: boolean;
  readonly circular: boolean;
}

export interface CalculationRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export interface CalculationWindowChoice {
  readonly ok: true;
  readonly window: CalculationWindow;
}

export type CalculationScopeChoice = CalculationWindowChoice | CalculationRefusal;

export type CalculationRowId =
  | "length"
  | "a"
  | "c"
  | "g"
  | "t"
  | "u"
  | "other"
  | "gc"
  | "molecular-weight"
  | "pmol-per-ug"
  | "ug-per-pmol"
  | "a260";

/** One displayed quantity. `raw` is the operation's own number, never a re-derivation. */
export interface CalculationRow {
  readonly id: CalculationRowId;
  readonly label: string;
  /** The complete display text, unit included. */
  readonly value: string;
  readonly raw: number | null;
  /** The reason the row has no value; null when `raw` is defined. */
  readonly unavailableReason: string | null;
}

export interface CalculationsReport {
  readonly rows: readonly CalculationRow[];
  /** False on the legacy zero-weight path; the rows state why. */
  readonly molecularWeightAvailable: boolean;
  readonly unavailableReason: string | null;
}

export interface DnaCalculationsRequest {
  /** The sequence content calculated over; a whole `MoleculeDocument` satisfies it. */
  readonly document: SequenceContent;
  readonly selection: readonly Span[];
  readonly scope: CalculationsScope;
  /** The dialog's toggle; ignored for RNA, where the operation forces one strand. */
  readonly doubleStranded: boolean;
}

export interface DnaCalculationsSuccess {
  readonly ok: true;
  readonly window: CalculationWindow;
  readonly parameters: CalculationsParameterView;
  readonly output: DnaCalculationsOutput;
  readonly report: CalculationsReport;
}

export interface DnaCalculationsFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type DnaCalculationsOutcome = DnaCalculationsSuccess | DnaCalculationsFailure;

/** The stated reason the mass and its conversions are unavailable. */
export const UNDEFINED_MASS_REASON =
  "The sequence contains a residue with no exact mass (an IUPAC ambiguity code such as N or R). " +
  "The legacy calculation reports 0 Da for that input, so the molecular weight and both mass " +
  "conversions are unavailable rather than a fabricated number; length, base counts, GC and the " +
  "A260 unit stay defined.";

/** Refusal codes this module owns; every other failure is the operation's own. */
export const CALCULATIONS_REFUSAL_CODES = Object.freeze({
  unsupportedMolecule: "calculations.unsupported-molecule",
  emptyDocument: "calculations.empty-document",
  noSelection: "calculations.no-selection",
  multiRange: "calculations.multi-range",
});

const GROUPED_TWO_DECIMALS = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const GROUPED_INTEGER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const SIX_SIGNIFICANT_DIGITS = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 6,
  maximumFractionDigits: 6,
});

/** Molecular weight in Da, two decimals: 0.01 Da is far below the model's resolution. */
export function formatMolecularWeight(da: number): string {
  return `${GROUPED_TWO_DECIMALS.format(da)} Da`;
}

/** GC as a percentage with two decimals. */
export function formatGcPercent(fraction: number): string {
  return `${(fraction * 100).toFixed(2)}%`;
}

/** pmol per µg of the molecule at six significant digits. */
export function formatPmolPerMicrogram(value: number): string {
  return SIX_SIGNIFICANT_DIGITS.format(value);
}

/** µg per pmol of the molecule at six significant digits. */
export function formatMicrogramsPerPmol(value: number): string {
  return SIX_SIGNIFICANT_DIGITS.format(value);
}

/** The published A260 constant in µg/ml, shown as the integer it is. */
export function formatMicrogramsPerMl(value: number): string {
  return `${GROUPED_INTEGER.format(value)} µg/ml`;
}

/** Base counts group thousands; a count is a count, not a rounded quantity. */
export function formatBaseCount(count: number): string {
  return GROUPED_INTEGER.format(count);
}

/**
 * Length unit. A double-stranded molecule is measured in base pairs; a single
 * strand (single-stranded DNA or RNA) is measured in nucleotides.
 */
export function lengthUnit(
  molecule: MoleculeDocument["molecule"],
  doubleStranded: boolean,
): string {
  return molecule === "dna" && doubleStranded ? "bp" : "nt";
}

/** A length with its unit, e.g. `2,686 bp` or `100 nt`. */
export function formatLength(
  length: number,
  molecule: MoleculeDocument["molecule"],
  doubleStranded: boolean,
): string {
  return `${GROUPED_INTEGER.format(length)} ${lengthUnit(molecule, doubleStranded)}`;
}

/** `whole molecule` or `selection 1–100` (1-based inclusive). */
export function describeCalculationWindow(window: CalculationWindow): string {
  return window.source === "selection"
    ? `selection ${String(window.documentStart + 1)}–${String(window.documentEnd)}`
    : "whole molecule";
}

/** The double-stranded default comes from the document, not from a local guess. */
export function defaultDoubleStranded(document: MoleculeDocument): boolean {
  return document.molecule === "dna" && document.strandedness === "double";
}

/** RNA is always one strand, so its toggle is disabled with a stated reason. */
export function strandednessToggleEnabled(document: MoleculeDocument): boolean {
  return document.molecule === "dna";
}

/**
 * Map the dialog's controls onto the operation's parameters.
 *
 * `circular` follows the document only for the whole molecule; a selection is a
 * linear sub-range. RNA reports single-stranded whatever the toggle says,
 * matching the operation's own rule.
 */
export function calculationParameters(
  document: Pick<MoleculeDocument, "molecule" | "topology">,
  scope: CalculationsScope,
  doubleStranded: boolean,
): CalculationsParameterView {
  return {
    doubleStranded: document.molecule === "rna" ? false : doubleStranded,
    circular: scope === "molecule" && document.topology === "circular",
  };
}

/**
 * Resolve the analysed residues.
 *
 * `molecule` is the whole document. `selection` requires exactly one range: a
 * caret-only or empty selection is refused by name because it would silently
 * become the whole molecule, and more than one range is refused because joining
 * disjoint regions would compute a molecule the user did not select.
 */
export function chooseCalculationWindow(
  document: Pick<MoleculeDocument, "residues">,
  selection: readonly Span[],
  scope: CalculationsScope,
): CalculationScopeChoice {
  const length = document.residues.length;
  if (scope === "molecule") {
    return {
      ok: true,
      window: {
        residues: document.residues,
        source: "molecule",
        documentStart: 0,
        documentEnd: length,
        selectionRanges: 0,
      },
    };
  }
  const ranges = selection
    .filter((span) => span.kind === "range" && span.end > span.start)
    .map((span) => ({
      start: Math.min(Math.max(span.start, 0), length),
      end: Math.min(Math.max(span.end, 0), length),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);
  if (ranges.length === 0) {
    return {
      ok: false,
      code: CALCULATIONS_REFUSAL_CODES.noSelection,
      message:
        "The Selection scope needs one range selected in the sequence view. Select a region, " +
        "or choose Whole molecule to calculate the whole document.",
    };
  }
  if (ranges.length > 1) {
    return {
      ok: false,
      code: CALCULATIONS_REFUSAL_CODES.multiRange,
      message:
        `The selection has ${String(ranges.length)} ranges. DNA calculations need one contiguous ` +
        "range; select a single region, or choose Whole molecule.",
    };
  }
  const range = ranges[0];
  if (range === undefined) {
    return {
      ok: false,
      code: CALCULATIONS_REFUSAL_CODES.noSelection,
      message:
        "The Selection scope needs one range selected in the sequence view. Select a region, " +
        "or choose Whole molecule to calculate the whole document.",
    };
  }
  return {
    ok: true,
    window: {
      residues: document.residues.slice(range.start, range.end),
      source: "selection",
      documentStart: range.start,
      documentEnd: range.end,
      selectionRanges: 1,
    },
  };
}

function unavailableRow(id: CalculationRowId, label: string): CalculationRow {
  return {
    id,
    label,
    value: "Unavailable",
    raw: null,
    unavailableReason: UNDEFINED_MASS_REASON,
  };
}

/**
 * Turn the operation's output into the displayed quantities.
 *
 * Every number is the operation's own; this function only formats and decides
 * that a zero molecular weight is Unavailable. No count, fraction, mass,
 * conversion or constant is recomputed here.
 */
export function buildCalculationsReport(
  output: DnaCalculationsOutput,
  molecule: MoleculeDocument["molecule"],
  doubleStranded: boolean,
): CalculationsReport {
  const rna = molecule === "rna";
  const pyrimidine = rna
    ? { id: "u" as const, label: "U", count: output.baseCounts.U ?? 0 }
    : { id: "t" as const, label: "T", count: output.baseCounts.T ?? 0 };
  const massAvailable = output.molecularWeight !== 0;
  const rows: CalculationRow[] = [
    {
      id: "length",
      label: "Length",
      value: formatLength(output.length, molecule, doubleStranded),
      raw: output.length,
      unavailableReason: null,
    },
    {
      id: "a",
      label: "A",
      value: formatBaseCount(output.baseCounts.A),
      raw: output.baseCounts.A,
      unavailableReason: null,
    },
    {
      id: "c",
      label: "C",
      value: formatBaseCount(output.baseCounts.C),
      raw: output.baseCounts.C,
      unavailableReason: null,
    },
    {
      id: "g",
      label: "G",
      value: formatBaseCount(output.baseCounts.G),
      raw: output.baseCounts.G,
      unavailableReason: null,
    },
    {
      id: pyrimidine.id,
      label: pyrimidine.label,
      value: formatBaseCount(pyrimidine.count),
      raw: pyrimidine.count,
      unavailableReason: null,
    },
    {
      id: "other",
      label: "Other bases",
      value: formatBaseCount(output.baseCounts.other),
      raw: output.baseCounts.other,
      unavailableReason: null,
    },
    {
      id: "gc",
      label: "GC content",
      value: formatGcPercent(output.gcFraction),
      raw: output.gcFraction,
      unavailableReason: null,
    },
  ];
  if (massAvailable) {
    rows.push(
      {
        id: "molecular-weight",
        label: "Molecular weight",
        value: formatMolecularWeight(output.molecularWeight),
        raw: output.molecularWeight,
        unavailableReason: null,
      },
      {
        id: "pmol-per-ug",
        label: "pmol / µg",
        value: formatPmolPerMicrogram(output.pmolPerUg),
        raw: output.pmolPerUg,
        unavailableReason: null,
      },
      {
        id: "ug-per-pmol",
        label: "µg / pmol",
        value: formatMicrogramsPerPmol(output.ugPerPmol),
        raw: output.ugPerPmol,
        unavailableReason: null,
      },
    );
  } else {
    rows.push(
      unavailableRow("molecular-weight", "Molecular weight"),
      unavailableRow("pmol-per-ug", "pmol / µg"),
      unavailableRow("ug-per-pmol", "µg / pmol"),
    );
  }
  rows.push({
    id: "a260",
    label: "1 A₂₆₀ unit",
    value: formatMicrogramsPerMl(output.ugPerMlPerA260),
    raw: output.ugPerMlPerA260,
    unavailableReason: null,
  });
  return {
    rows,
    molecularWeightAvailable: massAvailable,
    unavailableReason: massAvailable ? null : UNDEFINED_MASS_REASON,
  };
}

let sharedEngine: ScienceEngine | null = null;

/** The renderer's in-process science engine; there is no IPC boundary for calculations. */
export function dnaCalculationsScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = createSlapGeneScienceEngine();
  }
  return sharedEngine;
}

function capabilityVersion(engine: ScienceEngine, operation: string): string {
  const capability = engine.capabilities().find((entry) => entry.operation === operation);
  if (capability === undefined) {
    throw new Error(`The science engine does not advertise ${operation}`);
  }
  return capability.version;
}

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): DnaCalculationsFailure {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

/** The refusal for a window that carries no residues to calculate. */
function emptyWindowRefusal(window: CalculationWindow): DnaCalculationsFailure {
  return {
    ok: false,
    code: CALCULATIONS_REFUSAL_CODES.emptyDocument,
    message:
      window.source === "selection"
        ? "The selected range has no residues to calculate"
        : "The active document has no residues to calculate",
  };
}

/**
 * Compute one scope with the existing `dna-calculations` operation.
 *
 * The only refusals this module adds are the ones the operation cannot see: a
 * protein document, an empty document, and a selection that is absent or not
 * contiguous. The four parameters cross unchanged, so a malformed request would
 * surface as the engine's own `science.invalid-parameters` instead of a local
 * second rule set.
 */
export async function computeDnaCalculations(
  engine: ScienceEngine,
  request: DnaCalculationsRequest,
): Promise<DnaCalculationsOutcome> {
  if (request.document.molecule === "protein") {
    return {
      ok: false,
      code: CALCULATIONS_REFUSAL_CODES.unsupportedMolecule,
      message:
        "DNA calculations need a DNA or RNA document; this document is PROTEIN. Protein " +
        "calculations are not in this slice.",
    };
  }
  const choice = chooseCalculationWindow(request.document, request.selection, request.scope);
  if (!choice.ok) return choice;
  const window = choice.window;
  if (window.residues.length === 0) return emptyWindowRefusal(window);
  const parameters = calculationParameters(request.document, request.scope, request.doubleStranded);
  // The envelope needs one strandedness; for RNA and a single-stranded DNA
  // toggle it is the molecule's one strand, and the operation's `doubleStranded`
  // parameter stays the authority for DNA.
  const strandedness =
    request.document.molecule === "rna" || !parameters.doubleStranded ? "single" : "double";
  const operationParameters: DnaCalculationsParameters = {
    doubleStranded: parameters.doubleStranded,
    circular: parameters.circular,
  };

  const result = await engine.run({
    schemaVersion: 1,
    requestId: "dna-calculations-view",
    operation: "dna-calculations",
    capabilityVersion: capabilityVersion(engine, "dna-calculations"),
    parameters: operationParameters,
    inputs: [
      {
        kind: "sequence",
        molecule: request.document.molecule,
        topology: request.scope === "molecule" ? request.document.topology : "linear",
        strandedness,
        residues: window.residues,
      },
    ],
  });
  if (result.status !== "ok") return failureFrom(result);
  const output = result.outputs[0]?.value as unknown as DnaCalculationsOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The DNA calculations operation returned no output",
    };
  }
  return {
    ok: true,
    window,
    parameters,
    output,
    report: buildCalculationsReport(output, request.document.molecule, parameters.doubleStranded),
  };
}
