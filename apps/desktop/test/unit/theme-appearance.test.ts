import { describe, expect, it, vi } from "vitest";
import { resolveTheme, type ThemeSnapshot } from "../../src/shared/ipc";
import {
  DARK_CLASS,
  THEME_ATTRIBUTE,
  applyResolvedTheme,
  applyStoredPreference,
  connectTheme,
  type ThemeBridge,
  type ThemeRoot,
} from "../../src/renderer/src/theme";

/** The smallest possible stand-in for `document.documentElement`. */
function fakeRoot(): {
  readonly root: ThemeRoot;
  readonly attributes: Map<string, string>;
  readonly classes: Set<string>;
} {
  const attributes = new Map<string, string>();
  const classes = new Set<string>();
  return {
    attributes,
    classes,
    root: {
      setAttribute: (name, value) => {
        attributes.set(name, value);
      },
      classList: {
        toggle: (token, force) => {
          if (force) classes.add(token);
          else classes.delete(token);
          return force;
        },
      },
    },
  };
}

describe("theme resolution", () => {
  it("maps an explicit preference to itself and system to the OS reading", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
});

describe("theme application", () => {
  it("sets data-theme and bp3-dark together for dark", () => {
    const fake = fakeRoot();
    applyResolvedTheme(fake.root, "dark");
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");
    expect(fake.classes.has(DARK_CLASS)).toBe(true);
  });

  it("keeps data-theme on light and removes the dark class", () => {
    const fake = fakeRoot();
    applyResolvedTheme(fake.root, "dark");
    applyResolvedTheme(fake.root, "light");
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("light");
    expect(fake.classes.has(DARK_CLASS)).toBe(false);
  });

  it("applies an explicit stored preference and leaves system to main", () => {
    const fake = fakeRoot();
    expect(applyStoredPreference(fake.root, "dark")).toBe("dark");
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");
    expect(fake.classes.has(DARK_CLASS)).toBe(true);

    expect(applyStoredPreference(fake.root, "light")).toBe("light");
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("light");
    expect(fake.classes.has(DARK_CLASS)).toBe(false);

    // `system` is main's call: the renderer applies nothing and says so.
    expect(applyStoredPreference(fake.root, "system")).toBeNull();
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("light");
  });
});

describe("theme bridge", () => {
  function bridgeSource(): {
    readonly bridge: ThemeBridge;
    emit(snapshot: ThemeSnapshot): void;
    readonly listeners: () => number;
    readonly reported: () => readonly string[];
  } {
    const listeners = new Set<(snapshot: ThemeSnapshot) => void>();
    const reported: string[] = [];
    return {
      bridge: {
        onThemeChanged: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        reportThemeApplied: (theme) => {
          reported.push(theme);
          return Promise.resolve({ ok: true });
        },
      },
      emit: (snapshot) => {
        for (const listener of listeners) listener(snapshot);
      },
      listeners: () => listeners.size,
      reported: () => reported,
    };
  }

  it("applies the startup theme before subscribing and follows every push", () => {
    const fake = fakeRoot();
    const source = bridgeSource();
    connectTheme(fake.root, {
      bridge: source.bridge,
      initialTheme: "dark",
      schedule: (callback) => {
        callback();
      },
    });

    // The startup theme is applied synchronously, with no push required.
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");
    expect(fake.classes.has(DARK_CLASS)).toBe(true);

    source.emit({ preference: "system", resolved: "light" });
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("light");
    expect(fake.classes.has(DARK_CLASS)).toBe(false);

    source.emit({ preference: "dark", resolved: "dark" });
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");
    expect(fake.classes.has(DARK_CLASS)).toBe(true);
  });

  it("stops following pushes once the returned unsubscribe runs", () => {
    const fake = fakeRoot();
    const source = bridgeSource();
    const disconnect = connectTheme(fake.root, {
      bridge: source.bridge,
      initialTheme: "light",
      schedule: (callback) => {
        callback();
      },
    });
    expect(source.listeners()).toBe(1);
    disconnect();
    expect(source.listeners()).toBe(0);
  });

  it("delivers no theme change after unsubscribe", () => {
    const fake = fakeRoot();
    const source = bridgeSource();
    const disconnect = connectTheme(fake.root, {
      bridge: source.bridge,
      initialTheme: "light",
      schedule: (callback) => {
        callback();
      },
    });

    source.emit({ preference: "dark", resolved: "dark" });
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");

    disconnect();
    source.emit({ preference: "system", resolved: "light" });
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");
    expect(fake.classes.has(DARK_CLASS)).toBe(true);
  });

  it("keeps the subscription and the last good theme when applying a push throws", () => {
    const attributes = new Map<string, string>();
    const classes = new Set<string>();
    let applications = 0;
    const root: ThemeRoot = {
      setAttribute: (name, value) => {
        applications += 1;
        // The startup theme (first application) succeeds; the first push fails.
        if (applications === 2) throw new Error("the document is being torn down");
        attributes.set(name, value);
      },
      classList: {
        toggle: (token, force) => {
          if (force) classes.add(token);
          else classes.delete(token);
          return force;
        },
      },
    };
    const source = bridgeSource();
    connectTheme(root, {
      bridge: source.bridge,
      initialTheme: "light",
      schedule: (callback) => {
        callback();
      },
    });
    expect(attributes.get(THEME_ATTRIBUTE)).toBe("light");
    expect(classes.has(DARK_CLASS)).toBe(false);

    // The failing push propagates to the emitter, but the module stays
    // subscribed, so the next push still reaches the root.
    expect(() => source.emit({ preference: "dark", resolved: "dark" })).toThrow(
      "the document is being torn down",
    );
    expect(source.listeners()).toBe(1);
    source.emit({ preference: "dark", resolved: "dark" });
    expect(attributes.get(THEME_ATTRIBUTE)).toBe("dark");
    expect(classes.has(DARK_CLASS)).toBe(true);
  });

  it("acknowledges the startup theme and every pushed theme once applied", () => {
    const fake = fakeRoot();
    const source = bridgeSource();
    const appliedAtReport: (string | undefined)[] = [];
    const bridge: ThemeBridge = {
      onThemeChanged: (listener) => source.bridge.onThemeChanged(listener),
      reportThemeApplied: (theme) => {
        appliedAtReport.push(fake.attributes.get(THEME_ATTRIBUTE));
        return source.bridge.reportThemeApplied(theme);
      },
    };
    connectTheme(fake.root, {
      bridge,
      initialTheme: "dark",
      schedule: (callback) => {
        callback();
      },
    });

    // The acknowledgement names the theme that is already on the root element.
    expect(source.reported()).toEqual(["dark"]);
    expect(appliedAtReport).toEqual(["dark"]);

    source.emit({ preference: "light", resolved: "light" });
    source.emit({ preference: "system", resolved: "dark" });
    expect(source.reported()).toEqual(["dark", "light", "dark"]);
    expect(appliedAtReport).toEqual(["dark", "light", "dark"]);
  });

  it("keeps rendering when the acknowledgement is refused or throws", async () => {
    const fake = fakeRoot();
    const rejecting: ThemeBridge = {
      onThemeChanged: () => () => undefined,
      reportThemeApplied: () => Promise.reject(new Error("no ipc")),
    };
    expect(() =>
      connectTheme(fake.root, {
        bridge: rejecting,
        initialTheme: "dark",
        schedule: (callback) => {
          callback();
        },
      }),
    ).not.toThrow();
    // The rejection is handled, not left unhandled, and the theme still applies.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");

    const throwing: ThemeBridge = {
      onThemeChanged: () => () => undefined,
      reportThemeApplied: () => {
        throw new Error("bridge gone");
      },
    };
    expect(() =>
      connectTheme(fake.root, {
        bridge: throwing,
        initialTheme: "light",
        schedule: (callback) => {
          callback();
        },
      }),
    ).not.toThrow();
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("light");
  });

  it("still applies the startup theme when there is no bridge", () => {
    const fake = fakeRoot();
    const disconnect = connectTheme(fake.root, { bridge: undefined, initialTheme: "dark" });
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");
    expect(disconnect()).toBeUndefined();
  });

  it("keeps the startup theme when the subscription itself fails", () => {
    const fake = fakeRoot();
    const subscribe = vi.fn(() => {
      throw new Error("no ipc");
    });
    const disconnect = connectTheme(fake.root, {
      bridge: {
        onThemeChanged: subscribe,
        reportThemeApplied: () => Promise.resolve({ ok: true }),
      },
      initialTheme: "dark",
      schedule: (callback) => {
        callback();
      },
    });
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("dark");
    expect(disconnect()).toBeUndefined();
    vi.restoreAllMocks();
  });
});
