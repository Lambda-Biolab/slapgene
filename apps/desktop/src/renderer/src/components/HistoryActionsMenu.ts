/**
 * Standalone History Actions menu for reversible hide/show display state.
 *
 * Hide Selected Operation Plus Ancestors and Show Entire History are the only
 * items here. The component reports the current visible and hidden event
 * counts and forwards an enabled item to the injected host callback.
 */
import {
  createElement,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from "react";

import { historyActionItems, historyActionVisibility } from "../history-actions-model";
import type { HistoryActionsMenuProps } from "../history-view-contracts";

const NAVIGATION_KEYS: readonly string[] = ["ArrowDown", "ArrowUp", "Home", "End"];

interface MenuItemElement {
  readonly disabled: boolean;
  focus(): void;
}

interface MenuDocument {
  readonly activeElement: unknown;
}

interface MenuContainerElement {
  readonly ownerDocument: MenuDocument;
}

function enabledItems(elements: ReadonlyArray<MenuItemElement | null>): MenuItemElement[] {
  return elements.filter(
    (element): element is MenuItemElement => element !== null && !element.disabled,
  );
}

function nextEnabledIndex(
  key: string,
  enabled: readonly MenuItemElement[],
  current: number,
): number {
  if (key === "Home") return 0;
  if (key === "End") return enabled.length - 1;
  if (current < 0) return key === "ArrowUp" ? enabled.length - 1 : 0;
  return key === "ArrowUp"
    ? (current - 1 + enabled.length) % enabled.length
    : (current + 1) % enabled.length;
}

export function HistoryActionsMenu({
  context,
  onAction,
  onClose,
}: HistoryActionsMenuProps & {
  readonly onClose?: (reason: "escape" | "tab") => void;
}): ReactElement {
  const items = historyActionItems(context);
  const visibility = historyActionVisibility(context);
  const itemRefs = useRef<Array<MenuItemElement | null>>([]);
  const firstEnabledIndex = items.findIndex((item) => item.enabled);

  useEffect(() => {
    if (firstEnabledIndex < 0) return;
    itemRefs.current[firstEnabledIndex]?.focus();
  }, [firstEnabledIndex]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose?.("escape");
      return;
    }
    if (event.key === "Tab") {
      onClose?.("tab");
      return;
    }
    if (!NAVIGATION_KEYS.includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const enabled = enabledItems(itemRefs.current);
    if (enabled.length === 0) return;
    const container = event.currentTarget as unknown as MenuContainerElement;
    const current = enabled.findIndex(
      (element) => element === container.ownerDocument.activeElement,
    );
    enabled[nextEnabledIndex(event.key, enabled, current)]?.focus();
  };

  return createElement(
    "div",
    {
      className: "history-actions",
      role: "menu",
      "aria-label": "History Actions",
      "data-testid": "history-actions",
      "data-visible-events": String(visibility.visibleEventIds.length),
      "data-hidden-events": String(visibility.hiddenEventIds.length),
      onKeyDown: handleKeyDown,
    },
    items.map((item, index) =>
      createElement(
        "button",
        {
          key: item.id,
          ref: (element: unknown): void => {
            itemRefs.current[index] = element as MenuItemElement | null;
          },
          type: "button",
          role: "menuitem",
          tabIndex: -1,
          disabled: !item.enabled,
          "aria-disabled": item.enabled ? "false" : "true",
          title: item.reason ?? item.label,
          "data-testid": `history-action-${item.id}`,
          "data-action-id": item.id,
          onClick: (): void => {
            if (item.enabled) onAction?.(item);
          },
        },
        item.label,
      ),
    ),
  );
}
