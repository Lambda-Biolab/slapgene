/**
 * Pure primer-request builders.
 *
 * These are the values one accepted dialog hands to the wizard: the optional
 * site-regeneration requests, the validated editable overlap fields and the
 * `PrimerChoice` itself. They live outside the JSX module so the dialog and its
 * tests share one implementation, and so a model consumer never imports React.
 */
import { SCIENCE_PARAMETER_LIMITS } from "@slapgene/science";

import { type PrimerOverlapMode } from "../../assembly-model";
import { type PrimerRegenerationOutcome } from "../../assembly-wizard-model";
import { type NamedError, type PrimerChoice } from "./assembly-helpers";

/** A number field's parsed value, and whether it holds a usable number. */
function numberField(text: string): { readonly value: number; readonly valid: boolean } {
  return { value: Number(text), valid: text.trim() !== "" && Number.isFinite(Number(text)) };
}

/** The overlap target is ignored in the fixed 40-base mode, so it is valid there. */
function overlapTargetField(
  text: string,
  mode: PrimerOverlapMode,
): { readonly value: number; readonly valid: boolean } {
  if (mode === "fixed40") return { value: Number(text), valid: true };
  return numberField(text);
}

/** One site the design should regenerate, in the science request's shape. */
interface RegenerateSiteRequest {
  readonly fragmentIndex: number;
  readonly primer: "forward" | "reverse";
  readonly recognition: string;
  readonly cutOffset: number;
}

function regenerationSiteRequest(
  fragmentIndex: number,
  primer: "forward" | "reverse",
  outcome: PrimerRegenerationOutcome,
): RegenerateSiteRequest | null {
  if (!outcome.ok) return null;
  return {
    fragmentIndex,
    primer,
    recognition: outcome.target.recognition,
    cutOffset: outcome.target.cutOffset,
  };
}

/**
 * The regeneration the checked boxes ask for, in product order: the upstream
 * half-site from the vector, then the downstream one. Undefined when neither
 * box can be honoured, so the request carries no `regenerateSites` at all.
 */
function regenerateSiteRequests(
  regenerateUpstream: boolean,
  regenerateDownstream: boolean,
  regeneration: {
    readonly forward: PrimerRegenerationOutcome;
    readonly reverse: PrimerRegenerationOutcome;
  },
  fragmentCount: number,
): readonly RegenerateSiteRequest[] | undefined {
  const upstream = regenerateUpstream
    ? regenerationSiteRequest(1, "forward", regeneration.forward)
    : null;
  const downstream = regenerateDownstream
    ? regenerationSiteRequest(fragmentCount, "reverse", regeneration.reverse)
    : null;
  if (upstream === null && downstream === null) return undefined;
  return [...(upstream === null ? [] : [upstream]), ...(downstream === null ? [] : [downstream])];
}

function positiveWhole(text: string): boolean {
  const value = Number(text);
  return text.trim() !== "" && Number.isSafeInteger(value) && value >= 1;
}

/** The annealing target shares the settings reader's absolute 0-100 °C bound. */
function targetTmFieldError(text: string): NamedError | null {
  const value = Number(text);
  const { min, max } = SCIENCE_PARAMETER_LIMITS.targetTmCelsius;
  if (text.trim() !== "" && Number.isFinite(value) && value >= min && value <= max) return null;
  return {
    code: "assembly.overlap-policy.invalid-annealing-tm",
    message: `targetTmCelsius must be a number from ${String(min)} to ${String(max)}`,
  };
}

function tmFieldError(text: string): NamedError | null {
  const value = Number(text);
  const { min, max } = SCIENCE_PARAMETER_LIMITS.overlapTmTarget;
  if (text.trim() !== "" && Number.isFinite(value) && value >= min && value <= max) return null;
  return {
    code: "assembly.overlap-policy.invalid-overlap-tm",
    message: `Enter an overlap-duplex target Tm from ${String(min)} to ${String(max)} °C.`,
  };
}

function fixedLengthFieldError(text: string): NamedError | null {
  if (positiveWhole(text)) return null;
  return {
    code: "assembly.overlap-policy.invalid-fixed-length",
    message: "Enter a positive whole number of overlapping bases.",
  };
}

function rangeFieldError(minText: string, maxText: string): NamedError | null {
  const min = Number(minText);
  const max = Number(maxText);
  if (positiveWhole(minText) && positiveWhole(maxText) && min <= max) return null;
  return {
    code: "assembly.overlap-policy.invalid-range",
    message:
      "Enter whole-number overlap bounds from 1 bp, with the minimum no greater than the maximum.",
  };
}

/**
 * Validate the editable overlap request before the science call.
 *
 * The numbers come from `SCIENCE_PARAMETER_LIMITS`: the overlap-duplex target
 * is the science's 30–80 °C window, a fixed length is a positive safe integer,
 * and a range has a positive minimum no greater than its maximum. The dialog
 * shows the returned message once; the code stays behind Details.
 */
function overlapFieldError(args: {
  readonly mode: PrimerOverlapMode;
  readonly fixedLengthText: string;
  readonly rangeMinText: string;
  readonly rangeMaxText: string;
  readonly overlapTargetText: string;
}): NamedError | null {
  // Reason: the fixed arm does not search by Tm, so a stored target outside the
  // science window must not block a design that never reads it. Range mode
  // still refuses it before the science call.
  return (
    (args.mode === "tm" ? tmFieldError(args.overlapTargetText) : null) ??
    (args.mode === "fixed40"
      ? fixedLengthFieldError(args.fixedLengthText)
      : rangeFieldError(args.rangeMinText, args.rangeMaxText))
  );
}

/** Build the design request, or null when a numeric field is unusable. */
export function primerChoiceRequest(args: {
  readonly target: number;
  readonly targetValid: boolean;
  readonly overlapTarget: number;
  readonly overlapTargetValid: boolean;
  readonly fixedLength: number;
  readonly rangeMin: number;
  readonly rangeMax: number;
  /**
   * The range mode's target length, carried from the committed window. It is a
   * base count, not the overlap-duplex Tm: the science refuses a target outside
   * `[min, max]`, so an edited bound clamps it into the requested window.
   */
  readonly rangeTarget: number;
  readonly overlapMode: PrimerOverlapMode;
  /**
   * R3: the committed meaning of the overlap number. The dialog passes the
   * choice it was opened with, so an accepted design records the same version
   * that drove the science request instead of dropping to the v1 default.
   */
  readonly overlapSemantics?: "v1-arm" | "v2-shared";
  readonly circularAssembly: boolean;
  readonly amplifyVector: boolean;
  readonly phosphorylate5Prime: boolean;
  readonly regenerateUpstream: boolean;
  readonly regenerateDownstream: boolean;
  readonly regeneration: {
    readonly forward: PrimerRegenerationOutcome;
    readonly reverse: PrimerRegenerationOutcome;
  };
  readonly fragmentCount: number;
}): PrimerChoice | null {
  if (!args.targetValid || !args.overlapTargetValid) return null;
  const regenerateSites = regenerateSiteRequests(
    args.regenerateUpstream,
    args.regenerateDownstream,
    args.regeneration,
    args.fragmentCount,
  );
  return {
    targetTmCelsius: args.target,
    ...(args.overlapMode === "tm" ? { overlapTmTarget: args.overlapTarget } : {}),
    overlapMode: args.overlapMode,
    ...(args.overlapSemantics === undefined ? {} : { overlapSemantics: args.overlapSemantics }),
    ...(args.overlapMode === "fixed40"
      ? { fixedOverlapLength: args.fixedLength }
      : {
          overlapWindow: {
            min: args.rangeMin,
            max: args.rangeMax,
            target: Math.min(Math.max(args.rangeTarget, args.rangeMin), args.rangeMax),
          },
        }),
    circularAssembly: args.circularAssembly,
    amplifyVector: args.amplifyVector,
    phosphorylate5Prime: args.phosphorylate5Prime,
    ...(regenerateSites === undefined ? {} : { regenerateSites }),
  };
}

/** The dialog's validated numeric fields in one place, so the component stays flat. */
interface PrimerFieldState {
  readonly target: number;
  readonly targetValid: boolean;
  readonly overlapTarget: number;
  readonly overlapTargetValid: boolean;
  readonly fieldError: NamedError | null;
}

export function primerFieldState(args: {
  readonly targetText: string;
  readonly overlapTargetText: string;
  readonly overlapMode: PrimerOverlapMode;
  readonly fixedLengthText: string;
  readonly rangeMinText: string;
  readonly rangeMaxText: string;
}): PrimerFieldState {
  const targetField = numberField(args.targetText);
  const targetError = targetTmFieldError(args.targetText);
  const overlapField = overlapTargetField(args.overlapTargetText, args.overlapMode);
  return {
    target: targetField.value,
    targetValid: targetField.valid && targetError === null,
    overlapTarget: overlapField.value,
    overlapTargetValid: overlapField.valid,
    fieldError:
      targetError ??
      overlapFieldError({
        mode: args.overlapMode,
        fixedLengthText: args.fixedLengthText,
        rangeMinText: args.rangeMinText,
        rangeMaxText: args.rangeMaxText,
        overlapTargetText: args.overlapTargetText,
      }),
  };
}
