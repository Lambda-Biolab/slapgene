/**
 * Serializable transaction outcome. An accepted result carries the complete
 * canonical document at the resulting revision, plus history/provenance
 * references. Mutation scopes advance the revision by one; query and selection
 * scopes keep the current biological revision and create no history event.
 * A rejected result never embeds a mutated document; stale rejections expose
 * the current authoritative document so callers can reconcile.
 */
import * as z from "zod";

import { commandScopeSchema } from "./command.js";
import { documentIssues, moleculeDocumentSchema } from "./document.js";
import { revisionSchema, stableIdSchema } from "./scalars.js";
import {
  appendDiagnostic,
  diagnosticSchema,
  parseContract,
  parseJsonContract,
  rebaseDiagnostics,
  schemaVersionSchema,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";

const transactionRejectionReasonSchema = z.enum(["stale", "invalid", "forbidden"]);
export type TransactionRejectionReason = z.infer<typeof transactionRejectionReasonSchema>;

const acceptedTransactionSchema = z
  .strictObject({
    status: z.literal("accepted"),
    schemaVersion: schemaVersionSchema,
    commandId: stableIdSchema,
    transactionId: stableIdSchema,
    documentId: stableIdSchema,
    scope: commandScopeSchema,
    baseRevision: revisionSchema,
    revision: revisionSchema,
    document: moleculeDocumentSchema,
    historyEventId: stableIdSchema.nullable(),
    provenanceRefs: z.array(stableIdSchema).max(10_000).readonly(),
    diagnostics: z.array(diagnosticSchema).max(10_000).readonly(),
  })
  .readonly();

const rejectedTransactionSchema = z
  .strictObject({
    status: z.literal("rejected"),
    schemaVersion: schemaVersionSchema,
    commandId: stableIdSchema,
    transactionId: stableIdSchema,
    documentId: stableIdSchema,
    reason: transactionRejectionReasonSchema,
    diagnostics: z.array(diagnosticSchema).min(1).max(10_000).readonly(),
    currentRevision: revisionSchema.nullable(),
    currentDocument: moleculeDocumentSchema.nullable(),
  })
  .readonly();

const transactionResultSchema = z.discriminatedUnion("status", [
  acceptedTransactionSchema,
  rejectedTransactionSchema,
]);

export type AcceptedTransaction = z.infer<typeof acceptedTransactionSchema>;
export type RejectedTransaction = z.infer<typeof rejectedTransactionSchema>;
export type TransactionResult = z.infer<typeof transactionResultSchema>;

function acceptedIssues(result: AcceptedTransaction): readonly Diagnostic[] {
  const issues: Diagnostic[] = [
    ...rebaseDiagnostics(documentIssues(result.document), "$.document"),
  ];
  if (result.document.documentId !== result.documentId) {
    appendDiagnostic(
      issues,
      "transaction.document-id-mismatch",
      "$.document.documentId",
      "Accepted document ID must match the transaction documentId",
    );
  }
  if (result.document.revision !== result.revision) {
    appendDiagnostic(
      issues,
      "transaction.revision-mismatch",
      "$.document.revision",
      `Accepted document revision must equal result revision ${String(result.revision)}`,
    );
  }
  if (result.scope === "mutation") {
    if (result.revision !== result.baseRevision + 1) {
      appendDiagnostic(
        issues,
        "transaction.revision-step",
        "$.revision",
        "One accepted mutation advances the biological revision by exactly one",
      );
    }
    if (result.historyEventId === null) {
      appendDiagnostic(
        issues,
        "transaction.mutation-without-history",
        "$.historyEventId",
        "An accepted mutation must create a biological history event",
      );
    }
  } else {
    if (result.revision !== result.baseRevision) {
      appendDiagnostic(
        issues,
        "transaction.non-mutation-revision",
        "$.revision",
        "An accepted query or selection result must preserve the biological revision",
      );
    }
    if (result.historyEventId !== null) {
      appendDiagnostic(
        issues,
        "transaction.non-mutation-history",
        "$.historyEventId",
        "Query and selection transactions do not create a biological history event",
      );
    }
  }
  const refs = new Set<string>();
  result.provenanceRefs.forEach((ref, index) => {
    if (refs.has(ref)) {
      appendDiagnostic(
        issues,
        "transaction.duplicate-provenance-ref",
        `$.provenanceRefs[${String(index)}]`,
        `Duplicate provenance reference ${JSON.stringify(ref)}`,
      );
    }
    refs.add(ref);
  });
  return issues;
}

function rejectedIssues(result: RejectedTransaction): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (!result.diagnostics.some((entry) => entry.severity === "error")) {
    appendDiagnostic(
      issues,
      "transaction.rejection-without-error",
      "$.diagnostics",
      "A rejected transaction must include at least one error diagnostic",
    );
  }
  const hasCurrentDocument = result.currentDocument !== null;
  const hasCurrentRevision = result.currentRevision !== null;
  if (hasCurrentDocument !== hasCurrentRevision) {
    appendDiagnostic(
      issues,
      "transaction.partial-current-state",
      hasCurrentDocument ? "$.currentRevision" : "$.currentDocument",
      "A rejected transaction must carry both the current document and revision, or neither",
    );
    return issues;
  }
  if (result.reason === "stale" && !hasCurrentDocument) {
    appendDiagnostic(
      issues,
      "transaction.stale-without-state",
      "$.currentDocument",
      "A stale rejection must carry the current authoritative revision and document",
    );
    return issues;
  }
  if (hasCurrentDocument && hasCurrentRevision) {
    issues.push(...rebaseDiagnostics(documentIssues(result.currentDocument), "$.currentDocument"));
    if (result.currentDocument.documentId !== result.documentId) {
      appendDiagnostic(
        issues,
        "transaction.current-document-id-mismatch",
        "$.currentDocument.documentId",
        "Current document ID must match the transaction documentId",
      );
    }
    if (result.currentDocument.revision !== result.currentRevision) {
      appendDiagnostic(
        issues,
        "transaction.current-revision-mismatch",
        "$.currentDocument.revision",
        "Current document revision must match currentRevision",
      );
    }
  }
  return issues;
}

export function transactionResultIssues(result: TransactionResult): readonly Diagnostic[] {
  return result.status === "accepted" ? acceptedIssues(result) : rejectedIssues(result);
}

export function parseTransactionResult(input: unknown): ValidationResult<TransactionResult> {
  return parseContract(input, transactionResultSchema, transactionResultIssues);
}

export function validateTransactionResult(input: unknown): readonly Diagnostic[] {
  const parsed = parseTransactionResult(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseTransactionResultJson(text: string): ValidationResult<TransactionResult> {
  return parseJsonContract(text, transactionResultSchema, transactionResultIssues);
}
