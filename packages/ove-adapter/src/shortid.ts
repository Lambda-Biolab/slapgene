/**
 * Bundle-time replacement for `shortid` inside the pinned OVE view layer.
 *
 * OVE mints an id per restriction cut site on every selector pass, and its
 * `shortid` dependency calls `crypto.getRandomValues` once per id. A 250 kb
 * document produced 1,823,454 such calls across ~26 cut-site recomputations
 * and spent more than 98% of the load in that call. The ids are ephemeral view
 * identities (React keys, `cutsitesById` keys, fallback annotation ids), so
 * they need session uniqueness, not cryptographic unpredictability.
 *
 * This generator is a monotonic counter. The session token keeps its ids
 * distinct from ids persisted by earlier sessions, because OVE can write an
 * annotation id back into the core document. It uses no randomness and costs a
 * string concatenation instead of a native crypto call.
 *
 * Reason: the alias lives in `apps/desktop/vite.config.mts` and
 * `packages/ove-adapter/build.mjs`; the pinned fork is never edited.
 */
interface ShortId {
  (): string;
  /**
   * A function-valued property rather than a method: the value is the module
   * function itself with no receiver, so `unbound-method` has nothing to report
   * and an identity check can hold the reference. Not readonly: the module
   * installs itself here, which is how the compatibility alias is built.
   */
  generate: () => string;
}

const SESSION_TOKEN = Date.now().toString(36);
let sequence = 0;

const shortId = (() => {
  sequence += 1;
  return `ove-${SESSION_TOKEN}-${sequence.toString(36)}`;
}) as ShortId;

// `shortid` also exports itself as `.generate`; mirror it for compatibility.
shortId.generate = shortId;

export default shortId;
