/**
 * The Reverse Complement action's sequence patch for the assembly workbench.
 *
 * The workbench sends the patch through the same `onChange` a typed edit uses,
 * so the caller revalidates it against the source. This module owns only the
 * value; the science helper is the one authority for the reverse complement and
 * an empty or unreadable sequence has no truthful patch.
 */
import { reverseComplement } from "@slapgene/science";

/** The patch the Reverse Complement control sends, or null when it is disabled. */
export function reverseComplementPatch(sequence: string): { readonly sequence: string } | null {
  if (sequence.length === 0) return null;
  try {
    return { sequence: reverseComplement(sequence) };
  } catch {
    // Reason: an unreadable sequence is already a refused edit; the button has
    // nothing truthful to send, so it stays disabled rather than guessing.
    return null;
  }
}
