/**
 * PCR primer-design view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never selects a
 * binding site or computes a Tm. It chooses the template (the first range
 * selection when one exists, otherwise the whole document), calls the existing
 * in-process `pcr-primer-design` operation and maps its template-relative
 * offsets into document coordinates. The operation is the legacy edge-binding
 * heuristic, not primer3; the dialog states that limit.
 *
 * Scope rules the UI owns:
 * - one contiguous range selection is the template;
 * - a caret-only or empty selection falls back to the whole document;
 * - more than one range is refused instead of folding or concatenating
 *   disjoint regions into a sequence the user did not select;
 * - a template below the operation's minimum is passed through, so the
 *   operation's own `science.pcr-primer-design.template-too-short` diagnostic
 *   is the refusal the user sees.
 *
 * The operation's indices are 0-based; every position this module exposes to
 * the UI is converted to the 1-based convention a molecular biologist reads.
 */
import type {
  CompoundOperation,
  MoleculeDocument,
  Primer,
  ScienceEngine,
  ScienceResult,
  Span,
  Timestamp,
} from "@slapgene/core";
import { createSlapGeneScienceEngine, type PcrPrimerDesignOutput } from "@slapgene/science";
import type { IdentifiedSequenceContent } from "./document-content";

/** Base names for a designed pair before collision suffixing. */
export const PCR_PRIMER_FORWARD_NAME = "PCR forward";
export const PCR_PRIMER_REVERSE_NAME = "PCR reverse";

export type PrimerTemplateSource = "document" | "selection";

/** The subsequence sent to `pcr-primer-design`, with document coordinates. */
export interface PrimerTemplate {
  readonly residues: string;
  readonly source: PrimerTemplateSource;
  /** 0-based inclusive start in the document. */
  readonly documentStart: number;
  /** 0-based exclusive end in the document. */
  readonly documentEnd: number;
  /** How many range spans the selection carried. */
  readonly selectionRanges: number;
}

export interface PrimerPairPrimer {
  readonly label: "forward" | "reverse";
  readonly strand: "forward" | "reverse";
  readonly sequence: string;
  /** 0-based half-open top-strand span in document coordinates. */
  readonly span: Span;
  /** 1-based inclusive top-strand span, as the dialog displays it. */
  readonly bindingStart: number;
  readonly bindingEnd: number;
  readonly tmCelsius: number;
  readonly gcPercent: number;
}

export interface PrimerPair {
  readonly documentId: string;
  readonly template: PrimerTemplate;
  readonly forward: PrimerPairPrimer;
  readonly reverse: PrimerPairPrimer;
  readonly ampliconLength: number;
  /** True when the constrained scan failed and the Tm-nearest fallback chose a primer. */
  readonly bestEffort: boolean;
}

export type PrimerDesignSuccess = {
  readonly ok: true;
  readonly template: PrimerTemplate;
  readonly pair: PrimerPair;
};

export type PrimerDesignFailure = {
  readonly ok: false;
  readonly template: PrimerTemplate;
  readonly code: string;
  readonly message: string;
};

export type PrimerDesignOutcome = PrimerDesignSuccess | PrimerDesignFailure;

export interface PrimerDesignRequest {
  /** The sequence content designed from plus the identity the pair is named against. */
  readonly document: IdentifiedSequenceContent;
  readonly selection: readonly Span[];
  /** Captured by the dialog so a later selection change cannot re-scope it. */
  readonly template?: PrimerTemplate;
  /** The requested Tm the operation centres its window on; absent = its default. */
  readonly targetTmCelsius?: number;
}

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function primerDesignScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = createSlapGeneScienceEngine();
  }
  return sharedEngine;
}

/**
 * Choose the template. A single range selection wins, even on a long document;
 * a caret-only or empty selection falls back to the whole document. Only the
 * first range is described when the selection has several, so the caller can
 * refuse rather than fold disjoint ranges.
 */
export function choosePrimerTemplate(
  document: Pick<MoleculeDocument, "residues">,
  selection: readonly Span[],
): PrimerTemplate {
  const length = document.residues.length;
  const ranges = selection
    .filter((span) => span.kind === "range" && span.end > span.start)
    .map((span) => ({
      start: Math.min(Math.max(span.start, 0), length),
      end: Math.min(Math.max(span.end, 0), length),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);
  const first = ranges[0];
  if (first === undefined) {
    return {
      residues: document.residues,
      source: "document",
      documentStart: 0,
      documentEnd: length,
      selectionRanges: 0,
    };
  }
  return {
    residues: document.residues.slice(first.start, first.end),
    source: "selection",
    documentStart: first.start,
    documentEnd: first.end,
    selectionRanges: ranges.length,
  };
}

/** Human label for the template; coordinates are 1-based. */
export function describePrimerTemplate(template: PrimerTemplate): string {
  return template.source === "selection"
    ? `selection ${String(template.documentStart + 1)}–${String(template.documentEnd)}`
    : "whole document";
}

/** Human label for a 0-based half-open span; coordinates are 1-based. */
export function describeBindingSpan(span: Span): string {
  return `${String(span.start + 1)}–${String(span.end)}`;
}

function documentSpan(template: PrimerTemplate, start: number, end: number): Span {
  return {
    kind: "range",
    start: template.documentStart + start,
    end: template.documentStart + end,
  };
}

/**
 * Map the validated output into document coordinates. The forward primer's
 * binding is the template's 5' edge on the top strand; the reverse primer's
 * binding is the template's 3' edge on the top strand, whose primer sequence
 * is that site's reverse complement (the minus strand).
 */
export function primerPairFromOutput(
  output: PcrPrimerDesignOutput,
  template: PrimerTemplate,
  documentId: string,
): PrimerPair {
  const forwardSpan = documentSpan(
    template,
    output.forward.bindingStart,
    output.forward.bindingEnd,
  );
  const reverseSpan = documentSpan(
    template,
    output.reverse.bindingStart,
    output.reverse.bindingEnd,
  );
  return {
    documentId,
    template,
    forward: {
      label: "forward",
      strand: "forward",
      sequence: output.forward.sequence,
      span: forwardSpan,
      bindingStart: forwardSpan.start + 1,
      bindingEnd: forwardSpan.end,
      tmCelsius: output.forward.tmCelsius,
      gcPercent: output.forward.gcPercent,
    },
    reverse: {
      label: "reverse",
      strand: "reverse",
      sequence: output.reverse.sequence,
      span: reverseSpan,
      bindingStart: reverseSpan.start + 1,
      bindingEnd: reverseSpan.end,
      tmCelsius: output.reverse.tmCelsius,
      gcPercent: output.reverse.gcPercent,
    },
    ampliconLength: output.ampliconLength,
    bestEffort: output.bestEffort,
  };
}

export function scienceCapabilityVersion(engine: ScienceEngine, operation: string): string {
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

/**
 * Run `pcr-primer-design` for one document and scope.
 *
 * The only guard added here is the multi-range refusal: sending the first
 * range while the user selected several would silently amplify a region they
 * did not choose. Every other refusal is the operation's named diagnostic.
 */
export async function designPrimerPair(
  engine: ScienceEngine,
  request: PrimerDesignRequest,
): Promise<PrimerDesignOutcome> {
  const template = request.template ?? choosePrimerTemplate(request.document, request.selection);
  if (template.selectionRanges > 1) {
    return {
      ok: false,
      template,
      code: "primer-design.multi-range",
      message:
        `The selection has ${String(template.selectionRanges)} ranges. PCR primer design needs one ` +
        "contiguous template; select a single region, or clear the selection to use the whole " +
        "document, and run the command again.",
    };
  }
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "pcr-primer-design-view",
    operation: "pcr-primer-design",
    capabilityVersion: scienceCapabilityVersion(engine, "pcr-primer-design"),
    parameters:
      request.targetTmCelsius === undefined ? {} : { targetTmCelsius: request.targetTmCelsius },
    inputs: [
      {
        kind: "sequence",
        molecule: request.document.molecule,
        topology: request.document.topology,
        strandedness: request.document.strandedness,
        residues: template.residues,
      },
    ],
  });
  if (result.status !== "ok") {
    return { ok: false, template, ...failureFrom(result) };
  }
  const output = result.outputs[0]?.value as unknown as PcrPrimerDesignOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      template,
      code: "science.invalid-output",
      message: "The primer-design operation returned no output",
    };
  }
  return {
    ok: true,
    template,
    pair: primerPairFromOutput(output, template, request.document.documentId),
  };
}

/**
 * Deterministically name the pair. A free base name is used as-is; a taken
 * name gains the first free numeric suffix (`PCR forward 2`, `PCR forward 3`,
 * ...). The two names are planned against the same existing set, so repeating
 * the command on one document always produces the same next names.
 */
export function planPrimerPairNames(existingNames: readonly string[]): {
  readonly forward: string;
  readonly reverse: string;
} {
  const taken = new Set(existingNames);
  const unique = (base: string): string => {
    if (!taken.has(base)) {
      taken.add(base);
      return base;
    }
    let suffix = 2;
    for (;;) {
      const candidate = `${base} ${String(suffix)}`;
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
      suffix += 1;
    }
  };
  return {
    forward: unique(PCR_PRIMER_FORWARD_NAME),
    reverse: unique(PCR_PRIMER_REVERSE_NAME),
  };
}

export interface PrimerPairWrite {
  readonly pair: PrimerPair;
  readonly names: { readonly forward: string; readonly reverse: string };
  readonly ids: { readonly forward: string; readonly reverse: string };
  /** UTC ISO-8601 timestamp supplied by the caller, never a `Date` in core. */
  readonly dateAdded: Timestamp;
}

function primerRecord(
  primer: PrimerPairPrimer,
  name: string,
  id: string,
  dateAdded: Timestamp,
): Primer {
  return {
    id,
    name,
    sequence: primer.sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded,
    metadata: {
      snapgene: {
        bindingSite: {
          // SnapGene stores a BindingSite as 0-based inclusive coordinates.
          location: `${String(primer.span.start)}-${String(primer.span.end - 1)}`,
          // 0 binds the bottom strand (a forward primer), 1 the top strand.
          boundStrand: primer.strand === "forward" ? "0" : "1",
        },
      },
    },
  };
}

/**
 * One `compound` operation with exactly two `add-primer` edits. The authority
 * applies a compound atomically, so one undo removes both primers and History
 * records one node. The caller supplies ids minted by the document session;
 * this module never invents an identity.
 */
export function buildPrimerPairOperation(write: PrimerPairWrite): CompoundOperation {
  return {
    kind: "compound",
    edits: [
      {
        kind: "add-primer",
        primer: primerRecord(
          write.pair.forward,
          write.names.forward,
          write.ids.forward,
          write.dateAdded,
        ),
      },
      {
        kind: "add-primer",
        primer: primerRecord(
          write.pair.reverse,
          write.names.reverse,
          write.ids.reverse,
          write.dateAdded,
        ),
      },
    ],
  };
}

export function formatTm(value: number): string {
  return `${value.toFixed(1)} °C`;
}

export function formatGc(value: number): string {
  return `${value.toFixed(1)}%`;
}
