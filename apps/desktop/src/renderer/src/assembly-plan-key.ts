/**
 * The assembly plan key: the content identity of one computed plan.
 *
 * The wizard computes its answer automatically and publishes each answer under
 * the key of the plan that produced it. Two questions about an answer look
 * alike, and this module answers only one of them:
 *
 * - Plan key (this module, content): "is this the same computed plan?" It
 *   covers the mode, the fragment drafts (`key`, `name`, `residues`,
 *   `topology`, `preparation`), the science options (`overlap`, `circular`,
 *   `enzyme`, `insertOrientation`, `directOverlapMinimum`) and the resolved
 *   overlap semantics. Any change here makes a published answer a different
 *   plan's, so the wizard recomputes, drops late answers and blocks a second
 *   create until the plan changes.
 * - Provenance key (`assemblyInputSignature` in `assembly-contracts.ts`,
 *   sources): "does this answer still correspond to these source revisions?"
 *   It covers source identity and revision, span, orientation, topology,
 *   method, preparation, primer sequence and overlap. That is a different
 *   question with a different field set; the two keys must not be merged and
 *   neither one replaces the other.
 *
 * The key is in-memory only: it is not persisted and it never enters a
 * creation payload, so it carries no scheme version. Add one in the commit
 * that writes the first stored key.
 */
import type { AssemblyFragmentDraft, AssemblyMode, AssemblyOptions } from "./assembly-model";

/** One computed plan, as the wizard's own run gate sees it. */
interface AssemblyPlanKeyInput {
  readonly mode: AssemblyMode;
  readonly drafts: readonly AssemblyFragmentDraft[];
  readonly options: AssemblyOptions;
  readonly resolvedOverlapSemantics: "v1-arm" | "v2-shared";
}

/**
 * The stable serialization of one computed plan. Byte-identical to the inline
 * `JSON.stringify([mode, drafts, options, resolvedOverlapSemantics])` this
 * replaced, so every plan signature the wizard publishes keeps its exact
 * value.
 */
export function assemblyPlanKey(input: AssemblyPlanKeyInput): string {
  return JSON.stringify([input.mode, input.drafts, input.options, input.resolvedOverlapSemantics]);
}
