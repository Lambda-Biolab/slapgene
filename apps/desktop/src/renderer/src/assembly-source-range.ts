/**
 * GX2 — atomic transfer of a design region into an insert PCR plan.
 *
 * A typed source interval is geometry in the source document, not a prepared
 * molecule. This module is the one place the wizard's two text fields, the
 * source molecule and the requested homology tails are converted into a PCR
 * plan: every part of the transfer is validated first, then one plan is built,
 * then the verified expected product is handed to the science. A rejected
 * draft returns a named refusal and no partial plan, so a Tab or Cancel leaves
 * the previously applied range and primers untouched.
 */
import type { Span } from "@slapgene/core";
import { expectedInsertPcrProduct } from "@slapgene/science";

import { planInsertPcrForRow } from "./assembly-pcr-planning";
import {
  orientResidues,
  sliceRegion,
  type NamedRefusal,
  type Orientation,
  type WizardSourceDocument,
} from "./assembly-wizard-model";

export interface SourceRangeTransferRequest {
  readonly source: WizardSourceDocument;
  /** Wizard-facing 1-based inclusive fields; both must describe the same span. */
  readonly fromText: string;
  readonly toText: string;
  readonly orientation: Orientation;
  readonly forwardTail: string;
  readonly reverseTail: string;
}

type InsertPlan = Extract<ReturnType<typeof planInsertPcrForRow>, { readonly ok: true }>["plan"];

export type SourceRangeTransferOutcome =
  | {
      readonly ok: true;
      readonly span: Span;
      /** Exactly the oriented source interval, without homology tails. */
      readonly expected: string;
      readonly plan: InsertPlan;
    }
  | NamedRefusal;

function refuse(code: string, message: string): NamedRefusal {
  return { ok: false, code, message };
}

/**
 * Parse the same 1-based inclusive draft the wizard shows. A blank, fractional,
 * reversed or out-of-document pair is a draft error; it is never clamped to the
 * molecule and never becomes a wrapped circular span by arithmetic.
 */
function draftSpan(fromText: string, toText: string, length: number): Span | null {
  const from = Number(fromText);
  const to = Number(toText);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > length) {
    return null;
  }
  return { kind: "range", start: from - 1, end: to };
}

/**
 * Transfer a source interval into one PCR plan, or return the named refusal.
 * The expected product is derived from the interval and tails before the
 * science is called; the science then verifies the same bytes, so a malformed
 * draft cannot leave a half-applied range or a stale amplicon behind.
 */
export function transferSourceRangeToPcrPlan(
  request: SourceRangeTransferRequest,
): SourceRangeTransferOutcome {
  const span = draftSpan(request.fromText, request.toText, request.source.residues.length);
  if (span === null) {
    return refuse(
      "assembly.source-range.invalid-text",
      `The range ${JSON.stringify(request.fromText)}–${JSON.stringify(
        request.toText,
      )} is not a 1-based inclusive interval inside the ${String(
        request.source.residues.length,
      )} residues; no PCR plan was applied`,
    );
  }
  const sliced = sliceRegion(request.source.residues, span, request.source.topology);
  if (!sliced.ok) return sliced;
  // The region and the physical product are distinct facts: the design region
  // is the oriented source interval; the product adds the assembly-frame tails.
  const expected = orientResidues(sliced.residues, request.orientation);
  const assemblyInput = expectedInsertPcrProduct(
    sliced.residues,
    request.orientation,
    request.forwardTail,
    request.reverseTail,
  );
  const planned = planInsertPcrForRow({
    source: request.source,
    span,
    orientation: request.orientation,
    forwardTail: request.forwardTail,
    reverseTail: request.reverseTail,
    expected: assemblyInput,
  });
  if (!planned.ok) return planned;
  return { ok: true, span, expected, plan: planned.plan };
}
