/**
 * The Short feature sequence insertion tool: one named tag or promoter from the
 * legacy library, its DNA, and orientation.
 *
 * The catalog is `primer-insertion-catalog`'s port of the legacy short-feature
 * library; the tool shows the sequence the insertion will carry so the user is
 * never asked to trust a label alone.
 * Reverse complement flips the whole feature. The component is presentational
 * and hands the caller one `PrimerInsertion`.
 */
import { useId, useState, type JSX } from "react";

import { reverseComplement } from "@slapgene/science";

import type { PrimerInsertion } from "./primer-contracts";
import {
  findPrimerShortFeature,
  PRIMER_SHORT_FEATURES,
  shortFeatureInsertion,
  type PrimerShortFeatureDefinition,
} from "./primer-insertion-catalog";
import { InsertionActions, InsertionError, InsertionToggle } from "./PrimerInsertionParts";
import "./primer-insertion.css";

/**
 * The DNA of the selected feature in the chosen orientation, or the empty
 * prompt. The line is the insertion preview: ticking Reverse complement must
 * show the bases Insert will add, not the catalog's forward value.
 */
function FeatureDna({
  feature,
  reverseComplemented,
}: {
  readonly feature: PrimerShortFeatureDefinition | null;
  readonly reverseComplemented: boolean;
}): JSX.Element {
  return (
    <p className="primer-insertion__value" data-testid="primer-short-feature-dna">
      {feature === null
        ? "Choose a feature"
        : reverseComplemented
          ? reverseComplement(feature.sequence)
          : feature.sequence}
    </p>
  );
}

interface PrimerShortFeatureInsertionProps {
  /** Features the list offers; the shipped eight when omitted. */
  readonly features?: readonly PrimerShortFeatureDefinition[];
  /** Feature the tool opens with; the first catalog entry when omitted. */
  readonly initialFeature?: string;
  readonly disabled?: boolean;
  /** Receives the composed insertion; the caller applies it to the draft. */
  readonly onInsert: (insertion: PrimerInsertion) => void;
}

/** The requested feature when the catalog has it, else the first entry. */
function initialFeatureName(
  features: readonly PrimerShortFeatureDefinition[],
  requested: string | undefined,
): string {
  if (requested !== undefined) {
    const match = findPrimerShortFeature(requested, features);
    if (match !== null) return match.name;
  }
  return features[0]?.name ?? "";
}

/**
 * One short feature from the legacy library.
 *
 * `onInsert` receives the catalog DNA, or its reverse complement, and the
 * feature's own label. No annotation is created here: the draft reducer owns
 * the span and its remapping.
 */
export function PrimerShortFeatureInsertion({
  features = PRIMER_SHORT_FEATURES,
  initialFeature,
  disabled = false,
  onInsert,
}: PrimerShortFeatureInsertionProps): JSX.Element {
  const [featureName, setFeatureName] = useState(() =>
    initialFeatureName(features, initialFeature),
  );
  const [reverseComplemented, setReverseComplemented] = useState(false);
  const errorId = `${useId()}-error`;

  const selected = findPrimerShortFeature(featureName, features);
  const resolution = shortFeatureInsertion({ feature: featureName, reverseComplemented });
  const describedBy = resolution.ok ? undefined : errorId;

  return (
    <div className="primer-insertion" data-testid="primer-short-feature-insertion">
      <select
        value={featureName}
        aria-label="Short feature"
        aria-invalid={!resolution.ok}
        aria-describedby={describedBy}
        data-testid="primer-short-feature-select"
        onChange={(event) => {
          setFeatureName(event.target.value);
        }}
      >
        {features.map((feature) => (
          <option key={feature.name} value={feature.name}>
            {feature.name}
          </option>
        ))}
        {features.length === 0 ? <option value="">No short feature</option> : null}
      </select>

      <FeatureDna feature={selected} reverseComplemented={reverseComplemented} />

      <InsertionError id={errorId} testId="primer-short-feature-error" resolution={resolution} />

      <div className="primer-insertion__footer">
        <InsertionToggle
          checked={reverseComplemented}
          testId="primer-short-feature-reverse-complement"
          onChange={setReverseComplemented}
        />
        <InsertionActions
          disabled={disabled}
          resolution={resolution}
          testId="primer-short-feature-insert"
          onInsert={onInsert}
        />
      </div>
    </div>
  );
}
