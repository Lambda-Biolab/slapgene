import * as z from "zod";

import { checkJsonResourceBounds, formatPath } from "./json.js";

export const SCHEMA_VERSION = 1 as const;

export const schemaVersionSchema = z.literal(SCHEMA_VERSION);

export type Severity = "error" | "warning";

export interface Diagnostic {
  readonly code: string;
  readonly path: string;
  readonly message: string;
  readonly severity: Severity;
}

export const diagnosticSchema: z.ZodType<Diagnostic> = z
  .strictObject({
    code: z.string().min(1).max(128),
    path: z.string().min(1).max(4096),
    message: z.string().min(1).max(4096),
    severity: z.enum(["error", "warning"]),
  })
  .readonly();

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

export function diagnostic(
  code: string,
  path: string,
  message: string,
  severity: Severity = "error",
): Diagnostic {
  return { code, path, message, severity };
}

export function appendDiagnostic(
  target: Diagnostic[],
  code: string,
  path: string,
  message: string,
): void {
  target.push(diagnostic(code, path, message));
}

export function hasError(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((entry) => entry.severity === "error");
}

/** Re-anchor diagnostics produced by a nested contract under a parent path. */
export function rebaseDiagnostics(
  diagnostics: readonly Diagnostic[],
  basePath: string,
): readonly Diagnostic[] {
  return diagnostics.map((entry) => ({
    ...entry,
    path: entry.path === "$" ? basePath : `${basePath}${entry.path.slice(1)}`,
  }));
}

export function fromZodError(error: z.ZodError): readonly Diagnostic[] {
  return error.issues.map((issue) =>
    diagnostic(`schema.${issue.code}`, formatPath(issue.path), issue.message),
  );
}

function checkSchemaVersion(input: unknown): readonly Diagnostic[] {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return [];
  }
  if (!Object.prototype.hasOwnProperty.call(input, "schemaVersion")) {
    return [];
  }
  const version = (input as Record<string, unknown>)["schemaVersion"];
  if (version === SCHEMA_VERSION) {
    return [];
  }
  return [
    diagnostic(
      "schema.unsupported-version",
      "$.schemaVersion",
      `Unsupported schema version ${JSON.stringify(version)}; this build reads version ${String(SCHEMA_VERSION)} only`,
    ),
  ];
}

function resourceDiagnostics(input: unknown): readonly Diagnostic[] {
  return checkJsonResourceBounds(input).map((issue) =>
    diagnostic(issue.code, issue.path, issue.message),
  );
}

/**
 * Shared parse pipeline for every serializable root contract:
 * version gate, finite JSON resource gate, structural schema, domain invariants.
 * Returning early on the first two gates keeps lazy schemas away from cyclic
 * input and keeps version failures to one actionable diagnostic.
 */
export function parseContract<T>(
  input: unknown,
  schema: z.ZodType<T>,
  domainIssues: (value: T) => readonly Diagnostic[],
): ValidationResult<T> {
  const versionIssues = checkSchemaVersion(input);
  if (versionIssues.length > 0) {
    return { ok: false, diagnostics: versionIssues };
  }
  const jsonIssues = resourceDiagnostics(input);
  if (jsonIssues.length > 0) {
    return { ok: false, diagnostics: jsonIssues };
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, diagnostics: fromZodError(parsed.error) };
  }
  const problems = domainIssues(parsed.data);
  if (hasError(problems)) {
    return { ok: false, diagnostics: problems };
  }
  return { ok: true, value: parsed.data };
}

export function parseJsonText(text: string): ValidationResult<unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      diagnostics: [diagnostic("json.syntax", "$", `Invalid JSON: ${message}`)],
    };
  }
}

export function parseJsonContract<T>(
  text: string,
  schema: z.ZodType<T>,
  domainIssues: (value: T) => readonly Diagnostic[],
): ValidationResult<T> {
  const parsed = parseJsonText(text);
  if (!parsed.ok) {
    return parsed;
  }
  return parseContract(parsed.value, schema, domainIssues);
}
