import { useMemo, useState, type JSX } from "react";
import type { Feature, FeatureLocation, MoleculeDocument, Qualifier, Span } from "@slapgene/core";
import { useDialogFocus } from "../dialog-focus";
import { featurePreviewFor } from "../feature-preview";
import { ColorPicker } from "./ColorPicker";
import { StaticMapPreview } from "./StaticMapPreview";
import {
  METADATA_QUALIFIERS,
  STANDARD_FEATURE_TYPES,
  additionLocationFromSelection,
  buildMetadataQualifiers,
  formatUiLocation,
  isSingleRangeLocation,
  isTranslatedFeature,
  locationFromEditedSegments,
  locationFromUiRange,
  mergeUiSegments,
  normaliseFeatureColor,
  normaliseFeatureName,
  normaliseFeatureStrand,
  normaliseFeatureType,
  parseQualifierRows,
  readFeatureMetadata,
  splitUiSegment,
  totalLocationLength,
  uiRangeFromLocation,
  uiSegmentsFromLocation,
  type FeatureEditDraft,
  type QualifierRow,
  type UiSegment,
} from "../feature-edit-model";
import type { FeatureWriteResult } from "../document-store";

/** The control a refused submission is about; the error paragraph describes it. */
type FeatureEditErrorField =
  | "name"
  | "type"
  | "strand"
  | "colour"
  | "qualifiers"
  | "location"
  | null;

export interface FeatureEditDialogProps {
  readonly mode: "add" | "edit";
  readonly document: MoleculeDocument | null;
  /** The selected feature in edit mode; ignored when adding. */
  readonly feature: Feature | null;
  /** The core selection the shell currently holds, used as an add location. */
  readonly selection: readonly Span[];
  readonly onSubmit: (draft: FeatureEditDraft) => FeatureWriteResult;
  readonly onClose: () => void;
}

/**
 * Rows for the qualifier table: the feature's recorded qualifiers except the
 * keys the slippage and cleavage controls own. A key the controls could not
 * parse is not consumed and therefore stays here, visible and editable.
 */
function qualifierRows(
  feature: Feature | null,
  consumedKeys: readonly string[],
): readonly QualifierRow[] {
  if (feature === null) return [{ key: "", value: "" }];
  const rows = feature.qualifiers
    .filter((qualifier) => !consumedKeys.includes(qualifier.key))
    .map((qualifier) => ({ key: qualifier.key, value: qualifier.value }));
  return rows.length === 0 ? [{ key: "", value: "" }] : rows;
}

/** `join(31–60, 91–120) · 61 bp`, on the 1-based inclusive axis. */
function locationSummary(location: FeatureLocation): string {
  return `${formatUiLocation(location)} · ${String(totalLocationLength(location))} bp`;
}

/** Parse the cleavage field's comma/whitespace separated residue positions. */
function parseCleavagePositions(raw: string): readonly number[] {
  return raw
    .split(/[\s,]+/u)
    .filter((part) => part.length > 0)
    .map((part) => Number(part));
}

/** One editable segment row; the dialog keeps raw text until submit. */
interface SegmentDraft {
  readonly start: string;
  readonly end: string;
}

/** The numeric segments the model validates; an empty field parses to 0. */
function parseSegmentDrafts(drafts: readonly SegmentDraft[]): readonly UiSegment[] {
  return drafts.map((draft) => ({ start: Number(draft.start), end: Number(draft.end) }));
}

/**
 * Add or edit one feature.
 *
 * Add takes its location from the current selection and refuses to invent one:
 * an empty selection or a caret is stated and the submit button stays disabled.
 * Disjoint ranges become one ordered join; two ranges that meet at the origin
 * of a circular document become the wrap that selection already draws.
 *
 * Edit exposes start and end fields on the 1-based inclusive axis for a single
 * range, and one row per segment for a join or wrap, with add and remove. A
 * range that crosses the origin of a circular document becomes the two segments
 * of a circular wrap, shown as a preview before the write. The recorded
 * location is only ever replaced by segments the model validated, so an
 * existing join is never flattened.
 *
 * A translated feature (a CDS, or one carrying a translation qualifier) also
 * offers ribosomal slippage and cleavage-arrow controls. They are encoded as
 * qualifiers so they survive every codec; `readFeatureMetadata` reads them back
 * into the same controls.
 *
 * Submit hands one validated draft to the store, which submits exactly one
 * `add-feature` or `update-feature` command.
 */
interface DraftInput {
  readonly mode: "add" | "edit";
  readonly document: MoleculeDocument | null;
  readonly feature: Feature | null;
  readonly name: string;
  readonly type: string;
  readonly strand: string;
  readonly color: string;
  readonly rows: readonly QualifierRow[];
  readonly slippageEnabled: boolean;
  readonly slippagePosition: string;
  readonly slippageShift: -1 | 1;
  readonly cleavageText: string;
  readonly addition: ReturnType<typeof additionLocationFromSelection> | null;
  readonly segments: readonly SegmentDraft[];
  readonly start: string;
  readonly end: string;
  readonly segmentEditor: boolean;
  readonly translatedFeature: boolean;
}

interface DraftFailure {
  readonly error: string;
  readonly field: FeatureEditErrorField;
}

type DraftOutcome =
  | { readonly ok: true; readonly draft: FeatureEditDraft }
  | ({ readonly ok: false } & DraftFailure);

function refusal(
  error: string,
  field: FeatureEditErrorField,
): { readonly ok: false } & DraftFailure {
  return { ok: false, error, field };
}

function manualMetadataRefusal(qualifiers: readonly Qualifier[]): DraftFailure | null {
  const manual = qualifiers.find((qualifier) => METADATA_QUALIFIERS.includes(qualifier.key));
  if (manual === undefined) return null;
  return {
    error:
      `The ${manual.key} qualifier is controlled by the translated-feature metadata ` +
      "fields; edit it there instead of in the qualifier table.",
    field: "qualifiers",
  };
}

type QualifiersOutcome =
  | { readonly ok: true; readonly qualifiers: readonly Qualifier[] }
  | ({ readonly ok: false } & DraftFailure);

function metadataQualifiersFor(input: DraftInput): QualifiersOutcome {
  if (!input.translatedFeature || input.document === null) {
    return { ok: true, qualifiers: [] };
  }
  const built = buildMetadataQualifiers(
    {
      slippage: input.slippageEnabled
        ? { position: Number(input.slippagePosition), shift: input.slippageShift }
        : null,
      cleavages: parseCleavagePositions(input.cleavageText),
    },
    input.document.residues.length,
  );
  if (!built.ok) return refusal(`${built.code}: ${built.message}`, "qualifiers");
  return { ok: true, qualifiers: built.qualifiers };
}

function additionRefusal(addition: DraftInput["addition"]): DraftFailure | null {
  if (addition === null) {
    return { error: "Open a document before adding a feature.", field: "location" };
  }
  if (!addition.ok) {
    return { error: `${addition.code}: ${addition.message}`, field: "location" };
  }
  return null;
}

type LocationOutcome =
  | {
      readonly ok: true;
      readonly location: FeatureLocation;
      readonly baseLocation: FeatureLocation;
    }
  | ({ readonly ok: false } & DraftFailure);

function locationFor(input: DraftInput): LocationOutcome {
  if (input.document === null) {
    return refusal("Open a document before adding a feature.", "location");
  }
  if (input.mode === "add") {
    const failed = additionRefusal(input.addition);
    if (failed !== null) return { ok: false, ...failed };
    if (input.addition === null || !input.addition.ok) {
      return refusal("Open a document before adding a feature.", "location");
    }
    return { ok: true, location: input.addition.location, baseLocation: input.addition.location };
  }
  if (input.feature === null) {
    return refusal("The selected feature is no longer in the document.", "location");
  }
  if (input.segmentEditor) {
    const built = locationFromEditedSegments(
      parseSegmentDrafts(input.segments),
      input.document.residues.length,
      input.document.topology,
    );
    if (!built.ok) return refusal(`${built.code}: ${built.message}`, "location");
    return { ok: true, location: built.location, baseLocation: input.feature.location };
  }
  const converted = locationFromUiRange(
    { start: Number(input.start), end: Number(input.end) },
    input.document.residues.length,
    input.document.topology,
  );
  if (!converted.ok) return refusal(`${converted.code}: ${converted.message}`, "location");
  return { ok: true, location: converted.location, baseLocation: input.feature.location };
}

interface ValidatedFields {
  readonly name: string;
  readonly type: string;
  readonly strand: Feature["strand"];
  readonly color: string | null;
  readonly qualifiers: readonly Qualifier[];
}

type FieldsOutcome =
  | { readonly ok: true; readonly fields: ValidatedFields }
  | ({ readonly ok: false } & DraftFailure);

/** Name, type, strand, colour and qualifier validation, in dialog order. */
function validateAuthoredFields(input: DraftInput): FieldsOutcome {
  const nameResult = normaliseFeatureName(input.name);
  if (!nameResult.ok) return refusal(nameResult.message, "name");
  const typeResult = normaliseFeatureType(input.type);
  if (!typeResult.ok) return refusal(typeResult.message, "type");
  const strandResult = normaliseFeatureStrand(input.strand);
  if (!strandResult.ok) return refusal(strandResult.message, "strand");
  const colorResult = normaliseFeatureColor(input.color);
  if (!colorResult.ok) return refusal(colorResult.message, "colour");
  const qualifierResult = parseQualifierRows(input.rows, input.feature?.qualifiers ?? []);
  if (!qualifierResult.ok) return refusal(qualifierResult.message, "qualifiers");
  const manualRefusal = manualMetadataRefusal(qualifierResult.qualifiers);
  if (manualRefusal !== null) {
    return { ok: false, error: manualRefusal.error, field: manualRefusal.field };
  }
  const metadata = metadataQualifiersFor(input);
  if (!metadata.ok) {
    return { ok: false, error: metadata.error, field: metadata.field };
  }
  return {
    ok: true,
    fields: {
      name: nameResult.value,
      type: typeResult.value,
      strand: strandResult.strand,
      color: colorResult.color,
      qualifiers: [...qualifierResult.qualifiers, ...metadata.qualifiers],
    },
  };
}

/** Validate every authored field into the draft the store receives. */
function buildFeatureDraft(input: DraftInput): DraftOutcome {
  if (input.document === null) {
    return refusal("Open a document before adding or editing a feature.", null);
  }
  const fields = validateAuthoredFields(input);
  if (!fields.ok) return { ok: false, error: fields.error, field: fields.field };
  const location = locationFor(input);
  if (!location.ok) return { ok: false, error: location.error, field: location.field };
  return {
    ok: true,
    draft: {
      ...fields.fields,
      location: location.location,
      baseLocation: location.baseLocation,
      documentResidues: input.document.residues,
    },
  };
}

function AddLocation({
  addition,
}: {
  readonly addition: ReturnType<typeof additionLocationFromSelection> | null;
}): JSX.Element {
  return (
    <>
      <p className="modal__hint">
        Location, 1-based inclusive. One selected range is a single location; disjoint ranges become
        one ordered join and are never folded into their outer bounds. The core stores the same
        selection as 0-based half-open coordinates.
      </p>
      {addition !== null && addition.ok ? (
        <p className="modal__field" data-testid="feature-edit-location">
          <span>Location</span>
          <strong>{locationSummary(addition.location)}</strong>
        </p>
      ) : (
        <p className="modal__error" role="alert" data-testid="feature-edit-location-refusal">
          <span>{addition === null ? "feature-edit.no-document" : addition.code}</span>
          {": "}
          {addition === null ? "Open a document before adding a feature." : addition.message}
        </p>
      )}
    </>
  );
}

function LocationEditor({
  mode,
  addition,
  editableLocation,
  feature,
  start,
  end,
  segments,
  editPreview,
  segmentPreview,
  onStartChange,
  onEndChange,
  onSegmentsChange,
  errorField,
  describedBy,
}: {
  readonly mode: "add" | "edit";
  readonly addition: ReturnType<typeof additionLocationFromSelection> | null;
  readonly editableLocation: boolean;
  readonly feature: Feature | null;
  readonly start: string;
  readonly end: string;
  readonly segments: readonly SegmentDraft[];
  readonly editPreview: ReturnType<typeof locationFromUiRange> | null;
  readonly segmentPreview: ReturnType<typeof locationFromEditedSegments> | null;
  readonly onStartChange: (value: string) => void;
  readonly onEndChange: (value: string) => void;
  readonly onSegmentsChange: (
    updater: (current: readonly SegmentDraft[]) => readonly SegmentDraft[],
  ) => void;
  readonly errorField: FeatureEditErrorField;
  readonly describedBy: (
    baseId: string | undefined,
    field: FeatureEditErrorField,
  ) => string | undefined;
}): JSX.Element {
  if (mode === "add") {
    return <AddLocation addition={addition} />;
  }
  if (feature === null) {
    return (
      <p className="modal__error" role="alert" data-testid="feature-edit-missing">
        The selected feature is no longer in the document.
      </p>
    );
  }
  if (editableLocation) {
    return (
      <>
        <div className="modal__row">
          <label className="modal__field">
            <span>Start (1-based)</span>
            <input
              type="number"
              value={start}
              aria-invalid={errorField === "location"}
              aria-describedby={describedBy("feature-edit-location-hint", "location")}
              onChange={(event) => {
                onStartChange(event.target.value);
              }}
              data-testid="feature-edit-start"
            />
          </label>
          <label className="modal__field">
            <span>End (1-based, inclusive)</span>
            <input
              type="number"
              value={end}
              aria-invalid={errorField === "location"}
              aria-describedby={describedBy("feature-edit-location-hint", "location")}
              onChange={(event) => {
                onEndChange(event.target.value);
              }}
              data-testid="feature-edit-end"
            />
          </label>
        </div>
        {editPreview?.ok === true && editPreview.location.kind === "circular-wrap" && (
          <p className="modal__hint" data-testid="feature-edit-location-preview">
            This range crosses the origin, so it is written as{" "}
            <strong>{locationSummary(editPreview.location)}</strong> on the 1-based inclusive axis.
            Both segments are one location, not a duplicated residue range.
          </p>
        )}
        <LocationHint />
      </>
    );
  }
  return (
    <SegmentLocationEditor
      feature={feature}
      segments={segments}
      segmentPreview={segmentPreview}
      onSegmentsChange={onSegmentsChange}
      errorField={errorField}
    />
  );
}

/** The segment rows for a joined or circular-wrap feature, with split and merge. */
function SegmentLocationEditor({
  feature,
  segments,
  segmentPreview,
  onSegmentsChange,
  errorField,
}: {
  readonly feature: Feature;
  readonly segments: readonly SegmentDraft[];
  readonly segmentPreview: ReturnType<typeof locationFromEditedSegments> | null;
  readonly onSegmentsChange: (
    updater: (current: readonly SegmentDraft[]) => readonly SegmentDraft[],
  ) => void;
  readonly errorField: FeatureEditErrorField;
}): JSX.Element {
  const [selected, setSelected] = useState<readonly number[]>([]);
  const [splitPosition, setSplitPosition] = useState("");
  const numericSegments = parseSegmentDrafts(segments);
  const splitAt = Number(splitPosition);
  const canSplit =
    Number.isInteger(splitAt) &&
    numericSegments.some((segment) => segment.start < splitAt && splitAt < segment.end);
  const applySegments = (next: readonly UiSegment[]): void => {
    onSegmentsChange(() =>
      next.map((segment) => ({ start: String(segment.start), end: String(segment.end) })),
    );
    setSelected([]);
    setSplitPosition("");
  };
  return (
    <>
      <div data-testid="feature-edit-segments">
        <p className="modal__field">
          <span>Location</span>
          <strong data-testid="feature-edit-location">{locationSummary(feature.location)}</strong>
        </p>
        <p className="modal__hint">
          This feature has {feature.location.kind === "joined" ? "a joined" : "a circular-wrap"}{" "}
          location. Each row is one segment on the 1-based inclusive axis, kept in transcription
          order. A wrap keeps its shape while one segment still ends at the last residue and the
          other still starts at the first. Add or remove rows, then Apply writes one update command
          and one undo reverses it.
        </p>
        <ul className="info-detail__qualifiers">
          {segments.map((segment, index) => (
            <li key={index} className="modal__row" data-testid="feature-edit-segment-row">
              <label className="feature-edit-segment-select">
                <input
                  type="checkbox"
                  checked={selected.includes(index)}
                  aria-label={`Select segment ${String(index + 1)}`}
                  onChange={(event) => {
                    setSelected((current) =>
                      event.target.checked
                        ? [...current, index].sort((left, right) => left - right)
                        : current.filter((candidate) => candidate !== index),
                    );
                  }}
                  data-testid={`feature-edit-segment-select-${String(index)}`}
                />
              </label>
              <label className="modal__field">
                <span>Segment {String(index + 1)} start (1-based)</span>
                <input
                  type="number"
                  value={segment.start}
                  aria-label={`Segment ${String(index + 1)} start`}
                  aria-invalid={errorField === "location"}
                  onChange={(event) => {
                    const { value } = event.target;
                    onSegmentsChange((current) =>
                      current.map((candidate, candidateIndex) =>
                        candidateIndex === index ? { ...candidate, start: value } : candidate,
                      ),
                    );
                  }}
                  data-testid={`feature-edit-segment-${String(index)}-start`}
                />
              </label>
              <label className="modal__field">
                <span>Segment {String(index + 1)} end (1-based, inclusive)</span>
                <input
                  type="number"
                  value={segment.end}
                  aria-label={`Segment ${String(index + 1)} end`}
                  aria-invalid={errorField === "location"}
                  onChange={(event) => {
                    const { value } = event.target;
                    onSegmentsChange((current) =>
                      current.map((candidate, candidateIndex) =>
                        candidateIndex === index ? { ...candidate, end: value } : candidate,
                      ),
                    );
                  }}
                  data-testid={`feature-edit-segment-${String(index)}-end`}
                />
              </label>
              <button
                type="button"
                className="link-button info-detail__remove"
                aria-label={`Remove segment ${String(index + 1)}`}
                disabled={segments.length <= 1}
                onClick={() => {
                  onSegmentsChange((current) =>
                    current.filter((_candidate, candidateIndex) => candidateIndex !== index),
                  );
                  setSelected([]);
                }}
                data-testid={`feature-edit-segment-remove-${String(index)}`}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="link-button"
          data-testid="feature-edit-segment-add"
          onClick={() => {
            onSegmentsChange((current) => [...current, { start: "", end: "" }]);
            setSelected([]);
          }}
        >
          Add segment
        </button>
        <div className="modal__row" data-testid="feature-edit-segment-actions">
          <label className="modal__field">
            <span>Split at base (1-based)</span>
            <input
              type="number"
              value={splitPosition}
              onChange={(event) => {
                setSplitPosition(event.target.value);
              }}
              data-testid="feature-edit-split-position"
            />
          </label>
          <button
            type="button"
            className="secondary-button"
            disabled={!canSplit}
            onClick={() => {
              const next = splitUiSegment(numericSegments, splitAt);
              if (next !== null) applySegments(next);
            }}
            data-testid="feature-edit-split-segment"
          >
            Split segment
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={selected.length < 2}
            onClick={() => {
              const next = mergeUiSegments(numericSegments, selected);
              if (next !== null) applySegments(next);
            }}
            data-testid="feature-edit-merge-segments"
          >
            Merge selected
          </button>
        </div>
        <p className="modal__hint">
          Split cuts one segment into two at a base strictly inside it. Merge replaces the selected
          segments with one spanning their outer bounds, including the gap between them.
        </p>
        {segmentPreview === null ? null : segmentPreview.ok ? (
          <p className="modal__hint" data-testid="feature-edit-location-preview">
            Resulting location: <strong>{locationSummary(segmentPreview.location)}</strong>.
          </p>
        ) : (
          <p className="modal__error" role="alert" data-testid="feature-edit-segment-refusal">
            <span>{segmentPreview.code}</span>: {segmentPreview.message}
          </p>
        )}
      </div>
      <LocationHint />
    </>
  );
}

/** Dialog-wide coordinate explanation, shared by both location editors. */
function LocationHint(): JSX.Element {
  return (
    <p className="modal__hint" id="feature-edit-location-hint">
      Positions are 1-based and inclusive in this dialog; the core feature stores 0-based half-open
      segments, so start 1 becomes 0. On a circular document a range that crosses the origin is
      authored as a two-segment wrap; on a linear document it is refused because the residues are
      not contiguous.
    </p>
  );
}

function MetadataEditor({
  slippageEnabled,
  slippagePosition,
  slippageShift,
  cleavageText,
  onSlippageEnabled,
  onSlippagePosition,
  onSlippageShift,
  onCleavageText,
}: {
  readonly slippageEnabled: boolean;
  readonly slippagePosition: string;
  readonly slippageShift: -1 | 1;
  readonly cleavageText: string;
  readonly onSlippageEnabled: (value: boolean) => void;
  readonly onSlippagePosition: (value: string) => void;
  readonly onSlippageShift: (value: -1 | 1) => void;
  readonly onCleavageText: (value: string) => void;
}): JSX.Element {
  return (
    <>
      <div
        className="modal__field"
        role="group"
        aria-label="Translated feature metadata"
        data-testid="feature-edit-metadata"
      >
        <h3 className="info-panel__subtitle">Translated feature metadata</h3>
        <label className="modal__row">
          <input
            type="checkbox"
            checked={slippageEnabled}
            aria-label="Ribosomal slippage (frameshift)"
            data-testid="feature-edit-slippage"
            onChange={(event) => {
              onSlippageEnabled(event.target.checked);
            }}
          />
          <span>Ribosomal slippage (frameshift)</span>
        </label>
        {slippageEnabled && (
          <div className="modal__row">
            <label className="modal__field">
              <span>Slippage position (1-based residue)</span>
              <input
                type="number"
                value={slippagePosition}
                aria-label="Slippage position"
                data-testid="feature-edit-slippage-position"
                onChange={(event) => {
                  onSlippagePosition(event.target.value);
                }}
              />
            </label>
            <label className="modal__field">
              <span>Reading-frame shift</span>
              <select
                value={String(slippageShift)}
                aria-label="Slippage reading-frame shift"
                data-testid="feature-edit-slippage-shift"
                onChange={(event) => {
                  onSlippageShift(event.target.value === "-1" ? -1 : 1);
                }}
              >
                <option value="1">+1</option>
                <option value="-1">-1</option>
              </select>
            </label>
          </div>
        )}
        <label className="modal__field">
          <span>Cleavage arrow positions (1-based residues, comma separated)</span>
          <input
            value={cleavageText}
            placeholder="e.g. 60, 120"
            aria-label="Cleavage arrow positions"
            data-testid="feature-edit-cleavage"
            onChange={(event) => {
              onCleavageText(event.target.value);
            }}
          />
        </label>
        <p className="modal__hint">
          Ribosomal slippage and cleavage arrows follow the SnapGene guide&apos;s translated-feature
          controls: a slippage position with a +1 or -1 reading frame, and cleavage arrows after the
          given residues. They are written as the ribosomal_slippage and cleavage qualifiers,
          because the qualifier model has no position or shift attribute, so they survive the .sdna,
          .dna and GenBank writers.
        </p>
      </div>
    </>
  );
}

function QualifierEditor({
  rows,
  onRowsChange,
  errorField,
  describedBy,
}: {
  readonly rows: readonly QualifierRow[];
  readonly onRowsChange: (
    updater: (current: readonly QualifierRow[]) => readonly QualifierRow[],
  ) => void;
  readonly errorField: FeatureEditErrorField;
  readonly describedBy: (
    baseId: string | undefined,
    field: FeatureEditErrorField,
  ) => string | undefined;
}): JSX.Element {
  return (
    <>
      <h3 className="info-panel__subtitle">Qualifiers</h3>
      <ul className="info-detail__qualifiers" data-testid="feature-edit-qualifiers">
        {rows.map((row, index) => (
          <li key={index} className="info-detail__qualifier">
            <label className="modal__field">
              <span>Key {String(index + 1)}</span>
              <input
                value={row.key}
                spellCheck={false}
                aria-label={`Qualifier key ${String(index + 1)}`}
                aria-invalid={errorField === "qualifiers"}
                aria-describedby={describedBy(undefined, "qualifiers")}
                onChange={(event) => {
                  const key = event.target.value;
                  onRowsChange((current) =>
                    current.map((candidate, candidateIndex) =>
                      candidateIndex === index ? { ...candidate, key } : candidate,
                    ),
                  );
                }}
                data-testid={`feature-edit-qualifier-key-${String(index)}`}
              />
            </label>
            <label className="modal__field">
              <span>Value {String(index + 1)}</span>
              <input
                value={row.value}
                aria-label={`Qualifier value ${String(index + 1)}`}
                aria-invalid={errorField === "qualifiers"}
                aria-describedby={describedBy(undefined, "qualifiers")}
                onChange={(event) => {
                  const value = event.target.value;
                  onRowsChange((current) =>
                    current.map((candidate, candidateIndex) =>
                      candidateIndex === index ? { ...candidate, value } : candidate,
                    ),
                  );
                }}
                data-testid={`feature-edit-qualifier-value-${String(index)}`}
              />
            </label>
            <button
              type="button"
              className="link-button info-detail__remove"
              aria-label={`Remove qualifier ${String(index + 1)}`}
              onClick={() => {
                onRowsChange((current) =>
                  current.length === 1
                    ? [{ key: "", value: "" }]
                    : current.filter((_candidate, candidateIndex) => candidateIndex !== index),
                );
              }}
              data-testid={`feature-edit-remove-qualifier-${String(index)}`}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="link-button"
        data-testid="feature-edit-add-qualifier"
        onClick={() => {
          onRowsChange((current) => [...current, { key: "", value: "" }]);
        }}
      >
        Add qualifier
      </button>
    </>
  );
}

function initialStart(feature: Feature | null): string {
  const range = feature === null ? null : uiRangeFromLocation(feature.location);
  return range === null ? "" : String(range.start);
}

function initialEnd(feature: Feature | null): string {
  const range = feature === null ? null : uiRangeFromLocation(feature.location);
  return range === null ? "" : String(range.end);
}

function initialSegments(feature: Feature | null): readonly SegmentDraft[] {
  if (feature === null) return [];
  return uiSegmentsFromLocation(feature.location).map((segment) => ({
    start: String(segment.start),
    end: String(segment.end),
  }));
}

function initialSlippagePosition(read: ReturnType<typeof readFeatureMetadata>): string {
  return read.draft.slippage === null ? "" : String(read.draft.slippage.position);
}

function initialSlippageShift(read: ReturnType<typeof readFeatureMetadata>): -1 | 1 {
  return read.draft.slippage?.shift ?? 1;
}

function editableLocationFor(feature: Feature | null): boolean {
  return feature !== null && isSingleRangeLocation(feature.location);
}

function segmentEditorFor(mode: "add" | "edit", feature: Feature | null): boolean {
  return mode === "edit" && feature !== null && !isSingleRangeLocation(feature.location);
}

function translatedFeatureFor(mode: "add" | "edit", feature: Feature | null): boolean {
  return mode === "edit" && feature !== null && isTranslatedFeature(feature);
}

function editPreviewFor(
  mode: "add" | "edit",
  editableLocation: boolean,
  document: MoleculeDocument | null,
  start: string,
  end: string,
): ReturnType<typeof locationFromUiRange> | null {
  if (mode !== "edit" || !editableLocation || document === null) return null;
  return locationFromUiRange(
    { start: Number(start), end: Number(end) },
    document.residues.length,
    document.topology,
  );
}

function segmentPreviewFor(
  segmentEditor: boolean,
  document: MoleculeDocument | null,
  segments: readonly SegmentDraft[],
): ReturnType<typeof locationFromEditedSegments> | null {
  if (!segmentEditor || document === null) return null;
  return locationFromEditedSegments(
    parseSegmentDrafts(segments),
    document.residues.length,
    document.topology,
  );
}

function errorDescription(
  baseId: string | undefined,
  field: FeatureEditErrorField,
  errorField: FeatureEditErrorField,
): string | undefined {
  const ids = baseId === undefined ? [] : [baseId];
  if (errorField === field) ids.push("feature-edit-error");
  return ids.length === 0 ? undefined : ids.join(" ");
}

function submitDisabledFor(
  document: MoleculeDocument | null,
  mode: "add" | "edit",
  addition: ReturnType<typeof additionLocationFromSelection> | null,
): boolean {
  if (document === null) return true;
  if (mode !== "add") return false;
  return addition === null || !addition.ok;
}

interface InitialFormState {
  readonly name: string;
  readonly type: string;
  readonly strand: string;
  readonly color: string;
  readonly slippageEnabled: boolean;
}

function initialFormState(
  feature: Feature | null,
  metadataRead: ReturnType<typeof readFeatureMetadata>,
): InitialFormState {
  return {
    name: feature?.name ?? "",
    type: feature?.type ?? "misc_feature",
    strand: feature?.strand ?? "forward",
    color: feature?.color ?? "",
    slippageEnabled: metadataRead.draft.slippage !== null,
  };
}

function additionFor(
  document: MoleculeDocument | null,
  selection: readonly Span[],
): ReturnType<typeof additionLocationFromSelection> | null {
  if (document === null) return null;
  return additionLocationFromSelection(selection, document.residues.length, document.topology);
}

export function FeatureEditDialog({
  mode,
  document,
  feature,
  selection,
  onSubmit,
  onClose,
}: FeatureEditDialogProps): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const metadataRead = useMemo(() => readFeatureMetadata(feature?.qualifiers ?? []), [feature]);
  const initialForm = initialFormState(feature, metadataRead);
  const [name, setName] = useState(initialForm.name);
  const [type, setType] = useState(initialForm.type);
  const [strand, setStrand] = useState(initialForm.strand);
  const [color, setColor] = useState(initialForm.color);
  const [rows, setRows] = useState<readonly QualifierRow[]>(() =>
    qualifierRows(feature, metadataRead.consumedKeys),
  );
  const [slippageEnabled, setSlippageEnabled] = useState(initialForm.slippageEnabled);
  const [slippagePosition, setSlippagePosition] = useState(initialSlippagePosition(metadataRead));
  const [slippageShift, setSlippageShift] = useState<-1 | 1>(initialSlippageShift(metadataRead));
  const [cleavageText, setCleavageText] = useState(metadataRead.draft.cleavages.join(", "));
  const [start, setStart] = useState(initialStart(feature));
  const [end, setEnd] = useState(initialEnd(feature));
  const [segments, setSegments] = useState<readonly SegmentDraft[]>(() => initialSegments(feature));
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<FeatureEditErrorField>(null);

  const addition = useMemo(() => additionFor(document, selection), [selection, document]);
  const editableLocation = editableLocationFor(feature);
  const segmentEditor = segmentEditorFor(mode, feature);
  const translatedFeature = translatedFeatureFor(mode, feature);
  const editPreview = editPreviewFor(mode, editableLocation, document, start, end);
  const segmentPreview = segmentPreviewFor(segmentEditor, document, segments);
  const previewSegments = useMemo(() => {
    if (mode === "add") {
      return addition?.ok === true ? uiSegmentsFromLocation(addition.location) : [];
    }
    if (editableLocation) {
      if (document === null) return [];
      const converted = locationFromUiRange(
        { start: Number(start), end: Number(end) },
        document.residues.length,
        document.topology,
      );
      return converted.ok
        ? uiSegmentsFromLocation(converted.location)
        : [{ start: Number(start), end: Number(end) }];
    }
    return parseSegmentDrafts(segments);
  }, [addition, document, editableLocation, mode, segments, start, end]);
  const previewStrand = strand === "reverse" ? "reverse" : "forward";
  const preview = useMemo(
    () =>
      featurePreviewFor(document, previewSegments, { name, type, strand: previewStrand, color }),
    [color, document, name, previewSegments, previewStrand, type],
  );

  const submit = (): void => {
    setError(null);
    setErrorField(null);
    const outcome = buildFeatureDraft({
      mode,
      document,
      feature,
      name,
      type,
      strand,
      color,
      rows,
      slippageEnabled,
      slippagePosition,
      slippageShift,
      cleavageText,
      addition,
      segments,
      start,
      end,
      segmentEditor,
      translatedFeature,
    });
    if (!outcome.ok) {
      setError(outcome.error);
      setErrorField(outcome.field);
      return;
    }
    const result = onSubmit(outcome.draft);
    if (!result.ok) {
      setError(`${result.code}: ${result.message}`);
      return;
    }
    onClose();
  };

  const title = mode === "add" ? "Add Feature" : "Edit Feature";
  const describedBy = (
    baseId: string | undefined,
    field: FeatureEditErrorField,
  ): string | undefined => errorDescription(baseId, field, errorField);
  const submitDisabled = submitDisabledFor(document, mode, addition);

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feature-edit-dialog-title"
        data-testid="feature-edit-dialog"
      >
        <header className="modal__header">
          <h2 id="feature-edit-dialog-title">{title}</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          {document === null ? (
            <p className="modal__hint" data-testid="feature-edit-empty-state">
              Open a document first. A feature is written into the active document and its location
              is never invented.
            </p>
          ) : (
            <>
              <p className="modal__hint" data-testid="feature-edit-document">
                Active document: {document.name}, {document.residues.length.toLocaleString("en-US")}{" "}
                bp, {document.molecule.toUpperCase()}, {document.topology}.
              </p>

              <div className="modal__row">
                <label className="modal__field">
                  <span>Name</span>
                  <input
                    value={name}
                    aria-invalid={errorField === "name"}
                    aria-describedby={describedBy(undefined, "name")}
                    onChange={(event) => {
                      setName(event.target.value);
                    }}
                    data-testid="feature-edit-name"
                  />
                </label>
                <label className="modal__field">
                  <span>Type</span>
                  <input
                    value={type}
                    list="feature-edit-type-options"
                    spellCheck={false}
                    aria-invalid={errorField === "type"}
                    aria-describedby={describedBy("feature-edit-type-hint", "type")}
                    onChange={(event) => {
                      setType(event.target.value);
                    }}
                    data-testid="feature-edit-type"
                  />
                  <datalist id="feature-edit-type-options">
                    {STANDARD_FEATURE_TYPES.map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                </label>
              </div>

              <p className="modal__hint" id="feature-edit-type-hint">
                Choose a standard type or enter your own. A type starts with a letter or digit and
                uses only letters, digits, _, ., &apos;, + or -, so it stays a valid GenBank feature
                key and SnapGene type; spaces are not accepted.
              </p>

              <div className="modal__row">
                <label className="modal__field">
                  <span>Strand</span>
                  <select
                    value={strand}
                    aria-invalid={errorField === "strand"}
                    aria-describedby={describedBy(undefined, "strand")}
                    onChange={(event) => {
                      const result = normaliseFeatureStrand(event.target.value);
                      if (result.ok) setStrand(result.strand);
                    }}
                    data-testid="feature-edit-strand"
                  >
                    <option value="forward">forward</option>
                    <option value="reverse">reverse</option>
                  </select>
                </label>
                <label className="modal__field">
                  <span>Colour</span>
                  <span className="modal__row">
                    <ColorPicker
                      value={color}
                      onChange={setColor}
                      label="feature colour"
                      testId="feature-edit-color-picker"
                    />
                    <input
                      value={color}
                      placeholder="#rrggbb"
                      aria-label="Colour"
                      aria-invalid={errorField === "colour"}
                      aria-describedby={describedBy("feature-edit-colour-hint", "colour")}
                      onChange={(event) => {
                        setColor(event.target.value);
                      }}
                      data-testid="feature-edit-color"
                    />
                  </span>
                </label>
              </div>

              <p className="modal__hint" id="feature-edit-colour-hint">
                Colour is a hex value: a leading # followed by three or six hexadecimal digits.
                Leave it empty for no colour. The SnapGene .dna writer stores a colourless feature
                as its default red, so an empty colour does not survive a .dna reopen; the .sdna
                container keeps the empty value.
              </p>

              {preview !== null && (
                <div className="feature-edit-preview" data-testid="feature-edit-preview-frame">
                  <p className="modal__hint" data-testid="feature-edit-preview-summary">
                    {`${String(preview.spanLength)} bp / ${String(preview.segmentCount)} segment${preview.segmentCount === 1 ? "" : "s"} = ${String(preview.splicedLength)} bp`}
                  </p>
                  <StaticMapPreview
                    document={preview.document}
                    label="Feature preview"
                    testId="feature-edit-preview"
                    height={120}
                    orientation="linear"
                  />
                </div>
              )}

              <LocationEditor
                mode={mode}
                addition={addition}
                editableLocation={editableLocation}
                feature={feature}
                start={start}
                end={end}
                segments={segments}
                editPreview={editPreview}
                segmentPreview={segmentPreview}
                onStartChange={setStart}
                onEndChange={setEnd}
                onSegmentsChange={setSegments}
                errorField={errorField}
                describedBy={describedBy}
              />

              {translatedFeature && (
                <MetadataEditor
                  slippageEnabled={slippageEnabled}
                  slippagePosition={slippagePosition}
                  slippageShift={slippageShift}
                  cleavageText={cleavageText}
                  onSlippageEnabled={setSlippageEnabled}
                  onSlippagePosition={setSlippagePosition}
                  onSlippageShift={setSlippageShift}
                  onCleavageText={setCleavageText}
                />
              )}

              <QualifierEditor
                rows={rows}
                onRowsChange={setRows}
                errorField={errorField}
                describedBy={describedBy}
              />

              {error !== null && (
                <p
                  className="modal__error"
                  role="alert"
                  id="feature-edit-error"
                  data-testid="feature-edit-error"
                >
                  {error}
                </p>
              )}

              <p className="modal__hint" data-testid="feature-edit-limits">
                One command per submission, so one undo reverses it and History records one node.
                Location authoring covers one contiguous range, a join of disjoint ranges and
                circular wraps across the origin; overlapping, repeated, reversed or out-of-range
                segments are refused by name. Qualifier keys must be unique within a feature.
              </p>
            </>
          )}
        </div>
        <div className="modal__footer">
          <button
            type="button"
            className="primary-button"
            disabled={submitDisabled}
            onClick={submit}
            data-testid="feature-edit-submit"
          >
            {mode === "add" ? "Add Feature" : "Apply Changes"}
          </button>
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}
