/**
 * Codec result envelope and shared diagnostic helpers.
 *
 * Every parse returns either a fully validated value plus warnings, or a typed
 * diagnostic list. There is no partially trusted document: the caller never
 * receives a value on failure.
 */
import type { Diagnostic, Severity } from "@slapgene/core";

export interface CodecSuccess<T> {
  readonly ok: true;
  readonly value: T;
  readonly diagnostics: readonly Diagnostic[];
}

export interface CodecFailure {
  readonly ok: false;
  readonly diagnostics: readonly Diagnostic[];
}

export type CodecResult<T> = CodecSuccess<T> | CodecFailure;

export function diagnostic(
  code: string,
  path: string,
  message: string,
  severity: Severity = "error",
): Diagnostic {
  return { code, path, message, severity };
}

export function warning(code: string, path: string, message: string): Diagnostic {
  return diagnostic(code, path, message, "warning");
}

export function succeed<T>(value: T, diagnostics: readonly Diagnostic[] = []): CodecSuccess<T> {
  return { ok: true, value, diagnostics };
}

export function fail(diagnostics: readonly Diagnostic[]): CodecFailure {
  return { ok: false, diagnostics };
}

export function failure(code: string, path: string, message: string): CodecFailure {
  return fail([diagnostic(code, path, message)]);
}
