/**
 * Core coordinate contract.
 *
 * Every coordinate in core is 0-based half-open. A range `[start, end)` always
 * has `end > start`, so one base is `{ kind: "range", start: n, end: n + 1 }`.
 * A zero-width caret is the distinct `{ kind: "caret", start: n, end: n }`
 * shape. Carets are insertion/caret anchors, never feature segments.
 *
 * OVE/legacy inclusive spans are adapter concerns. Core deliberately exposes no
 * implicit inclusive conversion.
 */
import * as z from "zod";

import {
  appendDiagnostic,
  parseContract,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";

const positionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const spanSchema = z
  .strictObject({
    kind: z.enum(["range", "caret"]),
    start: positionSchema,
    end: positionSchema,
  })
  .readonly();

export type Span = z.infer<typeof spanSchema>;
export type RangeSpan = Span & { readonly kind: "range" };
type CaretSpan = Span & { readonly kind: "caret" };

export function isRangeSpan(span: Span): span is RangeSpan {
  return span.kind === "range" && span.end > span.start;
}

export function rangeSpan(start: number, end: number): RangeSpan {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) {
    throw new RangeError(`Invalid half-open range [${String(start)}, ${String(end)})`);
  }
  return { kind: "range", start, end };
}

export function caretSpan(position: number): CaretSpan {
  if (!Number.isSafeInteger(position) || position < 0) {
    throw new RangeError(`Invalid caret position ${String(position)}`);
  }
  return { kind: "caret", start: position, end: position };
}

export function spanLength(span: Span): number {
  return span.kind === "caret" ? 0 : span.end - span.start;
}

/** A caret contains no residue; a half-open range contains its start, not its end. */
export function spanContains(span: Span, position: number): boolean {
  return span.kind === "range" && position >= span.start && position < span.end;
}

export function spansIntersect(left: Span, right: Span): boolean {
  if (left.kind === "caret" || right.kind === "caret") {
    return false;
  }
  return left.start < right.end && right.start < left.end;
}

export function spansEqual(left: Span, right: Span): boolean {
  return left.kind === right.kind && left.start === right.start && left.end === right.end;
}

export function spanWithin(span: Span, moleculeLength: number): boolean {
  if (span.kind === "caret") {
    return span.start <= moleculeLength;
  }
  return span.start < span.end && span.end <= moleculeLength;
}

export function spanIssues(span: Span, path = "$"): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (span.kind === "caret") {
    if (span.start !== span.end) {
      appendDiagnostic(
        issues,
        "span.caret-not-zero-width",
        path,
        "A caret span must have start === end",
      );
    }
  } else if (span.end <= span.start) {
    appendDiagnostic(
      issues,
      "span.range-empty",
      path,
      "A range span must have end > start; use a caret for a zero-width anchor",
    );
  }
  return issues;
}

export function spanWithinIssues(
  span: Span,
  moleculeLength: number,
  path = "$",
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (!spanWithin(span, moleculeLength)) {
    appendDiagnostic(
      issues,
      span.kind === "caret" ? "span.caret-out-of-bounds" : "span.range-out-of-bounds",
      path,
      `Span must stay within the ${String(moleculeLength)} residue molecule`,
    );
  }
  return issues;
}

export function parseSpan(input: unknown): ValidationResult<Span> {
  return parseContract(input, spanSchema, (span) => spanIssues(span));
}

export function validateSpan(input: unknown): readonly Diagnostic[] {
  const parsed = parseSpan(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

interface CircularSegments {
  readonly kind: "single" | "wrap";
  readonly segments: readonly RangeSpan[];
}

/**
 * Split a half-open circular range into ordered, non-wrapping segments.
 * `start >= end` means the range crosses the origin. Full-circle is
 * `[0, length)`, not `[n, n)`.
 */
function assertCircularRange(start: number, end: number, moleculeLength: number): void {
  if (!Number.isSafeInteger(moleculeLength) || moleculeLength <= 0) {
    throw new RangeError("Circular segments require a positive molecule length");
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new RangeError("Circular range bounds must be safe integers");
  }
  if (start < 0 || start >= moleculeLength || end <= 0 || end > moleculeLength || start === end) {
    throw new RangeError(
      `Invalid circular half-open range [${String(start)}, ${String(end)}) on length ${String(moleculeLength)}`,
    );
  }
}

export function splitCircularRange(
  start: number,
  end: number,
  moleculeLength: number,
): CircularSegments {
  assertCircularRange(start, end, moleculeLength);
  if (end > start) {
    return { kind: "single", segments: [rangeSpan(start, end)] };
  }
  return {
    kind: "wrap",
    segments: [rangeSpan(start, moleculeLength), rangeSpan(0, end)],
  };
}
