/**
 * Timestamp normalization shared by the codecs.
 *
 * Legacy timestamps are Python `datetime.isoformat()` strings: they may omit a
 * timezone and carry microseconds. A missing offset is read as UTC so the same
 * value parses identically on every machine, and sub-millisecond digits are
 * truncated to the core's millisecond form and reported to the caller.
 */
import type { Timestamp } from "@slapgene/core";

const TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?$/u;

interface NormalizedTimestamp {
  readonly value: Timestamp;
  /** True when sub-millisecond precision was truncated. */
  readonly truncated: boolean;
}

interface TimestampParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function timestampParts(match: RegExpExecArray): TimestampParts | null {
  const [, year, month, day, hour, minute, second] = match;
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    return null;
  }
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: Number(second),
  };
}

function offsetMinutesOf(offset: string | undefined): number {
  if (offset === undefined || offset === "Z") {
    return 0;
  }
  const sign = offset.startsWith("-") ? -1 : 1;
  return sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
}

/** False for impossible calendar values that `Date.UTC` silently rolls over. */
function calendarValid(utc: number, parts: TimestampParts): boolean {
  const check = new Date(utc);
  return (
    check.getUTCFullYear() === parts.year &&
    check.getUTCMonth() === parts.month - 1 &&
    check.getUTCDate() === parts.day &&
    check.getUTCHours() === parts.hour &&
    check.getUTCMinutes() === parts.minute &&
    check.getUTCSeconds() === parts.second
  );
}

/**
 * Normalize a legacy Python `datetime.isoformat()` string.
 *
 * v1 timestamps may omit a timezone or carry microseconds. A missing offset is
 * interpreted as UTC so the same database imports identically on every
 * machine; sub-millisecond digits are truncated to the core's millisecond form
 * and reported by the caller.
 */
export function normalizeLegacyTimestamp(value: string): NormalizedTimestamp | null {
  const match = TIMESTAMP_PATTERN.exec(value);
  if (match === null) {
    return null;
  }
  const parts = timestampParts(match);
  if (parts === null) {
    return null;
  }
  const fraction = match[7];
  const milliseconds = fraction === undefined ? 0 : Number(fraction.slice(0, 3).padEnd(3, "0"));
  const utc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    milliseconds,
  );
  const date = new Date(utc - offsetMinutesOf(match[8]) * 60_000);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  // Reject impossible calendar values that Date.UTC silently rolls over.
  if (!calendarValid(utc, parts)) {
    return null;
  }
  return {
    value: date.toISOString(),
    truncated: (fraction?.length ?? 0) > 3,
  };
}
