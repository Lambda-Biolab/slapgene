/**
 * Canonical JSON helpers for the core runtime.
 *
 * The document contract is JSON-only, so a stable serialization is enough to
 * compare and fingerprint complete biological states. Object keys are sorted;
 * array order is preserved because qualifiers, segments and history children
 * are ordered data.
 */

function canonicalValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    throw new TypeError("Cyclic values cannot be canonicalized as JSON");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => canonicalValue(entry, seen));
    }
    const record = value as Record<string, unknown>;
    // A null prototype keeps keys such as "__proto__" as data instead of
    // mutating the result object's prototype before JSON serialization.
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      Object.defineProperty(result, key, {
        value: canonicalValue(record[key], seen),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return result;
  } finally {
    seen.delete(value);
  }
}

/** Deterministic JSON text for equality checks and checkpoint fingerprints. */
export function stableJson(value: unknown): string {
  const canonical = canonicalValue(value, new WeakSet<object>());
  const text = JSON.stringify(canonical);
  if (text === undefined) {
    throw new TypeError("Value has no JSON representation");
  }
  return text;
}

export function deepEqualJson(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right);
}

/**
 * Freeze a validated JSON value recursively. Core documents, history graphs and
 * checkpoints are published as immutable values so a caller cannot mutate
 * authority state behind the transaction seam.
 */
export function deepFreeze<T>(value: T): T {
  const seen = new WeakSet<object>();
  const freeze = (entry: unknown): void => {
    if (entry === null || typeof entry !== "object") {
      return;
    }
    if (seen.has(entry)) {
      return;
    }
    seen.add(entry);
    if (Array.isArray(entry)) {
      for (const item of entry) {
        freeze(item);
      }
    } else {
      const record = entry as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        freeze(record[key]);
      }
    }
    Object.freeze(entry);
  };
  freeze(value);
  return value;
}
