/**
 * Shared graphical controls for the main viewer and the cloning wizard.
 *
 * The circular/linear glyphs and the keyboard-operable `Display` menu live
 * here once, so the mapping workspace strip and the main viewer's
 * `PlasmidViewControls` cannot drift apart. These are presentation pieces:
 * the host owns the checked state and receives selection through its callbacks.
 */
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

export function CircularGlyph(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function LinearGlyph(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path d="M2 8h12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export type MenuMove = "next" | "previous" | "first" | "last";

function edgeIndex(enabled: readonly number[], step: number): number {
  return step > 0 ? (enabled[0] ?? -1) : (enabled[enabled.length - 1] ?? -1);
}

/**
 * The index a menu move lands on, skipping disabled entries and wrapping.
 * Returns -1 when every entry is disabled. Pure, so keyboard order is tested
 * without a DOM.
 */
export function menuIndexAfter(
  entries: readonly { readonly unsupportedReason: string | null }[],
  current: number,
  move: MenuMove,
): number {
  const enabled: number[] = [];
  entries.forEach((entry, index) => {
    if (entry.unsupportedReason === null) enabled.push(index);
  });
  if (enabled.length === 0) return -1;
  switch (move) {
    case "first":
      return enabled[0] ?? -1;
    case "last":
      return enabled[enabled.length - 1] ?? -1;
    default: {
      const position = enabled.indexOf(current);
      const step = move === "next" ? 1 : -1;
      if (position === -1) return edgeIndex(enabled, step);
      const next = (position + step + enabled.length) % enabled.length;
      return enabled[next] ?? -1;
    }
  }
}

/** One host-mapped Display menu entry. */
export interface DisplayControlEntry<K extends string = string> {
  readonly key: K;
  readonly label: string;
  readonly hint: string | null;
  /** A named reason the item cannot be honoured, or null when it is live. */
  readonly unsupportedReason: string | null;
  readonly checked: boolean;
}

interface DisplayMenuProps<K extends string = string> {
  readonly entries: readonly DisplayControlEntry<K>[];
  readonly onChoose: (entry: DisplayControlEntry<K>) => void;
  readonly triggerTestId?: string;
  readonly menuTestId?: string;
  readonly itemTestIdPrefix?: string;
  readonly triggerLabel?: string;
  readonly menuLabel?: string;
  readonly triggerTitle?: string;
  readonly triggerClassName?: string;
  readonly menuClassName?: string;
  readonly itemClassName?: string;
  readonly wrapperClassName?: string;
}

function menuItemRole(disabled: boolean): "menuitem" | "menuitemcheckbox" {
  return disabled ? "menuitem" : "menuitemcheckbox";
}

function menuItemChecked(disabled: boolean, checked: boolean): boolean | undefined {
  return disabled ? undefined : checked;
}

function menuItemDisabled(disabled: boolean): true | undefined {
  return disabled ? true : undefined;
}

function menuItemLabel<K extends string>(
  entry: DisplayControlEntry<K>,
  disabled: boolean,
): string | undefined {
  if (!disabled) return undefined;
  return `${entry.label} (unavailable: ${entry.unsupportedReason ?? ""})`;
}

function menuItemTitle<K extends string>(entry: DisplayControlEntry<K>): string | undefined {
  return entry.unsupportedReason ?? entry.hint ?? undefined;
}

function menuItemCheck(disabled: boolean, checked: boolean): string {
  return !disabled && checked ? "✓" : "";
}

function DisplayMenuItem<K extends string>({
  entry,
  index,
  itemRefs,
  itemClassName,
  itemTestIdPrefix,
  onChoose,
}: {
  readonly entry: DisplayControlEntry<K>;
  readonly index: number;
  readonly itemRefs: { current: (HTMLButtonElement | null)[] };
  readonly itemClassName: string;
  readonly itemTestIdPrefix: string;
  readonly onChoose: (entry: DisplayControlEntry<K>) => void;
}): JSX.Element {
  const disabled = entry.unsupportedReason !== null;
  return (
    <li role="none">
      <button
        ref={(element) => {
          itemRefs.current[index] = element;
        }}
        type="button"
        role={menuItemRole(disabled)}
        aria-checked={menuItemChecked(disabled, entry.checked)}
        aria-disabled={menuItemDisabled(disabled)}
        aria-label={menuItemLabel(entry, disabled)}
        title={menuItemTitle(entry)}
        disabled={disabled}
        tabIndex={-1}
        className={itemClassName}
        data-testid={`${itemTestIdPrefix}${entry.key}`}
        data-checked={entry.checked ? "true" : "false"}
        data-disabled={disabled ? "true" : "false"}
        onClick={() => {
          onChoose(entry);
        }}
      >
        <span aria-hidden="true" className="plasmid-view-controls__check">
          {menuItemCheck(disabled, entry.checked)}
        </span>
        <span className="plasmid-view-controls__item-label">{entry.label}</span>
        {entry.unsupportedReason !== null && (
          <span className="plasmid-view-controls__reason">{entry.unsupportedReason}</span>
        )}
      </button>
    </li>
  );
}

const MENU_KEY_MOVES: Readonly<Record<string, MenuMove>> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  Home: "first",
  End: "last",
};

function handleDisplayTriggerKey(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  openAt: (move: MenuMove) => void,
): void {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    openAt("first");
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    openAt("last");
  }
}

function handleDisplayMenuKey(
  event: ReactKeyboardEvent<HTMLUListElement>,
  entries: readonly { readonly unsupportedReason: string | null }[],
  focusIndex: number,
  onIndex: (index: number) => void,
  collapse: () => void,
): void {
  const move = MENU_KEY_MOVES[event.key];
  if (move !== undefined) {
    event.preventDefault();
    const index = menuIndexAfter(entries, focusIndex, move);
    if (index >= 0) onIndex(index);
    return;
  }
  if (event.key === "Tab") collapse();
}

function activateDisplayTrigger(
  open: boolean,
  openAt: (move: MenuMove) => void,
  close: () => void,
): void {
  if (open) close();
  else openAt("first");
}

function chooseDisplayEntry<K extends string>(
  entry: DisplayControlEntry<K>,
  onChoose: (entry: DisplayControlEntry<K>) => void,
  close: () => void,
): void {
  if (entry.unsupportedReason !== null) return;
  onChoose(entry);
  close();
}

function useMenuFocus(
  open: boolean,
  focusIndex: number,
  itemRefs: { readonly current: readonly (HTMLButtonElement | null)[] },
): void {
  useEffect(() => {
    if (!open) return undefined;
    if (focusIndex >= 0) itemRefs.current[focusIndex]?.focus();
    return undefined;
  }, [open, focusIndex, itemRefs]);
}

function useMenuOutsidePointer(
  open: boolean,
  wrapperRef: { readonly current: HTMLDivElement | null },
  collapse: () => void,
): void {
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const wrapper = wrapperRef.current;
      if (wrapper === null) return;
      if (event.target instanceof Node && wrapper.contains(event.target)) return;
      collapse();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return (): void => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, wrapperRef, collapse]);
}

function useMenuEscape(open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      // Reason: window capture runs before a surrounding dialog's document
      // Escape handler, so Escape closes the menu without dismissing the
      // workspace that owns it.
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return (): void => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, close]);
}

interface ResolvedDisplayMenu<K extends string> {
  readonly entries: readonly DisplayControlEntry<K>[];
  readonly onChoose: (entry: DisplayControlEntry<K>) => void;
  readonly triggerTestId: string;
  readonly menuTestId: string;
  readonly itemTestIdPrefix: string;
  readonly triggerLabel: string;
  readonly menuLabel: string;
  readonly triggerTitle: string | undefined;
  readonly triggerClassName: string;
  readonly menuClassName: string;
  readonly itemClassName: string;
  readonly wrapperClassName: string;
}

function resolveDisplayMenu<K extends string>(props: DisplayMenuProps<K>): ResolvedDisplayMenu<K> {
  return {
    entries: props.entries,
    onChoose: props.onChoose,
    triggerTestId: props.triggerTestId ?? "display-menu-button",
    menuTestId: props.menuTestId ?? "display-menu",
    itemTestIdPrefix: props.itemTestIdPrefix ?? "display-item-",
    triggerLabel: props.triggerLabel ?? "Display",
    menuLabel: props.menuLabel ?? "Display",
    triggerTitle: props.triggerTitle,
    triggerClassName: props.triggerClassName ?? "plasmid-view-controls__trigger",
    menuClassName: props.menuClassName ?? "plasmid-view-controls__menu",
    itemClassName: props.itemClassName ?? "plasmid-view-controls__item",
    wrapperClassName: props.wrapperClassName ?? "plasmid-view-controls__display",
  };
}

/**
 * Keyboard-reachable `Display` menu matching the main viewer control: the
 * trigger opens on click, ArrowDown/Up or Enter/Space, the menu roves with
 * arrows/Home/End, and Escape closes and returns focus to the trigger.
 */
export function DisplayMenu<K extends string = string>(props: DisplayMenuProps<K>): JSX.Element {
  const {
    entries,
    onChoose,
    triggerTestId,
    menuTestId,
    itemTestIdPrefix,
    triggerLabel,
    menuLabel,
    triggerTitle,
    triggerClassName,
    menuClassName,
    itemClassName,
    wrapperClassName,
  } = resolveDisplayMenu(props);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [focusIndex, setFocusIndex] = useState(-1);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const collapseMenu = useCallback((): void => {
    setOpen(false);
    setFocusIndex(-1);
  }, []);

  const closeAndReturnFocus = useCallback((): void => {
    collapseMenu();
    triggerRef.current?.focus();
  }, [collapseMenu]);

  const openAt = useCallback(
    (move: MenuMove): void => {
      setOpen(true);
      const index = menuIndexAfter(entries, -1, move);
      setFocusIndex(index);
    },
    [entries],
  );

  useMenuFocus(open, focusIndex, itemRefs);
  useMenuOutsidePointer(open, wrapperRef, collapseMenu);
  useMenuEscape(open, closeAndReturnFocus);

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    handleDisplayMenuKey(event, entries, focusIndex, setFocusIndex, collapseMenu);
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    handleDisplayTriggerKey(event, openAt);
  };

  const choose = (entry: DisplayControlEntry<K>): void => {
    chooseDisplayEntry(entry, onChoose, closeAndReturnFocus);
  };

  return (
    <div ref={wrapperRef} className={wrapperClassName}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-testid={triggerTestId}
        title={triggerTitle}
        onClick={() => {
          activateDisplayTrigger(open, openAt, closeAndReturnFocus);
        }}
        onKeyDown={onTriggerKeyDown}
      >
        {triggerLabel}
        <span aria-hidden="true" className="plasmid-view-controls__caret">
          ▾
        </span>
      </button>
      {open && (
        <ul
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          className={menuClassName}
          data-testid={menuTestId}
          onKeyDown={onMenuKeyDown}
        >
          {entries.map((entry, index) => (
            <DisplayMenuItem
              key={entry.key}
              entry={entry}
              index={index}
              itemRefs={itemRefs}
              itemClassName={itemClassName}
              itemTestIdPrefix={itemTestIdPrefix}
              onChoose={choose}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
