/**
 * The minimum-overlap form parser.
 *
 * The Gibson/Fragment control asks for a base-pair count, so the only valid
 * value is a positive safe integer. `Number(text)` alone accepts `0`, negative,
 * fractional and infinite values; a later scientific refusal is not a substitute
 * for rejecting the field here. Each rejection carries a named reason so the
 * dialog can explain what is wrong without re-deriving it.
 */

import type { OverlapSemantics } from "../../shared/assembly-settings.js";

/** The versioned meaning of an overlap request. */
export type OverlapDesign =
  | { readonly semantics: "v1-arm"; readonly perPrimerArm: number }
  | { readonly semantics: "v2-shared"; readonly requestedShared: number };

export interface AchievedOverlapReport {
  readonly semantics: OverlapSemantics;
  readonly requestedShared: number | null;
  readonly perPrimerArm: number | null;
  /** The actual shared terminal length, never a designed primer tail. */
  readonly achievedShared: number;
}

/**
 * Resolve a saved/design overlap request. A missing version means `v1-arm`:
 * the stored 40 is a homology arm added per primer, not a 40 bp shared junction.
 */
export function resolveOverlapDesign(settings: {
  readonly overlapSemantics?: OverlapSemantics;
  readonly fixedOverlapLength?: number;
}): OverlapDesign {
  if (settings.overlapSemantics === "v2-shared") {
    return {
      semantics: "v2-shared",
      requestedShared: settings.fixedOverlapLength ?? 40,
    };
  }
  return { semantics: "v1-arm", perPrimerArm: settings.fixedOverlapLength ?? 40 };
}

/**
 * Report what was actually achieved separately from what was requested. Two
 * 40 bp arms can produce an 80 bp junction; that is reported as 80 even though
 * each primer asks for 40, and it must never be presented as a 40 bp shared
 * target.
 */
export function achievedOverlapReport(args: {
  readonly semantics: OverlapSemantics;
  readonly perPrimerArm?: number;
  readonly requestedShared?: number;
  readonly actualShared: number;
}): AchievedOverlapReport {
  return {
    semantics: args.semantics,
    requestedShared: args.semantics === "v2-shared" ? (args.requestedShared ?? null) : null,
    perPrimerArm: args.semantics === "v1-arm" ? (args.perPrimerArm ?? null) : null,
    achievedShared: args.actualShared,
  };
}

const MINIMUM_OVERLAP_REASONS = {
  blank: "assembly.overlap.blank",
  "not-numeric": "assembly.overlap.not-numeric",
  "not-finite": "assembly.overlap.not-finite",
  "not-integer": "assembly.overlap.not-integer",
  "not-positive": "assembly.overlap.not-positive",
  "not-safe-integer": "assembly.overlap.not-safe-integer",
} as const;

type MinimumOverlapReason = keyof typeof MINIMUM_OVERLAP_REASONS;

type MinimumOverlapOutcome =
  | { readonly ok: true; readonly value: number }
  | {
      readonly ok: false;
      readonly reason: MinimumOverlapReason;
      readonly code: (typeof MINIMUM_OVERLAP_REASONS)[MinimumOverlapReason];
      readonly message: string;
    };

function rejection(reason: MinimumOverlapReason, message: string): MinimumOverlapOutcome {
  return { ok: false, reason, code: MINIMUM_OVERLAP_REASONS[reason], message };
}

/** The first reason a finite numeric value is not a usable base-pair count. */
function numberRejection(value: number, text: string): MinimumOverlapOutcome | null {
  if (Number.isNaN(value)) {
    return rejection("not-numeric", `${JSON.stringify(text)} is not a number`);
  }
  if (!Number.isFinite(value)) {
    return rejection("not-finite", "The minimum overlap must be a finite number of base pairs");
  }
  if (!Number.isInteger(value)) {
    return rejection("not-integer", "The minimum overlap must be a whole number of base pairs");
  }
  if (value <= 0) {
    return rejection("not-positive", "The minimum overlap must be greater than 0 base pairs");
  }
  if (!Number.isSafeInteger(value)) {
    return rejection(
      "not-safe-integer",
      "The minimum overlap is too large to be represented exactly",
    );
  }
  return null;
}

/**
 * Parse a minimum-overlap field.
 *
 * A string is trimmed before conversion, so surrounding whitespace is accepted
 * but an empty field is reported as `blank` rather than as `0`. A unit suffix
 * (`20bp`) is not numeric and is rejected instead of being silently truncated.
 */
export function parseMinimumOverlap(input: unknown): MinimumOverlapOutcome {
  if (typeof input !== "string" && typeof input !== "number") {
    return rejection("not-numeric", "The minimum overlap must be a number of base pairs");
  }
  if (typeof input === "string" && input.trim().length === 0) {
    return rejection("blank", "Enter the minimum overlap in base pairs, for example 20");
  }

  const text = typeof input === "number" ? String(input) : input.trim();
  // A base-pair count is written in decimal; `0x14`, `0b101` and `20bp` are
  // rejected as text rather than silently converted to a number.
  if (typeof input === "string" && /^[+-]?0[xob]/iu.test(text)) {
    return rejection("not-numeric", "The minimum overlap must be a whole number of base pairs");
  }
  const value = typeof input === "number" ? input : Number(text);
  const invalid = numberRejection(value, text);
  if (invalid !== null) return invalid;
  return { ok: true, value };
}
