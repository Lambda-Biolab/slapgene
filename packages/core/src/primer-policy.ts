/**
 * The primer hybridization policy, shared by persisted settings and the native
 * project container.
 *
 * The policy is analysis input, not document data: changing it never edits a
 * sequence, a primer annotation or History. Keeping its shape and bounds here
 * means the settings validator, the project manifest and the Add/Edit Primer
 * dialog cannot drift apart.
 */
import * as z from "zod";

/** The mismatch tolerances the hybridization contract can express. */
export const PRIMER_HYBRIDIZATION_MISMATCH_POLICIES = ["exact", "single-isolated"] as const;

export type PrimerHybridizationMismatchPolicy =
  (typeof PRIMER_HYBRIDIZATION_MISMATCH_POLICIES)[number];

/** The primer ends a policy can anchor the annealed region on. */
export const PRIMER_HYBRIDIZATION_ANCHORINGS = ["3-prime", "5-prime"] as const;

export type PrimerHybridizationAnchoring = (typeof PRIMER_HYBRIDIZATION_ANCHORINGS)[number];

/**
 * Bounds a stored policy must satisfy. The annealed-base maximum matches the
 * longest primer the core accepts, so a policy can never ask for more bases
 * than a primer can hold.
 */
export const PRIMER_HYBRIDIZATION_POLICY_LIMITS = Object.freeze({
  minimumAnnealedBases: Object.freeze({ min: 1, max: 10_000 }),
  minimumTmCelsius: Object.freeze({ min: -50, max: 150 }),
});

export const primerHybridizationPolicySchema = z
  .strictObject({
    mismatchPolicy: z.enum(PRIMER_HYBRIDIZATION_MISMATCH_POLICIES),
    /**
     * Which primer end must pair. Optional so every existing settings file and
     * project manifest keeps its exact current meaning; absent means `3-prime`.
     */
    anchoring: z.enum(PRIMER_HYBRIDIZATION_ANCHORINGS).optional(),
    minimumAnnealedBases: z
      .number()
      .int()
      .min(PRIMER_HYBRIDIZATION_POLICY_LIMITS.minimumAnnealedBases.min)
      .max(PRIMER_HYBRIDIZATION_POLICY_LIMITS.minimumAnnealedBases.max),
    /** Null is the explicit "no Tm floor" state. */
    minimumTmCelsius: z
      .number()
      .min(PRIMER_HYBRIDIZATION_POLICY_LIMITS.minimumTmCelsius.min)
      .max(PRIMER_HYBRIDIZATION_POLICY_LIMITS.minimumTmCelsius.max)
      .nullable(),
  })
  .readonly();

/** One complete analysis policy; no member is optional or implicit. */
export type PrimerHybridizationPolicy = z.infer<typeof primerHybridizationPolicySchema>;

export function isPrimerHybridizationMismatchPolicy(
  value: unknown,
): value is PrimerHybridizationMismatchPolicy {
  return (
    typeof value === "string" &&
    (PRIMER_HYBRIDIZATION_MISMATCH_POLICIES as readonly string[]).includes(value)
  );
}

export function isPrimerHybridizationAnchoring(
  value: unknown,
): value is PrimerHybridizationAnchoring {
  return (
    typeof value === "string" &&
    (PRIMER_HYBRIDIZATION_ANCHORINGS as readonly string[]).includes(value)
  );
}
