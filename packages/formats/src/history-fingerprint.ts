/**
 * Runtime SHA-256 fingerprint of a validated History v2 graph over canonical
 * JSON bytes. Kept in its own module so native writer planning can use the
 * same identity without importing the project container.
 */
import { createHash } from "node:crypto";

import { parseHistoryGraph, type HistoryGraph } from "@slapgene/core";

import { canonicalJsonBytes } from "./canonical-json.js";

/** SHA-256 fingerprint of one validated v2 History graph; null when absent. */
export function historyFingerprint(history: HistoryGraph | null): string | null {
  if (history === null) {
    return null;
  }
  const parsed = parseHistoryGraph(history);
  if (!parsed.ok) {
    throw new RangeError("History fingerprint requires a validated v2 History graph");
  }
  return fingerprintOfValidatedHistory(parsed.value);
}

/** Fingerprint a graph already validated by the caller. */
function fingerprintOfValidatedHistory(history: HistoryGraph): string {
  return createHash("sha256").update(canonicalJsonBytes(history)).digest("hex");
}

/**
 * Validated graph fingerprint, or `undefined` when the graph itself is invalid
 * so the caller's existing history diagnostics remain the single report.
 */
export function historyFingerprintOrUndefined(
  history: HistoryGraph | null,
): string | null | undefined {
  if (history === null) {
    return null;
  }
  const parsed = parseHistoryGraph(history);
  return parsed.ok ? fingerprintOfValidatedHistory(parsed.value) : undefined;
}
