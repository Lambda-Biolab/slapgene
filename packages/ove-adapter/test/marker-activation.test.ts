import { describe, expect, it, vi } from "vitest";

import { activateMarkerLayers, attachMarkerActivation } from "../src/marker-activation.js";

/**
 * The class prefix the production stylesheet selects on
 * (`apps/desktop/src/renderer/src/components/static-map-marker-activation.css`).
 * Pinned here as the public shape, not imported, because only this module may
 * own the exact token.
 */
const TOKEN_SHAPE = /^og-map-marker--[0-9a-f]{8}-\d+$/u;

const TOKEN_OF = (layer: Readonly<Record<string, unknown>>): string => {
  const className = typeof layer["className"] === "string" ? layer["className"] : "";
  const token = className.split(" ").find((entry) => entry.startsWith("og-map-marker--"));
  if (token === undefined) throw new Error("no marker token on layer");
  return token;
};

/** A minimal DOM node for identity resolution: class list + parent chain. */
interface FakeNode {
  readonly classList: Set<string>;
  readonly parentElement: FakeNode | null;
}

function node(classes: readonly string[], parent: FakeNode | null = null): FakeNode {
  return { classList: new Set(classes), parentElement: parent };
}

interface FakeClick {
  readonly button: number;
  readonly target: unknown;
  readonly preventDefault: () => void;
  readonly stopPropagation: () => void;
}

/** One bound activation boundary a test can drive synchronously. */
function activationHarness(): {
  readonly boundary: HTMLElement;
  readonly activated: string[];
  click(
    target: unknown,
    button?: number,
  ): {
    readonly prevented: boolean;
    readonly stopped: boolean;
  };
  readonly captureFlags: boolean[];
  readonly removed: number;
} {
  const listeners: ((event: FakeClick) => void)[] = [];
  const captureFlags: boolean[] = [];
  const activated: string[] = [];
  let removed = 0;
  const boundary = {
    addEventListener: (type: string, listener: (event: FakeClick) => void, capture: boolean) => {
      expect(type).toBe("click");
      captureFlags.push(capture);
      listeners.push(listener);
    },
    removeEventListener: (type: string, listener: (event: FakeClick) => void, capture: boolean) => {
      expect(type).toBe("click");
      expect(capture).toBe(true);
      const index = listeners.indexOf(listener);
      if (index < 0) return;
      listeners.splice(index, 1);
      removed += 1;
    },
  } as unknown as HTMLElement;
  return {
    boundary,
    activated,
    captureFlags,
    click(target, button = 0) {
      const event = {
        button,
        target,
        prevented: false,
        stopped: false,
        preventDefault: () => {
          event.prevented = true;
        },
        stopPropagation: () => {
          event.stopped = true;
        },
      };
      for (const listener of [...listeners]) listener(event);
      return event;
    },
    get removed() {
      return removed;
    },
  };
}

describe("marker token assignment", () => {
  it("appends one distinct opaque token per identified layer, scoped and positional", () => {
    const first = { start: 10, end: 10, className: "gibson-preview--junction" };
    const second = { start: 20, end: 20, className: "" };
    const { layers, lookup } = activateMarkerLayers(
      [
        { id: "junction-0", layer: first },
        { id: "junction-1", layer: second },
      ],
      "preview:mount-a",
    );

    const firstClass = String(layers[0]?.["className"]);
    const secondClass = String(layers[1]?.["className"]);
    const firstToken = TOKEN_OF(layers[0] ?? {});
    const secondToken = TOKEN_OF(layers[1] ?? {});

    expect(firstClass.startsWith("gibson-preview--junction ")).toBe(true);
    expect(firstToken).toMatch(TOKEN_SHAPE);
    expect(secondToken).toMatch(TOKEN_SHAPE);
    expect(secondClass).toBe(secondToken);
    expect(firstToken).not.toBe(secondToken);
    expect(firstToken).not.toContain("junction-0");
    expect(firstToken).not.toContain("mount-a");
    expect(lookup.get(firstToken)).toBe("junction-0");
    expect(lookup.get(secondToken)).toBe("junction-1");
    expect(lookup.size).toBe(2);
  });

  it("mints a different token when a new candidate scope reuses the same local id", () => {
    const oldCandidate = activateMarkerLayers(
      [{ id: "junction-0", layer: { className: "marker" } }],
      "preview:mount-old",
    );
    const newCandidate = activateMarkerLayers(
      [{ id: "junction-0", layer: { className: "marker" } }],
      "preview:mount-new",
    );
    const oldToken = TOKEN_OF(oldCandidate.layers[0] ?? {});
    const newToken = TOKEN_OF(newCandidate.layers[0] ?? {});

    expect(oldToken).not.toBe(newToken);
    expect(oldCandidate.lookup.has(newToken)).toBe(false);
    expect(newCandidate.lookup.get(newToken)).toBe("junction-0");
    expect(newCandidate.lookup.has(oldToken)).toBe(false);
  });

  it("leaves an unidentified layer untouched, including its object identity", () => {
    const anonymous = { start: 3, end: 3, className: "restriction-cut" };
    const { layers, lookup } = activateMarkerLayers([{ layer: anonymous }], "preview:mount-a");

    expect(layers).toEqual([anonymous]);
    expect(layers[0]).toBe(anonymous);
    expect(lookup.size).toBe(0);
  });

  it("treats an empty identity as no identity instead of minting a token", () => {
    const { layers, lookup } = activateMarkerLayers(
      [{ id: "", layer: { className: "" } }],
      "preview:mount-a",
    );
    expect(layers[0]?.["className"]).toBe("");
    expect(lookup.size).toBe(0);
  });

  it("mints nothing before a preview is mounted", () => {
    const layer = { start: 5, end: 5, className: "marker" };
    const { layers, lookup } = activateMarkerLayers([{ id: "junction-0", layer }], "");
    expect(layers[0]).toBe(layer);
    expect(lookup.size).toBe(0);
  });

  it("does not mutate the layer it augments", () => {
    const layer = { start: 4, end: 4, className: "owned" };
    activateMarkerLayers([{ id: "probe", layer }], "preview:mount-a");
    expect(layer.className).toBe("owned");
  });

  it("keeps a repeated identity resolvable from every minted token", () => {
    const { layers, lookup } = activateMarkerLayers(
      [
        { id: "same", layer: { className: "a" } },
        { id: "same", layer: { className: "a" } },
      ],
      "preview:mount-a",
    );
    expect(layers[0]?.["className"]).not.toBe(layers[1]?.["className"]);
    expect([...lookup.values()]).toEqual(["same", "same"]);
  });
});

describe("capture-phase marker activation", () => {
  it("binds one capture listener and detaches it", () => {
    const harness = activationHarness();
    const detach = attachMarkerActivation(harness.boundary, () => new Map(), vi.fn());
    expect(harness.captureFlags).toEqual([true]);
    detach();
    expect(harness.removed).toBe(1);
  });

  it("resolves the nearest identified ancestor below the boundary and consumes the click", () => {
    const harness = activationHarness();
    const detach = attachMarkerActivation(
      harness.boundary,
      () => new Map([["og-map-marker--token-a", "junction-a"]]),
      (id) => harness.activated.push(id),
    );
    const root = node([]);
    const wrapper = node(["veRowViewSelectionLayer", "og-map-marker--token-a", "notCaret"], root);
    const target = node([], wrapper);

    const event = harness.click(target);

    expect(harness.activated).toEqual(["junction-a"]);
    expect(event.prevented).toBe(true);
    expect(event.stopped).toBe(true);
    detach();
  });

  it("resolves the target element itself and never the boundary", () => {
    const harness = activationHarness();
    const detach = attachMarkerActivation(
      harness.boundary,
      () => new Map([["og-map-marker--token-b", "junction-b"]]),
      (id) => harness.activated.push(id),
    );
    const root = node([]);

    harness.click(node(["veCaret", "og-map-marker--token-b"], root));

    expect(harness.activated).toEqual(["junction-b"]);
    detach();
  });

  it("never resolves the boundary node itself", () => {
    const listeners: ((event: FakeClick) => void)[] = [];
    const activated: string[] = [];
    const boundary = {
      classList: new Set(["og-map-marker--token-b"]),
      parentElement: null,
      addEventListener: (_type: string, listener: (event: FakeClick) => void) => {
        listeners.push(listener);
      },
      removeEventListener: () => undefined,
    } as unknown as HTMLElement;
    const detach = attachMarkerActivation(
      boundary,
      () => new Map([["og-map-marker--token-b", "junction-b"]]),
      (id) => activated.push(id),
    );
    const event = {
      button: 0,
      target: boundary,
      prevented: false,
      stopped: false,
      preventDefault() {
        event.prevented = true;
      },
      stopPropagation() {
        event.stopped = true;
      },
    };
    for (const listener of listeners) listener(event);

    expect(activated).toEqual([]);
    expect(event.prevented).toBe(false);
    detach();
  });

  it("leaves an unmatched, anonymous, text or secondary click untouched", () => {
    const harness = activationHarness();
    const activate = vi.fn();
    const detach = attachMarkerActivation(
      harness.boundary,
      () => new Map([["og-map-marker--token-a", "junction-a"]]),
      activate,
    );
    const root = node([]);
    const events = [
      harness.click(node(["veSelectionLayer"], root)),
      harness.click(null),
      harness.click("text"),
      harness.click(node(["og-map-marker--token-a"], root), 2),
    ];

    for (const event of events) {
      expect(event.prevented).toBe(false);
      expect(event.stopped).toBe(false);
    }
    expect(activate).not.toHaveBeenCalled();
    detach();
  });

  it("rejects an old candidate's token when the new candidate reuses the exact local id", () => {
    const oldCandidate = activateMarkerLayers(
      [{ id: "junction-0", layer: { className: "marker" } }],
      "preview:mount-old",
    );
    const newCandidate = activateMarkerLayers(
      [{ id: "junction-0", layer: { className: "marker" } }],
      "preview:mount-new",
    );
    const oldToken = TOKEN_OF(oldCandidate.layers[0] ?? {});
    const newToken = TOKEN_OF(newCandidate.layers[0] ?? {});

    const harness = activationHarness();
    let lookup = newCandidate.lookup;
    const detach = attachMarkerActivation(
      harness.boundary,
      () => lookup,
      (id) => harness.activated.push(id),
    );
    const root = node([]);
    const oldDrawn = node(["veCaret", oldToken], root);
    const newDrawn = node(["veCaret", newToken], root);

    // A node left from the previous candidate is inert under the new lookup...
    const rejected = harness.click(oldDrawn);
    expect(rejected.prevented).toBe(false);
    expect(harness.activated).toEqual([]);

    // ...while the node minted for the new candidate resolves the reused id.
    const accepted = harness.click(newDrawn);
    expect(accepted.prevented).toBe(true);
    expect(harness.activated).toEqual(["junction-0"]);

    // The same old node is inert even after the lookup is re-read per event.
    lookup = newCandidate.lookup;
    harness.click(oldDrawn);
    expect(harness.activated).toEqual(["junction-0"]);
    detach();
  });

  it("re-reads the token map on each gesture, so a re-render is honoured", () => {
    const harness = activationHarness();
    let lookup = new Map([["og-map-marker--token-a", "junction-a"]]);
    const detach = attachMarkerActivation(
      harness.boundary,
      () => lookup,
      (id) => harness.activated.push(id),
    );
    const root = node([]);
    const first = node(["og-map-marker--token-a"], root);

    harness.click(first);
    lookup = new Map([["og-map-marker--token-b", "junction-b"]]);
    harness.click(first);
    harness.click(node(["og-map-marker--token-b"], root));

    expect(harness.activated).toEqual(["junction-a", "junction-b"]);
    detach();
  });
});
