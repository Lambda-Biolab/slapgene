import { useCallback, useEffect, useRef, useState, type JSX, type KeyboardEvent } from "react";
import { MenuSurface, type MenuItemModel } from "@slapgene/ui";
import {
  isAvailableMenuItem,
  type MenuActionId,
  type MenuDefinition,
  type MenuId,
  type MenuItemDefinition,
} from "../menu-model";

function focusedMenuId(openMenu: MenuId | null, target: EventTarget | null): MenuId | null {
  const element = target instanceof HTMLElement ? target : null;
  return openMenu ?? (element?.dataset["menuTrigger"] as MenuId | undefined) ?? null;
}

/** The index one place left or right of the focused menu, wrapping the bar. */
function menuNeighbour(
  menus: readonly MenuDefinition[],
  focused: MenuId,
  delta: number,
): number | null {
  const currentIndex = menus.findIndex((menu) => menu.id === focused);
  if (currentIndex < 0) return null;
  return (currentIndex + delta + menus.length) % menus.length;
}

interface MenuBarProps {
  readonly menus: readonly MenuDefinition[];
  readonly onAction: (action: MenuActionId) => void;
  readonly onOpenChange?: (open: boolean) => void;
}

function toMenuItem(item: MenuItemDefinition): MenuItemModel {
  const shortcut = item.shortcut ?? null;
  if ("items" in item) {
    return {
      id: item.id,
      label: item.label,
      shortcut,
      unavailable: false,
      reason: null,
      items: item.items.map(toMenuItem),
    };
  }
  return isAvailableMenuItem(item)
    ? { id: item.id, label: item.label, shortcut, unavailable: false, reason: null }
    : { id: item.id, label: item.label, shortcut, unavailable: true, reason: item.reason };
}

function findMenuItem(
  items: readonly MenuItemDefinition[],
  id: string,
): MenuItemDefinition | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    if ("items" in item) {
      const found = findMenuItem(item.items, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/**
 * Ten-menu application bar. Every menu opens a real dropdown shell. Commands
 * the shell can perform today (view switching, Info panel) work; every other
 * command is focusable, visibly marked `Unavailable` and guarded against
 * activation, so no fake dialog or silent success exists.
 */
export function MenuBar({ menus, onAction, onOpenChange }: MenuBarProps): JSX.Element {
  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [rovingIndex, setRovingIndex] = useState(0);
  const setMenuOpen = useCallback(
    (menuId: MenuId | null): void => {
      setOpenMenu(menuId);
      onOpenChange?.(menuId !== null);
    },
    [onOpenChange],
  );
  const triggerRefs = useRef<Partial<Record<MenuId, HTMLButtonElement | null>>>({});
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openMenu === null) return undefined;
    const handlePointerDown = (event: PointerEvent): void => {
      const bar = barRef.current;
      if (bar === null) return;
      if (!(event.target instanceof Node) || !bar.contains(event.target)) {
        setMenuOpen(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [openMenu, setMenuOpen]);

  const focusTrigger = (index: number): void => {
    const menu = menus[index];
    if (menu === undefined) return;
    setRovingIndex(index);
    triggerRefs.current[menu.id]?.focus();
  };

  const handleBarKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const focused = focusedMenuId(openMenu, event.target);
    if (focused === null) return;
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextIndex = menuNeighbour(menus, focused, delta);
    if (nextIndex === null) return;
    event.preventDefault();
    if (openMenu === null) {
      focusTrigger(nextIndex);
      return;
    }
    const next = menus[nextIndex];
    if (next !== undefined) setMenuOpen(next.id);
  };

  const handleTriggerKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    menuId: MenuId,
    index: number,
  ): void => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setRovingIndex(index);
      setMenuOpen(menuId);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusTrigger(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusTrigger(menus.length - 1);
    } else if (event.key === "Escape" && openMenu !== null) {
      event.preventDefault();
      const current = openMenu;
      setMenuOpen(null);
      triggerRefs.current[current]?.focus();
    }
  };

  const closeMenu = (): void => {
    const current = openMenu;
    setMenuOpen(null);
    if (current !== null) triggerRefs.current[current]?.focus();
  };

  const selectItem = (itemId: string): void => {
    const current = openMenu;
    const menu: MenuDefinition | undefined = menus.find((candidate) => candidate.id === current);
    const item = menu === undefined ? undefined : findMenuItem(menu.items, itemId);
    if (item !== undefined && isAvailableMenuItem(item)) onAction(item.action);
    setMenuOpen(null);
    if (current !== null) triggerRefs.current[current]?.focus();
  };

  return (
    <div
      className="menubar"
      role="menubar"
      aria-label="Application menu"
      ref={barRef}
      onKeyDown={handleBarKeyDown}
    >
      <span className="menubar__brand" aria-hidden="true">
        SlapGene
      </span>
      {menus.map((menu, index) => {
        const open = openMenu === menu.id;
        return (
          <div className="menubar__menu" key={menu.id}>
            <button
              type="button"
              role="menuitem"
              id={`menu-trigger-${menu.id}`}
              ref={(element) => {
                triggerRefs.current[menu.id] = element;
              }}
              className={open ? "menubar__item menubar__item--open" : "menubar__item"}
              tabIndex={index === rovingIndex ? 0 : -1}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-controls={open ? `menu-${menu.id}` : undefined}
              data-menu-trigger={menu.id}
              onFocus={() => {
                setRovingIndex(index);
              }}
              onClick={() => {
                setRovingIndex(index);
                setMenuOpen(open ? null : menu.id);
              }}
              onKeyDown={(event) => {
                handleTriggerKeyDown(event, menu.id, index);
              }}
            >
              {menu.label}
            </button>
            {open && (
              <MenuSurface
                id={`menu-${menu.id}`}
                label={`${menu.label} menu`}
                items={menu.items.map(toMenuItem)}
                onSelect={selectItem}
                onClose={closeMenu}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
