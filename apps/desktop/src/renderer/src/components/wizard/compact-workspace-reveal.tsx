/**
 * VR03 compact workspace reveal for the Product joins and readiness summary.
 *
 * At the compact 960x640 one-column wizard the Product overview and readiness
 * sit below the stacked map and configuration. These controls are the
 * contextual one-action route from the pinned creation footer to those real
 * cells. They never render a second status or readiness decision: each scrolls
 * the single modal body surface to the existing cell and focuses a real control
 * in it. Back restores the prior body scroll position and returns focus to the
 * opener, matching the VF06C primer-workbench reveal pattern.
 */
import { useEffect, useRef, useState, type JSX } from "react";

const JOIN_CELL_SELECTOR = ".assembly-quad__cell--schematic";
const READINESS_CELL_SELECTOR = ".assembly-quad__cell--readiness";
const INTERACTIVE_SELECTOR = [
  'input:not([type="hidden"]):not([disabled])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "button:not([disabled])",
  "summary",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

type RevealTarget = "joins" | "readiness";

function scrollContainerFor(node: HTMLElement | null): HTMLElement | null {
  if (node === null) return null;
  // The footer opener is a sibling of the body, not inside it.
  const body =
    node.closest<HTMLElement>(".modal__body") ??
    node.closest<HTMLElement>(".assembly-modal")?.querySelector<HTMLElement>(".modal__body") ??
    null;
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

function testIdOf(element: HTMLElement): string {
  return element.getAttribute("data-testid") ?? "";
}

/** The first visible real control in the revealed cell, preferring its route. */
function firstRevealControl(cell: HTMLElement, target: RevealTarget): HTMLElement | null {
  const controls = [...cell.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)].filter(
    isVisibleControl,
  );
  if (target === "joins") {
    // Prefer the first overview row so the joins list's own control owns focus;
    // a marker or the first real disclosure is the fallback.
    return (
      controls.find((element) => testIdOf(element).endsWith("-junction-select-0")) ??
      controls.find((element) => testIdOf(element).includes("-schematic-join-")) ??
      controls.find((element) => element.tagName !== "SUMMARY") ??
      controls[0] ??
      null
    );
  }
  return (
    controls.find((element) => testIdOf(element).endsWith("-action")) ??
    controls.find((element) => element.tagName !== "SUMMARY") ??
    controls[0] ??
    null
  );
}

/** Scroll the single body surface so the cell sits below the sticky tabs. */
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

function revealCell(target: RevealTarget, opener: HTMLElement | null): void {
  const root = opener?.closest<HTMLElement>(".assembly-modal") ?? document;
  const cell = root.querySelector<HTMLElement>(
    target === "joins" ? JOIN_CELL_SELECTOR : READINESS_CELL_SELECTOR,
  );
  if (cell === null) return;
  scrollCellToTop(cell, scrollContainerFor(cell));
  const control = firstRevealControl(cell, target) ?? cell;
  control.focus({ preventScroll: true });
}

interface CompactWorkspaceRevealProps {
  /** Active step identity; a step change clears the transient reveal state. */
  readonly activeKey: string;
  /** Product adds the joins/reaction reveal ahead of the readiness route. */
  readonly showJoins: boolean;
  /** Prefix for `-compact-...` test ids; defaults to `assembly`. */
  readonly testIdPrefix?: string;
}

export function CompactWorkspaceReveal({
  activeKey,
  showJoins,
  testIdPrefix = "assembly",
}: CompactWorkspaceRevealProps): JSX.Element {
  const [revealed, setRevealed] = useState<RevealTarget | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const restoreScrollRef = useRef(0);
  const pendingRef = useRef<RevealTarget | "back" | null>(null);
  const lastKeyRef = useRef(activeKey);

  useEffect(() => {
    if (lastKeyRef.current === activeKey) return;
    lastKeyRef.current = activeKey;
    pendingRef.current = null;
    openerRef.current = null;
    restoreScrollRef.current = 0;
    setRevealed(null);
  }, [activeKey]);

  useEffect(() => {
    const pending = pendingRef.current;
    if (pending === null) return;
    pendingRef.current = null;
    if (pending === "back") {
      const scroller = scrollContainerFor(openerRef.current);
      if (scroller !== null) scroller.scrollTop = restoreScrollRef.current;
      openerRef.current?.focus({ preventScroll: true });
      return;
    }
    revealCell(pending, openerRef.current);
  }, [revealed]);

  const reveal = (target: RevealTarget, opener: HTMLElement | null): void => {
    const firstReveal = revealed === null || openerRef.current === null;
    if (opener !== null) openerRef.current = opener;
    if (firstReveal) {
      const scroller = scrollContainerFor(opener);
      restoreScrollRef.current = scroller?.scrollTop ?? 0;
    }
    if (revealed === target) {
      revealCell(target, openerRef.current);
      return;
    }
    pendingRef.current = target;
    setRevealed(target);
  };

  const back = (): void => {
    if (revealed === null) return;
    pendingRef.current = "back";
    setRevealed(null);
  };

  const backLabel = showJoins ? "Back to product settings" : "Back to step settings";

  return (
    <div className="compact-workspace-reveal" data-testid={`${testIdPrefix}-compact-reveal-bar`}>
      {showJoins && (
        <button
          type="button"
          className="link-button compact-workspace-reveal__button"
          data-testid={`${testIdPrefix}-compact-joins-reveal`}
          onClick={(event) => {
            reveal("joins", event.currentTarget);
          }}
        >
          Jump to reaction overview
        </button>
      )}
      <button
        type="button"
        className="link-button compact-workspace-reveal__button"
        data-testid={`${testIdPrefix}-compact-readiness-reveal`}
        onClick={(event) => {
          reveal("readiness", event.currentTarget);
        }}
      >
        Jump to readiness
      </button>
      {revealed !== null && (
        <button
          type="button"
          className="link-button compact-workspace-reveal__button"
          data-testid={`${testIdPrefix}-compact-reveal-back`}
          onClick={back}
        >
          {backLabel}
        </button>
      )}
    </div>
  );
}
