import type { JSX } from "react";
import { IconButton } from "@slapgene/ui";
import type { DocumentWorkspace, OveSurfaceHandle, SurfaceCommands } from "@slapgene/ove-adapter";
import type { DocumentSummary, DocumentPanel } from "../document-store";
import { surfaceIdFor } from "../layout";
import { OveSurface } from "./OveSurface";
import { ViewerControls } from "./PlasmidViewControls";

interface MultifileMapProps {
  readonly workspace: DocumentWorkspace | null;
  readonly generation: number;
  readonly documents: readonly DocumentSummary[];
  readonly activeDocumentId: string | null;
  /** The session enzyme selection, shared with the document panes. */
  readonly enzymeNames: readonly string[];
  /** A feature or primer edit gesture on a summary map. */
  readonly onAnnotationEdit?: (kind: "feature" | "primer", annotationId: string) => void;
  /** Shell commands a summary map's own context menu may reach. */
  readonly surfaceCommands?: SurfaceCommands;
  readonly onActivate: (documentId: string) => void;
  readonly onClose: () => void;
  readonly onDiagnostic?: (message: string) => void;
  readonly onSurfaceMounted?: (
    surfaceId: string,
    panel: DocumentPanel,
    handle: OveSurfaceHandle,
  ) => () => void;
}

/**
 * Multifile map summary (documented SnapGene 9 behaviour: "Select multiple files
 * and view their maps together as a summary"). Every open document mounts one
 * circular map. The active document keeps the edit target and the inspector;
 * clicking another tile activates that document first, so its map is the only
 * interactive surface.
 */
export function MultifileMap({
  workspace,
  generation,
  documents,
  activeDocumentId,
  enzymeNames,
  onAnnotationEdit,
  surfaceCommands,
  onActivate,
  onClose,
  onDiagnostic,
  onSurfaceMounted,
}: MultifileMapProps): JSX.Element {
  return (
    <section className="multifile-map" role="region" aria-label="Multifile map">
      <header className="multifile-map__header">
        <h2 className="multifile-map__title">Multifile map</h2>
        <p className="multifile-map__hint" data-testid="multifile-map-hint">
          {documents.length === 0
            ? "No documents open. Open a file to compare maps."
            : "Click a map to make its document the active edit target."}
        </p>
        <IconButton label="Close multifile map" testId="multifile-close" onClick={onClose}>
          ×
        </IconButton>
      </header>
      {documents.length === 0 ? (
        <p className="multifile-map__empty" data-testid="multifile-map-empty">
          No documents are open.
        </p>
      ) : (
        <div
          className="multifile-map__grid"
          data-document-count={documents.length}
          data-testid="multifile-map-grid"
        >
          {documents.map((document) => {
            const active = document.documentId === activeDocumentId;
            return (
              <article
                key={document.documentId}
                className={
                  active ? "multifile-map__tile multifile-map__tile--active" : "multifile-map__tile"
                }
                data-testid="multifile-tile"
                data-document-id={document.documentId}
                data-active={active ? "true" : "false"}
                onPointerDownCapture={() => {
                  if (!active) onActivate(document.documentId);
                }}
              >
                <button
                  type="button"
                  className="multifile-map__tile-title"
                  aria-pressed={active}
                  data-testid="multifile-tile-activate"
                  onClick={() => {
                    onActivate(document.documentId);
                  }}
                >
                  <span className="multifile-map__name">{document.name}</span>
                  <span className="multifile-map__facts" data-testid="multifile-tile-facts">
                    {document.length} bp · revision {document.revision}
                  </span>
                </button>
                <div className="multifile-map__controls">
                  {document.molecule === "dna" && (
                    <ViewerControls
                      surfaceKey={surfaceIdFor(document.documentId, "map", "primary")}
                      topology={document.topology}
                      displayKey={document.documentId}
                      compact
                    />
                  )}
                </div>
                <div className="multifile-map__viewport" data-active={active ? "true" : "false"}>
                  {workspace !== null && (
                    <OveSurface
                      key={`${document.documentId}-map-primary-${generation}`}
                      workspace={workspace}
                      documentId={document.documentId}
                      panel="map"
                      variant="primary"
                      visible
                      active={active}
                      revision={document.revision}
                      topology={document.topology}
                      mapEnzymes={enzymeNames}
                      {...(onAnnotationEdit === undefined ? {} : { onAnnotationEdit })}
                      {...(surfaceCommands === undefined ? {} : { commands: surfaceCommands })}
                      {...(onDiagnostic === undefined ? {} : { onDiagnostic })}
                      {...(onSurfaceMounted === undefined ? {} : { onSurfaceMounted })}
                    />
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
