/**
 * GX4 — junction constraints are facts about one physical pair of prepared
 * occurrences, not a global minimum applied to every join.
 *
 * The key is (occurrenceA, occurrenceB, requested connection). Each constraint
 * carries its own origin and declared threshold, and is checked against the
 * actual shared terminal interval the science published for that join. A
 * designed 15 bp join and a direct/direct 20 bp requirement can therefore hold
 * in the same candidate: neither dilutes the other.
 */

export type JunctionConnection = "internal" | "closure";

export type JunctionOrigin = "direct" | "design";

export interface JunctionPolicy {
  readonly occurrenceA: string;
  readonly occurrenceB: string;
  readonly connection: JunctionConnection;
  readonly origin: JunctionOrigin;
  /** Declared minimum shared length for this join, in bases. */
  readonly minimum: number;
}

export interface JunctionMatch {
  readonly occurrenceA: string;
  readonly occurrenceB: string;
  readonly connection: JunctionConnection;
  /** The actual shared terminal sequence, never a designed primer tail. */
  readonly length: number;
  readonly sequence: string;
}

export interface JunctionPolicyViolation {
  readonly policy: JunctionPolicy;
  readonly match: JunctionMatch;
}

/** Stable identity for one physical join, independent of display order. */
export function junctionPolicyKey(
  occurrenceA: string,
  occurrenceB: string,
  connection: JunctionConnection,
): string {
  return `${JSON.stringify(occurrenceA)}>${JSON.stringify(occurrenceB)}|${connection}`;
}

/**
 * The first constraint a candidate fails, or null when every declared join
 * meets its own threshold. Unconstrained joins are always eligible; a join
 * with no match is not silently accepted when a policy names it.
 */
export function firstJunctionPolicyViolation(
  matches: readonly JunctionMatch[],
  policies: readonly JunctionPolicy[],
): JunctionPolicyViolation | null {
  const byKey = new Map(
    matches.map(
      (match) =>
        [junctionPolicyKey(match.occurrenceA, match.occurrenceB, match.connection), match] as const,
    ),
  );
  for (const policy of policies) {
    const match = byKey.get(
      junctionPolicyKey(policy.occurrenceA, policy.occurrenceB, policy.connection),
    );
    if (match === undefined || match.length < policy.minimum) {
      const observed: JunctionMatch = match ?? {
        occurrenceA: policy.occurrenceA,
        occurrenceB: policy.occurrenceB,
        connection: policy.connection,
        length: 0,
        sequence: "",
      };
      return { policy, match: observed };
    }
  }
  return null;
}
