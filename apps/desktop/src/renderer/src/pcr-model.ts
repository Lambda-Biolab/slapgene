/**
 * PCR view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never searches a
 * template for a primer, assembles an amplicon or fuses two fragments. It maps
 * the dialog's mode and fields into one request per mode, calls the existing
 * in-process operation (`pcr-amplification`, `pcr-inverse`,
 * `pcr-overlap-extension`) and returns the operation's product verbatim.
 *
 * Scope rules the UI owns:
 * - the template is a whole open document; the operation decides whether the
 *   primer pair gives exactly one product;
 * - the circular flag is the document's topology, because the operation slices
 *   a circular template across the origin only when it is told so;
 * - a fragment without a chosen document is sent as an empty DNA input, so the
 *   operation's own diagnostic is the refusal instead of a locally invented
 *   message;
 * - every refusal is the science diagnostic by code and message; this module
 *   never substitutes a blank or guessed product.
 *
 * The operation now resolves each primer's exact 3' annealing footprint, keeps a
 * non-annealing 5' tail in the product and reports both boundaries, so this
 * model carries `annealing` and the chosen polymerase's `ends` through from the
 * output unchanged. It still never searches a template, joins a tail or decides
 * which bases overhang.
 *
 * Honest limits of the model:
 * - annealing is exact over the 3' footprint, so a mismatch or a degenerate
 *   base inside it is refused rather than tolerated;
 * - the polymerase choice changes the declared product ends only;
 * - overlap extension fuses at the longest exact terminal overlap, and a
 *   zero-length overlap is a plain concatenation.
 */
import type {
  MoleculeDocument,
  Primer,
  ProvenanceRecord,
  ScienceEngine,
  ScienceResult,
  ScienceSequenceInput,
  Span,
} from "@slapgene/core";
import { createSlapGeneScienceEngine, type PcrOutput } from "@slapgene/science";

/** The three PCR operations this dialog exposes. */
export type PcrMode = "amplify" | "inverse" | "overlap";

/** A template as the operation receives it: residues plus the flags it reads. */
export interface PcrTemplate {
  /** The open document the template came from; null only for a blank slot. */
  readonly documentId: string | null;
  readonly name: string;
  readonly residues: string;
  readonly molecule: "dna" | "rna" | "protein";
  readonly topology: "linear" | "circular";
  readonly strandedness: "double" | "single";
}

/**
 * A document primer with the binding site the SnapGene codec stores.
 *
 * The site is a 0-based inclusive `start-end` location on the top strand and
 * `boundStrand` 0 (bottom strand, a forward primer) or 1 (top strand, a reverse
 * primer). `bindingStart`/`bindingEnd` are the 1-based inclusive span the
 * dialog displays. A primer with no stored site is still offered by name and
 * sequence, with a null site, so the source is never invented.
 */
export interface PcrPrimerAnnotation {
  readonly primerId: string;
  readonly name: string;
  readonly sequence: string;
  /** 0-based half-open top-strand span, or null when no site is stored. */
  readonly span: Span | null;
  readonly strand: "forward" | "reverse" | null;
  readonly bindingStart: number | null;
  readonly bindingEnd: number | null;
}

export interface PcrPrimerChoice {
  readonly sequence: string;
  readonly annotation: PcrPrimerAnnotation | null;
}

export interface PcrFragmentRequest {
  readonly template: PcrTemplate;
  readonly forwardPrimer: string;
  readonly reversePrimer: string;
}

/** The operation's annealing report, when a 5' tail made it necessary. */
export type PcrAnnealingReport = NonNullable<PcrOutput["annealing"]>;
/** The chosen polymerase's declared end change. */
export type PcrPolymeraseReport = NonNullable<PcrOutput["polymerase"]>;

export type PcrSuccess = {
  readonly ok: true;
  readonly mode: PcrMode;
  /** The operation's product, copied verbatim, 5' tails included. */
  readonly product: string;
  readonly length: number;
  /** Template inputs the operation amplified: 1, or one per fragment. */
  readonly templateCount: number;
  /** Joins between adjacent fragment products; null outside overlap mode. */
  readonly junctions: number | null;
  /** The operation's annealing boundaries, present only for a tailed pair. */
  readonly annealing: PcrAnnealingReport | null;
  /** The chosen polymerase's declared end change, when one was applied. */
  readonly polymerase: PcrPolymeraseReport | null;
};

export type PcrFailure = {
  readonly ok: false;
  readonly mode: PcrMode;
  readonly code: string;
  readonly message: string;
  readonly templateCount: number;
};

export type PcrOutcome = PcrSuccess | PcrFailure;

export interface ProductPreview {
  readonly text: string;
  readonly truncated: boolean;
  readonly total: number;
}

/** Base upper bound on the preview; the operation's product is never altered. */
export const PRODUCT_PREVIEW_BASES = 120;

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function pcrScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = createSlapGeneScienceEngine();
  }
  return sharedEngine;
}

export function pcrTemplateFromDocument(document: MoleculeDocument): PcrTemplate {
  return {
    documentId: document.documentId,
    name: document.name,
    residues: document.residues,
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
  };
}

/** The blank input a fragment row without a chosen document sends. */
export function emptyPcrTemplate(): PcrTemplate {
  return {
    documentId: null,
    name: "",
    residues: "",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read the stored binding site from a primer's `snapgene.bindingSite` metadata.
 * A malformed site is ignored rather than repaired: the primer is still offered
 * by name and sequence, and the operation remains the authority on annealing.
 */
function bindingSiteOf(primer: Primer): {
  readonly span: Span;
  readonly strand: "forward" | "reverse";
} | null {
  const snapgene = recordField(primer.metadata, "snapgene");
  const site = recordField(snapgene, "bindingSite");
  if (site === null) return null;
  const location = site["location"];
  const boundStrand = site["boundStrand"];
  if (typeof location !== "string") return null;
  if (boundStrand !== "0" && boundStrand !== "1") return null;
  const span = parseBindingSpan(location);
  if (span === null) return null;
  return {
    span,
    strand: boundStrand === "1" ? "reverse" : "forward",
  };
}

/** The nested record at `key`, or null when the value is not an object. */
function recordField(value: unknown, key: string): Readonly<Record<string, unknown>> | null {
  if (!isRecord(value)) return null;
  const field = value[key];
  return isRecord(field) ? field : null;
}

/** Parse the `start-endInclusive` location string into an exclusive-end span. */
function parseBindingSpan(location: string): Span | null {
  const match = /^(\d+)-(\d+)$/u.exec(location);
  if (match === null) return null;
  const start = Number(match[1]);
  const endInclusive = Number(match[2]);
  if (!Number.isInteger(start) || !Number.isInteger(endInclusive)) return null;
  if (start < 0 || endInclusive < start) return null;
  return { kind: "range", start, end: endInclusive + 1 };
}

/** Every document primer as a PCR primer source, in document order. */
export function primerAnnotations(document: MoleculeDocument): readonly PcrPrimerAnnotation[] {
  return document.primers.map((primer) => {
    const site = bindingSiteOf(primer);
    return {
      primerId: primer.id,
      name: primer.name,
      sequence: primer.sequence,
      span: site?.span ?? null,
      strand: site?.strand ?? null,
      bindingStart: site === null ? null : site.span.start + 1,
      bindingEnd: site === null ? null : site.span.end,
    };
  });
}

/** Human label for one source; coordinates are 1-based, as the table shows. */
export function describePrimerAnnotation(annotation: PcrPrimerAnnotation): string {
  if (
    annotation.strand === null ||
    annotation.bindingStart === null ||
    annotation.bindingEnd === null
  ) {
    return `${annotation.name} · no stored binding site`;
  }
  return `${annotation.name} · ${annotation.strand} strand · bases ${String(
    annotation.bindingStart,
  )}–${String(annotation.bindingEnd)}`;
}

/**
 * Choose an annotation for a primer field. The stored sequence is copied
 * verbatim: this module never reverse-complements a primer to fit a slot, so a
 * strand mismatch is visible to the user and refused by the operation.
 */
export function selectPrimerAnnotation(annotation: PcrPrimerAnnotation): PcrPrimerChoice {
  return { sequence: annotation.sequence, annotation };
}

export function typedPrimer(sequence: string): PcrPrimerChoice {
  return { sequence, annotation: null };
}

/**
 * True when the chosen annotation's strand contradicts the primer field. The
 * dialog warns; it still sends the sequence, and the operation decides.
 */
export function annotationStrandMismatch(
  annotation: PcrPrimerAnnotation | null,
  slot: "forward" | "reverse",
): boolean {
  return annotation !== null && annotation.strand !== null && annotation.strand !== slot;
}

export function sequenceInput(template: PcrTemplate): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: template.molecule,
    topology: template.topology,
    strandedness: template.strandedness,
    residues: template.residues,
  };
}

function capabilityVersion(engine: ScienceEngine, operation: string): string {
  const capability = engine.capabilities().find((entry) => entry.operation === operation);
  if (capability === undefined) {
    throw new Error(`The science engine does not advertise ${operation}`);
  }
  return capability.version;
}

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): {
  readonly code: string;
  readonly message: string;
} {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

function success(mode: PcrMode, output: PcrOutput, templateCount: number): PcrSuccess {
  return {
    ok: true,
    mode,
    product: output.product,
    length: output.length,
    templateCount,
    junctions: mode === "overlap" ? Math.max(templateCount - 1, 0) : null,
    annealing: output.annealing ?? null,
    polymerase: output.polymerase ?? null,
  };
}

function failure(mode: PcrMode, templateCount: number, code: string, message: string): PcrFailure {
  return { ok: false, mode, code, message, templateCount };
}

function outputOf(result: Extract<ScienceResult, { status: "ok" }>): PcrOutput | null {
  const value = result.outputs[0]?.value as unknown as PcrOutput | undefined;
  if (value === undefined || typeof value.product !== "string") return null;
  return value;
}

/**
 * Run `pcr-amplification` on one document. The circular flag is the document's
 * topology; a linear document is never widened to a circular slice. The
 * polymerase id is sent unchanged: the operation resolves it, applies its end
 * change or refuses it by name.
 */
export async function runAmplification(
  engine: ScienceEngine,
  request: PcrFragmentRequest,
  polymerase?: string,
): Promise<PcrOutcome> {
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "pcr-amplification-view",
    operation: "pcr-amplification",
    capabilityVersion: capabilityVersion(engine, "pcr-amplification"),
    parameters: {
      forwardPrimer: request.forwardPrimer,
      reversePrimer: request.reversePrimer,
      circular: request.template.topology === "circular",
      ...(polymerase === undefined ? {} : { polymerase }),
    },
    inputs: [sequenceInput(request.template)],
  });
  if (result.status !== "ok") {
    return { ok: false, mode: "amplify", templateCount: 1, ...failureFrom(result) };
  }
  const output = outputOf(result);
  if (output === null) {
    return failure("amplify", 1, "science.invalid-output", "The PCR operation returned no product");
  }
  return success("amplify", output, 1);
}

/**
 * Run `pcr-inverse` on one circular template. A linear document is sent
 * unchanged, so the operation's `science.pcr.template-not-circular` is the
 * stated refusal instead of a disabled form the user cannot explain.
 */
export async function runInversePcr(
  engine: ScienceEngine,
  request: PcrFragmentRequest,
): Promise<PcrOutcome> {
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "pcr-inverse-view",
    operation: "pcr-inverse",
    capabilityVersion: capabilityVersion(engine, "pcr-inverse"),
    parameters: {
      forwardPrimer: request.forwardPrimer,
      reversePrimer: request.reversePrimer,
    },
    inputs: [sequenceInput(request.template)],
  });
  if (result.status !== "ok") {
    return { ok: false, mode: "inverse", templateCount: 1, ...failureFrom(result) };
  }
  const output = outputOf(result);
  if (output === null) {
    return failure(
      "inverse",
      1,
      "science.invalid-output",
      "The inverse PCR operation returned no product",
    );
  }
  return success("inverse", output, 1);
}

/**
 * Run `pcr-overlap-extension`. Every fragment row is one parameter entry and
 * one template input; the operation amplifies each and fuses the products at
 * the longest exact terminal overlap. A row without a document sends an empty
 * DNA template, so its refusal is the operation's own diagnostic.
 */
export async function runOverlapExtension(
  engine: ScienceEngine,
  fragments: readonly PcrFragmentRequest[],
): Promise<PcrOutcome> {
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "pcr-overlap-extension-view",
    operation: "pcr-overlap-extension",
    capabilityVersion: capabilityVersion(engine, "pcr-overlap-extension"),
    parameters: {
      fragments: fragments.map((fragment) => ({
        forwardPrimer: fragment.forwardPrimer,
        reversePrimer: fragment.reversePrimer,
        circular: fragment.template.topology === "circular",
      })),
    },
    inputs: fragments.map((fragment) => sequenceInput(fragment.template)),
  });
  if (result.status !== "ok") {
    return {
      ok: false,
      mode: "overlap",
      templateCount: fragments.length,
      ...failureFrom(result),
    };
  }
  const output = outputOf(result);
  if (output === null) {
    return failure(
      "overlap",
      fragments.length,
      "science.invalid-output",
      "The overlap-extension operation returned no product",
    );
  }
  return success("overlap", output, fragments.length);
}

/** A bounded preview of the operation's product, never a re-assembly. */
export function previewProduct(product: string): ProductPreview {
  if (product.length <= PRODUCT_PREVIEW_BASES) {
    return { text: product, truncated: false, total: product.length };
  }
  return {
    text: product.slice(0, PRODUCT_PREVIEW_BASES),
    truncated: true,
    total: product.length,
  };
}

/**
 * Default product name. Provenance is in the name because a new document has
 * no description field and the codecs do not persist core provenance records:
 * the name says which workflow produced it, from which template(s), at what
 * length. The user may edit it before creating the document.
 */
export function defaultProductName(
  mode: PcrMode,
  templateNames: readonly string[],
  length: number,
): string {
  const named = templateNames.filter((name) => name.trim().length > 0);
  const first = named[0] ?? "PCR";
  if (mode === "amplify") return `${first} PCR product ${String(length)} bp`;
  if (mode === "inverse") return `${first} inverse PCR product ${String(length)} bp`;
  const sources = named.length === 0 ? "Overlap" : named.join(" + ");
  return `${sources} overlap product ${String(length)} bp`;
}

/** The product topology is the user's choice; a PCR product defaults to linear. */
export type PcrProductTopology = "linear" | "circular";

/** One primer's reported annealing, formatted from the operation's numbers. */
export function describeAnnealing(
  label: "Forward" | "Reverse",
  annealing: PcrAnnealingReport["forward"],
): string {
  const start = annealing.bindingStart + 1;
  const end = annealing.bindingEnd;
  // A circular footprint that crosses the origin reports end < start; the two
  // visible pieces are [start, size) and [0, end).
  const span =
    end >= start
      ? `bases ${String(start)}–${String(end)}`
      : `bases ${String(start)} to the origin and 1–${String(end)} (crosses the origin)`;
  if (annealing.tailLength === 0) {
    return `${label} primer: all ${String(
      annealing.annealedLength,
    )} bases anneal at ${span}; no 5′ tail.`;
  }
  return `${label} primer: ${String(annealing.annealedLength)} of ${String(
    annealing.primerLength,
  )} bases anneal at ${span}; the ${String(
    annealing.tailLength,
  )}-base 5′ tail is kept in the product.`;
}

/** The chosen polymerase's end change, formatted from the operation's answer. */
export function describePolymerase(polymerase: PcrPolymeraseReport): string {
  const left = polymerase.left;
  const right = polymerase.right;
  if (left.kind === "blunt" && right.kind === "blunt") {
    return `${polymerase.name} polymerase leaves both product ends blunt.`;
  }
  const overhang = left.kind === "3'" ? left.sequence : "";
  return `${polymerase.name} polymerase adds a non-templated 3' overhang ${overhang} to both product ends.`;
}

/** One fragment's inputs, as the History node names them. */
export interface PcrProvenancePart {
  readonly templateName: string;
  readonly forwardPrimer: string;
  readonly reversePrimer: string;
}

export interface PcrProvenanceInput {
  readonly mode: PcrMode;
  readonly parts: readonly PcrProvenancePart[];
  readonly polymeraseName: string | null;
  readonly length: number;
  readonly annealing: PcrAnnealingReport | null;
}

const PCR_OPERATIONS: Readonly<Record<PcrMode, string>> = {
  amplify: "pcr-amplification",
  inverse: "pcr-inverse",
  overlap: "pcr-overlap-extension",
};

const PCR_OPERATION_LABELS: Readonly<Record<PcrMode, string>> = {
  amplify: "PCR amplification",
  inverse: "Inverse PCR",
  overlap: "Overlap-extension PCR",
};

/**
 * The provenance record a created PCR product carries.
 *
 * A new document's History is seeded by the main process, which cannot see the
 * dialog. The record therefore asks for its one History node explicitly in
 * `detail.history`: the label names the operation, template, both primers and
 * the polymerase, and the parameters are the same structured values. The
 * structured `detail` also carries the operation so the record stands on its
 * own in the document's provenance list.
 */
export function pcrProvenanceRecord(input: PcrProvenanceInput): ProvenanceRecord {
  const operation = PCR_OPERATIONS[input.mode];
  const templateNames = input.parts.map((part) => part.templateName);
  const primerPairs = input.parts.map((part) => ({
    template: part.templateName,
    forward: part.forwardPrimer,
    reverse: part.reversePrimer,
  }));
  const polymeraseLabel =
    input.polymeraseName === null ? "" : `, ${input.polymeraseName} polymerase`;
  const templateLabel = templateNames.join(" + ");
  const primerLabel = primerPairs.map((pair) => `${pair.forward} / ${pair.reverse}`).join(" + ");
  const label = `${PCR_OPERATION_LABELS[input.mode]}: ${templateLabel} · ${primerLabel}${polymeraseLabel} · ${String(
    input.length,
  )} bp`;
  const parameters = {
    operation,
    templates: templateNames,
    primers: primerPairs,
    polymerase: input.polymeraseName,
    length: input.length,
    ...(input.annealing === null
      ? {}
      : {
          annealing: {
            forward: input.annealing.forward,
            reverse: input.annealing.reverse,
          },
        }),
  };
  return {
    id: `pcr:${operation}`,
    source: label,
    timestamp: null,
    detail: {
      operation,
      templates: templateNames,
      primers: primerPairs,
      polymerase: input.polymeraseName,
      length: input.length,
      history: { label, parameters },
    },
  };
}
