/**
 * One analysis-only probe for a stored primer binding the exact policy cannot
 * find. When the probe finds the stored `{ start, strand }` under the
 * one-mismatch policy, the dialog adopts that policy for the open edit. The
 * stored locus and the document are never rewritten.
 */
import { useEffect, useRef, useState } from "react";
import type { Primer } from "@slapgene/core";

import type { NamedSequenceContent } from "../../document-content";
import {
  analysePrimerHybridization,
  storedPrimerBindingSite,
  type PrimerBindingSiteIdentity,
  type PrimerHybridizationAnalysis,
  type PrimerMismatchPolicy,
  type ResolvedHybridizationPolicy,
} from "../../primer-edit-model";
import { primerDesignScienceEngine } from "../../primer-design-model";

interface MismatchInferenceInput {
  readonly mode: "add" | "edit";
  readonly primer: Primer | null;
  readonly content: NamedSequenceContent | null;
  readonly sequence: string;
  readonly policy: ResolvedHybridizationPolicy | null;
  readonly analysisKey: string | null;
  readonly analysis: PrimerHybridizationAnalysis | null;
  /** True once the user deliberately changed a policy control. */
  readonly policyEdited: boolean;
  readonly onAdopt: (policy: PrimerMismatchPolicy) => void;
}

/** The inputs the probe needs before it can ask the engine anything. */
function inferenceInputsReady(input: MismatchInferenceInput): boolean {
  if (input.policyEdited) return false;
  if (input.mode !== "edit" || input.primer === null) return false;
  if (input.content === null || input.sequence.length === 0) return false;
  if (input.policy === null || input.analysisKey === null) return false;
  return true;
}

/** The stored site to probe, or null when this edit cannot be probed. */
function probeTarget(input: MismatchInferenceInput): PrimerBindingSiteIdentity | null {
  if (!inferenceInputsReady(input)) return null;
  if (input.analysis === null || !input.analysis.ok) return null;
  if (input.analysis.sites.length > 0) return null;
  if (input.policy === null || input.policy.mismatchPolicy !== "exact") return null;
  return input.primer === null ? null : storedPrimerBindingSite(input.primer);
}

/** True when the probe result carries the stored site. */
function resultHasSite(
  result: PrimerHybridizationAnalysis,
  stored: PrimerBindingSiteIdentity,
): boolean {
  return (
    result.ok &&
    result.sites.some((site) => site.start === stored.start && site.strand === stored.strand)
  );
}

/**
 * Adopt the one-mismatch policy at most once for the open edit.
 *
 * Returns the explanation to show under the controls, or null when the probe
 * did not change the policy. The caller owns the policy state through `onAdopt`.
 */
export function useStoredMismatchInference(input: MismatchInferenceInput): string | null {
  const attempted = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { mode, primer, content, sequence, policy, analysisKey, analysis, policyEdited, onAdopt } =
    input;

  useEffect(() => {
    if (attempted.current) return undefined;
    const storedSite = probeTarget({
      mode,
      primer,
      content,
      sequence,
      policy,
      analysisKey,
      analysis,
      policyEdited,
      onAdopt,
    });
    if (storedSite === null) return undefined;
    if (content === null || sequence.length === 0 || policy === null) return undefined;
    attempted.current = true;
    let cancelled = false;
    void analysePrimerHybridization(primerDesignScienceEngine(), content, sequence, {
      ...policy,
      mismatchPolicy: "single-isolated",
      // Reason: the probe asks whether the locus is findable at all under the
      // tolerant policy. A mismatch site has no Tm yet, so keeping the numeric
      // floor would hide the very site the probe is looking for; the dialog's
      // dependency notice handles the floor once the policy is adopted.
      minimumTmCelsius: null,
    }).then((result) => {
      if (cancelled) return;
      if (!resultHasSite(result, storedSite)) return;
      onAdopt("single-isolated");
      setNotice(
        "This stored binding is found only when one internal mismatch is allowed. " +
          "The edit uses the one-mismatch policy; the stored locus is unchanged.",
      );
    });
    return () => {
      cancelled = true;
    };
  }, [analysis, analysisKey, content, mode, onAdopt, policy, policyEdited, primer, sequence]);

  return notice;
}
