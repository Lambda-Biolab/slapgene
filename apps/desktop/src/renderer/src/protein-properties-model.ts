/**
 * Protein Properties view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module does not sum residue
 * masses, count cysteines, bisect a pI, divide an extinction coefficient or
 * choose a composition denominator. It resolves the selection, maps the dialog's
 * pH onto the existing in-process `protein-properties` operation, and formats
 * the validated output as the two-column table and the composition table.
 *
 * Conventions this module owns, defined once for the UI:
 * - the whole-protein column is always computed; the selection column exists only
 *   when the sequence view carries exactly one non-empty range, clamped to the
 *   document. More than one range is not joined: the whole column is shown with
 *   a stated reason the selection column is absent;
 * - the pH is the dialog's chosen value from `PROTEIN_PH_OPTIONS`, defaulting to
 *   7.0 (the guide's value), and every change re-queries the operation;
 * - rounding happens here, once, at presentation: mass to 0.01 Da, absorbance,
 *   charge and pI to two decimals, composition percent to one decimal, and
 *   counts and extinction coefficients as the integers they are.
 */
import type { MoleculeDocument, ScienceEngine, ScienceResult, Span } from "@slapgene/core";
import {
  createSlapGeneScienceEngine,
  type ProteinPropertiesBlock,
  type ProteinPropertiesOutput,
  type ProteinPropertiesParameters,
} from "@slapgene/science";

/** The pH values the Properties dialog offers, matching the guide's selector. */
export const PROTEIN_PH_OPTIONS: readonly number[] = Object.freeze([5, 6, 7, 7.4, 8, 9, 10]);

/** The pH the Charge row is evaluated at until the user chooses another. */
export const DEFAULT_PROTEIN_PH = 7;

/** Refusal codes this module owns; every other failure is the operation's own. */
export const PROTEIN_PROPERTIES_REFUSAL_CODES = Object.freeze({
  unsupportedMolecule: "protein-properties.unsupported-molecule",
  emptyDocument: "protein-properties.empty-document",
});

/** The 0-based half-open span sent to the operation. */
export interface ProteinSelection {
  readonly start: number;
  readonly end: number;
}

/**
 * The selection decision for one dialog open.
 *
 * `selection` is null when there is no column to compute; `omittedReason` states
 * why a multi-range selection was not joined into one span, so the view can say
 * it rather than show an empty column.
 */
export interface ProteinSelectionChoice {
  readonly selection: ProteinSelection | null;
  readonly omittedReason: string | null;
}

export type ProteinPropertyRowId =
  | "length"
  | "molecular-weight"
  | "monoisotopic-molecular-weight"
  | "extinction-reduced"
  | "extinction-oxidized"
  | "absorbance-reduced"
  | "absorbance-oxidized"
  | "isoelectric-point"
  | "charge";

/** One displayed quantity. The raw numbers are the operation's own, never re-derived. */
export interface ProteinPropertyRow {
  readonly id: ProteinPropertyRowId;
  readonly label: string;
  readonly whole: string;
  readonly selection: string | null;
  readonly wholeRaw: number;
  readonly selectionRaw: number | null;
}

/** One row of the composition table: 20 standard residues, both columns. */
export interface ProteinCompositionRow {
  readonly residue: string;
  readonly code: string;
  readonly name: string;
  readonly wholeNumber: string;
  readonly wholePercent: string;
  readonly selectionNumber: string | null;
  readonly selectionPercent: string | null;
}

export interface ProteinPropertiesReport {
  readonly properties: readonly ProteinPropertyRow[];
  readonly composition: readonly ProteinCompositionRow[];
}

export interface ProteinPropertiesRequest {
  /** The residues and alphabet properties are read from; a document satisfies it. */
  readonly document: Pick<MoleculeDocument, "residues" | "molecule">;
  /** The active surface's selection at the moment the dialog opens. */
  readonly selection: readonly Span[];
  /** The dialog's pH choice; re-querying with another pH is how the row updates. */
  readonly ph: number;
}

export interface ProteinPropertiesSuccess {
  readonly ok: true;
  readonly ph: number;
  readonly selection: ProteinSelection | null;
  readonly omittedReason: string | null;
  readonly output: ProteinPropertiesOutput;
  readonly report: ProteinPropertiesReport;
}

export interface ProteinPropertiesFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type ProteinPropertiesOutcome = ProteinPropertiesSuccess | ProteinPropertiesFailure;

/** Three-letter code and residue name for the composition table, in one-letter order. */
export const PROTEIN_AMINO_ACID_INFO: Readonly<
  Record<string, { readonly code: string; readonly name: string }>
> = Object.freeze({
  A: { code: "Ala", name: "Alanine" },
  C: { code: "Cys", name: "Cysteine" },
  D: { code: "Asp", name: "Aspartic acid" },
  E: { code: "Glu", name: "Glutamic acid" },
  F: { code: "Phe", name: "Phenylalanine" },
  G: { code: "Gly", name: "Glycine" },
  H: { code: "His", name: "Histidine" },
  I: { code: "Ile", name: "Isoleucine" },
  K: { code: "Lys", name: "Lysine" },
  L: { code: "Leu", name: "Leucine" },
  M: { code: "Met", name: "Methionine" },
  N: { code: "Asn", name: "Asparagine" },
  P: { code: "Pro", name: "Proline" },
  Q: { code: "Gln", name: "Glutamine" },
  R: { code: "Arg", name: "Arginine" },
  S: { code: "Ser", name: "Serine" },
  T: { code: "Thr", name: "Threonine" },
  V: { code: "Val", name: "Valine" },
  W: { code: "Trp", name: "Tryptophan" },
  Y: { code: "Tyr", name: "Tyrosine" },
});

const GROUPED_INTEGER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const TWO_DECIMALS = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const GROUPED_TWO_DECIMALS = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Length in residues, e.g. `267 aa`. */
export function formatProteinLength(length: number): string {
  return `${GROUPED_INTEGER.format(length)} aa`;
}

/** A molecular weight in Da at two decimals: 0.01 Da is below the model's resolution. */
export function formatDalton(da: number): string {
  return `${GROUPED_TWO_DECIMALS.format(da)} Da`;
}

/** A molar extinction coefficient with its published unit. */
export function formatExtinction(coefficient: number): string {
  return `${GROUPED_INTEGER.format(coefficient)} M⁻¹ cm⁻¹`;
}

/** A280 of a 0.1 % solution, two decimals. */
export function formatAbsorbance(value: number): string {
  return TWO_DECIMALS.format(value);
}

/** Isoelectric point, two decimals. */
export function formatIsoelectricPoint(value: number): string {
  return TWO_DECIMALS.format(value);
}

/** Net charge, two decimals. */
export function formatCharge(value: number): string {
  return TWO_DECIMALS.format(value);
}

/** Composition percent at the one decimal the guide shows. */
export function formatCompositionPercent(percent: number): string {
  return `${percent.toFixed(1)}%`;
}

/** Composition number as an exact grouped count. */
export function formatCompositionNumber(count: number): string {
  return GROUPED_INTEGER.format(count);
}

/** The pH as the label and the selector show it, e.g. `7.0`. */
export function formatPh(ph: number): string {
  return ph.toFixed(1);
}

/**
 * Resolve the selection column from the surface spans.
 *
 * Spans are filtered to non-empty ranges, clamped to the document and sorted;
 * a caret or a range that clamps to nothing does not create a column. More than
 * one range is refused as a column with a named reason, because concatenating
 * disjoint regions would compute a peptide the user did not select.
 */
export function chooseProteinSelection(
  spans: readonly Span[],
  length: number,
): ProteinSelectionChoice {
  const ranges = spans
    .filter((span) => span.kind === "range" && span.end > span.start)
    .map((span) => ({
      start: Math.min(Math.max(span.start, 0), length),
      end: Math.min(Math.max(span.end, 0), length),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);
  if (ranges.length === 0) {
    return { selection: null, omittedReason: null };
  }
  if (ranges.length > 1) {
    return {
      selection: null,
      omittedReason:
        `The sequence view has ${String(ranges.length)} ranges selected. The Properties selection ` +
        "column needs one contiguous range, so only the whole-protein column is shown.",
    };
  }
  const range = ranges[0];
  if (range === undefined) {
    return { selection: null, omittedReason: null };
  }
  return { selection: { start: range.start, end: range.end }, omittedReason: null };
}

/** `whole protein and selection 6–25`, or why only the whole column is shown. */
export function describeProteinScope(choice: ProteinSelectionChoice): string {
  if (choice.selection !== null) {
    return `whole protein and selection ${String(choice.selection.start + 1)}–${String(
      choice.selection.end,
    )}`;
  }
  if (choice.omittedReason !== null) {
    return "whole protein only";
  }
  return "whole protein only (no range selected)";
}

type CompositionEntry = NonNullable<ProteinPropertiesBlock["composition"]>[number];

interface PropertySpec {
  readonly id: ProteinPropertyRowId;
  readonly label: string;
  readonly whole: number;
  readonly selection: number | null;
  readonly format: (value: number) => string;
}

function propertyRow(spec: PropertySpec): ProteinPropertyRow {
  return {
    id: spec.id,
    label: spec.label,
    whole: spec.format(spec.whole),
    wholeRaw: spec.whole,
    selection: spec.selection === null ? null : spec.format(spec.selection),
    selectionRaw: spec.selection,
  };
}

/** Read the selection column's value, or null when the operation returned none. */
function selectionValue(
  selection: ProteinPropertiesBlock | null,
  read: (block: ProteinPropertiesBlock) => number,
): number | null {
  return selection === null ? null : read(selection);
}

/** The nine property rows, each pairing the operation's number with its formatter. */
function propertySpecs(output: ProteinPropertiesOutput): readonly PropertySpec[] {
  const whole = output.whole;
  const selection = output.selection;
  return [
    {
      id: "length",
      label: "Length",
      whole: whole.length,
      selection: selectionValue(selection, (block) => block.length),
      format: formatProteinLength,
    },
    {
      id: "molecular-weight",
      label: "Molecular weight (average)",
      whole: whole.molecularWeight,
      selection: selectionValue(selection, (block) => block.molecularWeight),
      format: formatDalton,
    },
    {
      id: "monoisotopic-molecular-weight",
      label: "Molecular weight (monoisotopic)",
      whole: whole.monoisotopicMolecularWeight,
      selection: selectionValue(selection, (block) => block.monoisotopicMolecularWeight),
      format: formatDalton,
    },
    {
      id: "extinction-reduced",
      label: "Extinction coefficient, reduced (280 nm)",
      whole: whole.extinctionCoefficient.reduced,
      selection: selectionValue(selection, (block) => block.extinctionCoefficient.reduced),
      format: formatExtinction,
    },
    {
      id: "extinction-oxidized",
      label: "Extinction coefficient, oxidized (280 nm)",
      whole: whole.extinctionCoefficient.oxidized,
      selection: selectionValue(selection, (block) => block.extinctionCoefficient.oxidized),
      format: formatExtinction,
    },
    {
      id: "absorbance-reduced",
      label: "Absorbance (280 nm, 0.1 %), reduced",
      whole: whole.absorbance.reduced,
      selection: selectionValue(selection, (block) => block.absorbance.reduced),
      format: formatAbsorbance,
    },
    {
      id: "absorbance-oxidized",
      label: "Absorbance (280 nm, 0.1 %), oxidized",
      whole: whole.absorbance.oxidized,
      selection: selectionValue(selection, (block) => block.absorbance.oxidized),
      format: formatAbsorbance,
    },
    {
      id: "isoelectric-point",
      label: "Isoelectric point",
      whole: whole.isoelectricPoint,
      selection: selectionValue(selection, (block) => block.isoelectricPoint),
      format: formatIsoelectricPoint,
    },
    {
      id: "charge",
      label: `Charge at pH ${formatPh(output.ph)}`,
      whole: whole.charge,
      selection: selectionValue(selection, (block) => block.charge),
      format: formatCharge,
    },
  ];
}

interface AminoAcidInfo {
  readonly code: string;
  readonly name: string;
}

function residueCode(info: AminoAcidInfo | undefined, residue: string): string {
  return info?.code ?? residue;
}

function residueName(info: AminoAcidInfo | undefined, residue: string): string {
  return info?.name ?? residue;
}

function selectionCount(inSelection: CompositionEntry | undefined): number {
  return inSelection?.number ?? 0;
}

function selectionPercent(inSelection: CompositionEntry | undefined): number {
  return inSelection?.percent ?? 0;
}

function compositionRow(
  entry: CompositionEntry,
  selected: ReadonlyMap<string, CompositionEntry> | null,
): ProteinCompositionRow {
  const info = PROTEIN_AMINO_ACID_INFO[entry.residue];
  const inSelection = selected?.get(entry.residue);
  return {
    residue: entry.residue,
    code: residueCode(info, entry.residue),
    name: residueName(info, entry.residue),
    wholeNumber: formatCompositionNumber(entry.number),
    wholePercent: formatCompositionPercent(entry.percent),
    selectionNumber:
      selected === null ? null : formatCompositionNumber(selectionCount(inSelection)),
    selectionPercent:
      selected === null ? null : formatCompositionPercent(selectionPercent(inSelection)),
  };
}

/**
 * Turn the operation's output into the two-column table and the composition
 * table.
 *
 * Every number is the operation's own; this function formats and pairs the
 * selection column by residue. It recomputes no mass, coefficient, pI, charge or
 * percentage.
 */
export function buildProteinPropertiesReport(
  output: ProteinPropertiesOutput,
): ProteinPropertiesReport {
  const selectionBlock = output.selection;
  const properties = propertySpecs(output).map(propertyRow);
  const selected =
    selectionBlock === null
      ? null
      : new Map((selectionBlock.composition ?? []).map((entry) => [entry.residue, entry] as const));
  const composition = output.whole.composition.map((entry) => compositionRow(entry, selected));
  return { properties, composition };
}

let sharedEngine: ScienceEngine | null = null;

/** The renderer's in-process science engine; the Properties view has no IPC boundary. */
export function proteinPropertiesScienceEngine(): ScienceEngine {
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

function failureFrom(
  result: Extract<ScienceResult, { status: "error" }>,
): ProteinPropertiesFailure {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

/**
 * Compute the Properties value for the active protein document.
 *
 * The refusals this module adds are the ones the operation cannot see: a
 * non-protein document and an empty document. The selection span and pH cross
 * unchanged, so a malformed request would surface as the engine's own
 * `science.invalid-parameters` instead of a local second rule set.
 */
export async function computeProteinProperties(
  engine: ScienceEngine,
  request: ProteinPropertiesRequest,
): Promise<ProteinPropertiesOutcome> {
  if (request.document.molecule !== "protein") {
    return {
      ok: false,
      code: PROTEIN_PROPERTIES_REFUSAL_CODES.unsupportedMolecule,
      message:
        "Protein properties need a PROTEIN document; this document is " +
        `${request.document.molecule.toUpperCase()}. Open the protein document or use DNA ` +
        "calculations for a nucleotide document.",
    };
  }
  if (request.document.residues.length === 0) {
    return {
      ok: false,
      code: PROTEIN_PROPERTIES_REFUSAL_CODES.emptyDocument,
      message: "The active protein document has no residues to calculate",
    };
  }
  const choice = chooseProteinSelection(request.selection, request.document.residues.length);
  const parameters: ProteinPropertiesParameters =
    choice.selection === null
      ? { ph: request.ph }
      : { ph: request.ph, selection: choice.selection };

  const result = await engine.run({
    schemaVersion: 1,
    requestId: "protein-properties-view",
    operation: "protein-properties",
    capabilityVersion: capabilityVersion(engine, "protein-properties"),
    parameters,
    inputs: [
      {
        kind: "sequence",
        molecule: "protein",
        topology: "linear",
        strandedness: "single",
        residues: request.document.residues,
      },
    ],
  });
  if (result.status !== "ok") return failureFrom(result);
  const output = result.outputs[0]?.value as unknown as ProteinPropertiesOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The protein properties operation returned no output",
    };
  }
  return {
    ok: true,
    ph: output.ph,
    selection: choice.selection,
    omittedReason: choice.omittedReason,
    output,
    report: buildProteinPropertiesReport(output),
  };
}
