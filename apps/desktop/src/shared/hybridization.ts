/**
 * Persisted primer-hybridization policy.
 *
 * SnapGene applies one hybridization policy to a template, and treats small and
 * large templates separately. SlapGene stores the same two-policy model: a base
 * length threshold chooses which policy a document uses. The values are the
 * dialog's request policy, so a reopened document and a fresh analysis read the
 * one stored value instead of a hard-coded default.
 *
 * The defaults are the frozen analysis contract: exact 3'-anchored matching, at
 * least 8 annealed bases and a Tm floor of 10 °C. The 1500-base threshold, like
 * the bounds below, is an SlapGene default; it is not a claim about SnapGene's
 * own threshold. A caller that needs a different value stores it in settings.
 *
 * `minimumTmCelsius` may be null, which is the explicit "no Tm floor" state. A
 * mismatched site has an unknown Tm until a validated mismatch model exists, so
 * a numeric floor also excludes it; the dialog states that dependency instead
 * of hiding it.
 */

import {
  PRIMER_HYBRIDIZATION_ANCHORINGS,
  PRIMER_HYBRIDIZATION_MISMATCH_POLICIES,
  PRIMER_HYBRIDIZATION_POLICY_LIMITS,
  isPrimerHybridizationAnchoring,
  isPrimerHybridizationMismatchPolicy,
  type PrimerHybridizationAnchoring,
  type PrimerHybridizationMismatchPolicy,
  type PrimerHybridizationPolicy,
} from "@slapgene/core";

/** The mismatch tolerances the hybridization contract can express. */
export const HYBRIDIZATION_MISMATCH_POLICIES = PRIMER_HYBRIDIZATION_MISMATCH_POLICIES;

/** The primer ends the contract can anchor on. */
export const HYBRIDIZATION_ANCHORINGS = PRIMER_HYBRIDIZATION_ANCHORINGS;

export type HybridizationMismatchPolicy = PrimerHybridizationMismatchPolicy;

export type HybridizationAnchoring = PrimerHybridizationAnchoring;

/** One complete analysis policy; no member is optional or implicit. */
export type HybridizationPolicy = PrimerHybridizationPolicy;

/** The small/large template policies and the length that selects between them. */
export interface HybridizationSettings {
  /** Used when the document is shorter than the threshold. */
  readonly smallTemplatePolicy: HybridizationPolicy;
  /** Used when the document is at least as long as the threshold. */
  readonly largeTemplatePolicy: HybridizationPolicy;
  /** Document length in bases at which the large policy takes over. */
  readonly largeTemplateThresholdBases: number;
}

/**
 * Bounds both the settings validator and the preferences dialog enforce. The
 * policy bounds come from core, so the project manifest and settings cannot
 * drift; only the desktop-only length threshold is added here.
 */
export const HYBRIDIZATION_POLICY_LIMITS = Object.freeze({
  minimumAnnealedBases: PRIMER_HYBRIDIZATION_POLICY_LIMITS.minimumAnnealedBases,
  minimumTmCelsius: PRIMER_HYBRIDIZATION_POLICY_LIMITS.minimumTmCelsius,
  largeTemplateThresholdBases: Object.freeze({ min: 1, max: 10_000_000 }),
});

/**
 * The frozen default policy. Both template sizes start here: changing the large
 * default would silently alter every long-document analysis. `anchoring` is
 * omitted, the canonical 3'-anchored default.
 */
export const DEFAULT_HYBRIDIZATION_POLICY: HybridizationPolicy = Object.freeze({
  mismatchPolicy: "exact",
  minimumAnnealedBases: 8,
  minimumTmCelsius: 10,
});

/** The documented SlapGene default threshold in bases. */
export const DEFAULT_LARGE_TEMPLATE_THRESHOLD_BASES = 1500;

export const DEFAULT_HYBRIDIZATION_SETTINGS: HybridizationSettings = Object.freeze({
  smallTemplatePolicy: DEFAULT_HYBRIDIZATION_POLICY,
  largeTemplatePolicy: DEFAULT_HYBRIDIZATION_POLICY,
  largeTemplateThresholdBases: DEFAULT_LARGE_TEMPLATE_THRESHOLD_BASES,
});

export const isHybridizationMismatchPolicy = isPrimerHybridizationMismatchPolicy;

export const isHybridizationAnchoring = isPrimerHybridizationAnchoring;

/** One field a persisted policy reader can refuse by name. */
type HybridizationPolicyField =
  | "mismatchPolicy"
  | "anchoring"
  | "minimumAnnealedBases"
  | "minimumTmCelsius";

/**
 * The result of reading an untrusted policy object.
 *
 * `shape` means the object is not a policy at all (a wrong type, a missing
 * required member, or an unknown key). A field issue names the member and the
 * one message both the settings file and the document payload use, so the two
 * readers cannot drift apart.
 */
type HybridizationPolicyRead =
  | { readonly ok: true; readonly policy: HybridizationPolicy }
  | { readonly ok: false; readonly kind: "shape" }
  | {
      readonly ok: false;
      readonly kind: "field";
      readonly field: HybridizationPolicyField;
      readonly message: string;
    };

interface FieldValue<T> {
  readonly ok: true;
  readonly value: T;
}

type FieldRead<T> = FieldValue<T> | { readonly ok: false; readonly message: string };

function isPolicyRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const POLICY_REQUIRED_KEYS = [
  "mismatchPolicy",
  "minimumAnnealedBases",
  "minimumTmCelsius",
] as const;

function policyKeysOk(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value);
  return (
    POLICY_REQUIRED_KEYS.every((key) => Object.hasOwn(value, key)) &&
    keys.every(
      (key) => key === "anchoring" || (POLICY_REQUIRED_KEYS as readonly string[]).includes(key),
    )
  );
}

function readMismatchPolicy(value: unknown): FieldRead<HybridizationMismatchPolicy> {
  return isHybridizationMismatchPolicy(value)
    ? { ok: true, value }
    : { ok: false, message: "mismatchPolicy must be exact or single-isolated" };
}

function readAnchoring(value: unknown): FieldRead<HybridizationAnchoring | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  return isHybridizationAnchoring(value)
    ? { ok: true, value }
    : { ok: false, message: "anchoring must be 3-prime or 5-prime" };
}

function readMinimumAnnealedBases(value: unknown): FieldRead<number> {
  const limits = HYBRIDIZATION_POLICY_LIMITS.minimumAnnealedBases;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < limits.min ||
    value > limits.max
  ) {
    return {
      ok: false,
      message:
        `minimumAnnealedBases must be an integer from ${String(limits.min)} to ` +
        `${String(limits.max)}`,
    };
  }
  return { ok: true, value };
}

function readMinimumTmCelsius(value: unknown): FieldRead<number | null> {
  const limits = HYBRIDIZATION_POLICY_LIMITS.minimumTmCelsius;
  if (value === null) return { ok: true, value };
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < limits.min ||
    value > limits.max
  ) {
    return {
      ok: false,
      message:
        `minimumTmCelsius must be null or a number from ${String(limits.min)} to ` +
        `${String(limits.max)}`,
    };
  }
  return { ok: true, value };
}

function fieldIssue(
  field: HybridizationPolicyField,
  message: string,
): Extract<HybridizationPolicyRead, { readonly kind: "field" }> {
  return { ok: false, kind: "field", field, message };
}

/**
 * Read one untrusted policy object, or say which member is wrong.
 *
 * This is the single shape/bounds reader the settings file and the document
 * payload call; each caller only adds its own storage-specific refusal text.
 */
export function readHybridizationPolicy(value: unknown): HybridizationPolicyRead {
  if (!isPolicyRecord(value) || !policyKeysOk(value)) {
    return { ok: false, kind: "shape" };
  }
  const mismatchPolicy = readMismatchPolicy(value["mismatchPolicy"]);
  if (!mismatchPolicy.ok) return fieldIssue("mismatchPolicy", mismatchPolicy.message);
  const anchoring = readAnchoring(value["anchoring"]);
  if (!anchoring.ok) return fieldIssue("anchoring", anchoring.message);
  const minimumAnnealedBases = readMinimumAnnealedBases(value["minimumAnnealedBases"]);
  if (!minimumAnnealedBases.ok) {
    return fieldIssue("minimumAnnealedBases", minimumAnnealedBases.message);
  }
  const minimumTmCelsius = readMinimumTmCelsius(value["minimumTmCelsius"]);
  if (!minimumTmCelsius.ok) return fieldIssue("minimumTmCelsius", minimumTmCelsius.message);
  return {
    ok: true,
    policy: {
      mismatchPolicy: mismatchPolicy.value,
      ...(anchoring.value === undefined ? {} : { anchoring: anchoring.value }),
      minimumAnnealedBases: minimumAnnealedBases.value,
      minimumTmCelsius: minimumTmCelsius.value,
    },
  };
}

/**
 * The policy a document of `documentLengthBases` uses.
 *
 * The large policy applies at or above the threshold. A length that is not a
 * non-negative safe integer cannot name a document, so it falls back to the
 * small policy; stored settings are validated before they reach this function,
 * and every caller passes a real molecule length.
 */
export function effectiveHybridizationPolicy(
  settings: HybridizationSettings,
  documentLengthBases: number,
): HybridizationPolicy {
  const large =
    Number.isSafeInteger(documentLengthBases) &&
    documentLengthBases >= settings.largeTemplateThresholdBases;
  return large ? settings.largeTemplatePolicy : settings.smallTemplatePolicy;
}

/** True when the two policies would run the same analysis request. */
export function hybridizationPolicyEquals(
  left: HybridizationPolicy,
  right: HybridizationPolicy,
): boolean {
  return (
    left.mismatchPolicy === right.mismatchPolicy &&
    (left.anchoring ?? "3-prime") === (right.anchoring ?? "3-prime") &&
    left.minimumAnnealedBases === right.minimumAnnealedBases &&
    left.minimumTmCelsius === right.minimumTmCelsius
  );
}

/**
 * The settings with the policy slot that applies to `documentLengthBases`
 * replaced. The other slot and the threshold are preserved, so a save from the
 * Add Primer dialog can never alter the policy for the other template size.
 */
export function hybridizationSettingsWithPolicy(
  settings: HybridizationSettings,
  documentLengthBases: number,
  policy: HybridizationPolicy,
): HybridizationSettings {
  const large =
    Number.isSafeInteger(documentLengthBases) &&
    documentLengthBases >= settings.largeTemplateThresholdBases;
  return large
    ? { ...settings, largeTemplatePolicy: policy }
    : { ...settings, smallTemplatePolicy: policy };
}
