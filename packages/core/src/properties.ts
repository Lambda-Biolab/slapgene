/**
 * Editable document properties.
 *
 * The properties a SnapGene user edits in the Info panel live in
 * `document.metadata.properties` as format-neutral JSON. This module owns their
 * canonical shape, the diagnostics that describe a malformed value, and the
 * reader the UI uses to seed the form. It deliberately knows nothing about the
 * `.dna` Notes block: formats translate to and from this contract.
 */
import * as z from "zod";

import { formatPath, type JsonObject } from "./json.js";
import { diagnostic, parseContract, type Diagnostic, type ValidationResult } from "./validation.js";

const documentReferenceSchema = z
  .strictObject({
    title: z.string().max(10_000),
    authors: z.string().max(10_000),
    journal: z.string().max(10_000),
    pubmedId: z.string().max(100),
  })
  .readonly();
export type DocumentReference = z.infer<typeof documentReferenceSchema>;

export const documentPropertiesSchema = z
  .strictObject({
    description: z.string().max(1_000_000),
    comments: z.string().max(1_000_000),
    author: z.string().max(10_000),
    /** The source organism a natural sequence came from (`Organism`). */
    organism: z.string().max(10_000),
    /** The laboratory host a synthetic construct was transformed into. */
    host: z.string().max(10_000),
    /**
     * Optional strain metadata. It is a project note only and never a
     * methylation instruction: no code inspects it to set Dam/Dcm/EcoKI.
     * A missing member on an older project defaults to empty.
     */
    strain: z.string().max(10_000).default(""),
    sequenceClass: z.string().max(1_000),
    accession: z.string().max(1_000),
    code: z.string().max(1_000),
    /** `null` means the format does not say whether the sequence is natural. */
    natural: z.boolean().nullable(),
    created: z.string().max(100),
    modified: z.string().max(100),
    references: z.array(documentReferenceSchema).max(100).readonly(),
  })
  .readonly();
export type DocumentProperties = z.infer<typeof documentPropertiesSchema>;

/** The properties of a document no format has described yet. */
export const EMPTY_DOCUMENT_PROPERTIES: DocumentProperties = Object.freeze({
  description: "",
  comments: "",
  author: "",
  organism: "",
  host: "",
  strain: "",
  sequenceClass: "",
  accession: "",
  code: "",
  natural: null,
  created: "",
  modified: "",
  references: Object.freeze([]),
});

/**
 * Structural issues for a candidate properties value. Every issue carries the
 * same `properties.invalid` code so a caller can recognise failures from this
 * contract without matching zod's per-issue codes; the zod path is preserved.
 */
export function documentPropertiesIssues(input: unknown): readonly Diagnostic[] {
  const parsed = documentPropertiesSchema.safeParse(input);
  if (parsed.success) {
    return [];
  }
  return parsed.error.issues.map((issue) =>
    diagnostic(
      "properties.invalid",
      formatPath(issue.path),
      `Invalid document properties: ${issue.message}`,
    ),
  );
}

export function parseDocumentProperties(input: unknown): ValidationResult<DocumentProperties> {
  return parseContract(input, documentPropertiesSchema, documentPropertiesIssues);
}

/**
 * Read the properties a format stored on a document. A document that carries
 * no properties, or carries an unreadable value, returns null so the caller can
 * seed an empty form instead of guessing.
 */
export function documentPropertiesFromMetadata(metadata: JsonObject): DocumentProperties | null {
  const candidate = metadata["properties"];
  if (candidate === undefined) {
    return null;
  }
  const parsed = parseDocumentProperties(candidate);
  return parsed.ok ? parsed.value : null;
}
