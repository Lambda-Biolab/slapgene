/**
 * Compact measurement helper for the CU11 capture harness.
 *
 * One page-evaluable installer owns the shared DOM geometry, clipping,
 * scroll-owner and snapshot/restore logic. Control fit, contrast probing,
 * scroll-outline logging and restoration call that same helper. Controls are
 * measured without scrolling; only a contrast probe may temporarily scroll
 * user-scrollable ancestors, and the common wrapper restores offsets and focus
 * in finally.
 */
import type { Locator, Page } from "@playwright/test";

export type ElementKind =
  | "document"
  | "modal-body"
  | "quadrant"
  | "dialog"
  | "ove-content"
  | "other";
export type ControlState = "visible" | "reachable" | "clipped" | "unavailable";

export interface BlockerFact {
  readonly kind: "viewport" | "ancestor" | "own-overflow" | "occlusion" | "unavailable";
  readonly identity: string;
  readonly reason: string;
  readonly overflowX?: string;
  readonly overflowY?: string;
  readonly cut?: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
}
export interface ScrollOwnerFact {
  readonly identity: string;
  readonly kind: ElementKind;
  readonly ove: boolean;
  readonly userScrollable: { readonly x: boolean; readonly y: boolean };
  readonly hiddenOverflow: { readonly x: boolean; readonly y: boolean };
  readonly effective: boolean;
  readonly offset: { readonly x: number; readonly y: number };
  readonly max: { readonly x: number; readonly y: number };
}
export interface NestedScrollportFact {
  readonly outer: string;
  readonly inner: string;
  readonly axes: readonly ("x" | "y")[];
  readonly ove: boolean;
}
export interface ControlFitFacts {
  readonly label: string;
  readonly state: ControlState;
  readonly blockers: readonly BlockerFact[];
  readonly scrollOwners: readonly ScrollOwnerFact[];
  readonly nestedUi: readonly NestedScrollportFact[];
  readonly nestedOve: readonly NestedScrollportFact[];
}
export interface ScrollSnapshotSummary {
  readonly key: string;
  readonly entries: readonly {
    readonly identity: string;
    readonly kind: ElementKind;
    readonly ove: boolean;
    readonly offset: { readonly x: number; readonly y: number };
    readonly max: { readonly x: number; readonly y: number };
  }[];
  readonly activeElement: string | null;
}
export interface ScrollRestorationSummary {
  readonly matches: boolean;
  readonly mismatches: readonly {
    readonly identity: string;
    readonly expected: { readonly x: number; readonly y: number };
    readonly actual: { readonly x: number; readonly y: number };
  }[];
  readonly focusPreserved: boolean;
  readonly expectedFocus: string | null;
  readonly actualFocus: string | null;
}
export interface ScrollOutline {
  readonly document: ScrollOwnerFact;
  readonly containers: readonly ScrollOwnerFact[];
  readonly nestedUi: readonly NestedScrollportFact[];
  readonly nestedOve: readonly NestedScrollportFact[];
}
export interface PreservedScrollResult<T> {
  readonly value: T;
  readonly initial: ScrollSnapshotSummary;
  readonly restoration: ScrollRestorationSummary;
}

/* eslint-disable complexity, project/cognitive-complexity -- one self-contained browser helper */
function installMeasurementInPage(): void {
  const host = window as unknown as { __cu11Measure?: unknown };
  if (host.__cu11Measure !== undefined) return;
  type Box = { l: number; t: number; r: number; b: number };
  type Metrics = {
    ox: string;
    oy: string;
    ux: boolean;
    uy: boolean;
    hx: boolean;
    hy: boolean;
    eff: boolean;
    x: number;
    y: number;
    mx: number;
    my: number;
  };
  type Clip = { el: Element | null; clip: Box; m: Metrics };
  type Chain = { el: Element; fact: ScrollOwnerFact; m: Metrics };

  const rnd = (v: number): number => Math.round(v * 10) / 10;
  const isDoc = (el: Element): boolean =>
    el === document.scrollingElement || el === document.documentElement || el === document.body;
  const id = (el: Element): string => {
    if (isDoc(el)) return "document";
    const testId = el.getAttribute("data-testid");
    const cls = el.classList[0] === undefined ? "" : `.${el.classList[0]}`;
    return `${el.tagName.toLowerCase()}${el.id === "" ? "" : `#${el.id}`}${testId === null ? cls : `[${testId}]`}`;
  };
  const isOve = (el: Element): boolean => {
    const name = typeof el.className === "string" ? el.className : "";
    return (
      /\bve(RowView|LinearView|RowItemWrapper|SequenceView|CircularView)\b/u.test(name) ||
      el.closest(
        ".static-map-preview__canvas, .static-sequence-preview__canvas, .ove-surface, .ove-surface__host",
      ) !== null ||
      el.matches("[data-testid^='ove-surface']")
    );
  };
  const kindOf = (el: Element): ElementKind => {
    if (isDoc(el)) return "document";
    if (el.matches(".modal__body")) return "modal-body";
    if (
      el.matches(
        ".assembly-quad__cell, [data-quadrant], [data-testid^='assembly-quad-'], [data-testid^='cloning-quad-']",
      )
    )
      return "quadrant";
    if (isOve(el)) return "ove-content";
    if (
      el.matches(
        ".assembly-modal, .modal, [role='dialog'], [data-testid='assembly-dialog'], [data-testid='cloning-dialog']",
      )
    )
      return "dialog";
    return "other";
  };
  const pageBox = (): Box => ({ l: 0, t: 0, r: window.innerWidth, b: window.innerHeight });
  const boxOf = (el: Element): Box => {
    if (isDoc(el)) return pageBox();
    const box = el.getBoundingClientRect();
    return { l: box.left, t: box.top, r: box.right, b: box.bottom };
  };
  const docOverflow = () => {
    const html = getComputedStyle(document.documentElement);
    const body = getComputedStyle(document.body);
    return {
      x: html.overflowX === "visible" ? body.overflowX : html.overflowX,
      y: html.overflowY === "visible" ? body.overflowY : html.overflowY,
    };
  };
  const metrics = (el: Element): Metrics => {
    const html = el as HTMLElement;
    const doc = isDoc(el);
    const style = getComputedStyle(el);
    const overflow = doc ? docOverflow() : { x: style.overflowX, y: style.overflowY };
    const scrolling = document.scrollingElement ?? document.documentElement;
    const cw = doc ? window.innerWidth : html.clientWidth;
    const ch = doc ? window.innerHeight : html.clientHeight;
    const sw = doc ? Math.max(scrolling.scrollWidth, document.body.scrollWidth) : html.scrollWidth;
    const sh = doc
      ? Math.max(scrolling.scrollHeight, document.body.scrollHeight)
      : html.scrollHeight;
    const mx = Math.max(0, sw - cw);
    const my = Math.max(0, sh - ch);
    const hx = overflow.x === "hidden" || overflow.x === "clip";
    const hy = overflow.y === "hidden" || overflow.y === "clip";
    const ux = (doc ? !hx : overflow.x === "auto" || overflow.x === "scroll") && mx > 1;
    const uy = (doc ? !hy : overflow.y === "auto" || overflow.y === "scroll") && my > 1;
    return {
      ox: overflow.x,
      oy: overflow.y,
      ux,
      uy,
      hx,
      hy,
      eff: ux || uy,
      x: doc ? window.scrollX : html.scrollLeft,
      y: doc ? window.scrollY : html.scrollTop,
      mx,
      my,
    };
  };
  const ownerFact = (el: Element): ScrollOwnerFact => {
    const m = metrics(el);
    return {
      identity: id(el),
      kind: kindOf(el),
      ove: isOve(el),
      userScrollable: { x: m.ux, y: m.uy },
      hiddenOverflow: { x: m.hx && m.mx > 1, y: m.hy && m.my > 1 },
      effective: m.eff,
      offset: { x: rnd(m.x), y: rnd(m.y) },
      max: { x: rnd(m.mx), y: rnd(m.my) },
    };
  };
  const clipsFor = (node: Element): Clip[] => {
    const entries: Clip[] = [];
    for (let p = node.parentElement; p !== null && !isDoc(p); p = p.parentElement) {
      const style = getComputedStyle(p);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const html = p as HTMLElement;
      const rect = p.getBoundingClientRect();
      const left = rect.left + html.clientLeft;
      const top = rect.top + html.clientTop;
      entries.push({
        el: p,
        clip: { l: left, t: top, r: left + html.clientWidth, b: top + html.clientHeight },
        m: metrics(p),
      });
    }
    entries.push({
      el: null,
      clip: pageBox(),
      m: metrics(document.scrollingElement ?? document.documentElement),
    });
    return entries;
  };
  const cutOf = (target: Box, clip: Box) => ({
    left: Math.max(0, clip.l - target.l),
    top: Math.max(0, clip.t - target.t),
    right: Math.max(0, target.r - clip.r),
    bottom: Math.max(0, target.b - clip.b),
  });
  const isCut = (cut: { left: number; top: number; right: number; bottom: number }): boolean =>
    cut.left > 0.5 || cut.top > 0.5 || cut.right > 0.5 || cut.bottom > 0.5;
  const fitAxis = (
    start: number,
    end: number,
    cStart: number,
    cEnd: number,
    can: boolean,
    current: number,
    max: number,
  ) => {
    if (start >= cStart - 0.5 && end <= cEnd + 0.5) return { ok: true, delta: 0 };
    if (end - start > cEnd - cStart + 0.5) return { ok: false, delta: 0 };
    const delta = start < cStart - 0.5 ? start - cStart : end - cEnd;
    return can && current + delta >= -0.5 && current + delta <= max + 0.5
      ? { ok: true, delta }
      : { ok: false, delta };
  };
  const planScroll = (rect: Box, entries: Clip[]) => {
    const sim = { ...rect };
    const planned = new Map<Element | null, { x: number; y: number }>();
    let blocked: BlockerFact | null = null;
    for (const entry of entries) {
      if (!isCut(cutOf(sim, entry.clip))) continue;
      const cur = planned.get(entry.el) ?? { x: entry.m.x, y: entry.m.y };
      const name = entry.el === null ? "viewport" : id(entry.el);
      const fail = (axis: "x" | "y", overflow: string): void => {
        blocked = {
          kind: entry.el === null ? "viewport" : "ancestor",
          identity: name,
          overflowX: entry.m.ox,
          overflowY: entry.m.oy,
          reason: `${name} (${overflow}) cannot reveal ${axis === "x" ? "horizontally" : "vertically"}`,
        };
      };
      const x = fitAxis(sim.l, sim.r, entry.clip.l, entry.clip.r, entry.m.ux, cur.x, entry.m.mx);
      if (!x.ok) {
        fail("x", entry.m.ox);
        break;
      }
      if (x.delta !== 0) {
        cur.x += x.delta;
        planned.set(entry.el, cur);
        sim.l -= x.delta;
        sim.r -= x.delta;
      }
      const y = fitAxis(sim.t, sim.b, entry.clip.t, entry.clip.b, entry.m.uy, cur.y, entry.m.my);
      if (!y.ok) {
        fail("y", entry.m.oy);
        break;
      }
      if (y.delta !== 0) {
        cur.y += y.delta;
        planned.set(entry.el, cur);
        sim.t -= y.delta;
        sim.b -= y.delta;
      }
    }
    return { ok: blocked === null, blocked, planned };
  };
  const applyPlan = (planned: Map<Element | null, { x: number; y: number }>): boolean => {
    let moved = false;
    for (const [el, pos] of planned) {
      const set = (axis: "x" | "y", value: number): void => {
        if (el === null) {
          const current = axis === "x" ? window.scrollX : window.scrollY;
          if (Math.abs(current - value) <= 0.5) return;
          window.scrollTo(
            axis === "x" ? rnd(value) : window.scrollX,
            axis === "y" ? rnd(value) : window.scrollY,
          );
        } else {
          const html = el as HTMLElement;
          const current = axis === "x" ? html.scrollLeft : html.scrollTop;
          if (Math.abs(current - value) <= 0.5) return;
          if (axis === "x") html.scrollLeft = rnd(value);
          else html.scrollTop = rnd(value);
        }
        moved = true;
      };
      set("x", pos.x);
      set("y", pos.y);
    }
    return moved;
  };
  const ownOverflow = (node: Element) => {
    const style = getComputedStyle(node);
    const clipsX =
      style.overflowX === "hidden" ||
      style.textOverflow === "ellipsis" ||
      style.whiteSpace === "nowrap";
    const clipsY = style.overflowY === "hidden";
    const overflowX = clipsX ? node.scrollWidth - node.clientWidth : 0;
    const overflowY = clipsY ? node.scrollHeight - node.clientHeight : 0;
    return { clipsX, clipsY, overflowX, overflowY, clipped: overflowX > 1 || overflowY > 0 };
  };
  const occlusionBlockers = (node: Element, rect: Box, entries: Clip[]): BlockerFact[] => {
    if (getComputedStyle(node).pointerEvents === "none") return [];
    const visible = { ...rect };
    for (const entry of entries) {
      visible.l = Math.max(visible.l, entry.clip.l);
      visible.t = Math.max(visible.t, entry.clip.t);
      visible.r = Math.min(visible.r, entry.clip.r);
      visible.b = Math.min(visible.b, entry.clip.b);
    }
    if (visible.r - visible.l <= 1 || visible.b - visible.t <= 1) return [];
    const w = visible.r - visible.l;
    const h = visible.b - visible.t;
    const points = [
      [(visible.l + visible.r) / 2, (visible.t + visible.b) / 2],
      [visible.l + w * 0.25, visible.t + h * 0.25],
      [visible.r - w * 0.25, visible.b - h * 0.25],
      [visible.r - w * 0.25, visible.t + h * 0.25],
      [visible.l + w * 0.25, visible.b - h * 0.25],
    ] as const;
    const blockers: BlockerFact[] = [];
    for (const [x, y] of points) {
      const top = document.elementsFromPoint(x, y).find((el) => !isDoc(el));
      if (top === undefined || top === node || node.contains(top) || top.contains(node)) continue;
      const blockerId = id(top);
      if (blockers.some((entry) => entry.identity === blockerId)) continue;
      blockers.push({
        kind: "occlusion",
        identity: blockerId,
        reason: `occluded by ${blockerId} (${getComputedStyle(top).position})`,
      });
    }
    return blockers;
  };
  const scrollChain = (node: Element): Chain[] => {
    const chain: Chain[] = [];
    for (let p = node.parentElement; p !== null && !isDoc(p); p = p.parentElement) {
      const m = metrics(p);
      if (m.ox === "visible" && m.oy === "visible" && Math.abs(m.x) < 0.5 && Math.abs(m.y) < 0.5)
        continue;
      chain.push({ el: p, fact: ownerFact(p), m });
    }
    const docEl = document.scrollingElement ?? document.documentElement;
    chain.push({ el: document.documentElement, fact: ownerFact(docEl), m: metrics(docEl) });
    return chain;
  };
  const nestedPorts = (chain: Chain[]) => {
    const ui: NestedScrollportFact[] = [];
    const ove: NestedScrollportFact[] = [];
    const intersects = (a: Element, b: Element): boolean => {
      const left = boxOf(a);
      const right = boxOf(b);
      return left.r > right.l && right.r > left.l && left.b > right.t && right.b > left.t;
    };
    const can = (entry: Chain, axis: "x" | "y"): boolean =>
      axis === "x"
        ? entry.fact.userScrollable.x || entry.fact.hiddenOverflow.x
        : entry.fact.userScrollable.y || entry.fact.hiddenOverflow.y;
    for (let i = 0; i < chain.length; i += 1) {
      for (let j = i + 1; j < chain.length; j += 1) {
        const a = chain[i]!;
        const b = chain[j]!;
        const outer = a.el.contains(b.el) ? a : b.el.contains(a.el) ? b : null;
        const inner = outer === a ? b : outer === b ? a : null;
        if (outer === null || inner === null || !intersects(outer.el, inner.el)) continue;
        const axes: ("x" | "y")[] = [];
        if (can(outer, "x") && can(inner, "x")) axes.push("x");
        if (can(outer, "y") && can(inner, "y")) axes.push("y");
        if (axes.length === 0) continue;
        const hasOve = outer.fact.ove || inner.fact.ove;
        (hasOve ? ove : ui).push({
          outer: outer.fact.identity,
          inner: inner.fact.identity,
          axes,
          ove: hasOve,
        });
      }
    }
    return { ui, ove };
  };
  const analyze = (node: Element) => {
    const rect = boxOf(node);
    const style = getComputedStyle(node);
    const rendered =
      node.isConnected &&
      rect.r - rect.l > 0 &&
      rect.b - rect.t > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      style.visibility !== "collapse" &&
      Number(style.opacity) > 0.01;
    const chain = scrollChain(node);
    const nested = nestedPorts(chain);
    const scrollOwners = chain.map((entry) => entry.fact);
    const own = rendered
      ? ownOverflow(node)
      : { clipsX: false, clipsY: false, overflowX: 0, overflowY: 0, clipped: false };
    const entries = rendered ? clipsFor(node) : [];
    const clipped = entries.filter((entry) => isCut(cutOf(rect, entry.clip)));
    const plan = planScroll(rect, entries);
    const occlusion =
      rendered && clipped.length === 0 ? occlusionBlockers(node, rect, entries) : [];
    let state: ControlState;
    let blockers: BlockerFact[];
    if (!rendered) {
      state = "unavailable";
      blockers = [
        {
          kind: "unavailable",
          identity: id(node),
          reason: "control is detached, hidden or zero-sized",
        },
      ];
    } else if (own.clipped) {
      state = "clipped";
      blockers = [
        {
          kind: "own-overflow",
          identity: id(node),
          reason: `own content overflow x=${String(own.overflowX)}, y=${String(own.overflowY)}`,
        },
      ];
    } else if (clipped.length > 0) {
      if (plan.ok) {
        state = "reachable";
        blockers = [];
      } else {
        const fail = plan.blocked ?? {
          kind: "ancestor" as const,
          identity: "unknown",
          overflowX: "unknown",
          overflowY: "unknown",
          reason: "clipped by an ancestor clip rect",
        };
        const first = clipped[0];
        const cut = first === undefined ? undefined : cutOf(rect, first.clip);
        state = "clipped";
        blockers = [
          {
            kind: fail.kind,
            identity: fail.identity,
            overflowX: fail.overflowX,
            overflowY: fail.overflowY,
            reason: fail.reason,
            ...(cut === undefined
              ? {}
              : {
                  cut: {
                    left: rnd(cut.left),
                    top: rnd(cut.top),
                    right: rnd(cut.right),
                    bottom: rnd(cut.bottom),
                  },
                }),
          },
        ];
      }
    } else if (occlusion.length > 0) {
      state = "clipped";
      blockers = occlusion;
    } else {
      state = "visible";
      blockers = [];
    }
    return {
      state,
      blockers,
      scrollOwners,
      nestedUi: nested.ui,
      nestedOve: nested.ove,
      rendered,
      clipped,
      plan,
      occlusion,
      own,
    };
  };
  const measureControl = (node: Element, label: string): ControlFitFacts => {
    const result = analyze(node);
    return {
      label,
      state: result.state,
      blockers: result.blockers,
      scrollOwners: result.scrollOwners,
      nestedUi: result.nestedUi,
      nestedOve: result.nestedOve,
    };
  };
  const prepareSample = (node: Element) => {
    const sampleVisible = (result: ReturnType<typeof analyze>): boolean =>
      result.rendered && result.clipped.length === 0 && result.occlusion.length === 0;
    const first = analyze(node);
    if (sampleVisible(first)) {
      return {
        fullyVisible: true,
        reveal: { attempted: false, scrolled: false, allowed: true, reason: null },
      };
    }
    if (!first.rendered || first.clipped.length === 0 || !first.plan.ok) {
      return {
        fullyVisible: false,
        reveal: {
          attempted: true,
          scrolled: false,
          allowed: false,
          reason: first.blockers[0]?.reason ?? "clipped by a non-user-scrollable boundary",
        },
      };
    }
    const scrolled = applyPlan(first.plan.planned);
    const after = analyze(node);
    const visible = sampleVisible(after);
    return {
      fullyVisible: visible,
      reveal: {
        attempted: true,
        scrolled,
        allowed: true,
        reason: visible ? null : (after.blockers[0]?.reason ?? "reveal incomplete"),
      },
    };
  };
  const snapshots = new Map<
    string,
    {
      items: { el: HTMLElement; x: number; y: number }[];
      active: Element | null;
      wx: number;
      wy: number;
    }
  >();
  const scrollItems = (within: string | null): { el: HTMLElement; m: Metrics }[] => {
    const scope =
      within === null || within.trim() === ""
        ? document.body
        : (document.querySelector(within) ?? document.body);
    const result: { el: HTMLElement; m: Metrics }[] = [];
    for (const el of document.querySelectorAll("*")) {
      if (!(el instanceof HTMLElement) || isDoc(el)) continue;
      if (
        within !== null &&
        !(scope === document.body || el === scope || scope.contains(el) || el.contains(scope))
      )
        continue;
      const m = metrics(el);
      if (
        !(
          m.ux ||
          m.uy ||
          (m.hx && m.mx > 1) ||
          (m.hy && m.my > 1) ||
          Math.abs(m.x) > 0.5 ||
          Math.abs(m.y) > 0.5
        )
      )
        continue;
      result.push({ el, m });
    }
    return result;
  };
  const snapshot = (key: string): ScrollSnapshotSummary => {
    const items = scrollItems(null).map(({ el }) => ({ el, x: el.scrollLeft, y: el.scrollTop }));
    const active = document.activeElement;
    snapshots.set(key, { items, active, wx: window.scrollX, wy: window.scrollY });
    const docEl = document.scrollingElement ?? document.documentElement;
    return {
      key,
      entries: [
        {
          identity: "document",
          kind: "document" as const,
          ove: false,
          offset: { x: rnd(window.scrollX), y: rnd(window.scrollY) },
          max: ownerFact(docEl).max,
        },
        ...items.map(({ el }) => {
          const fact = ownerFact(el);
          return {
            identity: fact.identity,
            kind: fact.kind,
            ove: fact.ove,
            offset: { x: rnd(el.scrollLeft), y: rnd(el.scrollTop) },
            max: fact.max,
          };
        }),
      ].filter(
        (e) =>
          Math.abs(e.offset.x) > 0.5 || Math.abs(e.offset.y) > 0.5 || e.max.x > 1 || e.max.y > 1,
      ),
      activeElement: active === null ? null : id(active),
    };
  };
  const verify = (key: string): ScrollRestorationSummary => {
    const record = snapshots.get(key);
    const active = document.activeElement;
    if (record === undefined) {
      return {
        matches: false,
        mismatches: [],
        focusPreserved: false,
        expectedFocus: null,
        actualFocus: active === null ? null : id(active),
      };
    }
    const mismatches = record.items
      .map((item) => ({
        identity: id(item.el),
        expected: { x: rnd(item.x), y: rnd(item.y) },
        actual: { x: rnd(item.el.scrollLeft), y: rnd(item.el.scrollTop) },
      }))
      .filter(
        (e) =>
          Math.abs(e.expected.x - e.actual.x) > 0.5 || Math.abs(e.expected.y - e.actual.y) > 0.5,
      );
    const windowMatches =
      Math.abs(window.scrollX - record.wx) <= 0.5 && Math.abs(window.scrollY - record.wy) <= 0.5;
    return {
      matches: mismatches.length === 0 && windowMatches,
      mismatches,
      focusPreserved: document.activeElement === record.active,
      expectedFocus: record.active === null ? null : id(record.active),
      actualFocus: active === null ? null : id(active),
    };
  };
  const restore = (key: string): ScrollRestorationSummary => {
    const record = snapshots.get(key);
    if (record === undefined) return verify(key);
    for (const item of record.items) {
      try {
        if (Math.abs(item.el.scrollLeft - item.x) > 0.5) item.el.scrollLeft = item.x;
        if (Math.abs(item.el.scrollTop - item.y) > 0.5) item.el.scrollTop = item.y;
      } catch {
        // Detached elements cannot be restored; verification reports live mismatches.
      }
    }
    window.scrollTo(record.wx, record.wy);
    if (
      record.active !== null &&
      document.activeElement !== record.active &&
      record.active.isConnected
    ) {
      const focusable = record.active as unknown as { focus?: (options?: FocusOptions) => void };
      if (typeof focusable.focus === "function") focusable.focus({ preventScroll: true });
    }
    return verify(key);
  };
  const release = (key: string): void => {
    snapshots.delete(key);
  };
  const collectOutline = (within: string): ScrollOutline => {
    const docEl = document.scrollingElement ?? document.documentElement;
    const documentFact = ownerFact(docEl);
    const chain: Chain[] = [
      { el: document.documentElement, fact: documentFact, m: metrics(docEl) },
    ];
    const containers: ScrollOwnerFact[] = [];
    for (const { el, m } of scrollItems(within)) {
      const fact = ownerFact(el);
      containers.push(fact);
      chain.push({ el, fact, m });
    }
    const nested = nestedPorts(chain);
    return { document: documentFact, containers, nestedUi: nested.ui, nestedOve: nested.ove };
  };
  host.__cu11Measure = {
    measureControl,
    prepareSample,
    snapshot,
    verify,
    restore,
    release,
    collectOutline,
  };
}
/* eslint-enable complexity, project/cognitive-complexity */

interface MeasurementApi {
  measureControl(node: Element, label: string): ControlFitFacts;
  prepareSample(node: Element): {
    fullyVisible: boolean;
    reveal: { attempted: boolean; scrolled: boolean; allowed: boolean; reason: string | null };
  };
  snapshot(key: string): ScrollSnapshotSummary;
  verify(key: string): ScrollRestorationSummary;
  restore(key: string): ScrollRestorationSummary;
  release(key: string): void;
  collectOutline(within: string): ScrollOutline;
}

export async function ensureMeasurement(page: Page): Promise<void> {
  await page.evaluate(installMeasurementInPage);
}

export async function measureControlFit(
  page: Page,
  locator: Locator,
  label: string,
): Promise<ControlFitFacts> {
  await ensureMeasurement(page);
  return locator.evaluate(
    (node, targetLabel) =>
      (window as unknown as { __cu11Measure: MeasurementApi }).__cu11Measure.measureControl(
        node,
        targetLabel,
      ),
    label,
  );
}

async function callApi<T>(page: Page, method: keyof MeasurementApi, arg: unknown): Promise<T> {
  await ensureMeasurement(page);
  return page.evaluate(
    ({ name, value }) => {
      const api = (
        window as unknown as { __cu11Measure?: Record<string, (input: unknown) => unknown> }
      ).__cu11Measure;
      if (api === undefined) throw new Error("CU11 measurement helper is not installed");
      return api[name]!(value);
    },
    { name: method, value: arg },
  ) as Promise<T>;
}

export function collectScrollOutline(page: Page, within: string): Promise<ScrollOutline> {
  return callApi<ScrollOutline>(page, "collectOutline", within);
}
export function restoreScrollState(page: Page, key: string): Promise<ScrollRestorationSummary> {
  return callApi<ScrollRestorationSummary>(page, "restore", key);
}
export function verifyScrollState(page: Page, key: string): Promise<ScrollRestorationSummary> {
  return callApi<ScrollRestorationSummary>(page, "verify", key);
}
async function releaseScrollState(page: Page, key: string): Promise<void> {
  await callApi<undefined>(page, "release", key);
}

/** Common snapshot/restore wrapper: restore and focus verification run in finally. */
export async function withPreservedScroll<T>(
  page: Page,
  key: string,
  action: () => Promise<T>,
): Promise<PreservedScrollResult<T>> {
  const initial = await callApi<ScrollSnapshotSummary>(page, "snapshot", key);
  let value: T | undefined;
  let failed = false;
  let actionError: unknown;
  let restoration: ScrollRestorationSummary;
  try {
    try {
      value = await action();
    } catch (error) {
      failed = true;
      actionError = error;
    }
  } finally {
    try {
      restoration = await restoreScrollState(page, key);
    } finally {
      await releaseScrollState(page, key);
    }
  }
  if (!restoration!.matches || !restoration!.focusPreserved) {
    throw new Error(`CU11 scroll/focus restoration failed: ${JSON.stringify(restoration!)}`);
  }
  if (failed) throw actionError;
  return { value: value as T, initial, restoration: restoration! };
}
