/**
 * OVE identity helpers.
 *
 * The authority gate lives in ``authority.ts``; this module only derives the
 * selector-safe editor key and reads annotation identity back from OVE state.
 */
import { stableJson } from "@slapgene/core";

/**
 * OVE interpolates ``editorName`` into CSS selectors and class names
 * (``.veEditor.${editorName}``), so the public identity pair cannot be used
 * verbatim. The mapping is deterministic and disambiguated by an FNV-1a hash;
 * ``documentId``/``surfaceId`` remain the authoritative identity.
 */
export function toOveEditorName(documentId: string, surfaceId: string): string {
  const sanitized = `${documentId}__${surfaceId}`.replace(/[^A-Za-z0-9_-]/gu, "_");
  return `ove_${sanitized}_${fnv1a(`${documentId}\u0000${surfaceId}`)}`;
}

export function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * A stable content identity for one projected OVE snapshot.
 *
 * `documentId`/`revision` identify a canonical document, but the read-only
 * previews also project synthetic drafts (a feature slice, a PCR/product
 * preview, a primer window) that reuse one document id and revision 0 while
 * their content changes. A surface that seeds its store at mount time must
 * include this key in its mount identity, or an edit leaves the mounted view
 * showing the previous snapshot.
 */
export function oveSnapshotKey(value: unknown): string {
  return fnv1a(stableJson(value));
}

/**
 * OVE rewrites annotation arrays into objects keyed by id (``tidyUpSequenceData``
 * with ``annotationsAsObjects``). Reading the keys proves the core IDs survived
 * projection without trusting a re-minted field.
 */
export function oveAnnotationIds(value: unknown): string[] | null {
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) => {
      if (item && typeof item === "object" && "id" in item) {
        return String((item as { readonly id: unknown }).id);
      }
      return String(index);
    });
  }
  if (value && typeof value === "object") {
    return Object.keys(value);
  }
  return null;
}
