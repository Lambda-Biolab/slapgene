/**
 * The reusable hybridization policy controls: mismatch tolerance, anchor,
 * annealed-base floor and Tm floor. Shared by the Preferences Primers tab and
 * the per-document Hybridization Parameters dialog.
 */
import { useEffect, useState, type JSX } from "react";
import {
  HYBRIDIZATION_ANCHORINGS,
  HYBRIDIZATION_MISMATCH_POLICIES,
  HYBRIDIZATION_POLICY_LIMITS,
  type HybridizationAnchoring,
  type HybridizationMismatchPolicy,
  type HybridizationPolicy,
} from "../../../shared/ipc";

/** One validated numeric policy field; an invalid value never reaches the draft. */
const MISMATCH_POLICY_LABELS: Readonly<Record<HybridizationMismatchPolicy, string>> = Object.freeze(
  {
    exact: "Exact match",
    "single-isolated": "At most one internal mismatch",
  },
);

const ANCHORING_LABELS: Readonly<Record<HybridizationAnchoring, string>> = Object.freeze({
  "3-prime": "3′ end",
  "5-prime": "5′ end",
});

export function PolicyNumberField({
  label,
  hint,
  value,
  allowNull,
  integer,
  min,
  max,
  testId,
  onValue,
  onInvalid,
}: {
  readonly label: string;
  readonly hint: string;
  readonly value: number | null;
  readonly allowNull: boolean;
  readonly integer: boolean;
  readonly min: number;
  readonly max: number;
  readonly testId: string;
  readonly onValue: (value: number | null) => void;
  readonly onInvalid: (message: string | null) => void;
}): JSX.Element {
  const [text, setText] = useState(value === null ? "" : String(value));
  // Reason: sync only when the stored value changes (mount, dialog reset, or a
  // save). Re-syncing on every keystroke would discard a partially typed number.
  useEffect(() => {
    setText(value === null ? "" : String(value));
  }, [value]);

  const update = (raw: string): void => {
    setText(raw);
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      if (allowNull) {
        onInvalid(null);
        onValue(null);
      } else {
        onInvalid(`${label} cannot be empty.`);
      }
      return;
    }
    if (!(integer ? /^\d+$/u : /^\d+(\.\d+)?$/u).test(trimmed)) {
      onInvalid(`${label} must be a ${integer ? "whole number" : "number"}.`);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
      onInvalid(`${label} must be from ${String(min)} to ${String(max)}.`);
      return;
    }
    onInvalid(null);
    onValue(parsed);
  };

  return (
    <label className="modal__field">
      <span>{label}</span>
      <input
        type="text"
        inputMode={integer ? "numeric" : "decimal"}
        value={text}
        data-testid={testId}
        onChange={(event) => {
          update(event.target.value);
        }}
      />
      <span className="preference-row__reason">{hint}</span>
    </label>
  );
}

/** One template policy: anchoring, mismatch tolerance, annealed-base floor and Tm floor. */
export function HybridizationPolicyEditor({
  title,
  description,
  prefix,
  policy,
  onPolicy,
  onInvalid,
}: {
  readonly title: string;
  readonly description: string;
  readonly prefix: string;
  readonly policy: HybridizationPolicy;
  readonly onPolicy: (policy: HybridizationPolicy) => void;
  readonly onInvalid: (id: string, message: string | null) => void;
}): JSX.Element {
  const basesLimits = HYBRIDIZATION_POLICY_LIMITS.minimumAnnealedBases;
  const tmLimits = HYBRIDIZATION_POLICY_LIMITS.minimumTmCelsius;
  return (
    <fieldset className="preference-row" data-testid={`preference-${prefix}`}>
      <legend className="preference-row__label">{title}</legend>
      <p className="preference-row__reason">{description}</p>
      <label className="modal__field">
        <span>Anneal from</span>
        <select
          value={policy.anchoring ?? "3-prime"}
          data-testid={`preference-${prefix}-anchoring`}
          onChange={(event) => {
            onPolicy({
              ...policy,
              anchoring: event.target.value as HybridizationAnchoring,
            });
          }}
        >
          {HYBRIDIZATION_ANCHORINGS.map((candidate) => (
            <option key={candidate} value={candidate}>
              {ANCHORING_LABELS[candidate]}
            </option>
          ))}
        </select>
      </label>
      <label className="modal__field">
        <span>Mismatch tolerance</span>
        <select
          value={policy.mismatchPolicy}
          data-testid={`preference-${prefix}-mismatch`}
          onChange={(event) => {
            onPolicy({
              ...policy,
              mismatchPolicy: event.target.value as HybridizationMismatchPolicy,
            });
          }}
        >
          {HYBRIDIZATION_MISMATCH_POLICIES.map((candidate) => (
            <option key={candidate} value={candidate}>
              {MISMATCH_POLICY_LABELS[candidate]}
            </option>
          ))}
        </select>
      </label>
      <PolicyNumberField
        label="Minimum annealed bases"
        hint="The anchored overlap a site needs. One primer may anneal over more bases at a site."
        value={policy.minimumAnnealedBases}
        allowNull={false}
        integer
        min={basesLimits.min}
        max={basesLimits.max}
        testId={`preference-${prefix}-bases`}
        onValue={(value) => {
          if (value !== null) onPolicy({ ...policy, minimumAnnealedBases: value });
        }}
        onInvalid={(message) => {
          onInvalid(`${prefix}-bases`, message);
        }}
      />
      <PolicyNumberField
        label="Minimum Tm (°C)"
        hint="Leave empty for no Tm floor. Mismatched sites have no Tm yet, so a numeric floor excludes them."
        value={policy.minimumTmCelsius}
        allowNull
        integer={false}
        min={tmLimits.min}
        max={tmLimits.max}
        testId={`preference-${prefix}-tm`}
        onValue={(value) => {
          onPolicy({ ...policy, minimumTmCelsius: value });
        }}
        onInvalid={(message) => {
          onInvalid(`${prefix}-tm`, message);
        }}
      />
    </fieldset>
  );
}
