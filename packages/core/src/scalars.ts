import * as z from "zod";

const STABLE_ID_PATTERN = /^\S+$/u;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

/**
 * Identity is opaque and never derived from a display name. UUIDs are the
 * expected producer, but imports may carry another stable opaque token.
 */
export const stableIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(STABLE_ID_PATTERN, "Stable IDs must be non-empty and contain no whitespace");

export type StableId = z.infer<typeof stableIdSchema>;

/** UTC ISO-8601 timestamp string; core never stores a `Date` object. */
export const timestampSchema = z
  .string()
  .regex(TIMESTAMP_PATTERN, "Timestamps must be UTC ISO-8601 strings ending in Z");

export type Timestamp = z.infer<typeof timestampSchema>;

export const revisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const nonEmptyTextSchema = z.string().min(1).max(1024);

export const displayTextSchema = z.string().max(1024);

export const dateAddedSchema = timestampSchema.nullable();
