/**
 * Deterministic JSON for project containers and recovery journals.
 *
 * Project bytes must be reproducible: the same validated input written with
 * the same clock port produces identical bytes. Object keys are sorted, while
 * array order is preserved because qualifiers, segments and history events are
 * ordered data. Core owns the canonicalization algorithm as `stableJson`; this
 * module keeps the two format-facing names and their signatures unchanged.
 */
import { stableJson } from "@slapgene/core";

/** Deterministic compact JSON text. */
export function canonicalJson(value: unknown): string {
  return stableJson(value);
}

/** Deterministic UTF-8 bytes for a JSON value. */
export function canonicalJsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value));
}
