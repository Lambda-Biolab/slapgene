import { useEffect, useState, type JSX } from "react";
import type {
  Feature,
  HistoryEvent,
  HistoryGraph,
  MoleculeDocument,
  Primer,
  Strand,
} from "@slapgene/core";
import { ColorSwatch } from "./ColorSwatch";
import { recordedSourceRows } from "./HistorySourceLegend";
import {
  featureSegments,
  formatFeatureLocation,
  formatHistoryState,
  formatLocationKind,
  formatPrimerBinding,
  formatPrimerBindingSource,
  formatPrimerBindingStrand,
  formatSegment,
  resolvePrimerRowBinding,
  type EntityRef,
} from "../tables";

interface EntityInspectorProps {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  readonly selected: EntityRef | null;
  readonly onUpdateFeature: (feature: Feature) => void;
  readonly onUpdatePrimer: (primer: Primer) => void;
}

interface QualifierDraft {
  readonly key: string;
  readonly value: string;
}

interface FeatureDraft {
  readonly name: string;
  readonly type: string;
  readonly strand: Strand;
  readonly color: string;
  readonly qualifiers: readonly QualifierDraft[];
}

interface PrimerDraft {
  readonly name: string;
  readonly notes: string;
  readonly color: string;
  readonly phosphorylated5Prime: boolean;
}

function featureDraft(feature: Feature): FeatureDraft {
  return {
    name: feature.name,
    type: feature.type,
    strand: feature.strand,
    color: feature.color ?? "",
    qualifiers: feature.qualifiers.map((qualifier) => ({
      key: qualifier.key,
      value: qualifier.value,
    })),
  };
}

function primerDraft(primer: Primer): PrimerDraft {
  return {
    name: primer.name,
    notes: primer.notes,
    color: primer.color ?? "",
    phosphorylated5Prime: primer.phosphorylated5Prime,
  };
}

function sameDraft(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "{}";
  }
}

function EntityField({
  label,
  testId,
  children,
}: {
  readonly label: string;
  readonly testId: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <label className="info-detail__field" data-testid={testId}>
      <span className="info-detail__label">{label}</span>
      {children}
    </label>
  );
}

function FeaturePane({
  document,
  feature,
  selected,
  onUpdateFeature,
}: {
  readonly document: MoleculeDocument;
  readonly feature: Feature | null;
  readonly selected: EntityRef | null;
  readonly onUpdateFeature: (feature: Feature) => void;
}): JSX.Element {
  const [draft, setDraft] = useState<FeatureDraft | null>(
    feature === null ? null : featureDraft(feature),
  );

  useEffect(() => {
    setDraft(feature === null ? null : featureDraft(feature));
  }, [feature]);

  if (feature === null || draft === null) {
    return (
      <p className="info-panel__muted" data-testid="inspector-feature-empty">
        {selected?.kind === "feature"
          ? "The selected feature is no longer in the document."
          : "Select a feature row in the Features table to inspect its location, strand, qualifiers and provenance."}
      </p>
    );
  }

  const dirty = !sameDraft(draft, featureDraft(feature));
  const segments = featureSegments(feature.location);
  const readableSegments = segments
    .map((segment) => formatSegment(segment.start, segment.end))
    .join(", ");

  return (
    <div className="info-detail__form">
      <dl className="info-panel__facts">
        <dt>Location</dt>
        <dd data-testid="inspector-feature-location">{formatFeatureLocation(feature.location)}</dd>
        <dt>Location kind</dt>
        <dd data-testid="inspector-feature-location-kind">
          {formatLocationKind(feature.location.kind)}
        </dd>
        <dt>Segments</dt>
        <dd data-testid="inspector-feature-segments">{readableSegments}</dd>
        <dt>Strand</dt>
        <dd data-testid="inspector-feature-recorded-strand">{feature.strand}</dd>
        <dt>Origin node</dt>
        <dd data-testid="inspector-feature-origin">{feature.originNodeId ?? "not recorded"}</dd>
        <dt>Feature ID</dt>
        <dd className="data-table__mono">{feature.id}</dd>
      </dl>

      <EntityField label="Name" testId="inspector-feature-name-field">
        <input
          className="info-detail__input"
          data-testid="inspector-feature-name"
          value={draft.name}
          onChange={(event) => {
            setDraft({ ...draft, name: event.target.value });
          }}
        />
      </EntityField>
      <EntityField label="Type" testId="inspector-feature-type-field">
        <input
          className="info-detail__input"
          data-testid="inspector-feature-type"
          value={draft.type}
          onChange={(event) => {
            setDraft({ ...draft, type: event.target.value });
          }}
        />
      </EntityField>
      <EntityField label="Strand" testId="inspector-feature-strand-field">
        <select
          className="info-detail__input"
          data-testid="inspector-feature-strand"
          value={draft.strand}
          onChange={(event) => {
            const strand: Strand = event.target.value === "reverse" ? "reverse" : "forward";
            setDraft({ ...draft, strand });
          }}
        >
          <option value="forward">forward</option>
          <option value="reverse">reverse</option>
        </select>
      </EntityField>
      <EntityField label="Colour" testId="inspector-feature-color-field">
        <span className="info-detail__colour">
          <ColorSwatch color={draft.color.trim() === "" ? null : draft.color.trim()} />
          <input
            className="info-detail__input"
            data-testid="inspector-feature-color"
            value={draft.color}
            placeholder="not recorded"
            onChange={(event) => {
              setDraft({ ...draft, color: event.target.value });
            }}
          />
        </span>
      </EntityField>

      <h3 className="info-panel__subtitle">Qualifiers</h3>
      <ul className="info-detail__qualifiers" data-testid="inspector-feature-qualifiers">
        {draft.qualifiers.map((qualifier, index) => (
          <li key={index} className="info-detail__qualifier">
            <input
              className="info-detail__input info-detail__input--key"
              aria-label={`Qualifier key ${String(index + 1)}`}
              value={qualifier.key}
              onChange={(event) => {
                const qualifiers = draft.qualifiers.map((candidate, candidateIndex) =>
                  candidateIndex === index
                    ? { key: event.target.value, value: candidate.value }
                    : candidate,
                );
                setDraft({ ...draft, qualifiers });
              }}
            />
            <input
              className="info-detail__input"
              aria-label={`Qualifier value ${String(index + 1)}`}
              value={qualifier.value}
              onChange={(event) => {
                const qualifiers = draft.qualifiers.map((candidate, candidateIndex) =>
                  candidateIndex === index
                    ? { key: candidate.key, value: event.target.value }
                    : candidate,
                );
                setDraft({ ...draft, qualifiers });
              }}
            />
            <button
              type="button"
              className="link-button info-detail__remove"
              aria-label={`Remove qualifier ${String(index + 1)}`}
              onClick={() => {
                setDraft({
                  ...draft,
                  qualifiers: draft.qualifiers.filter(
                    (_candidate, candidateIndex) => candidateIndex !== index,
                  ),
                });
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="link-button"
        data-testid="inspector-feature-add-qualifier"
        onClick={() => {
          setDraft({ ...draft, qualifiers: [...draft.qualifiers, { key: "", value: "" }] });
        }}
      >
        Add qualifier
      </button>

      <h3 className="info-panel__subtitle">Provenance</h3>
      <p className="info-panel__muted" data-testid="inspector-feature-provenance">
        Imported metadata is retained verbatim by the core document.
      </p>
      <pre
        className="info-detail__json"
        data-testid="inspector-feature-metadata"
        tabIndex={0}
        role="region"
        aria-label="Feature metadata"
      >
        {formatJson(feature.metadata)}
      </pre>

      <div className="info-detail__actions">
        <button
          type="button"
          className="primary-button info-detail__apply"
          data-testid="inspector-feature-apply"
          disabled={!dirty || draft.name.trim() === "" || draft.type.trim() === ""}
          onClick={() => {
            onUpdateFeature({
              ...feature,
              name: draft.name.trim(),
              type: draft.type.trim(),
              strand: draft.strand,
              color: draft.color.trim() === "" ? null : draft.color.trim(),
              qualifiers: draft.qualifiers
                .filter((qualifier) => qualifier.key.trim() !== "")
                .map((qualifier) => ({
                  key: qualifier.key.trim(),
                  value: qualifier.value,
                })),
            });
          }}
        >
          Apply feature changes
        </button>
        <button
          type="button"
          className="link-button info-detail__reset"
          data-testid="inspector-feature-reset"
          disabled={!dirty}
          onClick={() => {
            setDraft(featureDraft(feature));
          }}
        >
          Reset
        </button>
      </div>
      <p className="info-panel__muted">
        The inspector edits name, type, strand, colour and qualifiers; location is read-only here.
        Use Features ▸ Edit Feature… to change a single-range location (a join or circular wrap is
        preserved, not flattened). Each edit commits one core transaction and is undoable with the
        document.
      </p>
      <p className="info-panel__muted">Document length: {document.residues.length} bp.</p>
    </div>
  );
}

function PrimerPane({
  document,
  primer,
  selected,
  onUpdatePrimer,
}: {
  readonly document: MoleculeDocument;
  readonly primer: Primer | null;
  readonly selected: EntityRef | null;
  readonly onUpdatePrimer: (primer: Primer) => void;
}): JSX.Element {
  const [draft, setDraft] = useState<PrimerDraft | null>(
    primer === null ? null : primerDraft(primer),
  );

  useEffect(() => {
    setDraft(primer === null ? null : primerDraft(primer));
  }, [primer]);

  if (primer === null || draft === null) {
    return (
      <p className="info-panel__muted" data-testid="inspector-primer-empty">
        {emptyPrimerMessage(selected)}
      </p>
    );
  }

  const resolvedBinding = resolvePrimerRowBinding(primer, document);
  const dirty = !sameDraft(draft, primerDraft(primer));

  return (
    <div className="info-detail__form">
      <PrimerFacts primer={primer} resolvedBinding={resolvedBinding} />

      <PrimerFields
        draft={draft}
        onDraft={(update) => {
          setDraft((current) => (current === null ? current : update(current)));
        }}
      />

      <h3 className="info-panel__subtitle">Provenance</h3>
      <pre
        className="info-detail__json"
        data-testid="inspector-primer-metadata"
        tabIndex={0}
        role="region"
        aria-label="Primer metadata"
      >
        {formatJson(primer.metadata)}
      </pre>

      <div className="info-detail__actions">
        <button
          type="button"
          className="primary-button info-detail__apply"
          data-testid="inspector-primer-apply"
          disabled={!canApplyPrimer(dirty, draft)}
          onClick={() => {
            onUpdatePrimer({
              ...primer,
              name: draft.name.trim(),
              notes: draft.notes,
              color: colorValue(draft.color),
              phosphorylated5Prime: draft.phosphorylated5Prime,
            });
          }}
        >
          Apply primer changes
        </button>
        <button
          type="button"
          className="link-button info-detail__reset"
          data-testid="inspector-primer-reset"
          disabled={!dirty}
          onClick={() => {
            setDraft(primerDraft(primer));
          }}
        >
          Reset
        </button>
      </div>
      <p className="info-panel__muted">
        Sequence, binding site and date are read-only in R4c. Name, notes, colour and
        phosphorylation commit one core transaction and are undoable.
      </p>
    </div>
  );
}

/** The blank-pane message: a vanished primer reads differently from no selection. */
function emptyPrimerMessage(selected: EntityRef | null): string {
  if (selected?.kind === "primer") {
    return "The selected primer is no longer in the document.";
  }
  return "Select a primer row in the Primers table to inspect its sequence, binding site and provenance.";
}

/** The trimmed colour, or null when the field is blank. */
function colorValue(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
}

/** True when the draft has a name and differs from the stored primer. */
function canApplyPrimer(dirty: boolean, draft: PrimerDraft): boolean {
  return dirty && draft.name.trim() !== "";
}

/** The read-only primer facts. */
function PrimerFacts({
  primer,
  resolvedBinding,
}: {
  readonly primer: Primer;
  readonly resolvedBinding: ReturnType<typeof resolvePrimerRowBinding>;
}): JSX.Element {
  return (
    <dl className="info-panel__facts">
      <dt>Sequence</dt>
      <dd className="data-table__mono" data-testid="inspector-primer-sequence">
        {primer.sequence}
      </dd>
      <dt>Binding</dt>
      <dd data-testid="inspector-primer-binding" title={resolvedBinding.refusal?.message ?? ""}>
        {formatPrimerBinding(resolvedBinding)}
      </dd>
      <dt>Binding strand</dt>
      <dd data-testid="inspector-primer-strand">{formatPrimerBindingStrand(resolvedBinding)}</dd>
      <dt>Binding source</dt>
      <dd data-testid="inspector-primer-source">{formatPrimerBindingSource(resolvedBinding)}</dd>
      <dt>Added</dt>
      <dd data-testid="inspector-primer-date">{primer.dateAdded ?? "not recorded"}</dd>
      <dt>5′ phosphorylated</dt>
      <dd data-testid="inspector-primer-phosphorylated">
        {primer.phosphorylated5Prime ? "yes" : "no"}
      </dd>
      <dt>Primer ID</dt>
      <dd className="data-table__mono">{primer.id}</dd>
    </dl>
  );
}

/** The editable primer fields and the provenance block. */
function PrimerFields({
  draft,
  onDraft,
}: {
  readonly draft: PrimerDraft;
  readonly onDraft: (update: (current: PrimerDraft) => PrimerDraft) => void;
}): JSX.Element {
  return (
    <>
      <EntityField label="Name" testId="inspector-primer-name-field">
        <input
          className="info-detail__input"
          data-testid="inspector-primer-name"
          value={draft.name}
          onChange={(event) => {
            onDraft((current) => ({ ...current, name: event.target.value }));
          }}
        />
      </EntityField>
      <EntityField label="Notes" testId="inspector-primer-notes-field">
        <textarea
          className="info-detail__input info-detail__textarea"
          data-testid="inspector-primer-notes"
          value={draft.notes}
          onChange={(event) => {
            onDraft((current) => ({ ...current, notes: event.target.value }));
          }}
        />
      </EntityField>
      <EntityField label="Colour" testId="inspector-primer-color-field">
        <span className="info-detail__colour">
          <ColorSwatch color={colorValue(draft.color)} />
          <input
            className="info-detail__input"
            data-testid="inspector-primer-color"
            value={draft.color}
            placeholder="not recorded"
            onChange={(event) => {
              onDraft((current) => ({ ...current, color: event.target.value }));
            }}
          />
        </span>
      </EntityField>
      <label className="info-detail__check">
        <input
          type="checkbox"
          data-testid="inspector-primer-phosphorylated-input"
          checked={draft.phosphorylated5Prime}
          onChange={(event) => {
            onDraft((current) => ({
              ...current,
              phosphorylated5Prime: event.target.checked,
            }));
          }}
        />
        <span>5′ phosphorylated</span>
      </label>
    </>
  );
}

function HistoryPane({
  document,
  history,
  event,
  selected,
}: {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  readonly event: HistoryEvent | null;
  readonly selected: EntityRef | null;
}): JSX.Element {
  if (event === null) {
    return (
      <p className="info-panel__muted" data-testid="inspector-history-empty">
        {emptyHistoryMessage(selected)}
      </p>
    );
  }
  // Recorded logical sources are not core input occurrences: one event may
  // not mix document ids, so the vector and insert are labelled as recorded
  // sources instead of being shown as faked input states. A creation
  // provenance node still records its parent snapshot as a core input
  // occurrence so the graph satisfies parent/input producer equality; the
  // recorded sources are its user-facing inputs and the parent snapshot is
  // already shown as lineage under Parents and Outputs.
  const sources = recordedSourceRows(event);
  const states = new Map((history?.states ?? []).map((state) => [state.stateId, state] as const));
  const parentIds = new Set(event.parents);
  const parentOutputStateIds = new Set(
    (history?.events ?? [])
      .filter((candidate) => parentIds.has(candidate.id))
      .flatMap((candidate) => candidate.outputStateIds),
  );
  const inputOccurrences =
    sources.length === 0
      ? event.inputs
      : event.inputs.filter((occurrence) => !parentOutputStateIds.has(occurrence.stateId));
  return (
    <div className="info-detail__form" data-testid="inspector-history">
      <HistoryFacts history={history} event={event} />

      <h3 className="info-panel__subtitle">Inputs</h3>
      <ul className="info-detail__states" data-testid="inspector-history-inputs">
        {inputOccurrences.length === 0 && sources.length === 0 ? (
          <li>No input states (root event).</li>
        ) : null}
        {inputOccurrences.map((occurrence, index) => {
          const state = states.get(occurrence.stateId);
          return (
            <li key={index} data-state-id={occurrence.stateId}>
              {state === undefined
                ? `missing state ${occurrence.stateId}`
                : formatHistoryState(state)}
            </li>
          );
        })}
        {sources.map((source, index) => (
          <li key={`recorded-source-${String(index)}`} data-testid="inspector-history-source">
            {source.name} · {source.role} (recorded source
            {sourceSpanSuffix(source)})
          </li>
        ))}
      </ul>

      <h3 className="info-panel__subtitle">Outputs</h3>
      <ul className="info-detail__states" data-testid="inspector-history-outputs">
        {event.outputStateIds.map((stateId, index) => {
          const state = states.get(stateId);
          return (
            <li key={index} data-state-id={stateId}>
              {state === undefined ? `missing state ${stateId}` : formatHistoryState(state)}
            </li>
          );
        })}
      </ul>

      <h3 className="info-panel__subtitle">Parameters</h3>
      <pre
        className="info-detail__json"
        data-testid="inspector-history-parameters"
        tabIndex={0}
        role="region"
        aria-label="History event parameters"
      >
        {formatJson(event.operation.parameters)}
      </pre>

      <h3 className="info-panel__subtitle">Legacy blocks</h3>
      <p className="info-panel__muted" data-testid="inspector-history-legacy">
        {legacyBlocksText(event.legacyBlocks.length)}
      </p>

      <h3 className="info-panel__subtitle">Document provenance</h3>
      <DocumentProvenance records={document.provenance} />
      <p className="info-panel__muted">
        Inspecting a History event never mutates the document. Use the graphical History view's Open
        snapshot or Open ancestor action to open an available recorded state as an independent
        unsaved document.
      </p>
    </div>
  );
}

/** The blank-pane message: a vanished event reads differently from no selection. */
function emptyHistoryMessage(selected: EntityRef | null): string {
  if (selected?.kind === "history") {
    return "The selected History event is no longer in the graph.";
  }
  return "Select a History row to inspect its immutable inputs, outputs, parameters and branch links.";
}

/** The recorded product span suffix for one source row, or an empty string. */
function sourceSpanSuffix(source: {
  readonly span: { readonly start: number; readonly end: number } | null;
}): string {
  if (source.span === null) return "";
  return ` · product ${String(source.span.start)}–${String(source.span.end)}`;
}

/** The legacy-block sentence for one event. */
function legacyBlocksText(count: number): string {
  if (count === 0) return "No unknown legacy blocks were retained for this event.";
  return `${String(count)} legacy block(s) retained verbatim.`;
}

/** The read-only event facts. */
function HistoryFacts({
  history,
  event,
}: {
  readonly history: HistoryGraph | null;
  readonly event: HistoryEvent;
}): JSX.Element {
  return (
    <dl className="info-panel__facts">
      <dt>Label</dt>
      <dd data-testid="inspector-history-label">{event.operation.label}</dd>
      <dt>Revision</dt>
      <dd data-testid="inspector-history-revision">{event.revision}</dd>
      <dt>Author</dt>
      <dd data-testid="inspector-history-author">{event.author}</dd>
      <dt>Timestamp</dt>
      <dd data-testid="inspector-history-timestamp">{event.timestamp}</dd>
      <dt>Branch</dt>
      <dd data-testid="inspector-history-branch">{branchName(history, event)}</dd>
      <dt>Event ID</dt>
      <dd className="data-table__mono">{event.id}</dd>
      <dt>Parents</dt>
      <dd data-testid="inspector-history-parents">{linkList(event.parents, "root")}</dd>
      <dt>Children</dt>
      <dd data-testid="inspector-history-children">{linkList(event.children, "none")}</dd>
    </dl>
  );
}

/** The branch's name, falling back to its id. */
function branchName(history: HistoryGraph | null, event: HistoryEvent): string {
  return history?.branches.find((branch) => branch.id === event.branchId)?.name ?? event.branchId;
}

/** A joined id list, or the empty-state word the label uses. */
function linkList(ids: readonly string[], emptyLabel: string): string {
  if (ids.length === 0) return emptyLabel;
  return ids.join(", ");
}

/** The document's imported provenance records. */
function DocumentProvenance({
  records,
}: {
  readonly records: MoleculeDocument["provenance"];
}): JSX.Element {
  if (records.length === 0) {
    return (
      <p className="info-panel__muted" data-testid="inspector-document-provenance">
        No document provenance records were imported.
      </p>
    );
  }
  return (
    <ul className="info-detail__states" data-testid="inspector-document-provenance">
      {records.map((record) => (
        <li key={record.id}>
          {record.source}
          {record.timestamp === null ? "" : ` · ${record.timestamp}`}
        </li>
      ))}
    </ul>
  );
}

function EnzymePane(): JSX.Element {
  return (
    <p className="info-panel__muted" data-testid="inspector-enzyme-unavailable">
      Enzyme detail is unavailable. The restriction-enzyme catalog in
      <code> @slapgene/science </code> now backs the gel tool in-process, but recognition-site
      analysis for this pane is not built, so no site, cut offset or provenance is shown. Owner:
      R5b.
    </p>
  );
}

/** The selected feature, when the selection names one still in the document. */
function findFeature(document: MoleculeDocument, selected: EntityRef | null): Feature | null {
  if (selected?.kind !== "feature") return null;
  return document.features.find((candidate) => candidate.id === selected.id) ?? null;
}

/** The selected primer, when the selection names one still in the document. */
function findPrimer(document: MoleculeDocument, selected: EntityRef | null): Primer | null {
  if (selected?.kind !== "primer") return null;
  return document.primers.find((candidate) => candidate.id === selected.id) ?? null;
}

/** The selected History event, when the selection names one in the graph. */
function findHistoryEvent(
  history: HistoryGraph | null,
  selected: EntityRef | null,
): HistoryEvent | null {
  if (selected?.kind !== "history") return null;
  return history?.events.find((candidate) => candidate.id === selected.id) ?? null;
}

/**
 * Entity detail panes for the Info inspector. Feature and primer edits submit
 * one core command through the caller; History is intentionally read-only.
 */ export function EntityInspector({
  document,
  history,
  selected,
  onUpdateFeature,
  onUpdatePrimer,
}: EntityInspectorProps): JSX.Element {
  const feature = findFeature(document, selected);
  const primer = findPrimer(document, selected);
  const event = findHistoryEvent(history, selected);
  // The pane follows the selected entity instead of a tab strip: the table row
  // the user picked already says what kind of thing they want to inspect.
  const pane = selected?.kind ?? "feature";

  return (
    <section className="info-detail" aria-label="Inspector details">
      <h3 className="info-panel__subtitle">Inspector</h3>
      <div className="info-detail__panes">
        {pane === "feature" && (
          <div className="info-detail__pane" id="inspector-detail-feature">
            <FeaturePane
              document={document}
              feature={feature}
              selected={selected}
              onUpdateFeature={onUpdateFeature}
            />
          </div>
        )}
        {pane === "primer" && (
          <div className="info-detail__pane" id="inspector-detail-primer">
            <PrimerPane
              document={document}
              primer={primer}
              selected={selected}
              onUpdatePrimer={onUpdatePrimer}
            />
          </div>
        )}
        {pane === "enzyme" && (
          <div className="info-detail__pane" id="inspector-detail-enzyme">
            <EnzymePane />
          </div>
        )}
        {pane === "history" && (
          <div className="info-detail__pane" id="inspector-detail-history">
            <HistoryPane document={document} history={history} event={event} selected={selected} />
          </div>
        )}
      </div>
    </section>
  );
}
