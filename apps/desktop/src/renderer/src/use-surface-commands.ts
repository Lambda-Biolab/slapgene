/**
 * The commands an OVE surface may reach, and the edit gesture it reports.
 *
 * Both are shell writes over the store's core state: the command map is the
 * subset of the menu bar's own paths a context menu may invoke, and the gesture
 * resolves the clicked annotation and opens the shell's feature or primer
 * editor. The hook takes the dialog setters and the entity selection it writes
 * as arguments, so it never reaches into either hook's internals.
 *
 * The command map keeps its object identity across renders, which is what it
 * was when it sat in the shell: a surface must not remount because the shell
 * rendered again.
 */
import { useCallback, useMemo } from "react";
import type { SurfaceCommands } from "@slapgene/ove-adapter";
import type { Span } from "@slapgene/core";

import type { DialogSetters } from "./dialog-state";
import { workspaceDocument } from "./document-reads";
import type { DocumentStore } from "./document-store";
import type { EntityRef } from "./tables";

/** A named refusal for an edit gesture the shell cannot honour. */
interface AnnotationRefusal {
  readonly title: string;
  readonly message: string;
}

interface SurfaceCommandInputs {
  readonly store: DocumentStore;
  /** The dialog setters the shell already owns. */
  readonly setters: DialogSetters;
  readonly setAnnotationRefusal: (refusal: AnnotationRefusal | null) => void;
  readonly setSelectedEntity: (ref: EntityRef | null) => void;
  readonly beginAddPrimer: (spans: readonly Span[]) => void;
  readonly requestRemoveFeature: (featureId: string) => void;
  readonly requestRemovePrimer: (primerId: string) => void;
}

export function useSurfaceCommands({
  store,
  setters,
  setAnnotationRefusal,
  setSelectedEntity,
  beginAddPrimer,
  requestRemoveFeature,
  requestRemovePrimer,
}: SurfaceCommandInputs): {
  readonly surfaceCommands: SurfaceCommands;
  readonly editAnnotationFromSurface: (kind: "feature" | "primer", annotationId: string) => void;
} {
  // The setters this file uses are stable, and the dialog hook rebuilds the
  // `setters` object every render, so the individual functions are taken here
  // rather than the object: a dependency on the object would rebuild the
  // command map on every render.
  const { setFeatureEditor, setPrimerEditor } = setters;

  /**
   * The shell commands a surface's own context menu may invoke. Each one is the
   * path the menu bar already uses, so the map never grows a second way to act:
   * Select All (Edit menu), Add Feature (Ctrl+T), Add Primer (Ctrl+R), and the
   * two confirmation-gated removals. The object identity is stable so a surface
   * never remounts because of it.
   */
  const surfaceCommands = useMemo(
    () => ({
      selectAll: (): void => {
        store.selectAll();
      },
      addFeature: (): void => {
        setFeatureEditor("add");
      },
      addPrimer: (): void => {
        beginAddPrimer(store.getSnapshot().selection.spans);
      },
      deleteFeature: (featureId: string): void => {
        requestRemoveFeature(featureId);
      },
      deletePrimer: (primerId: string): void => {
        requestRemovePrimer(primerId);
      },
    }),
    [store, beginAddPrimer, requestRemoveFeature, requestRemovePrimer, setFeatureEditor],
  );

  /**
   * Route a feature or primer edit gesture on an OVE surface to the shell's own
   * dialog, with the clicked annotation preselected.
   *
   * Every feature location opens the form: a join or circular wrap shows its
   * segment rows and the live OVE preview, so a double-click on an intron/exon
   * annotation edits the same feature the map drew instead of refusing it.
   */
  const editAnnotationFromSurface = useCallback(
    (kind: "feature" | "primer", annotationId: string): void => {
      const documentId = store.activeDocumentId();
      if (documentId === null) return;
      const document = workspaceDocument(store.currentWorkspace(), documentId);
      if (document === null) return;
      if (kind === "feature") {
        const feature = document.features.find((candidate) => candidate.id === annotationId);
        if (feature === undefined) {
          setAnnotationRefusal({
            title: "That feature is no longer in the document",
            message:
              "The map still held the annotation you clicked, but the document no longer has it. " +
              "No dialog opened and nothing changed. Reopen the Features view to see the current rows.",
          });
          return;
        }
        setSelectedEntity({ kind: "feature", id: feature.id });
        setFeatureEditor("edit");
        return;
      }
      const primer = document.primers.find((candidate) => candidate.id === annotationId);
      if (primer === undefined) {
        setAnnotationRefusal({
          title: "That primer is no longer in the document",
          message:
            "The map still held the primer you clicked, but the document no longer has it. " +
            "No dialog opened and nothing changed. Reopen the Primers view to see the current rows.",
        });
        return;
      }
      setSelectedEntity({ kind: "primer", id: primer.id });
      setPrimerEditor("edit");
    },
    [store, setAnnotationRefusal, setFeatureEditor, setPrimerEditor, setSelectedEntity],
  );

  return { surfaceCommands, editAnnotationFromSurface };
}
