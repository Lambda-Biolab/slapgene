/**
 * The Preferences Primers tab.
 *
 * Extracted from the dialog shell so the section has its own product import
 * path; the settings themselves are persisted by the main process.
 */
import { useEffect, type JSX } from "react";
import {
  DEFAULT_HYBRIDIZATION_POLICY,
  DEFAULT_LARGE_TEMPLATE_THRESHOLD_BASES,
  HYBRIDIZATION_POLICY_LIMITS,
  type HybridizationPolicy,
  type SettingsValues,
} from "../../../shared/ipc";
import { HybridizationPolicyEditor, PolicyNumberField } from "./HybridizationPolicyControls";

/** The Primers tab: the persisted small/large template hybridization policy. */
export function PrimersSection({
  draft,
  errors,
  onDraft,
  onErrors,
}: {
  readonly draft: SettingsValues;
  readonly errors: Readonly<Record<string, string>>;
  readonly onDraft: (update: (current: SettingsValues) => SettingsValues) => void;
  readonly onErrors: (
    update: (current: Readonly<Record<string, string>>) => Readonly<Record<string, string>>,
  ) => void;
}): JSX.Element {
  // Reason: a remount shows the stored value again, so an error about text that
  // is no longer on screen must not keep blocking Save.
  useEffect(() => {
    onErrors(() => ({}));
  }, [onErrors]);

  const setError = (id: string, message: string | null): void => {
    onErrors((current) => {
      const next = { ...current };
      if (message === null) delete next[id];
      else next[id] = message;
      return next;
    });
  };

  const setPolicy = (which: "smallTemplatePolicy" | "largeTemplatePolicy") => {
    return (policy: HybridizationPolicy): void => {
      onDraft((current) => ({
        ...current,
        hybridization: { ...current.hybridization, [which]: policy },
      }));
    };
  };

  const thresholdLimits = HYBRIDIZATION_POLICY_LIMITS.largeTemplateThresholdBases;
  const message = Object.values(errors)[0] ?? null;

  return (
    <>
      <p className="modal__hint">
        These policies decide which binding sites the Add Primer and Edit Primer dialogs offer.
        Templates at least the threshold length use the large-template policy.
      </p>
      <HybridizationPolicyEditor
        title="Small templates"
        description={`Applies below ${String(draft.hybridization.largeTemplateThresholdBases)} bases.`}
        prefix="primer-small"
        policy={draft.hybridization.smallTemplatePolicy}
        onPolicy={setPolicy("smallTemplatePolicy")}
        onInvalid={setError}
      />
      <HybridizationPolicyEditor
        title="Large templates"
        description={`Applies at or above ${String(draft.hybridization.largeTemplateThresholdBases)} bases.`}
        prefix="primer-large"
        policy={draft.hybridization.largeTemplatePolicy}
        onPolicy={setPolicy("largeTemplatePolicy")}
        onInvalid={setError}
      />
      <PolicyNumberField
        label="Large-template threshold (bases)"
        hint="A document at least this long uses the large-template policy."
        value={draft.hybridization.largeTemplateThresholdBases}
        allowNull={false}
        integer
        min={thresholdLimits.min}
        max={thresholdLimits.max}
        testId="preference-primer-threshold"
        onValue={(value) => {
          if (value === null) return;
          onDraft((current) => ({
            ...current,
            hybridization: {
              ...current.hybridization,
              largeTemplateThresholdBases: value,
            },
          }));
        }}
        onInvalid={(failure) => {
          setError("threshold", failure);
        }}
      />
      {message !== null && (
        <p className="modal__error" role="alert" data-testid="preference-primer-error">
          {message}
        </p>
      )}
      <div className="preference-row">
        <button
          type="button"
          className="link-button"
          data-testid="preference-primer-defaults"
          onClick={() => {
            onErrors(() => ({}));
            onDraft((current) => ({
              ...current,
              hybridization: {
                smallTemplatePolicy: DEFAULT_HYBRIDIZATION_POLICY,
                largeTemplatePolicy: DEFAULT_HYBRIDIZATION_POLICY,
                largeTemplateThresholdBases: DEFAULT_LARGE_TEMPLATE_THRESHOLD_BASES,
              },
            }));
          }}
        >
          Reset to the SlapGene defaults
        </button>
        <p className="preference-row__reason">
          Exact 3′ match, at least 8 annealed bases, Tm at least 10 °C and a 1500-base threshold.
        </p>
      </div>
    </>
  );
}
