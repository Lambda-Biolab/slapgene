import type { JSX } from "react";
import { IconButton, PanelHeader } from "@slapgene/ui";
import type {
  DocumentProperties,
  Feature,
  HistoryGraph,
  MoleculeDocument,
  Primer,
} from "@slapgene/core";
import type {
  DocumentSummary,
  SelectionSummary,
  SetDocumentPropertiesResult,
} from "../document-store";
import { DocumentPropertiesForm } from "./DocumentPropertiesForm";
import { EntityInspector } from "./EntityInspector";
import type { EntityRef } from "../tables";
import type { ShellInfoState } from "../use-shell-info";

interface InfoPanelProps {
  readonly info: ShellInfoState;
  readonly document: DocumentSummary | null;
  readonly documentModel: MoleculeDocument | null;
  readonly history: HistoryGraph | null;
  readonly selectedEntity: EntityRef | null;
  readonly openDocuments: number;
  readonly selection: SelectionSummary;
  readonly onClose: () => void;
  readonly onSetProperties: (
    properties: DocumentProperties,
    name?: string,
  ) => SetDocumentPropertiesResult;
  readonly onUpdateFeature: (feature: Feature) => void;
  readonly onUpdatePrimer: (primer: Primer) => void;
}

const SECURITY_ROWS = [
  "Context isolation enabled",
  "Renderer sandbox enabled",
  "Node integration disabled",
  "Network requests denied",
  "Telemetry disabled",
] as const;

function rangeLength(spans: SelectionSummary["spans"]): number {
  let total = 0;
  for (const span of spans) {
    if (span.kind === "range") total += Math.max(0, span.end - span.start);
  }
  return total;
}

function DocumentFacts({
  document,
  openDocuments,
}: {
  readonly document: InfoPanelProps["document"];
  readonly openDocuments: number;
}): JSX.Element {
  if (document === null) {
    return (
      <>
        <p className="info-panel__muted">
          No document is loaded. Open a `.dna`, GenBank or `.sdna` file to begin.
        </p>
        <p className="info-panel__muted">
          {openDocuments === 0
            ? "This panel does not synthesise sequence, length or annotation values."
            : "Select a document tab to read its facts."}
        </p>
      </>
    );
  }
  return (
    <dl className="info-panel__facts">
      <dt>Name</dt>
      <dd data-testid="info-document-name">{document.name}</dd>
      <dt>Molecule</dt>
      <dd data-testid="info-document-molecule">
        {document.molecule.toUpperCase()} ({document.strandedness}-stranded)
      </dd>
      <dt>Topology</dt>
      <dd data-testid="info-document-topology">{document.topology}</dd>
      <dt>Length</dt>
      <dd data-testid="info-document-length">{document.length} bp</dd>
      <dt>Features</dt>
      <dd data-testid="info-document-features">{document.featureCount}</dd>
      <dt>Primers</dt>
      <dd data-testid="info-document-primers">{document.primerCount}</dd>
      <dt>Translations</dt>
      <dd data-testid="info-document-translations">{document.translationCount}</dd>
      <dt>Revision</dt>
      <dd data-testid="info-document-revision">{document.revision}</dd>
      <dt>Saved revision</dt>
      <dd>{document.savedRevision ?? "not saved"}</dd>
      <dt>State</dt>
      <dd data-testid="info-document-dirty">{document.dirty ? "unsaved changes" : "saved"}</dd>
      <dt>History events</dt>
      <dd data-testid="info-document-history">{document.historyEvents}</dd>
    </dl>
  );
}

function SelectionFacts({
  document,
  selection,
  selectedLength,
}: {
  readonly document: InfoPanelProps["document"];
  readonly selection: InfoPanelProps["selection"];
  readonly selectedLength: number;
}): JSX.Element {
  if (document === null) {
    return <p className="info-panel__muted">No selection. No document is loaded.</p>;
  }
  if (selection.spans.length === 0 && selection.caret === null) {
    return (
      <p className="info-panel__muted" data-testid="info-selection-empty">
        No selection. Select residues in the map or sequence view.
      </p>
    );
  }
  return (
    <>
      <dl className="info-panel__facts">
        <dt>Caret</dt>
        <dd data-testid="info-selection-caret">
          {selection.caret === null ? "none" : selection.caret}
        </dd>
        <dt>Spans</dt>
        <dd data-testid="info-selection-spans">{selection.spans.length}</dd>
        <dt>Selected residues</dt>
        <dd data-testid="info-selection-length">{selectedLength}</dd>
      </dl>
      <h4 className="info-panel__subtitle">Core selection</h4>
      <ul className="info-panel__segments" data-testid="info-selection-list">
        {selection.spans.map((span, index) => (
          <li key={index}>
            {span.kind === "range" ? `range ${span.start}–${span.end}` : `caret ${span.start}`}
          </li>
        ))}
      </ul>
    </>
  );
}

function SystemFacts({ info }: { readonly info: ShellInfoState }): JSX.Element {
  return (
    <>
      {info.status === "loading" && (
        <p className="info-panel__muted">Loading shell information...</p>
      )}
      {info.status === "error" && (
        <p className="info-panel__error" role="alert">
          {info.message}
        </p>
      )}
      {info.status === "ready" && (
        <>
          <dl className="info-panel__facts">
            <dt>Build</dt>
            <dd data-testid="shell-build-id">{info.info.buildId}</dd>
            <dt>Version</dt>
            <dd>{info.info.version}</dd>
            <dt>Platform</dt>
            <dd>{info.info.platform}</dd>
            <dt>Electron</dt>
            <dd>{info.info.runtime.electron}</dd>
            <dt>Chromium</dt>
            <dd>{info.info.runtime.chrome}</dd>
            <dt>Node</dt>
            <dd>{info.info.runtime.node}</dd>
          </dl>
        </>
      )}

      <h4 className="info-panel__subtitle">Security posture</h4>
      <ul className="info-panel__security">
        {SECURITY_ROWS.map((row) => (
          <li key={row}>
            <span className="info-panel__check" aria-hidden="true">
              ✓
            </span>
            {row}
          </li>
        ))}
      </ul>
      <p className="info-panel__muted">
        Renderer code has no filesystem, Node or Electron API access. Only the typed document bridge
        is exposed.
      </p>
    </>
  );
}

/**
 * Contextual Info panel.
 *
 * One scrolling panel, no tabs: the editable document properties come first,
 * then the read-only document and selection facts, then the collapsed System
 * disclosure. Document and selection values read the authoritative core
 * document and selection; System keeps the verified shell and security facts.
 * No value is synthesised when no document is open, and the entity inspector
 * lives outside this panel.
 */
export function InfoPanel({
  info,
  document,
  documentModel,
  history,
  selectedEntity,
  openDocuments,
  selection,
  onClose,
  onSetProperties,
  onUpdateFeature,
  onUpdatePrimer,
}: InfoPanelProps): JSX.Element {
  const selectedLength = rangeLength(selection.spans);

  return (
    <aside className="info-panel" aria-label="Info">
      <PanelHeader
        title="Info"
        actions={
          <IconButton label="Close info panel" onClick={onClose}>
            ×
          </IconButton>
        }
      />

      {document !== null && documentModel !== null && (
        <DocumentPropertiesForm
          document={document}
          documentModel={documentModel}
          onSetProperties={onSetProperties}
        />
      )}

      {documentModel !== null && (
        <EntityInspector
          document={documentModel}
          history={history}
          selected={selectedEntity}
          onUpdateFeature={onUpdateFeature}
          onUpdatePrimer={onUpdatePrimer}
        />
      )}

      <section className="info-panel__body">
        <h3 className="info-panel__subtitle">Document</h3>
        <DocumentFacts document={document} openDocuments={openDocuments} />
      </section>

      <section className="info-panel__body">
        <h3 className="info-panel__subtitle">Selection</h3>
        <SelectionFacts document={document} selection={selection} selectedLength={selectedLength} />
      </section>

      <details className="info-panel__system" data-testid="info-system">
        <summary className="info-panel__subtitle">System</summary>
        <SystemFacts info={info} />
      </details>
    </aside>
  );
}
