/**
 * The wizard's nested dialogs: overlapping-primer choice, fragment count and
 * fragment order, with their small field helpers and site-regeneration
 * requests.
 */

import { useState, type JSX } from "react";
import { SCIENCE_PARAMETER_LIMITS } from "@slapgene/science";
import { DEFAULT_OVERLAP_SETTINGS } from "../../../../shared/assembly-settings";
import { useDialogFocus } from "../../dialog-focus";
import { type PrimerOverlapMode } from "../../assembly-model";
import { type PrimerRegenerationOutcome } from "../../assembly-wizard-model";
import {
  primerDesignOutcomeError,
  type NamedError,
  type FragmentRow,
  type PrimerChoice,
  type PrimerChoiceOutcome,
  type RegenerationSeed,
} from "../assembly/assembly-helpers";
import { type PrimerDialogSections } from "./assembly-derivations";
import { primerChoiceRequest, primerFieldState } from "./primer-request";
import { PrimerRefusal } from "./primer-refusal";
import "./gx-product-ux.css";

/**
 * The count dialog's UI bound: the wizard offers 1..99 rows. It is a list bound,
 * not a scientific limit, and it stays one constant so the field, its hint and
 * the apply handler cannot disagree.
 */
export const FRAGMENT_COUNT_MIN = 1;

export const FRAGMENT_COUNT_MAX = 99;

/**
 * VF06E: the named reason a v2 shared-overlap request cannot use the range/Tm
 * policy. The same code is the coordinator's refusal contract; the dialog
 * disables the option and states it instead of silently falling back to v1/40.
 */
const SHARED_OVERLAP_RANGE_UNSUPPORTED_CODE = "assembly.overlap.shared-range-unsupported";
const SHARED_OVERLAP_RANGE_UNSUPPORTED_MESSAGE =
  "Shared-overlap range is not yet supported for v2 shared semantics; use fixed length or return to legacy per-primer arms";

/** How many regions the dialog will amplify, in one sentence. */
export function regionsSentence(fragments: readonly { readonly name: string }[]): string {
  return fragments.length === 1
    ? "the fragment"
    : `${String(fragments.length)} fragments in the Fragments tab order`;
}

/**
 * The overlap request the coordinator supplies as the dialog's initial values.
 *
 * Mode is the active choice, not a filter on the controls offered: both modes'
 * entered values persist while the user toggles between them.
 */
interface OverlapPolicyProps {
  readonly mode: "fixed" | "range";
  readonly min: number;
  readonly max: number;
  readonly targetLength: number;
}

/**
 * The regenerate-site checkboxes and their derivation reasons. A box that
 * cannot be honoured stays disabled and prints that derivation's own code.
 */
function RegenerateSiteFieldset({
  regeneration,
  regenerateUpstream,
  regenerateDownstream,
  onRegenerateUpstream,
  onRegenerateDownstream,
}: {
  readonly regeneration: {
    readonly forward: PrimerRegenerationOutcome;
    readonly reverse: PrimerRegenerationOutcome;
  };
  readonly regenerateUpstream: boolean;
  readonly regenerateDownstream: boolean;
  readonly onRegenerateUpstream: (value: boolean) => void;
  readonly onRegenerateDownstream: (value: boolean) => void;
}): JSX.Element {
  return (
    <fieldset className="assembly-fragment" data-testid="assembly-primer-regenerate">
      <legend>Regenerate the restriction site</legend>
      <label className="assembly-toggle">
        <input
          type="checkbox"
          disabled={!regeneration.forward.ok}
          checked={regeneration.forward.ok && regenerateUpstream}
          onChange={(event) => {
            onRegenerateUpstream(event.target.checked);
          }}
          data-testid="assembly-primer-regenerate-upstream"
        />
        <span>
          Regenerate the upstream site from the Vector
          {regeneration.forward.ok ? ` (${regeneration.forward.target.label})` : " (unavailable)"}
        </span>
      </label>
      <label className="assembly-toggle">
        <input
          type="checkbox"
          disabled={!regeneration.reverse.ok}
          checked={regeneration.reverse.ok && regenerateDownstream}
          onChange={(event) => {
            onRegenerateDownstream(event.target.checked);
          }}
          data-testid="assembly-primer-regenerate-downstream"
        />
        <span>
          Regenerate the downstream site from the Vector
          {regeneration.reverse.ok ? ` (${regeneration.reverse.target.label})` : " (unavailable)"}
        </span>
      </label>
      <div data-testid="assembly-primer-regenerate-reason">
        {regeneration.forward.ok && regeneration.reverse.ok ? (
          <p className="modal__hint">
            A cut splits the recognition sequence, so the overlap tail already carries the half on
            its flank. Checking a box adds the missing half to the amplicon: the primer row shows it
            as <code>+bases</code> after the tail, and the product grows by exactly those bases.
          </p>
        ) : (
          <details className="assembly-primer__diagnostic">
            <summary>Why a site cannot be regenerated</summary>
            {!regeneration.forward.ok && (
              <p className="modal__hint">
                {regeneration.forward.message}{" "}
                <code className="assembly-code">{regeneration.forward.code}</code>
              </p>
            )}
            {!regeneration.reverse.ok && (
              <p className="modal__hint">
                {regeneration.reverse.message}{" "}
                <code className="assembly-code">{regeneration.reverse.code}</code>
              </p>
            )}
          </details>
        )}
      </div>
    </fieldset>
  );
}

/** The overlap numbers the dialog displays, from policy or committed choice. */
interface DialogDisplay {
  readonly fixedBases: number;
  readonly rangeMin: number;
  readonly rangeMax: number;
}

/**
 * The fixed arm's own length. `resolveOverlapPolicy` reports the range search
 * target (20) in range mode, which is not a fixed-arm request; the committed
 * fixed length (40 by default) is.
 */
function fixedBasesOf(choice: PrimerChoice, overlapPolicy?: OverlapPolicyProps): number {
  return overlapPolicy?.mode === "fixed"
    ? overlapPolicy.targetLength
    : (choice.fixedOverlapLength ?? 40);
}

function dialogDisplay(choice: PrimerChoice, overlapPolicy?: OverlapPolicyProps): DialogDisplay {
  const window = choice.overlapWindow ?? { min: 15, max: 25, target: 20 };
  return {
    fixedBases: fixedBasesOf(choice, overlapPolicy),
    rangeMin: overlapPolicy?.mode === "range" ? overlapPolicy.min : window.min,
    rangeMax: overlapPolicy?.mode === "range" ? overlapPolicy.max : window.max,
  };
}

/**
 * The one honest description of what an overlap number means.
 *
 * A v1-arm request adds a homology arm per primer; two equal arms can yield a
 * longer shared junction, so calling that number a shared-junction request
 * would be a lie. A v2-shared request is the actual shared terminal overlap the
 * verified planner allocates. The caller picks the wording from the committed
 * `PrimerChoice.overlapSemantics`, never from a fabricated achievement.
 */
export function overlapSemanticsCopy(sharedOverlapVerified: boolean): {
  readonly heading: string;
  readonly sentence: string;
} {
  return sharedOverlapVerified
    ? {
        heading: "Shared overlap per junction",
        sentence:
          "Each target is the actual shared terminal overlap at a junction. The planner allocates it across the required PCR neighbors; asymmetric allocations are allowed, and the achieved junction is reported separately from the request.",
      }
    : {
        heading: "Homology addition per primer",
        sentence:
          "Each number is a homology arm added to one primer, not a requested shared junction. Two equal arms can create a longer shared overlap; the product report states the achieved junction length, never a relabelled request.",
      };
}

interface PrimerDialogBodyProps {
  readonly fragments: readonly { readonly name: string; readonly region: string }[];
  readonly sections?: PrimerDialogSections | undefined;
  readonly targetText: string;
  readonly onTargetText: (value: string) => void;
  readonly targetValid: boolean;
  readonly overlapTargetText: string;
  readonly onOverlapTargetText: (value: string) => void;
  readonly overlapTargetValid: boolean;
  readonly fixedLengthText: string;
  readonly onFixedLengthText: (value: string) => void;
  readonly rangeMinText: string;
  readonly onRangeMinText: (value: string) => void;
  readonly rangeMaxText: string;
  readonly onRangeMaxText: (value: string) => void;
  readonly overlapMode: PrimerOverlapMode;
  readonly onOverlapMode: (mode: PrimerOverlapMode) => void;
  readonly amplifyVector: boolean;
  readonly onAmplifyVector: (value: boolean) => void;
  readonly phosphorylate5Prime: boolean;
  readonly onPhosphorylate5Prime: (value: boolean) => void;
  readonly regeneration: {
    readonly forward: PrimerRegenerationOutcome;
    readonly reverse: PrimerRegenerationOutcome;
  };
  readonly regenerateUpstream: boolean;
  readonly regenerateDownstream: boolean;
  readonly onRegenerateUpstream: (value: boolean) => void;
  readonly onRegenerateDownstream: (value: boolean) => void;
  readonly regenerationUnavailable: RegenerationSeed["unavailable"];
  readonly error: NamedError | null;
  /** True only when the coordinator has a science-verified junction-target planner. */
  readonly sharedOverlapVerified: boolean;
}

/** The vector's sentence, driven only by supplied preparation facts. */
function vectorFactsLine(
  vectorName: string,
  sections: PrimerDialogSections | undefined,
): JSX.Element | null {
  if (sections === undefined || !sections.showVectorSection) return null;
  if (sections.vectorAmplification === "required") {
    return (
      <p className="modal__hint">
        <strong>{vectorName}</strong> needs a required PCR; the optional vector box does not remove
        it.
      </p>
    );
  }
  if (sections.vectorAmplification === "optional") {
    return (
      <p className="modal__hint">
        <strong>{vectorName}</strong> is amplified only when the optional vector box in Advanced is
        checked.
      </p>
    );
  }
  return null;
}

/** The required PCR rows the dialog lists: prepared facts, or the supplied rows. */
function amplifiedRowsOf(
  fragments: readonly { readonly name: string; readonly region: string }[],
  sections: PrimerDialogSections | undefined,
): readonly { readonly name: string; readonly region: string }[] {
  return (
    sections?.amplificationRows ??
    fragments.map((fragment, index) => ({
      name: `Fragment ${String(index + 1)} ${fragment.name}`,
      region: fragment.region,
    }))
  );
}

/**
 * The dialog's grouped fields, kept apart from its state and science call.
 * R4: the extra branch is the requested-overlap label, a display fact.
 */
function PrimerDialogBody({
  fragments,
  sections,
  targetText,
  onTargetText,
  targetValid,
  overlapTargetText,
  onOverlapTargetText,
  overlapTargetValid,
  fixedLengthText,
  onFixedLengthText,
  rangeMinText,
  onRangeMinText,
  rangeMaxText,
  onRangeMaxText,
  overlapMode,
  onOverlapMode,
  amplifyVector,
  onAmplifyVector,
  phosphorylate5Prime,
  onPhosphorylate5Prime,
  regeneration,
  regenerateUpstream,
  regenerateDownstream,
  onRegenerateUpstream,
  onRegenerateDownstream,
  regenerationUnavailable,
  error,
  sharedOverlapVerified,
}: PrimerDialogBodyProps): JSX.Element {
  const amplifiedRows = amplifiedRowsOf(fragments, sections);
  const showVector = sections === undefined || sections.showVectorSection;
  const showRegeneration = sections === undefined || sections.showRegeneration;
  return (
    <div className="modal__body">
      <section className="assembly-primer__group" data-testid="assembly-primer-templates">
        <h3 className="assembly-primer__heading">PCR products</h3>
        <p className="visually-hidden" data-testid="assembly-primer-templates-caption">
          Only these required PCR templates receive primers.
        </p>
        <ul
          className="assembly-primer__checklist"
          data-testid="assembly-gibson-regions"
          aria-label="Required PCR templates"
        >
          {amplifiedRows.map((row, index) => (
            <li className="assembly-primer__checklist-row" key={`${String(index)}:${row.name}`}>
              <span className="assembly-primer__checklist-mark" aria-hidden="true">
                ✓
              </span>
              <span className="assembly-primer__checklist-name">{row.name}</span>
              <span className="assembly-primer__checklist-region">{row.region}</span>
            </li>
          ))}
        </ul>
        {sections !== undefined && sections.directRows.length > 0 && (
          <div className="assembly-primer__direct">
            <h4 className="assembly-primer__subheading">
              Used directly · homology source (never amplified)
            </h4>
            <p className="visually-hidden" data-testid="assembly-primer-homology-source">
              These neighbors supply homology at their ends only. They are not PCR templates and no
              primer pair is designed for them.
            </p>
            <ul
              className="assembly-primer__checklist assembly-primer__checklist--direct"
              data-testid="assembly-primer-direct-rows"
              aria-label="Direct homology sources"
            >
              {sections.directRows.map((row, index) => (
                <li className="assembly-primer__checklist-row" key={`${String(index)}:${row.name}`}>
                  <span className="assembly-primer__checklist-mark" aria-hidden="true">
                    ·
                  </span>
                  <span className="assembly-primer__checklist-name">{row.name}</span>
                  <span className="assembly-primer__checklist-region">{row.region}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
      <section className="assembly-primer__group" data-testid="assembly-primer-annealing">
        <label className="assembly-primer__row">
          <span className="assembly-primer__label">Template-binding Tm target</span>
          <span className="assembly-primer__inline">
            <input
              type="number"
              min={SCIENCE_PARAMETER_LIMITS.targetTmCelsius.min}
              max={SCIENCE_PARAMETER_LIMITS.targetTmCelsius.max}
              step={0.5}
              value={targetText}
              aria-invalid={!targetValid}
              aria-describedby="assembly-primer-binding-tm-hint"
              onChange={(event) => {
                onTargetText(event.target.value);
              }}
              data-testid="assembly-primer-target-tm"
            />
            <span className="assembly-primer__unit">°C</span>
          </span>
        </label>
      </section>
      <section className="assembly-primer__group" data-testid="assembly-primer-overlap-design">
        <h3 className="assembly-primer__heading" data-testid="assembly-primer-overlap-semantics">
          {overlapSemanticsCopy(sharedOverlapVerified).heading}
        </h3>
        <fieldset
          className="assembly-primer__overlap-options"
          data-testid="assembly-primer-overlap"
        >
          <legend className="visually-hidden">Overlap length policy</legend>
          <div className="assembly-primer__option-row">
            <label className="assembly-primer__option-label">
              <input
                type="radio"
                name="assembly-primer-overlap"
                checked={overlapMode === "fixed40"}
                onChange={() => {
                  onOverlapMode("fixed40");
                }}
                data-testid="assembly-primer-overlap-40"
              />
              <span>Fixed length</span>
            </label>
            <span className="assembly-primer__inline">
              <input
                type="number"
                min={1}
                step={1}
                value={fixedLengthText}
                disabled={overlapMode !== "fixed40"}
                aria-label="Fixed overlap length (bp)"
                onChange={(event) => {
                  onFixedLengthText(event.target.value);
                }}
                data-testid="assembly-primer-overlap-fixed-length"
              />
              <span className="assembly-primer__unit">bp</span>
            </span>
          </div>
          <div className="assembly-primer__option-row">
            <label className="assembly-primer__option-label">
              <input
                type="radio"
                name="assembly-primer-overlap"
                checked={overlapMode === "tm"}
                disabled={sharedOverlapVerified}
                aria-describedby={
                  sharedOverlapVerified
                    ? "assembly-primer-overlap-shared-range-reason"
                    : "assembly-primer-overlap-hint"
                }
                onChange={() => {
                  onOverlapMode("tm");
                }}
                data-testid="assembly-primer-overlap-tm"
              />
              <span>Choose within a range</span>
            </label>
            <span
              className="assembly-primer__inline assembly-primer__range"
              data-testid="assembly-primer-overlap-range-fields"
              hidden={overlapMode !== "tm"}
            >
              <input
                type="number"
                min={1}
                step={1}
                value={rangeMinText}
                disabled={overlapMode !== "tm"}
                aria-label="Overlap range minimum (bp)"
                onChange={(event) => {
                  onRangeMinText(event.target.value);
                }}
                data-testid="assembly-primer-overlap-range-min"
              />
              <span aria-hidden="true">–</span>
              <input
                type="number"
                min={1}
                step={1}
                value={rangeMaxText}
                disabled={overlapMode !== "tm"}
                aria-label="Overlap range maximum (bp)"
                onChange={(event) => {
                  onRangeMaxText(event.target.value);
                }}
                data-testid="assembly-primer-overlap-range-max"
              />
              <span className="assembly-primer__unit">bp</span>
            </span>
          </div>
          {sharedOverlapVerified && (
            <p
              className="assembly-primer__reason"
              id="assembly-primer-overlap-shared-range-reason"
              data-testid="assembly-primer-overlap-shared-range-unsupported"
              data-code={SHARED_OVERLAP_RANGE_UNSUPPORTED_CODE}
            >
              {SHARED_OVERLAP_RANGE_UNSUPPORTED_MESSAGE}.{" "}
              <code className="assembly-code">{SHARED_OVERLAP_RANGE_UNSUPPORTED_CODE}</code>
            </p>
          )}
          <label
            className="assembly-primer__row assembly-primer__tm-target"
            data-testid="assembly-primer-overlap-tm-field"
            hidden={overlapMode !== "tm"}
          >
            <span className="assembly-primer__label">Overlap Tm target</span>
            <span className="assembly-primer__inline">
              <input
                type="number"
                min={SCIENCE_PARAMETER_LIMITS.overlapTmTarget.min}
                max={SCIENCE_PARAMETER_LIMITS.overlapTmTarget.max}
                step={0.5}
                value={overlapTargetText}
                disabled={overlapMode === "fixed40"}
                aria-invalid={!overlapTargetValid}
                aria-describedby="assembly-primer-overlap-hint"
                onChange={(event) => {
                  onOverlapTargetText(event.target.value);
                }}
                data-testid="assembly-primer-overlap-tm-target"
              />
              <span className="assembly-primer__unit">°C</span>
            </span>
          </label>
        </fieldset>
      </section>
      <details className="assembly-primer__advanced" data-testid="assembly-primer-advanced">
        <summary>Advanced</summary>
        {showVector && (
          <label className="assembly-toggle">
            <input
              type="checkbox"
              checked={amplifyVector}
              onChange={(event) => {
                onAmplifyVector(event.target.checked);
              }}
              data-testid="assembly-primer-amplify-vector"
            />
            <span>Amplify the Vector without extensions</span>
          </label>
        )}
        <label className="assembly-toggle">
          <input
            type="checkbox"
            checked={phosphorylate5Prime}
            onChange={(event) => {
              onPhosphorylate5Prime(event.target.checked);
            }}
            data-testid="assembly-primer-phosphorylate-5-prime"
          />
          <span>5′ Phosphorylate the designed primers</span>
        </label>
        <p className="modal__hint" data-testid="assembly-primer-phosphorylate-hint">
          Optional synthesis metadata: the new primer records are marked 5′ phosphorylated. It does
          not change the tails, the overlap choice or the assembled product, and a checked box is
          never required for a Gibson reaction.
        </p>
        {showRegeneration && (
          <>
            {regenerationUnavailable.map((entry) => (
              <p
                className="modal__hint"
                key={entry.side}
                data-testid={`assembly-primer-regenerate-unavailable-${entry.side}`}
              >
                {entry.message}
              </p>
            ))}
            <RegenerateSiteFieldset
              regeneration={regeneration}
              regenerateUpstream={regenerateUpstream}
              regenerateDownstream={regenerateDownstream}
              onRegenerateUpstream={onRegenerateUpstream}
              onRegenerateDownstream={onRegenerateDownstream}
            />
          </>
        )}
      </details>
      {error === null ? null : <PrimerRefusal error={error} />}
    </div>
  );
}

/**
 * `Choose Overlapping PCR Primers…` as a dialog stacked above the wizard.
 *
 * The child owns the target-Tm, overlap, vector-amplification and
 * regenerate-site inputs and the busy/error display; the parent owns the
 * science call, so the design stays in `assembly-model.ts`. The two
 * regenerate-site boxes are enabled only when the parent could derive a
 * concrete top-strand half-site from the science site search; a box that cannot
 * be honoured is disabled with that derivation's own named reason.
 */
/** The canonical seed plus the wave-1 two-boolean shape, for older callers. */
type DialogRegenerationSeed =
  | RegenerationSeed
  | { readonly upstream: boolean; readonly downstream: boolean };

/** Normalize both seed shapes to the one the dialog renders. */
function dialogSeed(seed: DialogRegenerationSeed | undefined): RegenerationSeed {
  if (seed === undefined) {
    return { regenerateUpstream: false, regenerateDownstream: false, unavailable: [] };
  }
  if ("regenerateUpstream" in seed) return seed;
  return {
    regenerateUpstream: seed.upstream,
    regenerateDownstream: seed.downstream,
    unavailable: [],
  };
}

// R4: the extra branch resolves the committed semantics into honest wording.
// eslint-disable-next-line complexity
export function OverlappingPrimerDialog({
  vectorName,
  fragments,
  circularAssembly,
  regeneration,
  choice,
  onChoose,
  onClose,
  overlapPolicy,
  sections,
  regenerationSeed,
  sharedOverlapVerified = false,
}: {
  readonly vectorName: string;
  /** The ordered insert rows and the region each one will amplify. */
  readonly fragments: readonly { readonly name: string; readonly region: string }[];
  /** The Product tab's flag at the time the dialog opens. */
  readonly circularAssembly: boolean;
  readonly regeneration: {
    readonly forward: PrimerRegenerationOutcome;
    readonly reverse: PrimerRegenerationOutcome;
  };
  readonly choice: PrimerChoice;
  readonly onChoose: (choice: PrimerChoice) => Promise<PrimerChoiceOutcome>;
  readonly onClose: () => void;
  /** Initial overlap numbers; the fields themselves are editable. */
  readonly overlapPolicy?: OverlapPolicyProps | undefined;
  /** The resolved preparation facts; direct rows and vector wording come from here. */
  readonly sections?: PrimerDialogSections | undefined;
  /** The committed regeneration selections the reopened dialog seeds from. */
  readonly regenerationSeed?: DialogRegenerationSeed | undefined;
  /**
   * Legacy explicit opt-in for a verified junction-target planner. The
   * committed choice's `overlapSemantics` is authoritative on its own.
   */
  readonly sharedOverlapVerified?: boolean | undefined;
}): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const display = dialogDisplay(choice, overlapPolicy);
  // The planner is now verified and the choice publishes its semantics, so a
  // v2-shared choice gets the shared wording without a coordinator flag. A
  // legacy flag can still opt in; neither path claims an achieved value here.
  const verifiedSharedTarget =
    sharedOverlapVerified === true || choice.overlapSemantics === "v2-shared";
  const seed = dialogSeed(regenerationSeed);
  const [targetText, setTargetText] = useState(String(choice.targetTmCelsius ?? 60));
  const [overlapTargetText, setOverlapTargetText] = useState(String(choice.overlapTmTarget ?? 50));
  const [overlapMode, setOverlapMode] = useState<PrimerOverlapMode>(choice.overlapMode);
  // VF06E: v2 shared semantics supports fixed length only. A committed range
  // choice is never silently interpreted as v1/40: it opens as v2 fixed while
  // the range radio stays disabled with its named reason.
  const effectiveOverlapMode: PrimerOverlapMode = verifiedSharedTarget ? "fixed40" : overlapMode;
  const [fixedLengthText, setFixedLengthText] = useState(String(display.fixedBases));
  const [rangeMinText, setRangeMinText] = useState(String(display.rangeMin));
  const [rangeMaxText, setRangeMaxText] = useState(String(display.rangeMax));
  const [amplifyVector, setAmplifyVector] = useState(choice.amplifyVector);
  const [phosphorylate5Prime, setPhosphorylate5Prime] = useState(choice.phosphorylate5Prime);
  const [regenerateUpstream, setRegenerateUpstream] = useState(seed.regenerateUpstream);
  const [regenerateDownstream, setRegenerateDownstream] = useState(seed.regenerateDownstream);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<NamedError | null>(null);
  const amplifiedRows = amplifiedRowsOf(fragments, sections);
  const semanticsCopy = overlapSemanticsCopy(verifiedSharedTarget);
  const { target, targetValid, overlapTarget, overlapTargetValid, fieldError } = primerFieldState({
    targetText,
    overlapTargetText,
    overlapMode: effectiveOverlapMode,
    fixedLengthText,
    rangeMinText,
    rangeMaxText,
  });

  const choose = async (): Promise<void> => {
    const request = primerChoiceRequest({
      target,
      targetValid,
      overlapTarget,
      overlapTargetValid: overlapTargetValid && fieldError === null,
      fixedLength: Number(fixedLengthText),
      rangeMin: Number(rangeMinText),
      rangeMax: Number(rangeMaxText),
      // A committed window keeps its target length; a fresh dialog uses the
      // documented default. The overlap Tm is a separate field above.
      rangeTarget: choice.overlapWindow?.target ?? DEFAULT_OVERLAP_SETTINGS.overlapLengthTarget,
      overlapMode: effectiveOverlapMode,
      ...(choice.overlapSemantics === undefined
        ? {}
        : { overlapSemantics: choice.overlapSemantics }),
      circularAssembly,
      amplifyVector,
      phosphorylate5Prime,
      regenerateUpstream,
      regenerateDownstream,
      regeneration,
      fragmentCount: fragments.length,
    });
    if (request === null) return;
    setBusy(true);
    setError(null);
    const outcome = await onChoose(request);
    setBusy(false);
    // A refusal stays inline with the named code; the dialog remains open and
    // no committed choice or settings are written by this component.
    setError(primerDesignOutcomeError(outcome));
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--fitted assembly-primer-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="assembly-primer-title"
        data-testid="assembly-primer-dialog"
      >
        <header className="modal__header">
          <h2 id="assembly-primer-title">Choose overlapping PCR primers</h2>
          <details className="modal__help assembly-primer__help" data-testid="assembly-primer-help">
            <summary className="assembly-primer__help-toggle" aria-label="Help">
              ?
            </summary>
            <div className="assembly-primer__help-body">
              <p className="modal__hint">
                Design one pair for each required PCR template. Direct neighbors only lend homology;
                Cancel closes without changing anything, and reopening restores the last committed
                choice for each overlap mode.
              </p>
              {vectorFactsLine(vectorName, sections)}
              <p className="modal__hint" data-testid="assembly-primer-templates-help">
                {regionsSentence(amplifiedRows)} are the required PCR templates;{" "}
                {verifiedSharedTarget
                  ? "each designed pair carries its template-binding region while the shared overlaps are allocated across the required junctions."
                  : "each designed pair carries its two homology tails."}{" "}
                Only these rows receive primers.
              </p>
              <p
                className="modal__hint"
                id="assembly-primer-binding-tm-hint"
                data-testid="assembly-primer-binding-tm-hint"
              >
                The PCR annealing target here is the primer&apos;s template-binding Tm, not a
                cycling annealing-temperature prescription. The achieved binding Tm for each oligo
                is reported in the workbench beside its sequence.
              </p>
              <p className="modal__hint" data-testid="assembly-primer-overlap-semantics-note">
                {semanticsCopy.sentence}
              </p>
              {effectiveOverlapMode === "fixed40" ? (
                <p className="modal__hint" data-testid="assembly-primer-overlap-request">
                  {verifiedSharedTarget
                    ? `Requested shared junction: ${fixedLengthText} bp`
                    : `Homology arm added per primer: ${fixedLengthText} bp`}
                </p>
              ) : null}
              <p
                className="modal__hint"
                id="assembly-primer-overlap-hint"
                data-testid="assembly-primer-overlap-hint"
              >
                The bounded mode searches from the minimum to the maximum for the arm whose duplex
                Tm is nearest the overlap target. The fixed mode uses its whole requested length.
              </p>
            </div>
          </details>
          <button
            type="button"
            className="link-button"
            onClick={onClose}
            data-testid="assembly-primer-close"
          >
            Close
          </button>
        </header>
        <PrimerDialogBody
          fragments={fragments}
          {...(sections === undefined ? {} : { sections })}
          targetText={targetText}
          onTargetText={setTargetText}
          targetValid={targetValid}
          overlapTargetText={overlapTargetText}
          onOverlapTargetText={setOverlapTargetText}
          overlapTargetValid={overlapTargetValid}
          fixedLengthText={fixedLengthText}
          onFixedLengthText={setFixedLengthText}
          rangeMinText={rangeMinText}
          onRangeMinText={setRangeMinText}
          rangeMaxText={rangeMaxText}
          onRangeMaxText={setRangeMaxText}
          overlapMode={effectiveOverlapMode}
          onOverlapMode={(mode) => {
            if (verifiedSharedTarget && mode === "tm") return;
            setOverlapMode(mode);
          }}
          amplifyVector={amplifyVector}
          onAmplifyVector={setAmplifyVector}
          phosphorylate5Prime={phosphorylate5Prime}
          onPhosphorylate5Prime={setPhosphorylate5Prime}
          regeneration={regeneration}
          regenerateUpstream={regenerateUpstream}
          regenerateDownstream={regenerateDownstream}
          onRegenerateUpstream={setRegenerateUpstream}
          onRegenerateDownstream={setRegenerateDownstream}
          regenerationUnavailable={seed.unavailable}
          error={error ?? fieldError}
          sharedOverlapVerified={verifiedSharedTarget}
        />
        <footer className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy || !targetValid || !overlapTargetValid || fieldError !== null}
            onClick={() => {
              void choose();
            }}
            data-testid="assembly-primer-choose"
          >
            {busy ? "Designing…" : "Choose primers"}
          </button>
        </footer>
      </section>
    </div>
  );
}

/**
 * `Number of Fragments…` as a dialog stacked above the wizard.
 *
 * The dialog owns one whole-number field and nothing else: the parent owns the
 * row list, so Apply hands the count back and the parent appends fresh rows or
 * removes them from the end. 1..99 is the wizard's UI bound (the list it offers),
 * not a scientific limit. Shrinking past rows that already carry a source, a
 * selection or a designed pair warns before Apply; invalid input disables Apply
 * and shows one inline sentence, the same way the primer dialog refuses a
 * non-numeric Tm.
 */
export function FragmentCountDialog({
  rows,
  onApply,
  onClose,
}: {
  /** The current rows, in order; the count is `rows.length`. */
  readonly rows: readonly FragmentRow[];
  readonly onApply: (count: number) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [countText, setCountText] = useState(String(rows.length));
  const parsed = Number(countText.trim());
  const valid =
    countText.trim() !== "" &&
    Number.isInteger(parsed) &&
    parsed >= FRAGMENT_COUNT_MIN &&
    parsed <= FRAGMENT_COUNT_MAX;
  const discarded = valid
    ? rows
        .slice(parsed)
        .filter(
          (row) =>
            row.documentId !== "" ||
            row.pastedResidues !== "" ||
            row.region !== "whole" ||
            row.selection !== null ||
            row.design !== null,
        )
    : [];

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--fitted"
        role="dialog"
        aria-modal="true"
        aria-labelledby="assembly-fragments-count-title"
        data-testid="assembly-fragments-count-dialog"
      >
        <header className="modal__header">
          <h2 id="assembly-fragments-count-title">Number of Fragments</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
        </header>
        <div className="modal__body">
          <label className="modal__field">
            <span>Fragments in the assembly</span>
            <input
              type="number"
              min={FRAGMENT_COUNT_MIN}
              max={FRAGMENT_COUNT_MAX}
              step={1}
              value={countText}
              aria-invalid={!valid}
              aria-describedby="assembly-fragments-count-hint"
              onChange={(event) => {
                setCountText(event.target.value);
              }}
              data-testid="assembly-fragments-count-field"
            />
          </label>
          <p
            className="modal__hint"
            id="assembly-fragments-count-hint"
            data-testid="assembly-fragments-count-hint"
          >
            1–99 fragments. {FRAGMENT_COUNT_MAX} is this wizard&apos;s row bound, not a scientific
            limit.
          </p>
          <p className="modal__hint">
            Raising the count appends fresh rows; lowering it removes rows from the end. A row not
            named yet stays a document row with no source, so the plan names it instead of guessing
            a fragment.
          </p>
          {discarded.length > 0 && (
            <p className="modal__hint" data-testid="assembly-fragments-count-discard">
              {discarded.length === 1
                ? "The last row already carries content"
                : `The last ${String(discarded.length)} rows already carry content`}
              : applying this count discards {discarded.length === 1 ? "it" : "them"}.
            </p>
          )}
          {!valid && (
            <p className="modal__error" role="alert" data-testid="assembly-fragments-count-error">
              Enter a whole number from {FRAGMENT_COUNT_MIN} to {FRAGMENT_COUNT_MAX}.
            </p>
          )}
        </div>
        <footer className="modal__footer">
          <button
            type="button"
            className="link-button"
            onClick={onClose}
            data-testid="assembly-fragments-count-cancel"
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={!valid}
            onClick={() => {
              if (!valid) return;
              onApply(parsed);
            }}
            data-testid="assembly-fragments-count-apply"
          >
            Apply
          </button>
        </footer>
      </section>
    </div>
  );
}

/**
 * `Order of Fragments…` as a dialog stacked above the wizard.
 *
 * The dialog holds a working permutation of the parent's row indices: the arrows
 * swap entries in that local array and never touch the parent's rows, so Cancel
 * and Escape discard the whole edit. Apply hands the permutation back and the
 * parent rebuilds the list from it, then clears the designed pairs (a new
 * neighbour means a new tail). Every entry is labelled by its position in the
 * working order and its current name, so a row with no source reads as
 * `Fragment N` instead of a document that is not chosen yet.
 */
export function FragmentOrderDialog({
  rows,
  onApply,
  onClose,
}: {
  /** The current rows, in list order; indices are what the permutation holds. */
  readonly rows: readonly FragmentRow[];
  readonly onApply: (order: readonly number[]) => void;
  readonly onClose: () => void;
}): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [order, setOrder] = useState<readonly number[]>(() => rows.map((_row, index) => index));

  const move = (position: number, delta: -1 | 1): void => {
    const target = position + delta;
    if (target < 0 || target >= order.length) return;
    const current = order[position];
    const replaced = order[target];
    if (current === undefined || replaced === undefined) return;
    setOrder(
      order.map((index, at) => {
        if (at === position) return replaced;
        if (at === target) return current;
        return index;
      }),
    );
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--fitted"
        role="dialog"
        aria-modal="true"
        aria-labelledby="assembly-fragments-order-title"
        data-testid="assembly-fragments-order-dialog"
      >
        <header className="modal__header">
          <h2 id="assembly-fragments-order-title">Order of Fragments</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint">
            The rows are listed in product order, after the vector. Move a fragment with its arrows;
            Apply reorders the Fragments tab and clears the designed pairs, because a new neighbour
            means a new homology tail.
          </p>
          <ol data-testid="assembly-fragments-order-list">
            {order.map((rowIndex, position) => {
              const row = rows[rowIndex];
              if (row === undefined) return null;
              return (
                <li
                  key={row.rowKey}
                  data-testid={`assembly-fragments-order-row-${String(position)}`}
                >
                  <span data-testid={`assembly-fragments-order-name-${String(position)}`}>
                    {position + 1}. {row.name}
                  </span>{" "}
                  <button
                    type="button"
                    className="link-button"
                    disabled={position === 0}
                    onClick={() => {
                      move(position, -1);
                    }}
                    data-testid={`assembly-fragments-order-up-${String(position)}`}
                  >
                    Move fragment {position + 1} up
                  </button>
                  <button
                    type="button"
                    className="link-button"
                    disabled={position === order.length - 1}
                    onClick={() => {
                      move(position, 1);
                    }}
                    data-testid={`assembly-fragments-order-down-${String(position)}`}
                  >
                    Move fragment {position + 1} down
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
        <footer className="modal__footer">
          <button
            type="button"
            className="link-button"
            onClick={onClose}
            data-testid="assembly-fragments-order-cancel"
          >
            Cancel
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              onApply(order);
            }}
            data-testid="assembly-fragments-order-apply"
          >
            Apply
          </button>
        </footer>
      </section>
    </div>
  );
}
