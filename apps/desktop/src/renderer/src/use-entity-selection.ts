/**
 * The shell's entity selection: which feature, primer, translation or History
 * event the Inspector and the entity editors act on, plus the two removal ids
 * whose confirmation dialogs belong to `useDialogState`.
 *
 * A selection is held as an identity rather than a record: the resolvers read
 * it back from the authority, so an edit or undo elsewhere is seen and a row
 * that vanished resolves to `null`. A document change clears the entity, but
 * deliberately not the translation id: the translation memo resolves it against
 * the new document, so a stale id cannot produce a wrong Inspector panel while
 * a menu capability keeps depending on the resolved value.
 *
 * The two effects stay here, in this order. The clearing effect only queues its
 * `null` when the active document changes; the validation effect then drops a
 * selection whose row is gone. The clearing effect is declared first so its
 * `null` is queued before the validation effect runs.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  Feature,
  HistoryGraph,
  MoleculeDocument,
  Primer,
  Span,
  Translation,
} from "@slapgene/core";

import type { DocumentStore } from "./document-store";
import type { EntityRef } from "./tables";

interface EntitySelection {
  readonly selectedEntity: EntityRef | null;
  readonly selectedTranslationId: string | null;
  readonly selectedPrimer: Primer | null;
  readonly selectedFeature: Feature | null;
  readonly selectedTranslation: Translation | null;
  readonly primerRemoval: boolean;
  readonly featureRemoval: boolean;
  readonly primerRemoveId: string | null;
  readonly featureRemoveId: string | null;
  readonly setPrimerRemoveId: (id: string | null) => void;
  readonly setFeatureRemoveId: (id: string | null) => void;
  readonly setTranslationId: (id: string | null) => void;
  readonly setSelected: (ref: EntityRef | null) => void;
  readonly select: (ref: EntityRef | null, spans: readonly Span[]) => void;
  readonly inspect: (ref: EntityRef | null) => void;
  readonly updateFeature: (feature: Feature) => void;
  readonly updatePrimer: (primer: Primer) => void;
  readonly requestRemoveFeature: (featureId: string) => void;
  readonly requestRemovePrimer: (primerId: string) => void;
}

export function useEntitySelection(args: {
  readonly store: DocumentStore;
  readonly document: MoleculeDocument | null;
  readonly history: HistoryGraph | null;
  readonly activeDocumentId: string | null;
}): EntitySelection {
  const { store, document, history, activeDocumentId } = args;
  const [selectedEntity, setSelectedEntity] = useState<EntityRef | null>(null);
  const [selectedTranslationId, setSelectedTranslationId] = useState<string | null>(null);
  const [primerRemoveId, setPrimerRemoveId] = useState<string | null>(null);
  const [featureRemoveId, setFeatureRemoveId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedEntity(null);
  }, [activeDocumentId]);

  useEffect(() => {
    if (selectedEntity === null) return;
    if (document === null) {
      setSelectedEntity(null);
      return;
    }
    const exists =
      selectedEntity.kind === "feature"
        ? document.features.some((feature) => feature.id === selectedEntity.id)
        : selectedEntity.kind === "primer"
          ? document.primers.some((primer) => primer.id === selectedEntity.id)
          : selectedEntity.kind === "history"
            ? history?.events.some((event) => event.id === selectedEntity.id) === true
            : true;
    if (!exists) setSelectedEntity(null);
  }, [document, history, selectedEntity]);

  /**
   * The Primers table's selection is the source for Edit/Remove/Color: a row
   * click publishes the primer entity, and this resolver reads the primer back
   * from the authority so a dialog never holds a stale copy.
   */
  const selectedPrimer = useMemo(() => {
    if (selectedEntity?.kind !== "primer" || document === null) return null;
    return document.primers.find((primer) => primer.id === selectedEntity.id) ?? null;
  }, [document, selectedEntity]);

  /**
   * The Features table's selection is the source for Edit/Color, exactly like
   * the Primers table.
   */
  const selectedFeature = useMemo(() => {
    if (selectedEntity?.kind !== "feature" || document === null) return null;
    return document.features.find((feature) => feature.id === selectedEntity.id) ?? null;
  }, [document, selectedEntity]);

  /**
   * The translation Add/Edit/Remove act on. Identity is held rather than the
   * record, so a translation that disappeared resolves to null.
   */
  const selectedTranslation = useMemo(() => {
    if (selectedTranslationId === null || document === null) return null;
    return (
      document.translations.find((translation) => translation.id === selectedTranslationId) ?? null
    );
  }, [document, selectedTranslationId]);

  /** A row click selects the entity and writes its spans with the default panel. */
  const select = useCallback(
    (ref: EntityRef | null, spans: readonly Span[]): void => {
      setSelectedEntity(ref);
      store.selectSpans(spans);
    },
    [store],
  );

  /**
   * Selects an entity without writing the core selection: the Inspector reads
   * the selected entity, while the spans belong to the surface's `select` path.
   */
  const inspect = useCallback((ref: EntityRef | null): void => {
    setSelectedEntity(ref);
  }, []);

  const updateFeature = useCallback(
    (feature: Feature): void => {
      store.updateFeature(feature);
    },
    [store],
  );

  const updatePrimer = useCallback(
    (primer: Primer): void => {
      store.updatePrimer(primer);
    },
    [store],
  );

  /**
   * Removal always passes through the confirmation dialog, whether the command
   * came from a menu or a table's row menu.
   */
  const requestRemoveFeature = useCallback((featureId: string): void => {
    setFeatureRemoveId(featureId);
  }, []);

  const requestRemovePrimer = useCallback((primerId: string): void => {
    setPrimerRemoveId(primerId);
  }, []);

  return {
    selectedEntity,
    selectedTranslationId,
    selectedPrimer,
    selectedFeature,
    selectedTranslation,
    primerRemoval: primerRemoveId !== null,
    featureRemoval: featureRemoveId !== null,
    primerRemoveId,
    featureRemoveId,
    setPrimerRemoveId,
    setFeatureRemoveId,
    setTranslationId: setSelectedTranslationId,
    setSelected: setSelectedEntity,
    select,
    inspect,
    updateFeature,
    updatePrimer,
    requestRemoveFeature,
    requestRemovePrimer,
  };
}
