import type { JSX } from "react";
import { IconButton, PanelHeader } from "@slapgene/ui";
import type { CollectionEntry, RecentEntry } from "../../../shared/ipc";
import type { DocumentSummary } from "../document-store";
import { FORMAT_LABELS } from "../../../shared/format-catalogue";

interface ProjectRailProps {
  readonly documents: readonly DocumentSummary[];
  readonly collection: readonly CollectionEntry[];
  readonly recent: readonly RecentEntry[];
  readonly busy: boolean;
  readonly hasActiveDocument: boolean;
  readonly onOpen: () => void;
  readonly onAddCurrent: () => void;
  readonly onOpenCollection: (collectionId: string) => void;
  readonly onRemoveCollection: (collectionId: string) => void;
  readonly onOpenRecent: (recentId: string) => void;
}

/**
 * Project rail. Opening a single document uses the real typed bridge. The
 * collection and recent lists are separate, persisted main-process lists; both
 * open documents through the same document service as a dialog open.
 */
export function ProjectRail({
  documents,
  collection,
  recent,
  busy,
  hasActiveDocument,
  onOpen,
  onAddCurrent,
  onOpenCollection,
  onRemoveCollection,
  onOpenRecent,
}: ProjectRailProps): JSX.Element {
  return (
    <aside className="project-rail" aria-label="Project">
      <PanelHeader
        title="Project"
        actions={
          <IconButton
            label="Project actions"
            unavailable
            unavailableReason="Folder scanning and project cards arrive with a later project workflow"
          >
            ⋮
          </IconButton>
        }
      />
      <div className="project-rail__empty">
        <p className="project-rail__empty-title">No folder opened</p>
        <p className="project-rail__empty-text">
          Open a document now. Collections and recent files persist in the user-data directory.
        </p>
        <button
          type="button"
          className="primary-button"
          disabled
          aria-label="Open Folder, unavailable"
          title="Folder scanning arrives with a later project workflow"
        >
          Open Folder...
        </button>
        <button
          type="button"
          className="primary-button"
          aria-label="Open File"
          title="Open a .dna, GenBank or .sdna file"
          onClick={onOpen}
          disabled={busy}
        >
          Open File...
        </button>
      </div>

      <div className="project-rail__recent" data-testid="collection-section">
        <h3 className="project-rail__subtitle">Collection</h3>
        <button
          type="button"
          className="link-button"
          disabled={busy || !hasActiveDocument}
          title={hasActiveDocument ? "Add the active document" : "Open a document first"}
          onClick={onAddCurrent}
        >
          Add current document
        </button>
        {collection.length === 0 ? (
          <p className="project-rail__empty-text">The collection is empty.</p>
        ) : (
          <ul className="project-rail__files">
            {collection.map((entry) => (
              <li key={entry.collectionId} data-testid="collection-entry">
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  title={`Open ${FORMAT_LABELS[entry.formatId]}`}
                  onClick={() => {
                    onOpenCollection(entry.collectionId);
                  }}
                >
                  {entry.name}
                </button>
                <button
                  type="button"
                  className="link-button link-button--muted"
                  aria-label={`Remove ${entry.name} from collection`}
                  disabled={busy}
                  onClick={() => {
                    onRemoveCollection(entry.collectionId);
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="project-rail__recent" data-testid="recent-section">
        <h3 className="project-rail__subtitle">Recent Files</h3>
        {recent.length === 0 ? (
          <p className="project-rail__empty-text">No recent files.</p>
        ) : (
          <ul className="project-rail__files">
            {recent.map((entry) => (
              <li key={entry.recentId} data-testid="recent-entry">
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  title={`Open ${FORMAT_LABELS[entry.formatId]}`}
                  onClick={() => {
                    onOpenRecent(entry.recentId);
                  }}
                >
                  {entry.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="project-rail__recent">
        <h3 className="project-rail__subtitle">Other Open Files</h3>
        {documents.length === 0 ? (
          <p className="project-rail__empty-text">No files are open.</p>
        ) : (
          <ul className="project-rail__files">
            {documents.map((document) => (
              <li key={document.documentId} data-testid="rail-document">
                {document.name}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
