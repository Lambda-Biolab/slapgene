/**
 * Modal dialog focus management shared by every renderer dialog.
 *
 * Each dialog is rendered as a sibling of the shell chrome while it is open.
 * This hook owns the behaviours the accessibility sweep asserts: initial focus
 * moves inside the dialog, pointer and focus changes cannot leave it, Tab and
 * Shift+Tab stay inside it, and Escape closes it and returns focus to the
 * control that opened it.
 *
 * The dialog section itself is a `tabIndex={-1}` fallback target so an empty
 * dialog still has a focusable container, but it is never a tab stop.
 *
 * The opener is captured on the first render, before the commit that makes the
 * workspace behind the dialog `inert`; capturing it in the effect would find
 * the body once inert has already blurred the control that opened the dialog.
 */
import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function visibleFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getClientRects().length > 0,
  );
}

export interface DialogFocusOptions {
  /** Element to focus on open; defaults to the first focusable control. */
  readonly initialFocus?: RefObject<HTMLElement | null>;
  /**
   * A dialog stacked above this one owns focus; this trap stays out of the
   * way. Defaults to true. Toggling back focuses this dialog's first control,
   * so the opener is only restored when the dialog itself unmounts.
   */
  readonly active?: boolean;
}

export function useDialogFocus(
  onClose: () => void,
  options: DialogFocusOptions = {},
): RefObject<HTMLElement> {
  const containerRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const active = options.active ?? true;

  if (
    openerRef.current === null &&
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement
  ) {
    openerRef.current = document.activeElement;
  }

  useEffect(() => {
    if (!active) return undefined;
    const container = containerRef.current;
    if (container === null) return undefined;

    const focusFirst = (): void => {
      (visibleFocusable(container)[0] ?? container).focus();
    };
    const initial = options.initialFocus?.current ?? visibleFocusable(container)[0] ?? container;
    initial.focus();

    const keepFocusInside = (): void => {
      const active = document.activeElement;
      if (active instanceof Node && container.contains(active)) return;
      focusFirst();
    };

    /** Close on Escape; reports whether the event was consumed. */
    const closeOnEscape = (event: KeyboardEvent): boolean => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
      return true;
    };

    /** Wrap Tab and Shift+Tab within the dialog's focusable controls. */
    const trapTab = (event: KeyboardEvent): void => {
      const controls = visibleFocusable(container);
      if (controls.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (first === undefined || last === undefined) return;
      const active = document.activeElement;
      const inside = active instanceof Node && container.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (closeOnEscape(event)) return;
      if (event.key !== "Tab") return;
      trapTab(event);
    };

    // A pointer click on the backdrop moves focus to the body, which would let
    // Shift+Tab or a later Escape escape the dialog. Keep focus inside, and
    // handle Escape at document level so it works even if focus was lost.
    const handlePointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && container.contains(event.target)) return;
      event.preventDefault();
      keepFocusInside();
    };
    const handleFocusIn = (event: FocusEvent): void => {
      if (event.target instanceof Node && container.contains(event.target)) return;
      keepFocusInside();
    };

    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [active, options.initialFocus]);

  // Restore the opener only when the dialog unmounts. A parked trap (a dialog
  // stacked above it) must leave focus with the top dialog, not pull it back.
  useEffect(() => {
    return () => {
      const opener = openerRef.current;
      if (opener !== null && opener.isConnected) opener.focus();
    };
  }, []);

  return containerRef;
}
