/**
 * Shared circular/linear and Display controls for every plasmid/sequence map.
 *
 * SnapGene draws the same two controls above every map: a segmented
 * circular/linear switch and a `Display` dropdown whose checks hide layers. The
 * component is presentation only: it owns no biology, no document state and no
 * OVE instance. A host supplies the current values and receives the next ones,
 * so the map and the dialog previews cannot drift apart.
 *
 * The Display items are the reviewed list, mapped in the adapter's
 * `DISPLAY_MENU_ITEMS` onto real OVE visibility keys. An item the pinned fork
 * cannot honour is rendered disabled with its named reason rather than as a
 * toggle that would draw nothing.
 *
 * The per-view state lives here as well (in memory for the renderer session):
 * a remount keeps the chosen orientation and checks, and a document is never
 * touched. Nothing is persisted to the settings file, which keeps the three
 * documented display preferences as the only saved view options.
 */
import { useCallback, useRef, useSyncExternalStore, type JSX } from "react";
import {
  DEFAULT_MAP_DISPLAY,
  DISPLAY_MENU_ITEMS,
  type MapDisplayKey,
  type MapDisplayOptions,
  type MapOrientation,
} from "@slapgene/ove-adapter";

import {
  CircularGlyph,
  DisplayMenu,
  LinearGlyph,
  menuIndexAfter as sharedMenuIndexAfter,
  type DisplayControlEntry,
  type MenuMove as SharedMenuMove,
} from "./viewer-display-controls";

export { menuIndexAfter } from "./viewer-display-controls";
export type { MenuMove } from "./viewer-display-controls";

/** One view's map orientation and Display checks, for this renderer session. */
export interface ViewerControlsState {
  readonly orientation: MapOrientation;
  readonly display: MapDisplayOptions;
}

/** The orientation a document's topology starts with. */
export function defaultOrientationFor(topology: "linear" | "circular"): MapOrientation {
  return topology === "circular" ? "circular" : "linear";
}

export function defaultViewerControls(topology: "linear" | "circular"): ViewerControlsState {
  return Object.freeze({
    orientation: defaultOrientationFor(topology),
    display: DEFAULT_MAP_DISPLAY,
  });
}

const STATES = new Map<string, StoredViewerControls>();
const LISTENERS = new Map<string, Set<() => void>>();
/** Display checks shared by every view of one document. */
const DISPLAYS = new Map<string, MapDisplayOptions>();
/** Composed snapshots for a surface whose display follows a document key. */
const COMPOSITE = new Map<string, ViewerControlsState>();

interface StoredViewerControls {
  display: MapDisplayOptions;
  /** The user's explicit choice, or null while the topology picks the map. */
  chosenOrientation: MapOrientation | null;
  /** The cached immutable value `useSyncExternalStore` reads. */
  resolved: ViewerControlsState;
}

/**
 * Follow the document's topology until the user picks an orientation. A
 * topology edit (Circular ⇄ Linear in the document) therefore still switches
 * the map, exactly as it did before the control existed; once the control has
 * been used, its choice is a view of its own and no edit can drop it.
 */
function resolveStoredViewerControls(
  stored: StoredViewerControls,
  topology: "linear" | "circular",
): ViewerControlsState {
  const orientation = stored.chosenOrientation ?? defaultOrientationFor(topology);
  if (stored.resolved.orientation !== orientation) {
    stored.resolved = Object.freeze({ orientation, display: stored.display });
  }
  return stored.resolved;
}

/** The state the next mount applies and a live surface currently draws. */
export function viewerControlsFor(
  key: string,
  topology: "linear" | "circular",
  displayKey: string = key,
): ViewerControlsState {
  let stored = STATES.get(key);
  if (stored === undefined) {
    stored = {
      display: DEFAULT_MAP_DISPLAY,
      chosenOrientation: null,
      resolved: defaultViewerControls(topology),
    };
    STATES.set(key, stored);
  }
  if (displayKey === key) return resolveStoredViewerControls(stored, topology);
  const display = DISPLAYS.get(displayKey) ?? DEFAULT_MAP_DISPLAY;
  const orientation = stored.chosenOrientation ?? defaultOrientationFor(topology);
  const cacheKey = `${key}|${topology}|${displayKey}`;
  const cached = COMPOSITE.get(cacheKey);
  if (cached !== undefined && cached.orientation === orientation && cached.display === display) {
    return cached;
  }
  const resolved = Object.freeze({ orientation, display });
  COMPOSITE.set(cacheKey, resolved);
  return resolved;
}

function displayDiffers(left: MapDisplayOptions, right: MapDisplayOptions): boolean {
  return (
    left.showEnzymes !== right.showEnzymes ||
    left.showFeatures !== right.showFeatures ||
    left.showPrimers !== right.showPrimers ||
    left.showTranslationsAndOrfs !== right.showTranslationsAndOrfs ||
    left.showColors !== right.showColors ||
    left.showLocations !== right.showLocations
  );
}

/** Replace one view's controls. Unchanged values notify nobody. */
function notifyViewerControls(key: string): void {
  for (const listener of [...(LISTENERS.get(key) ?? [])]) listener();
}

function storedAfterPatch(
  next: ViewerControlsState,
  target: StoredViewerControls,
  topology: "linear" | "circular",
  orientationChanged: boolean,
  displayChanged: boolean,
  sharedDisplay: boolean,
): StoredViewerControls {
  const display =
    displayChanged && !sharedDisplay ? Object.freeze({ ...next.display }) : target.display;
  // Reason: an orientation change is the user's explicit choice; a display-only
  // patch leaves the topology-following default in place.
  const chosenOrientation = orientationChanged ? next.orientation : target.chosenOrientation;
  return {
    display,
    chosenOrientation,
    resolved: Object.freeze({
      orientation: chosenOrientation ?? defaultOrientationFor(topology),
      display,
    }),
  };
}

export function setViewerControls(
  key: string,
  topology: "linear" | "circular",
  next: ViewerControlsState,
  displayKey: string = key,
): void {
  const stored = STATES.get(key);
  const sharedDisplay = displayKey !== key;
  const current = viewerControlsFor(key, topology, displayKey);
  const orientationChanged = next.orientation !== current.orientation;
  const displayChanged = displayDiffers(current.display, next.display);
  if (!orientationChanged && !displayChanged) return;
  const target: StoredViewerControls = stored ?? {
    display: current.display,
    chosenOrientation: null,
    resolved: current,
  };
  STATES.set(
    key,
    storedAfterPatch(next, target, topology, orientationChanged, displayChanged, sharedDisplay),
  );
  if (displayChanged && sharedDisplay) {
    DISPLAYS.set(displayKey, Object.freeze({ ...next.display }));
    notifyViewerControls(displayKey);
  }
  notifyViewerControls(key);
}

export function subscribeViewerControls(key: string, listener: () => void): () => void {
  const listeners = LISTENERS.get(key) ?? new Set<() => void>();
  listeners.add(listener);
  LISTENERS.set(key, listeners);
  return (): void => {
    listeners.delete(listener);
    if (listeners.size === 0) LISTENERS.delete(key);
  };
}

/** One view's controls, kept across remounts for the renderer session. */
export function useViewerControls(
  key: string,
  topology: "linear" | "circular",
  displayKey: string = key,
): readonly [ViewerControlsState, (patch: Partial<ViewerControlsState>) => void] {
  const subscribe = useCallback(
    (listener: () => void) => {
      const releaseSurface = subscribeViewerControls(key, listener);
      if (displayKey === key) return releaseSurface;
      const releaseDisplay = subscribeViewerControls(displayKey, listener);
      return () => {
        releaseSurface();
        releaseDisplay();
      };
    },
    [displayKey, key],
  );
  const snapshot = useCallback(
    () => viewerControlsFor(key, topology, displayKey),
    [displayKey, key, topology],
  );
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  const update = useCallback(
    (patch: Partial<ViewerControlsState>) => {
      const current = viewerControlsFor(key, topology, displayKey);
      setViewerControls(
        key,
        topology,
        {
          orientation: patch.orientation ?? current.orientation,
          display: patch.display ?? current.display,
        },
        displayKey,
      );
    },
    [displayKey, key, topology],
  );
  return [state, update] as const;
}

/** The Display field one menu item owns, or null for an inert item. */
export function displayFieldFor(key: MapDisplayKey): keyof MapDisplayOptions | null {
  switch (key) {
    case "enzymes":
      return "showEnzymes";
    case "features":
      return "showFeatures";
    case "primers":
      return "showPrimers";
    case "translationsAndOrfs":
      return "showTranslationsAndOrfs";
    case "colors":
      return "showColors";
    case "locations":
      return "showLocations";
    default:
      // An untyped caller's string has no OVE field; it is inert like
      // `locations` rather than inventing a key.
      return null;
  }
}

/** Flip one Display check; an item with no OVE field is returned unchanged. */
export function toggleDisplayOption(
  display: MapDisplayOptions,
  key: MapDisplayKey,
): MapDisplayOptions {
  const field = displayFieldFor(key);
  if (field === null) return display;
  return { ...display, [field]: !display[field] };
}

/** The Display menu entry shape for the main viewer's `MapDisplayOptions`. */
export type DisplayMenuEntry = DisplayControlEntry<MapDisplayKey>;

/**
 * The menu as this host renders it: the adapter's items, the current checks,
 * and any host-specific reason (a static preview draws no restriction sites).
 * Pure so the disabled-state and check mapping are tested headlessly.
 */
export function displayMenuEntries(
  display: MapDisplayOptions,
  unsupported: Partial<Record<MapDisplayKey, string>> = {},
): readonly DisplayMenuEntry[] {
  return DISPLAY_MENU_ITEMS.map((item) => {
    const field = displayFieldFor(item.key);
    return {
      key: item.key,
      label: item.label,
      hint: item.hint,
      unsupportedReason: unsupported[item.key] ?? item.unsupportedReason,
      checked: field === null ? false : display[field],
    };
  });
}

export interface PlasmidViewControlsProps {
  /** The map's current orientation; a document's topology picks the default. */
  readonly orientation: MapOrientation;
  readonly onOrientation: (orientation: MapOrientation) => void;
  /** The Display checks the host draws with. */
  readonly display: MapDisplayOptions;
  readonly onDisplay: (display: MapDisplayOptions) => void;
  /** Tighter spacing for a tile or a dialog preview. */
  readonly compact?: boolean;
  /**
   * Items this particular host cannot honour even though the fork can, keyed
   * by item, each with a named reason. The adapter's own unsupported items are
   * always present without this.
   */
  readonly unsupported?: Partial<Record<MapDisplayKey, string>>;
}

function orientationFromArrowKey(key: string): MapOrientation | null {
  let move: SharedMenuMove | null = null;
  if (key === "ArrowRight" || key === "ArrowDown") move = "last";
  else if (key === "ArrowLeft" || key === "ArrowUp") move = "first";
  if (move === null) return null;
  const index = sharedMenuIndexAfter(
    [{ unsupportedReason: null }, { unsupportedReason: null }],
    0,
    move,
  );
  return index === 1 ? "linear" : "circular";
}

/**
 * Two keyboard-reachable controls: a `radiogroup` of circular/linear buttons and
 * a `Display` menu. The menu closes on choose, Escape or an outside pointer, and
 * Escape returns focus to the trigger. Both controls are inert on their own:
 * the host owns the values.
 */
export function PlasmidViewControls({
  orientation,
  onOrientation,
  display,
  onDisplay,
  compact = false,
  unsupported = {},
}: PlasmidViewControlsProps): JSX.Element {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const entries = displayMenuEntries(display, unsupported);

  const orientationButton = (
    value: MapOrientation,
    label: string,
    glyph: JSX.Element,
  ): JSX.Element => {
    const selected = orientation === value;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={label}
        title={label}
        tabIndex={selected ? 0 : -1}
        className="plasmid-view-controls__segment"
        data-testid={`viewer-orientation-${value}`}
        data-selected={selected ? "true" : "false"}
        onClick={() => {
          if (!selected) onOrientation(value);
        }}
        onKeyDown={(event) => {
          const next = orientationFromArrowKey(event.key);
          if (next === null) return;
          event.preventDefault();
          onOrientation(next);
          // Roving focus follows the selection, as a radio group expects.
          const target = wrapperRef.current?.querySelector<HTMLButtonElement>(
            `[data-testid="viewer-orientation-${next}"]`,
          );
          target?.focus();
        }}
      >
        {glyph}
        {compact && (
          <span aria-hidden="true" className="plasmid-view-controls__segment-label">
            {label.replace(" map", "")}
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      ref={wrapperRef}
      className={
        compact ? "plasmid-view-controls plasmid-view-controls--compact" : "plasmid-view-controls"
      }
      data-testid="plasmid-view-controls"
      data-orientation={orientation}
    >
      <div
        role="radiogroup"
        aria-label="Map orientation"
        className="plasmid-view-controls__orientation"
      >
        {orientationButton("circular", "Circular map", <CircularGlyph />)}
        {orientationButton("linear", "Linear map", <LinearGlyph />)}
      </div>
      <DisplayMenu
        entries={entries}
        onChoose={(entry) => {
          onDisplay(toggleDisplayOption(display, entry.key));
        }}
      />
    </div>
  );
}

export interface ViewerControlsProps {
  /** The surface whose view state this control edits; stable across remounts. */
  readonly surfaceKey: string;
  readonly topology: "linear" | "circular";
  /** The document whose Display checks this control edits; defaults to the surface. */
  readonly displayKey?: string;
  readonly compact?: boolean;
  readonly unsupported?: Partial<Record<MapDisplayKey, string>>;
}

/** The shared control bound to one surface's session state. */
export function ViewerControls({
  surfaceKey,
  topology,
  displayKey,
  compact,
  unsupported,
}: ViewerControlsProps): JSX.Element {
  const [state, update] = useViewerControls(surfaceKey, topology, displayKey);
  return (
    <PlasmidViewControls
      orientation={state.orientation}
      onOrientation={(orientation) => {
        update({ orientation });
      }}
      display={state.display}
      onDisplay={(display) => {
        update({ display });
      }}
      {...(compact === undefined ? {} : { compact })}
      {...(unsupported === undefined ? {} : { unsupported })}
    />
  );
}
