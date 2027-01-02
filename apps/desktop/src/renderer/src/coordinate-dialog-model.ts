/**
 * Coordinate-entry validation for Edit ▸ Go To and Edit ▸ Select Range.
 *
 * The fields are 1-based inclusive positions, matching the sequence readout and
 * feature editor. Go To returns a 0-based caret position; Select Range returns
 * the half-open core spans the workspace selection command expects. A circular
 * range whose end precedes its start is the two-span wrap around the origin; a
 * linear document refuses it by name. Nothing here reads a document or mutates
 * a workspace, so both dialogs and their tests share one answer.
 */
import type { Span, Topology } from "@slapgene/core";

type GoToCoordinateResult =
  | { readonly ok: true; readonly position: number }
  | { readonly ok: false; readonly message: string };

type SelectRangeCoordinateResult =
  | { readonly ok: true; readonly spans: readonly Span[] }
  | { readonly ok: false; readonly message: string };

function parseInteger(raw: string): number | null {
  const text = raw.trim();
  if (!/^[0-9]+$/u.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

function parsePosition(
  raw: string,
  label: string,
  moleculeLength: number,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  const value = parseInteger(raw);
  if (value === null) {
    return {
      ok: false,
      message: `${label} must be a whole number.`,
    };
  }
  if (value < 1) {
    return { ok: false, message: "Positions are 1-based; the smallest position is 1." };
  }
  if (value > moleculeLength) {
    return {
      ok: false,
      message: `${label} ${String(value)} is outside the document (${String(moleculeLength)} bp).`,
    };
  }
  return { ok: true, value };
}

/** Validate one 1-based position and convert it to a 0-based caret offset. */
export function parseGoToCoordinate(raw: string, moleculeLength: number): GoToCoordinateResult {
  const parsed = parsePosition(raw, "Position", moleculeLength);
  if (!parsed.ok) return parsed;
  return { ok: true, position: parsed.value - 1 };
}

/** Validate a 1-based inclusive range and convert it to core selection spans. */
export function parseSelectRangeCoordinates(
  startRaw: string,
  endRaw: string,
  moleculeLength: number,
  topology: Topology,
): SelectRangeCoordinateResult {
  const start = parsePosition(startRaw, "Start", moleculeLength);
  if (!start.ok) return start;
  const end = parsePosition(endRaw, "End", moleculeLength);
  if (!end.ok) return end;
  if (end.value < start.value) {
    if (topology !== "circular") {
      return {
        ok: false,
        message: `The end ${String(end.value)} is before the start ${String(start.value)}.`,
      };
    }
    return {
      ok: true,
      spans: [
        { kind: "range", start: start.value - 1, end: moleculeLength },
        { kind: "range", start: 0, end: end.value },
      ],
    };
  }
  return {
    ok: true,
    spans: [{ kind: "range", start: start.value - 1, end: end.value }],
  };
}
