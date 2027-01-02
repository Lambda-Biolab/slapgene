export interface MetricSummary {
  readonly samples: number[];
  readonly median: number;
  readonly p95: number;
  readonly min: number;
  readonly max: number;
}

export interface RecordedMedianEntry {
  readonly median?: number;
}

const REPEATS_ENV = "SLAPGENE_PERF_REPEATS";
const DEFAULT_REPEATS = 5;

export function parseRepeats(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_REPEATS;
  const parsed = /^[0-9]+$/u.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${REPEATS_ENV} must be a positive safe decimal integer`);
  }
  return parsed;
}

export function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function assertFiniteSamples(samples: readonly number[]): void {
  if (!samples.every((sample) => Number.isFinite(sample))) {
    throw new Error("metric samples must be finite numbers");
  }
}

export function summarize(samples: readonly number[]): MetricSummary {
  if (samples.length === 0) throw new Error("no samples for a metric");
  assertFiniteSamples(samples);
  const sorted = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0
      ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
      : (sorted[middle] ?? 0);
  // Nearest-rank p95: with five samples this is the maximum, which is stated
  // in the docs rather than hidden.
  const rank = Math.min(sorted.length, Math.ceil(0.95 * sorted.length));
  return {
    samples: samples.map(round),
    median: round(median),
    p95: round(sorted[rank - 1] ?? 0),
    min: round(sorted[0] ?? 0),
    max: round(sorted[sorted.length - 1] ?? 0),
  };
}

export function recordedMedianBudget(
  entry: RecordedMedianEntry | undefined,
  multiplier: number,
  context: string,
): number {
  const median = entry?.median;
  if (typeof median !== "number" || !Number.isFinite(median) || median < 0) {
    throw new Error(`${context} recorded median must be a finite non-negative number`);
  }
  const budget = round(median * multiplier);
  if (!Number.isFinite(budget)) {
    throw new Error(`${context} budget must be a finite number`);
  }
  return budget;
}
