/**
 * The read-only circular map without the simple-view smart-label radius.
 *
 * `SimpleCircularOrLinearView` hardcodes `smartCircViewLabelRender: true`
 * after spreading props. In that mode OVE derives the map's outer radius and
 * viewBox from the rotated label layout, so every rotation frame changes the
 * drawing scale even when the workspace's own fit scale is fixed. The main
 * editor renders `CircularView` with that option off and a fixed label band;
 * this wrapper mounts the same component with the same fixed band while
 * keeping the read-only surface's controlled selection, caret and annotation
 * gestures intact.
 */
import { useState } from "react";
import { CircularView } from "@teselagen/ove/CircularView/index.js";
import { visibilityDefaultValues } from "@teselagen/ove/redux/annotationVisibility.js";
import { addWrappedAddons } from "@teselagen/ove/utils/addWrappedAddons.js";
import {
  editorClicked as guardedEditorClicked,
  updateSelectionOrCaret,
} from "@teselagen/ove/withEditorInteractions/clickAndDragUtils.js";

import type { OveSequenceData } from "./projection.js";

interface RangeLike {
  readonly start: number;
  readonly end: number;
}

type SelectionUpdate = (next: RangeLike, dontTrigger?: boolean) => void;
type CaretUpdate = (next: number, dontTrigger?: boolean) => void;

function asSelectionUpdate(value: unknown): SelectionUpdate | undefined {
  return typeof value === "function" ? (value as SelectionUpdate) : undefined;
}

function asCaretUpdate(value: unknown): CaretUpdate | undefined {
  return typeof value === "function" ? (value as CaretUpdate) : undefined;
}

function cloneData<T>(value: T): T {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const entry of value as unknown[]) out.push(cloneData(entry));
    return out as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = cloneData(entry);
    }
    return out as T;
  }
  return value;
}

interface CircularClickEvent {
  readonly shiftKey?: boolean;
  preventDefault?(): void;
  stopPropagation?(): void;
}

function clickMayReport(
  withCaretEnabled: boolean,
  withSelectionEnabled: boolean,
  event: CircularClickEvent | undefined,
  selectionLayer: RangeLike | undefined,
): boolean {
  if (withCaretEnabled) return true;
  if (!withSelectionEnabled) return false;
  if (event?.shiftKey !== true) return false;
  return selectionLayer !== undefined && selectionLayer.start > -1;
}

function annotationClicked(
  event: CircularClickEvent,
  annotation: unknown,
  context: {
    readonly withSelectionEnabled: boolean;
    readonly sequenceData: OveSequenceData;
    readonly sequenceLength: number;
    readonly caretPosition: number | undefined;
    readonly selectionLayer: RangeLike | undefined;
    readonly selectionLayerUpdate: SelectionUpdate;
    readonly caretPositionUpdate: CaretUpdate;
  },
): void {
  if (!context.withSelectionEnabled) return;
  updateSelectionOrCaret({
    doNotWrapOrigin: !context.sequenceData.circular,
    shiftHeld: event.shiftKey === true,
    sequenceLength: context.sequenceLength,
    newRangeOrCaret: annotation,
    caretPosition: context.caretPosition ?? -1,
    selectionLayer: context.selectionLayer ?? { start: -1, end: -1 },
    selectionLayerUpdate: context.selectionLayerUpdate,
    caretPositionUpdate: context.caretPositionUpdate,
  });
}

export function ReadOnlyCircularView(props: Record<string, unknown>) {
  const rawSequenceData = props["sequenceData"] as OveSequenceData;
  const withSelectionEnabled = props["withSelectionEnabled"] === true;
  const withCaretEnabled = props["withCaretEnabled"] === true;
  const editorName = (props["editorName"] as string | undefined) ?? "tg-simple-dna-view";
  const [caretPosition, setCaretPosition] = useState<number | undefined>(
    withCaretEnabled ? -1 : undefined,
  );
  const [localSelection, setLocalSelection] = useState<RangeLike | undefined>(
    withSelectionEnabled ? { start: -1, end: -1 } : undefined,
  );

  const rawVisibility =
    (props["annotationVisibility"] as Record<string, unknown> | undefined) ?? {};
  const annotationVisibility = { ...visibilityDefaultValues, ...rawVisibility };
  const sequenceLength = rawSequenceData.sequence.length;
  const sequenceData = {
    ...cloneData(rawSequenceData),
    parts: addWrappedAddons(rawSequenceData.parts, sequenceLength),
  } as OveSequenceData;

  const controlledSelection = props["selectionLayer"] as RangeLike | undefined;
  const selectionLayer = controlledSelection ?? localSelection;
  const baseSelectionUpdate = asSelectionUpdate(props["selectionLayerUpdate"]);
  const selectionLayerUpdate: SelectionUpdate =
    baseSelectionUpdate ??
    ((next) => {
      setLocalSelection(next);
    });
  const baseCaretUpdate = asCaretUpdate(props["caretPositionUpdate"]);
  const caretPositionUpdate: CaretUpdate =
    baseCaretUpdate ??
    ((next) => {
      setCaretPosition(next);
    });
  const updateCaret: CaretUpdate = (nextCaret, dontTrigger) => {
    if (!dontTrigger && nextCaret > -1) {
      selectionLayerUpdate({ start: -1, end: -1 }, true);
    }
    caretPositionUpdate(nextCaret, dontTrigger);
  };
  const updateSelection: SelectionUpdate = (newSel, dontTrigger) => {
    if (!dontTrigger && newSel.start > -1) {
      caretPositionUpdate(-1, true);
    }
    selectionLayerUpdate(newSel, dontTrigger);
  };

  const clickContext = {
    withSelectionEnabled,
    sequenceData,
    sequenceLength,
    caretPosition,
    selectionLayer,
    selectionLayerUpdate: updateSelection,
    caretPositionUpdate: updateCaret,
  };
  const clickHandler = (input: { annotation: unknown; event: CircularClickEvent }): void => {
    input.event?.stopPropagation?.();
    input.event?.preventDefault?.();
    annotationClicked(input.event, input.annotation, clickContext);
  };

  const editorClicked = ({
    nearestCaretPos,
    event,
  }: {
    nearestCaretPos?: number;
    event?: CircularClickEvent;
  } = {}): void => {
    if (!clickMayReport(withCaretEnabled, withSelectionEnabled, event, selectionLayer)) return;
    guardedEditorClicked({
      ...(nearestCaretPos === undefined ? {} : { nearestCaretPos }),
      shiftHeld: !withSelectionEnabled ? false : event?.shiftKey === true,
      updateSelectionOrCaret: (shiftHeld: boolean, newRangeOrCaret: unknown) => {
        updateSelectionOrCaret({
          doNotWrapOrigin: !sequenceData.circular,
          sequenceLength,
          shiftHeld,
          newRangeOrCaret,
          caretPosition: caretPosition ?? -1,
          selectionLayer: selectionLayer ?? { start: -1, end: -1 },
          selectionLayerUpdate: updateSelection,
          caretPositionUpdate: updateCaret,
        });
      },
    });
  };

  return (
    <CircularView
      showCicularViewInternalLabels
      className={`${editorName} veEditor tg-simple-dna-view`}
      width={300}
      height={300}
      noWarnings
      partClicked={clickHandler}
      featureClicked={clickHandler}
      primerClicked={clickHandler}
      {...props}
      smartCircViewLabelRender={false}
      caretPosition={caretPosition}
      selectionLayer={withSelectionEnabled ? selectionLayer : undefined}
      selectionLayerUpdate={withSelectionEnabled ? updateSelection : undefined}
      readOnly
      editorClicked={editorClicked}
      instantiated
      hoveredId={props["hoveredId"]}
      annotationVisibility={annotationVisibility}
      sequenceData={sequenceData}
      showTitle
    />
  );
}
