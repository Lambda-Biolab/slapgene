/**
 * Payload validation for the primer-library channels.
 *
 * Shape-only here: the service owns semantic rules (IUPAC sequence, duplicate
 * names, file policy) so a refusal keeps its named code (`invalid-primer-sequence`,
 * `duplicate-primer-name`, `invalid-library`) instead of being flattened into
 * `invalid-payload`. Unknown keys are refused so a renderer cannot smuggle a
 * filesystem path or library id into a request.
 */
import { primerSchema, type Primer } from "@slapgene/core";

import {
  type PrimerLibraryIdPayload,
  type PrimerLibraryImportPayload,
  type PrimerLibraryInput,
  type PrimerLibraryUpdatePayload,
} from "../shared/ipc";
import { PRIMER_LIBRARY_LIMITS } from "./primer-library";
import type { PayloadResult } from "./document-payload";

function invalid(message: string): PayloadResult<never> {
  return { ok: false, message, diagnostics: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return (
    own.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function parseToken(value: unknown, field: string): PayloadResult<string> {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    return invalid(`${field} must be a 1-256 character opaque token`);
  }
  if (/\s/u.test(value)) return invalid(`${field} must not contain whitespace`);
  return { ok: true, value };
}

function parseText(value: unknown, field: string, maxLength: number): PayloadResult<string> {
  if (typeof value !== "string") return invalid(`${field} must be text`);
  if (value.length > maxLength) {
    return invalid(`${field} must be at most ${String(maxLength)} characters`);
  }
  return { ok: true, value };
}

export function parsePrimerLibraryInput(input: unknown): PayloadResult<PrimerLibraryInput> {
  if (!isRecord(input)) return invalid("primer payload must be an object");
  if (!hasExactKeys(input, ["name", "sequence", "notes"])) {
    return invalid("primer payload must contain exactly name, sequence and notes");
  }
  const name = parseText(input["name"], "name", PRIMER_LIBRARY_LIMITS.maxNameLength);
  if (!name.ok) return name;
  const sequence = parseText(
    input["sequence"],
    "sequence",
    PRIMER_LIBRARY_LIMITS.maxSequenceLength,
  );
  if (!sequence.ok) return sequence;
  const notes = parseText(input["notes"], "notes", PRIMER_LIBRARY_LIMITS.maxNotesLength);
  if (!notes.ok) return notes;
  return { ok: true, value: { name: name.value, sequence: sequence.value, notes: notes.value } };
}

export function parsePrimerLibraryUpdatePayload(
  input: unknown,
): PayloadResult<PrimerLibraryUpdatePayload> {
  if (!isRecord(input)) return invalid("primer update payload must be an object");
  if (!hasExactKeys(input, ["primerId", "name", "sequence", "notes"])) {
    return invalid("primer update payload must contain exactly primerId, name, sequence and notes");
  }
  const primerId = parseToken(input["primerId"], "primerId");
  if (!primerId.ok) return primerId;
  const base = parsePrimerLibraryInput({
    name: input["name"],
    sequence: input["sequence"],
    notes: input["notes"],
  });
  if (!base.ok) return base;
  return { ok: true, value: { primerId: primerId.value, ...base.value } };
}

export function parsePrimerLibraryIdPayload(input: unknown): PayloadResult<PrimerLibraryIdPayload> {
  if (!isRecord(input)) return invalid("primer id payload must be an object");
  if (!hasExactKeys(input, ["primerId"])) {
    return invalid("primer id payload must contain exactly primerId");
  }
  const primerId = parseToken(input["primerId"], "primerId");
  if (!primerId.ok) return primerId;
  return { ok: true, value: { primerId: primerId.value } };
}

export function parsePrimerLibraryImportPayload(
  input: unknown,
): PayloadResult<PrimerLibraryImportPayload> {
  if (!isRecord(input)) return invalid("primer import payload must be an object");
  if (!hasExactKeys(input, ["documentId", "primers"])) {
    return invalid("primer import payload must contain exactly documentId and primers");
  }
  const documentId = parseToken(input["documentId"], "documentId");
  if (!documentId.ok) return documentId;
  const candidates = input["primers"];
  if (!Array.isArray(candidates)) return invalid("primers must be an array");
  if (candidates.length > PRIMER_LIBRARY_LIMITS.maxEntries) {
    return invalid(
      `primers must contain at most ${String(PRIMER_LIBRARY_LIMITS.maxEntries)} entries`,
    );
  }
  const primers: Primer[] = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const parsed = primerSchema.safeParse(candidates[index]);
    if (!parsed.success) {
      return invalid(`primers[${String(index)}] does not match the canonical primer contract`);
    }
    primers.push(parsed.data);
  }
  return { ok: true, value: { documentId: documentId.value, primers } };
}
