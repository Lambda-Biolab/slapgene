/**
 * Small, unstyled-by-JS React primitives shared by the SlapGene desktop chrome.
 *
 * All appearance comes from `primitives.css`, which uses design tokens only.
 * There is no CSS-in-JS runtime and no second component framework. Primitives
 * carry semantics (roles, names, roving focus, keyboard handling) so feature
 * slices do not re-implement accessibility ad hoc.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

export interface IconSlotProps {
  readonly children: ReactNode;
  readonly size?: "sm" | "md" | "lg";
}

/** Fixed-size slot for an `aria-hidden` decorative icon. */
export function IconSlot({ children, size = "md" }: IconSlotProps): JSX.Element {
  return (
    <span className={`og-icon og-icon--${size}`} aria-hidden="true">
      {children}
    </span>
  );
}

export interface ToolbarButtonProps {
  readonly label: string;
  readonly icon: ReactNode;
  readonly unavailable?: boolean;
  readonly unavailableReason?: string;
  readonly pressed?: boolean;
  readonly onClick?: () => void;
}

/**
 * Icon-and-label toolbar control. Unavailable controls stay in the layout with
 * a disabled state, an explicit `, unavailable` accessible name and a reason in
 * the tooltip. They never silently no-op while looking active.
 */
export function ToolbarButton({
  label,
  icon,
  unavailable = false,
  unavailableReason,
  pressed,
  onClick,
}: ToolbarButtonProps): JSX.Element {
  return (
    <button
      type="button"
      className="og-toolbar-button"
      disabled={unavailable}
      aria-label={unavailable ? `${label}, unavailable` : label}
      aria-pressed={pressed}
      title={unavailable ? (unavailableReason ?? `${label} is not available yet`) : label}
      onClick={unavailable ? undefined : onClick}
    >
      <IconSlot>{icon}</IconSlot>
      <span className="og-toolbar-button__label">{label}</span>
    </button>
  );
}

export interface IconButtonProps {
  readonly label: string;
  readonly children: ReactNode;
  readonly unavailable?: boolean;
  readonly unavailableReason?: string;
  readonly pressed?: boolean;
  readonly onClick?: () => void;
  readonly testId?: string;
}

/** Compact icon-only control for panel headers, tab actions and tool strips. */
export function IconButton({
  label,
  children,
  unavailable = false,
  unavailableReason,
  pressed,
  onClick,
  testId,
}: IconButtonProps): JSX.Element {
  return (
    <button
      type="button"
      className="og-icon-button"
      disabled={unavailable}
      aria-label={unavailable ? `${label}, unavailable` : label}
      aria-pressed={pressed}
      title={unavailable ? (unavailableReason ?? `${label} is not available yet`) : label}
      onClick={unavailable ? undefined : onClick}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

export interface TabItem {
  readonly id: string;
  readonly label: string;
  /** Id of the panel controlled by the tab, when one exists. */
  readonly controls?: string;
  /** Renders the reserved dirty-marker affordance on document tabs. */
  readonly dirty?: boolean;
  readonly testId?: string;
  /** Optional tooltip/preview description owned by the caller. */
  readonly previewDescriptionId?: string | undefined;
}

export interface TabStripProps {
  readonly items: readonly TabItem[];
  readonly activeId: string;
  readonly label: string;
  /** Prefix for `tab-<id>` and `panel-<id>` ids. */
  readonly idPrefix: string;
  readonly variant?: "underline" | "document";
  readonly onSelect: (id: string) => void;
  /**
   * Reports pointer hover or keyboard focus on a tab so the caller can show a
   * non-modal preview. `null` means the preview has ended. This never focuses
   * the preview and never changes the active tab.
   */
  readonly onPreview?: (id: string | null, anchor: HTMLButtonElement | null) => void;
  /** When present, each document tab renders its own close control. */
  readonly onClose?: (id: string) => void;
}

/**
 * Tab strip with roving focus (ArrowLeft / ArrowRight / Home / End) and the
 * automatic-activation pattern used by the reference desktop chrome.
 */
export function TabStrip({
  items,
  activeId,
  label,
  idPrefix,
  variant = "underline",
  onSelect,
  onPreview,
  onClose,
}: TabStripProps): JSX.Element {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const closeRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const closable = onClose !== undefined && variant === "document";
  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.id === activeId),
  );

  /**
   * Close controls stay outside the tablist so the tablist keeps only `tab`
   * children; a second button inside it violates the required-children rule.
   * Each control is laid over its tab's reserved trailing padding from the
   * measured tab box, so labels, the active weight and window resizes all keep
   * it attached without adding a second tab stop to the strip. The inset comes
   * from the same custom property the tab reserves, so the control keeps clear
   * of the right border and the active tab's rounded corner.
   */
  useLayoutEffect(() => {
    if (!closable) return undefined;
    const shell = shellRef.current;
    if (shell === null) return undefined;
    const inset =
      Number.parseFloat(getComputedStyle(shell).getPropertyValue("--og-tab-close-inset")) || 8;
    const place = (): void => {
      const shellBounds = shell.getBoundingClientRect();
      items.forEach((_item, index) => {
        const tab = tabRefs.current[index];
        const close = closeRefs.current[index];
        if (tab === null || tab === undefined || close === null || close === undefined) return;
        const bounds = tab.getBoundingClientRect();
        close.style.left = `${String(
          bounds.right - shellBounds.left - close.offsetWidth - inset,
        )}px`;
        close.style.top = `${String(
          bounds.top - shellBounds.top + (bounds.height - close.offsetHeight) / 2,
        )}px`;
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(shell);
    for (const tab of tabRefs.current) {
      if (tab !== null && tab !== undefined) observer.observe(tab);
    }
    return () => {
      observer.disconnect();
    };
  }, [activeId, closable, items]);

  const selectIndex = (index: number): void => {
    const count = items.length;
    if (count === 0) return;
    const nextIndex = ((index % count) + count) % count;
    const next = items[nextIndex];
    if (next === undefined) return;
    onSelect(next.id);
    tabRefs.current[nextIndex]?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      selectIndex(activeIndex + 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      selectIndex(activeIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      selectIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      selectIndex(items.length - 1);
    }
  };

  const tabList = (
    <div
      className={`og-tabstrip og-tabstrip--${variant}`}
      role="tablist"
      aria-label={label}
      onKeyDown={handleKeyDown}
    >
      {items.map((item, index) => {
        const selected = item.id === activeId;
        return (
          <button
            key={item.id}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${item.id}`}
            aria-selected={selected}
            aria-controls={item.controls}
            aria-describedby={item.previewDescriptionId}
            tabIndex={selected ? 0 : -1}
            data-testid={item.testId}
            className={selected ? "og-tab og-tab--active" : "og-tab"}
            onPointerEnter={(event) => {
              onPreview?.(item.id, event.currentTarget);
            }}
            onPointerLeave={() => {
              onPreview?.(null, null);
            }}
            onFocus={(event) => {
              onPreview?.(item.id, event.currentTarget);
            }}
            onBlur={() => {
              onPreview?.(null, null);
            }}
            onClick={() => {
              onSelect(item.id);
            }}
          >
            <span className="og-tab__label">{item.label}</span>
            {variant === "document" && (
              <span
                className="og-tab__dirty"
                data-dirty={item.dirty === true ? "true" : "false"}
                data-testid={item.testId === undefined ? undefined : `${item.testId}-dirty`}
                aria-hidden="true"
              />
            )}
          </button>
        );
      })}
    </div>
  );

  if (!closable) return tabList;

  return (
    <div className="og-tabstrip-shell" ref={shellRef}>
      {tabList}
      <div className="og-tabstrip__closes">
        {items.map((item, index) => (
          <button
            key={item.id}
            ref={(element) => {
              closeRefs.current[index] = element;
            }}
            type="button"
            className="og-tab__close"
            aria-label={`Close ${item.label}`}
            data-testid={item.testId === undefined ? undefined : `${item.testId}-close`}
            tabIndex={-1}
            onClick={() => {
              onClose?.(item.id);
            }}
          >
            ×
          </button>
        ))}
      </div>
    </div>
  );
}

export interface PanelHeaderProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly actions?: ReactNode;
  readonly level?: 2 | 3;
}

/** Heading row shared by the project rail, Info panel and future inspectors. */
export function PanelHeader({
  title,
  subtitle,
  actions,
  level = 2,
}: PanelHeaderProps): JSX.Element {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <div className="og-panel-header">
      <div className="og-panel-header__text">
        <Heading className="og-panel-header__title">{title}</Heading>
        {subtitle !== undefined && <p className="og-panel-header__subtitle">{subtitle}</p>}
      </div>
      {actions !== undefined && <div className="og-panel-header__actions">{actions}</div>}
    </div>
  );
}

export interface SplitterProps {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  /** Keyboard step; pointer dragging is continuous. */
  readonly step?: number;
  /**
   * Which side of the splitter the resized pane occupies. The divider follows
   * the pointer and the arrow keys, so a pane after the splitter inverts the
   * delta that increases its width. Defaults to `before`.
   */
  readonly side?: "before" | "after";
  /**
   * Orientation of the divider itself. `vertical` separates left/right panes
   * and `horizontal` separates top/bottom panes. Defaults to `vertical`.
   */
  readonly orientation?: "vertical" | "horizontal";
  /**
   * `pixels` (default) reports the resized pane size directly; `percent`
   * reports percent of the divider's parent extent, which is how the document
   * pane split is stored.
   */
  readonly unit?: "pixels" | "percent";
  readonly onResize: (value: number) => void;
}

/**
 * Accessible resizable splitter. Pointer drag and Arrow keys both resize; the
 * value is announced as a separator with `aria-valuenow`/`aria-valuetext`.
 * Only chrome layout state is involved; no document state is created.
 */
export function Splitter({
  label,
  value,
  min,
  max,
  step,
  side = "before",
  orientation = "vertical",
  unit = "pixels",
  onResize,
}: SplitterProps): JSX.Element {
  const drag = useRef<{
    readonly start: number;
    readonly startValue: number;
    readonly extent: number;
  } | null>(null);
  const deltaSign = side === "after" ? -1 : 1;
  const increment = step ?? (unit === "percent" ? 2 : 8);

  const clamp = (next: number): number => Math.min(max, Math.max(min, Math.round(next)));

  const axisPosition = (event: ReactPointerEvent<HTMLDivElement>): number =>
    orientation === "horizontal" ? event.clientY : event.clientX;

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const parent = event.currentTarget.parentElement;
    const extent =
      parent === null
        ? 0
        : orientation === "horizontal"
          ? parent.getBoundingClientRect().height
          : parent.getBoundingClientRect().width;
    drag.current = { start: axisPosition(event), startValue: value, extent };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const current = drag.current;
    if (current === null) return;
    const delta = axisPosition(event) - current.start;
    const scaled =
      unit === "percent" && current.extent > 0 ? (delta / current.extent) * 100 : delta;
    onResize(clamp(current.startValue + deltaSign * scaled));
  };

  const releasePointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const pixelIncrement = (event.shiftKey ? increment * 4 : increment) * deltaSign;
    const shrinkKey = orientation === "horizontal" ? "ArrowUp" : "ArrowLeft";
    const growKey = orientation === "horizontal" ? "ArrowDown" : "ArrowRight";
    if (event.key === shrinkKey) {
      event.preventDefault();
      onResize(clamp(value - pixelIncrement));
    } else if (event.key === growKey) {
      event.preventDefault();
      onResize(clamp(value + pixelIncrement));
    } else if (event.key === "Home") {
      event.preventDefault();
      onResize(min);
    } else if (event.key === "End") {
      event.preventDefault();
      onResize(max);
    }
  };

  return (
    <div
      className={
        orientation === "horizontal" ? "og-splitter og-splitter--horizontal" : "og-splitter"
      }
      role="separator"
      aria-label={label}
      aria-orientation={orientation}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={unit === "percent" ? `${value}%` : `${value} pixels`}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={releasePointer}
      onPointerCancel={releasePointer}
      onKeyDown={handleKeyDown}
    />
  );
}

export interface StatusItemProps {
  readonly label?: string;
  readonly value: string;
  readonly unavailable?: boolean;
  readonly title?: string;
  readonly testId?: string;
}

/** One labelled status-bar segment. */
export function StatusItem({
  label,
  value,
  unavailable = false,
  title,
  testId,
}: StatusItemProps): JSX.Element {
  return (
    <span
      className="og-status-item"
      data-unavailable={unavailable ? "true" : "false"}
      title={title}
      data-testid={testId}
    >
      {label !== undefined && <span className="og-status-item__label">{label}</span>}
      <span className="og-status-item__value">{value}</span>
    </span>
  );
}

export interface MenuItemModel {
  readonly id: string;
  readonly label: string;
  /** Rendered visually but hidden from the accessible name. */
  readonly shortcut: string | null;
  readonly unavailable: boolean;
  /** Explains which slice supplies the command; shown as the tooltip. */
  readonly reason: string | null;
  /** Nested commands rendered as an accessible submenu. */
  readonly items?: readonly MenuItemModel[];
}

export interface MenuSurfaceProps {
  readonly id: string;
  readonly label: string;
  readonly items: readonly MenuItemModel[];
  readonly onSelect: (itemId: string) => void;
  readonly onClose: () => void;
  /** Present on a nested menu: closes it and returns focus to its parent row. */
  readonly onDismiss?: () => void;
}

interface SubmenuFlyoutProps {
  readonly anchor: HTMLButtonElement | null;
  readonly children: ReactNode;
}

/**
 * Place a nested menu beside its parent row without joining the parent menu's
 * scroll container. `position: fixed` makes it a viewport flyout, so a tall
 * parent menu cannot clip it or grow a horizontal scrollbar; the two offsets
 * are set through CSSOM because the app's CSP allows no inline style attribute.
 */
function SubmenuFlyout({ anchor, children }: SubmenuFlyoutProps): JSX.Element {
  const wrapperRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (wrapper === null || anchor === null) return;
    const anchorRect = anchor.getBoundingClientRect();
    const menu = wrapper.querySelector<HTMLElement>(".og-menu");
    const width = menu?.offsetWidth ?? 248;
    const height = menu?.offsetHeight ?? 0;
    const gap = 4;
    let left = anchorRect.right + gap;
    if (left + width > window.innerWidth - gap) {
      left = anchorRect.left - width - gap;
    }
    left = Math.max(gap, Math.min(left, window.innerWidth - width - gap));
    const top = Math.max(gap, Math.min(anchorRect.top, window.innerHeight - height - gap));
    wrapper.style.top = `${String(top)}px`;
    wrapper.style.left = `${String(left)}px`;
  }, [anchor, children]);
  return (
    <div ref={wrapperRef} className="og-menu__submenu">
      {children}
    </div>
  );
}

/**
 * Dropdown menu surface with `role="menu"`, roving focus, Escape handling and
 * one level of accessible submenus. Unavailable items remain focusable so
 * keyboard users can hear that they are unavailable; activation is a guarded
 * no-op and the visible state marker says so. No placeholder dialog is opened.
 */
function menuItemClass(unavailable: boolean): string {
  return unavailable ? "og-menu__item og-menu__item--unavailable" : "og-menu__item";
}

function menuItemAriaLabel(item: MenuItemModel): string | undefined {
  if (!item.unavailable) {
    return undefined;
  }
  const shortcut = item.shortcut === null ? "" : ` ${item.shortcut}`;
  return `${item.label}${shortcut}, unavailable`;
}

function availabilityOf(unavailable: boolean): "unavailable" | "available" {
  return unavailable ? "unavailable" : "available";
}

function submenuMarker(hasSubmenu: boolean): "true" | undefined {
  return hasSubmenu ? "true" : undefined;
}

type SubmenuAttributes =
  | {
      readonly "aria-haspopup": "menu";
      readonly "aria-expanded": boolean;
      readonly "aria-controls": string | undefined;
    }
  | Record<string, never>;

function submenuAttributes(
  hasSubmenu: boolean,
  expanded: boolean,
  submenuId: string,
): SubmenuAttributes {
  if (!hasSubmenu) {
    return {};
  }
  return {
    "aria-haspopup": "menu",
    "aria-expanded": expanded,
    "aria-controls": expanded ? submenuId : undefined,
  };
}

function menuItemKeyDown(
  event: KeyboardEvent<HTMLButtonElement>,
  itemId: string,
  hasSubmenu: boolean,
  setSubmenu: (value: string | null) => void,
): void {
  if (!hasSubmenu) {
    return;
  }
  if (event.key === "ArrowRight" || event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    setSubmenu(itemId);
    return;
  }
  if (event.key === "ArrowLeft") {
    event.stopPropagation();
    setSubmenu(null);
  }
}

function menuItemClick(
  unavailable: boolean,
  hasSubmenu: boolean,
  itemId: string,
  onSelect: (itemId: string) => void,
  setSubmenu: (value: string | null) => void,
): void {
  if (unavailable) {
    return;
  }
  if (hasSubmenu) {
    setSubmenu(itemId);
    return;
  }
  onSelect(itemId);
}

export function MenuSurface({
  id,
  label,
  items,
  onSelect,
  onClose,
  onDismiss,
}: MenuSurfaceProps): JSX.Element {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [openSubmenu, setOpenSubmenu] = useState<string | null>(null);

  useEffect(() => {
    itemRefs.current[0]?.focus();
  }, [items]);

  useEffect(() => {
    setOpenSubmenu(null);
  }, [items]);

  const focusItem = (index: number): void => {
    const count = items.length;
    if (count === 0) return;
    const nextIndex = ((index % count) + count) % count;
    setActiveIndex(nextIndex);
    itemRefs.current[nextIndex]?.focus();
  };

  const keyHandlers: Readonly<Record<string, (event: KeyboardEvent<HTMLDivElement>) => void>> = {
    ArrowDown: (event) => {
      event.preventDefault();
      event.stopPropagation();
      focusItem(activeIndex + 1);
    },
    ArrowUp: (event) => {
      event.preventDefault();
      event.stopPropagation();
      focusItem(activeIndex - 1);
    },
    Home: (event) => {
      event.preventDefault();
      event.stopPropagation();
      focusItem(0);
    },
    End: (event) => {
      event.preventDefault();
      event.stopPropagation();
      focusItem(items.length - 1);
    },
    ArrowLeft: (event) => {
      if (onDismiss === undefined && openSubmenu === null) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (onDismiss !== undefined) {
        onDismiss();
        return;
      }
      setOpenSubmenu(null);
    },
    ArrowRight: (event) => {
      if (onDismiss === undefined) {
        return;
      }
      // A nested menu has no deeper level, so Right must not bubble to the
      // menubar and switch to the next top-level menu.
      event.preventDefault();
      event.stopPropagation();
    },
    Escape: (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    },
    Tab: () => {
      onClose();
    },
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const handler = keyHandlers[event.key];
    handler?.(event);
  };

  return (
    <div className="og-menu" id={id} role="menu" aria-label={label} onKeyDown={handleKeyDown}>
      {items.map((item, index) => {
        const children = item.items ?? [];
        const hasSubmenu = children.length > 0;
        const expanded = hasSubmenu && openSubmenu === item.id;
        const submenuId = `${id}-${item.id}`;
        return (
          <div key={item.id} className="og-menu__entry">
            <button
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              type="button"
              role="menuitem"
              className={menuItemClass(item.unavailable)}
              tabIndex={index === activeIndex ? 0 : -1}
              aria-disabled={item.unavailable}
              aria-label={menuItemAriaLabel(item)}
              {...submenuAttributes(hasSubmenu, expanded, submenuId)}
              data-availability={availabilityOf(item.unavailable)}
              data-submenu={submenuMarker(hasSubmenu)}
              title={item.reason ?? undefined}
              onFocus={() => {
                setActiveIndex(index);
              }}
              onMouseEnter={() => {
                if (hasSubmenu) setOpenSubmenu(item.id);
              }}
              onKeyDown={(event) => {
                menuItemKeyDown(event, item.id, hasSubmenu, setOpenSubmenu);
              }}
              onClick={() => {
                menuItemClick(item.unavailable, hasSubmenu, item.id, onSelect, setOpenSubmenu);
              }}
            >
              <span className="og-menu__item-label">{item.label}</span>
              {item.shortcut !== null && (
                <span className="og-menu__shortcut" aria-hidden="true">
                  {" "}
                  {item.shortcut}{" "}
                </span>
              )}
              {hasSubmenu && (
                <span className="og-menu__submenu-marker" aria-hidden="true">
                  {" "}
                  ▸
                </span>
              )}
              {item.unavailable && <span className="og-menu__state"> Unavailable</span>}
            </button>
            {expanded && (
              <SubmenuFlyout anchor={itemRefs.current[index] ?? null}>
                <MenuSurface
                  id={submenuId}
                  label={item.label}
                  items={children}
                  onSelect={onSelect}
                  onClose={onClose}
                  onDismiss={() => {
                    setOpenSubmenu(null);
                    itemRefs.current[index]?.focus();
                  }}
                />
              </SubmenuFlyout>
            )}
          </div>
        );
      })}
    </div>
  );
}
