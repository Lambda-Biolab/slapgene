/**
 * VF06C compact Fragment-step primer-workbench reveal.
 *
 * At the compact 960x640 single-column layout the primer workbench sits below
 * the source map and the active row editor. This control gives the active
 * task context one explicit, keyboard-native action that scrolls the one body
 * surface to the workbench and moves focus to a real visible control in it.
 * Its Back control restores the previous body scroll position and returns
 * focus to the reveal button, so the action is a round trip and never a scroll
 * trap or a nested scroller.
 */
import { useEffect, useRef, useState, type JSX } from "react";

const WORKBENCH_SELECTOR = '[data-testid="assembly-quad-fragments-schematic"]';
const INTERACTIVE_SELECTOR = [
  'input:not([type="hidden"]):not([disabled])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "button:not([disabled])",
  "summary",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function scrollContainerFor(node: HTMLElement | null): HTMLElement | null {
  if (node === null) return null;
  const body = node.closest<HTMLElement>(".modal__body");
  if (body === null) return null;
  const style = getComputedStyle(body);
  return style.overflowY === "auto" || style.overflowY === "scroll" ? body : null;
}

function isVisibleControl(element: HTMLElement): boolean {
  if (element.closest(".visually-hidden") !== null) return false;
  const style = getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * The first real visible control in the workbench, preferring the forward
 * primer's editable field so a designed pair lands directly on its first row.
 * A pending workbench with no editable row falls back to its first disclosure
 * summary, then to the focusable quadrant cell itself.
 */
function firstWorkbenchControl(cell: HTMLElement): HTMLElement | null {
  const controls = [...cell.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)].filter(
    isVisibleControl,
  );
  const inPrimerRow = (element: HTMLElement): boolean =>
    element.closest<HTMLElement>('[data-testid^="assembly-row-primers-"]') !== null;
  const preferred =
    controls.find((element) => element.getAttribute("data-testid") === "assembly-primer-name-0") ??
    controls.find(
      (element) =>
        inPrimerRow(element) && (element.tagName === "INPUT" || element.tagName === "TEXTAREA"),
    ) ??
    controls.find(inPrimerRow) ??
    controls.find((element) => element.tagName !== "SUMMARY") ??
    controls[0];
  return preferred ?? null;
}

/** Scroll the single body surface so the workbench sits below the sticky tabs. */
function scrollCellToTop(cell: HTMLElement, scroller: HTMLElement | null): void {
  if (scroller === null) {
    cell.scrollIntoView({ block: "nearest" });
    return;
  }
  const dialog = cell.closest<HTMLElement>(".assembly-modal");
  const tabs = dialog?.querySelector<HTMLElement>(".assembly-wizard__tabs") ?? null;
  const scrollerRect = scroller.getBoundingClientRect();
  const stickyBottom = tabs?.getBoundingClientRect().bottom ?? scrollerRect.top;
  const inset = Math.max(0, stickyBottom - scrollerRect.top) + 6;
  const delta = cell.getBoundingClientRect().top - (scrollerRect.top + inset);
  scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
}

function revealWorkbenchFrom(opener: HTMLElement | null): void {
  const root = opener?.closest<HTMLElement>(".assembly-modal") ?? document;
  const cell = root.querySelector<HTMLElement>(WORKBENCH_SELECTOR);
  if (cell === null) return;
  scrollCellToTop(cell, scrollContainerFor(cell));
  const target = firstWorkbenchControl(cell) ?? cell;
  target.focus({ preventScroll: true });
}

function restoreWorkbenchContext(opener: HTMLElement | null, restoreScrollTop: number): void {
  const scroller = scrollContainerFor(opener);
  if (scroller !== null) scroller.scrollTop = restoreScrollTop;
  opener?.focus({ preventScroll: true });
}

interface PrimerWorkbenchRevealState {
  readonly revealed: boolean;
  readonly reveal: (opener: HTMLElement | null) => void;
  readonly back: () => void;
}

/**
 * Own the compact reveal/return state for one Fragment step panel.
 *
 * The effect runs after the reveal or Back control has committed its DOM, so
 * the scroll target and focus match the visible layout; nothing here changes
 * selection, the plan, the primed outcome or any document.
 */
export function usePrimerWorkbenchReveal(active: boolean): PrimerWorkbenchRevealState {
  const [revealed, setRevealed] = useState(false);
  const openerRef = useRef<HTMLElement | null>(null);
  const restoreScrollRef = useRef(0);
  const pendingRef = useRef<"reveal" | "back" | null>(null);

  useEffect(() => {
    const action = pendingRef.current;
    if (action === null) return;
    pendingRef.current = null;
    if (action === "reveal") {
      revealWorkbenchFrom(openerRef.current);
      return;
    }
    restoreWorkbenchContext(openerRef.current, restoreScrollRef.current);
  }, [revealed]);

  useEffect(() => {
    if (!active && revealed) {
      pendingRef.current = null;
      setRevealed(false);
    }
  }, [active, revealed]);

  const reveal = (opener: HTMLElement | null): void => {
    if (!active) return;
    if (opener !== null) openerRef.current = opener;
    const root = opener?.closest<HTMLElement>(".assembly-modal") ?? document;
    const cell = root.querySelector<HTMLElement>(WORKBENCH_SELECTOR);
    const scroller = scrollContainerFor(cell);
    if (scroller !== null) restoreScrollRef.current = scroller.scrollTop;
    if (revealed) {
      revealWorkbenchFrom(openerRef.current);
      return;
    }
    pendingRef.current = "reveal";
    setRevealed(true);
  };

  const back = (): void => {
    if (!revealed) return;
    pendingRef.current = "back";
    setRevealed(false);
  };

  return { revealed, reveal, back };
}

/** The compact contextual launcher from the active Fragment task to its workbench. */
export function PrimerWorkbenchRevealButton({
  onReveal,
}: {
  readonly onReveal: (opener: HTMLElement | null) => void;
}): JSX.Element {
  return (
    <div className="primer-workbench-reveal" data-testid="assembly-primer-workbench-reveal-bar">
      <span className="primer-workbench-reveal__context">Primer workbench</span>
      <button
        type="button"
        className="link-button primer-workbench-reveal__button"
        data-testid="assembly-primer-workbench-reveal"
        onClick={(event) => {
          onReveal(event.currentTarget);
        }}
      >
        Jump to primer workbench
      </button>
    </div>
  );
}

/** The return action inside the revealed workbench; restores context focus and scroll. */
export function PrimerWorkbenchRevealBack({
  onBack,
}: {
  readonly onBack: () => void;
}): JSX.Element {
  return (
    <div className="primer-workbench-back">
      <button
        type="button"
        className="link-button primer-workbench-back__button"
        data-testid="assembly-primer-workbench-back"
        onClick={onBack}
      >
        Back to fragment settings
      </button>
    </div>
  );
}
