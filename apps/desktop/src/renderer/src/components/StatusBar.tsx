import { useEffect, useId, useRef, useState, type JSX, type RefObject } from "react";
import { StatusItem } from "@slapgene/ui";
import type { DocumentSummary } from "../document-store";
import type { ShellInfoState } from "../use-shell-info";

interface StatusBarProps {
  readonly info: ShellInfoState;
  readonly document: DocumentSummary | null;
  readonly message: string | null;
  /** The core selection read-out, or null when nothing is selected. */
  readonly selectionLabel?: string | null;
  readonly busy: boolean;
  /** The set the session selection matches, or null for a custom selection. */
  readonly enzymeSetName?: string | null;
  readonly enzymeCount?: number;
}

function saveState(document: DocumentSummary | null): string {
  if (document === null) return "No document";
  if (document.dirty) return "Unsaved changes";
  return "Saved";
}

function documentLength(document: DocumentSummary | null): string {
  return document === null ? "No document" : `${String(document.length)} bp`;
}

function topologyValue(document: DocumentSummary | null): string {
  return document === null ? "Unavailable" : document.topology;
}

/** The unavailable-`StatusItem` title, or no title when the value is available. */
function unavailableTitle(unavailable: boolean, title: string): { title?: string } {
  return unavailable ? { title } : {};
}

function buildValue(info: ShellInfoState): string {
  return info.status === "ready" ? info.info.buildId : "unavailable";
}

function statusNote(busy: boolean, message: string | null): string {
  if (busy) return "Working…";
  return message ?? "Not feature complete";
}

interface StatusDetailsToggleProps {
  readonly note: string;
  readonly open: boolean;
  readonly detailsId: string;
  readonly toggleRef: RefObject<HTMLButtonElement>;
  readonly onToggle: () => void;
}

function StatusDetailsToggle({
  note,
  open,
  detailsId,
  toggleRef,
  onToggle,
}: StatusDetailsToggleProps): JSX.Element {
  return (
    <div className="status-bar__note-group">
      <span
        className="status-bar__note"
        data-testid="status-message"
        role="status"
        // The bar is one clipped row, and the create summary can be long;
        // keep the whole sentence reachable instead of only its prefix.
        title={note}
      >
        {note}
      </span>
      <button
        ref={toggleRef}
        type="button"
        className="status-bar__note-button"
        data-testid="status-details-toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        title={open ? "Hide full status details" : "Show full status details"}
        onClick={onToggle}
      >
        <span aria-hidden="true">{open ? "▴" : "▾"}</span>
        <span className="visually-hidden">
          {open ? "Hide full status message" : "Show full status message"}
        </span>
      </button>
    </div>
  );
}

interface StatusDetailsPanelProps {
  readonly note: string;
  readonly detailsId: string;
  readonly titleId: string;
  readonly detailsRef: RefObject<HTMLDivElement>;
  readonly onClose: () => void;
}

function StatusDetailsPanel({
  note,
  detailsId,
  titleId,
  detailsRef,
  onClose,
}: StatusDetailsPanelProps): JSX.Element {
  return (
    <div
      ref={detailsRef}
      className="status-bar__details"
      id={detailsId}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      data-testid="status-details"
    >
      <div className="status-bar__details-header">
        <p className="status-bar__details-title" id={titleId}>
          Status details
        </p>
        <button
          type="button"
          className="status-bar__details-close"
          data-testid="status-details-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
      <p className="status-bar__details-body" data-testid="status-details-text">
        {note}
      </p>
    </div>
  );
}

function useStatusDetails(disclosureKey: string): {
  readonly detailsOpen: boolean;
  readonly toggleRef: RefObject<HTMLButtonElement>;
  readonly detailsRef: RefObject<HTMLDivElement>;
  readonly toggleDetails: () => void;
  readonly closeDetails: () => void;
} {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const detailsOpen = openKey !== null && openKey === disclosureKey;

  // Clear the open key once the message or document changes so a later switch
  // back to the same text cannot reopen a stale disclosure.
  useEffect(() => {
    setOpenKey(null);
  }, [disclosureKey]);

  useEffect(() => {
    if (!detailsOpen) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node) {
        if (toggleRef.current?.contains(event.target) === true) return;
        if (detailsRef.current?.contains(event.target) === true) return;
      }
      setOpenKey(null);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpenKey(null);
      toggleRef.current?.focus();
    };
    window.document.addEventListener("pointerdown", onPointerDown, true);
    // Bubble phase leaves a modal dialog's own Escape handling in charge.
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [detailsOpen]);

  const toggleDetails = (): void => {
    setOpenKey((current) => (current === disclosureKey ? null : disclosureKey));
  };
  const closeDetails = (): void => {
    setOpenKey(null);
    toggleRef.current?.focus();
  };
  return { detailsOpen, toggleRef, detailsRef, toggleDetails, closeDetails };
}

interface StatusDocumentFactsProps {
  readonly info: ShellInfoState;
  readonly document: DocumentSummary | null;
  readonly enzymeSetName: string | null;
  readonly enzymeCount: number;
}

function StatusDocumentFacts({
  info,
  document,
  enzymeSetName,
  enzymeCount,
}: StatusDocumentFactsProps): JSX.Element {
  return (
    <div className="status-bar__right">
      <StatusItem label="Length" value={documentLength(document)} testId="status-document-length" />
      <span className="status-bar__divider" aria-hidden="true">
        |
      </span>
      <StatusItem
        label="Topology"
        value={topologyValue(document)}
        unavailable={document === null}
        {...unavailableTitle(document === null, "Topology requires an open document")}
        testId="status-document-topology"
      />
      <span className="status-bar__divider" aria-hidden="true">
        |
      </span>
      <StatusItem
        label="State"
        value={saveState(document)}
        unavailable={document === null}
        {...unavailableTitle(document === null, "Save state requires an open document")}
        testId="status-document-save"
      />
      <span className="status-bar__divider" aria-hidden="true">
        |
      </span>
      <StatusItem
        label="Enzyme set"
        value={enzymeSetName ?? "Custom selection"}
        testId="status-enzyme-set"
      />
      <span className="status-bar__divider" aria-hidden="true">
        |
      </span>
      <StatusItem
        label="Enzymes"
        value={`${String(enzymeCount)} selected`}
        unavailable={enzymeCount === 0}
        {...unavailableTitle(enzymeCount === 0, "Select at least one enzyme")}
        testId="status-enzyme-count"
      />
      <span className="status-bar__divider" aria-hidden="true">
        |
      </span>
      <StatusItem label="Network" value="Offline" testId="status-network" />
      <span className="status-bar__divider" aria-hidden="true">
        |
      </span>
      <StatusItem
        label="Build"
        value={buildValue(info)}
        title={buildValue(info)}
        testId="status-build"
      />
    </div>
  );
}

/**
 * Status bar segments. Length, topology and save state come from the core
 * document. The enzyme set and count read the session selection: the set name
 * when the selection exactly matches a bundled or saved set, otherwise a custom
 * selection, and the number of selected catalog enzymes.
 */
export function StatusBar({
  info,
  document,
  message,
  selectionLabel = null,
  busy,
  enzymeSetName = null,
  enzymeCount = 0,
}: StatusBarProps): JSX.Element {
  const note = statusNote(busy, message);
  const disclosureKey = `${document?.documentId ?? ""}\u0000${note}`;
  const { detailsOpen, toggleRef, detailsRef, toggleDetails, closeDetails } =
    useStatusDetails(disclosureKey);
  const detailsId = `${useId()}-status-details`;
  const titleId = `${detailsId}-title`;

  return (
    <footer className="status-bar" aria-label="Status bar" data-details-open={String(detailsOpen)}>
      <div className="status-bar__left">
        <span className="status-bar__brand">SlapGene</span>
        <span className="status-bar__badge">Document workspace</span>
        <StatusDetailsToggle
          note={note}
          open={detailsOpen}
          detailsId={detailsId}
          toggleRef={toggleRef}
          onToggle={toggleDetails}
        />
        {selectionLabel === null ? null : (
          <span className="status-bar__selection" data-testid="status-selection">
            {selectionLabel}
          </span>
        )}
      </div>
      <StatusDocumentFacts
        info={info}
        document={document}
        enzymeSetName={enzymeSetName}
        enzymeCount={enzymeCount}
      />
      {detailsOpen ? (
        <StatusDetailsPanel
          note={note}
          detailsId={detailsId}
          titleId={titleId}
          detailsRef={detailsRef}
          onClose={closeDetails}
        />
      ) : null}
    </footer>
  );
}
