/**
 * The shared map workspace toolbar: Fit, the circular/horizontal shape pill
 * and the Display layer menu. One implementation serves the selectable
 * assembly/cloning workspace and the read-only Product preview, so the same
 * fit, shape and layer controls appear wherever the map is presented.
 */
import type { JSX } from "react";
import type { MapOrientation } from "@slapgene/ove-adapter";

import {
  CircularGlyph,
  DisplayMenu,
  LinearGlyph,
  type DisplayControlEntry,
} from "../viewer-display-controls";
import type { MapDisplayKey } from "@slapgene/ove-adapter";

import "./viewer-workspace-toolbar.css";

interface ViewerWorkspaceToolbarProps {
  /** Current displayed shape. */
  readonly displayStyle: "circular" | "horizontal";
  /** True for a linear source, where a circular drawing is unavailable. */
  readonly linearSource: boolean;
  /** The current Display checks. */
  readonly layerEntries: readonly DisplayControlEntry<MapDisplayKey>[];
  /**
   * The visible view whose controls these are. The shape pill is only shown
   * for the map; Fit and Display remain for the sequence view.
   */
  readonly view: "map" | "sequence";
  /** Test-id prefix for every control. */
  readonly testIdPrefix: string;
  readonly fitTitle: string;
  readonly onFit: () => void;
  readonly onOrientation: (orientation: MapOrientation) => void;
  readonly onChooseLayer: (entry: DisplayControlEntry<MapDisplayKey>) => void;
}

export function ViewerWorkspaceToolbar({
  displayStyle,
  linearSource,
  layerEntries,
  view,
  testIdPrefix,
  fitTitle,
  onFit,
  onOrientation,
  onChooseLayer,
}: ViewerWorkspaceToolbarProps): JSX.Element {
  return (
    <div className="assembly-workspace__display" role="group" aria-label="Display controls">
      <button
        type="button"
        className="assembly-workspace__tool-button"
        aria-label="Fit"
        title={fitTitle}
        onClick={onFit}
        data-testid={`${testIdPrefix}-fit`}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
          <path
            d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
        </svg>
      </button>
      {view === "map" && (
        <div className="assembly-workspace__shape" role="group" aria-label="Map display style">
          <button
            type="button"
            className={
              displayStyle === "circular"
                ? "assembly-workspace__shape-button assembly-workspace__shape-button--active"
                : "assembly-workspace__shape-button"
            }
            aria-label="Circular map"
            aria-pressed={displayStyle === "circular"}
            disabled={linearSource}
            title={
              linearSource
                ? "A linear source is drawn horizontally; circular display is unavailable"
                : "Draw this source as a circular map"
            }
            onClick={() => {
              onOrientation("circular");
            }}
            data-testid={`${testIdPrefix}-display-circular`}
          >
            <CircularGlyph />
          </button>
          <button
            type="button"
            className={
              displayStyle === "horizontal"
                ? "assembly-workspace__shape-button assembly-workspace__shape-button--active"
                : "assembly-workspace__shape-button"
            }
            aria-label="Horizontal map"
            aria-pressed={displayStyle === "horizontal"}
            title="Draw this source as a horizontal map"
            onClick={() => {
              onOrientation("linear");
            }}
            data-testid={`${testIdPrefix}-display-horizontal`}
          >
            <LinearGlyph />
          </button>
        </div>
      )}
      <DisplayMenu
        entries={layerEntries}
        onChoose={onChooseLayer}
        triggerTestId={`${testIdPrefix}-display-layers`}
        menuTestId={`${testIdPrefix}-display-menu`}
        itemTestIdPrefix={`${testIdPrefix}-display-item-`}
        triggerTitle="Choose which annotations the map draws"
      />
    </div>
  );
}
