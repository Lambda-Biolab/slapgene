/**
 * The adapter's own diagnostic vocabulary.
 *
 * `AdapterDiagnostic` used to be declared in `projection.ts`, while
 * `enzyme-highlights.ts` imported it back and `projection.ts` imports the value
 * `projectEnzymeHighlights` from that module. The type-only cycle it formed was
 * erased at build time but invisible to review. It lives here so both modules
 * depend on the shared type instead of on each other.
 *
 * `projection.ts` re-exports `AdapterDiagnostic` for existing importers.
 */
export type AdapterDiagnosticSeverity = "error" | "warning";

export interface AdapterDiagnostic {
  readonly code: string;
  readonly severity: AdapterDiagnosticSeverity;
  readonly message: string;
  readonly documentId: string;
  readonly surfaceId?: string;
  readonly path?: string;
}
