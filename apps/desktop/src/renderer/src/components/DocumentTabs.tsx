import { useEffect, useRef, useState, type JSX } from "react";
import { IconButton, TabStrip } from "@slapgene/ui";
import type { DocumentSummary } from "../document-store";
import { enzymeSiteHighlights } from "../enzyme-site-highlight";

/** Gel tabs are analysis documents, not workspace molecules. */
export interface GelTabSummary {
  readonly documentId: string;
  readonly label: string;
  readonly dirty: boolean;
}

interface DocumentTabsProps {
  readonly documents: readonly DocumentSummary[];
  readonly gels?: readonly GelTabSummary[];
  readonly activeDocumentId: string | null;
  readonly onSelect: (documentId: string) => void;
  /** Closes the active tab from the strip's trailing control. */
  readonly onClose: () => void;
  /** Closes one named tab from its own close button. */
  readonly onCloseTab: (documentId: string) => void;
}

interface PreviewState {
  readonly documentId: string;
  readonly left: number;
  readonly top: number;
}

const PREVIEW_DELAY_MS = 350;
const PREVIEW_WIDTH = 300;

/**
 * Document tab strip bound to the real workspace. Each tab is one open
 * document; the dirty marker reflects the authoritative revision against the
 * last saved revision. With nothing open the strip says so instead of showing a
 * fake `Untitled` document.
 *
 * Documented SnapGene 9 tab preview: hovering or keyboard-focusing a tab shows
 * its name, topology and key facts after a short delay. The preview is a
 * non-focusable tooltip, so it never steals focus and never changes the active
 * document; selecting still requires a click or activation key.
 */
export function DocumentTabs({
  documents,
  gels = [],
  activeDocumentId,
  onSelect,
  onClose,
  onCloseTab,
}: DocumentTabsProps): JSX.Element {
  const hasDocument = activeDocumentId !== null;
  const tabCount = documents.length + gels.length;
  const listRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  /**
   * The tab strip sees every addressed-document change, whatever view is
   * showing, so it is where the session's per-site enzyme highlight is dropped.
   * Keeping this out of the document store means a highlight can never look
   * like an edit: nothing here writes to the document.
   */
  useEffect(() => {
    enzymeSiteHighlights.ensureDocument(activeDocumentId);
  }, [activeDocumentId]);

  /**
   * The strip scrolls horizontally once the tabs outgrow the window. A tab the
   * user created (or activated) beyond the right edge must be scrolled into
   * view, or Assemble's brand-new product would be selected and invisible.
   */
  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeDocumentId, tabCount]);

  /**
   * Tabs share the bar, so a narrower window can push the active tab past the
   * right edge without any tab count or active tab change. Re-reveal it when
   * the strip's width changes.
   */
  useEffect(() => {
    const list = listRef.current;
    if (list === null) return undefined;
    const revealActive = (): void => {
      list
        .querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    const observer = new ResizeObserver(revealActive);
    observer.observe(list);
    return () => {
      observer.disconnect();
    };
  }, []);

  const cancelPreviewTimer = (): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => cancelPreviewTimer, []);

  useEffect(() => {
    if (
      preview !== null &&
      !documents.some((document) => document.documentId === preview.documentId)
    ) {
      setPreview(null);
    }
  }, [documents, preview]);

  useEffect(() => {
    if (preview === null) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancelPreviewTimer();
      setPreview(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [preview]);

  useEffect(() => {
    if (preview === null) return;
    popoverRef.current?.style.setProperty("--preview-left", `${String(preview.left)}px`);
    popoverRef.current?.style.setProperty("--preview-top", `${String(preview.top)}px`);
  }, [preview]);

  const showPreview = (documentId: string | null, anchor: HTMLButtonElement | null): void => {
    cancelPreviewTimer();
    if (documentId === null || anchor === null) {
      setPreview(null);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const list = listRef.current;
      if (list === null || !anchor.isConnected) return;
      const anchorBounds = anchor.getBoundingClientRect();
      // The strip scrolls, so the preview is viewport-positioned: an absolute
      // child of the scrolling list would be clipped by its overflow.
      const left = Math.max(8, Math.min(anchorBounds.left, window.innerWidth - PREVIEW_WIDTH - 8));
      setPreview({ documentId, left, top: anchorBounds.bottom + 4 });
    }, PREVIEW_DELAY_MS);
  };

  const previewDocument =
    preview === null
      ? null
      : (documents.find((document) => document.documentId === preview.documentId) ?? null);

  return (
    <div className="document-tabs">
      <div className="document-tabs__list" ref={listRef}>
        {tabCount === 0 ? (
          <p className="document-tabs__empty" data-testid="document-tabs-empty">
            No documents open. Open a .dna, GenBank or .sdna file.
          </p>
        ) : (
          <TabStrip
            label="Open documents"
            idPrefix="document"
            variant="document"
            activeId={activeDocumentId ?? ""}
            onSelect={onSelect}
            onPreview={showPreview}
            onClose={onCloseTab}
            items={[
              ...documents.map((document) => ({
                id: document.documentId,
                label: document.name,
                dirty: document.dirty,
                testId: "document-tab",
                previewDescriptionId:
                  preview?.documentId === document.documentId ? "document-tab-preview" : undefined,
              })),
              ...gels.map((gel) => ({
                id: gel.documentId,
                label: gel.label,
                dirty: gel.dirty,
                testId: "gel-tab",
              })),
            ]}
          />
        )}
        {previewDocument !== null && (
          <div
            className="document-tabs__preview"
            id="document-tab-preview"
            role="tooltip"
            ref={popoverRef}
            data-testid="document-tab-preview"
            data-document-id={previewDocument.documentId}
          >
            <strong className="document-tabs__preview-name">{previewDocument.name}</strong>
            <dl>
              <dt>Molecule</dt>
              <dd data-testid="tab-preview-molecule">
                {previewDocument.molecule.toUpperCase()} ({previewDocument.strandedness}-stranded)
              </dd>
              <dt>Topology</dt>
              <dd data-testid="tab-preview-topology">{previewDocument.topology}</dd>
              <dt>Length</dt>
              <dd data-testid="tab-preview-length">{previewDocument.length} bp</dd>
              <dt>Features</dt>
              <dd data-testid="tab-preview-features">{previewDocument.featureCount}</dd>
              <dt>Primers</dt>
              <dd data-testid="tab-preview-primers">{previewDocument.primerCount}</dd>
              <dt>State</dt>
              <dd data-testid="tab-preview-state">
                {previewDocument.dirty ? "unsaved changes" : "saved"} · revision{" "}
                {previewDocument.revision}
              </dd>
            </dl>
          </div>
        )}
      </div>
      <div className="document-tabs__actions">
        <IconButton
          label="New document"
          unavailable
          unavailableReason="New documents arrive with the project and file workflow"
        >
          +
        </IconButton>
        <IconButton
          label="Document actions"
          unavailable
          unavailableReason="Document actions arrive with the project workflow"
        >
          ⋮
        </IconButton>
        <IconButton
          label="Close document"
          onClick={onClose}
          unavailable={!hasDocument}
          unavailableReason="No document is open"
          testId="document-close"
        >
          ×
        </IconButton>
      </div>
    </div>
  );
}
