/**
 * The document content a read-only tool reads, named without the identity.
 *
 * A `MoleculeDocument` is a fresh object after every store refresh, so an
 * effect or memo that depends on the object re-runs on each refresh even when
 * nothing it read changed. These types name exactly the content fields a tool
 * reads; a caller that has those values can pass them and list them as
 * dependencies honestly, and a whole `MoleculeDocument` still satisfies every
 * one of them.
 *
 * The narrowing helpers exist because a dialog's `documentFields` carries
 * `null` for the fields it has no document for. They return `null` in exactly
 * that case, so an effect can gate on one value instead of four and still read
 * only primitive fields at the call site.
 */
import type { MoleculeDocument } from "@slapgene/core";

/** Sequence content: the residues and the strands they belong to. */
export type SequenceContent = Pick<
  MoleculeDocument,
  "residues" | "molecule" | "topology" | "strandedness"
>;

/** Sequence content with the document identity, for a tool that names its output. */
export type IdentifiedSequenceContent = SequenceContent & Pick<MoleculeDocument, "documentId">;

/** Sequence content with the display name a label or refusal names. */
export type NamedSequenceContent = SequenceContent & Pick<MoleculeDocument, "name">;

/** The content fields a dialog reads from the active document. */
interface DocumentContentFields {
  readonly documentId: string | null;
  readonly residues: string;
  readonly molecule: MoleculeDocument["molecule"] | null;
  readonly topology: MoleculeDocument["topology"] | null;
  readonly strandedness: MoleculeDocument["strandedness"] | null;
}

/** The sequence content those fields describe, or null before a document opens. */
export function sequenceContentOf(fields: DocumentContentFields): SequenceContent | null {
  const { documentId, residues, molecule, topology, strandedness } = fields;
  if (documentId === null || molecule === null || topology === null || strandedness === null) {
    return null;
  }
  return { residues, molecule, topology, strandedness };
}

/** The sequence content and its document id, or null before a document opens. */
export function identifiedSequenceContentOf(
  fields: DocumentContentFields,
): IdentifiedSequenceContent | null {
  const content = sequenceContentOf(fields);
  if (content === null || fields.documentId === null) return null;
  return { ...content, documentId: fields.documentId };
}

/** The content fields plus the document's display name. */
interface NamedDocumentContentFields extends DocumentContentFields {
  readonly name: string | null;
}

/** The named sequence content those fields describe, or null when a field is missing. */
export function namedSequenceContentOf(
  fields: NamedDocumentContentFields,
): NamedSequenceContent | null {
  const content = sequenceContentOf(fields);
  if (content === null || fields.name === null) return null;
  return { ...content, name: fields.name };
}
