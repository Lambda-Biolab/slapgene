import { describe, expect, it } from "vitest";

import { OPEN_WITH_ASSOCIATIONS } from "../../scripts/platform-associations.mjs";
import {
  OS_OPEN_QUEUE_LIMIT,
  OsOpenQueue,
  focusOrRestoreWindow,
  normalizeOsOpenPath,
  parseOsOpenArguments,
} from "../../src/main/os-open-queue";

describe("OS open argument parsing", () => {
  it("accepts supported file paths and ignores flags, executable, app path and unsupported files", () => {
    const paths = parseOsOpenArguments(
      [
        "/opt/SlapGene/slapgene",
        "/work/apps/desktop",
        "--no-sandbox",
        "--inspect=9229",
        "/tmp/first.sdna",
        "/tmp/legacy.opengene",
        "/tmp/notes.xyz",
        "relative/second.sdna",
        "--",
        "/tmp/after-separator.dna",
      ],
      {
        platform: "linux",
        workingDirectory: "/work",
        appPath: "/work/apps/desktop",
        executablePath: "/opt/SlapGene/slapgene",
      },
    );

    expect(paths).toEqual([
      "/tmp/first.sdna",
      "/work/relative/second.sdna",
      "/tmp/after-separator.dna",
    ]);
  });

  it("accepts Windows argv paths with the win32 path rules", () => {
    const paths = parseOsOpenArguments(
      [
        "C:\\Program Files\\SlapGene\\slapgene.exe",
        "--remote-debugging-port=0",
        "C:\\Projects\\plasmid.sdna",
        "projects\\second.sdna",
      ],
      {
        platform: "win32",
        workingDirectory: "C:\\Users\\tester",
        appPath: "C:\\Program Files\\SlapGene\\resources\\app",
        executablePath: "C:\\Program Files\\SlapGene\\slapgene.exe",
      },
    );

    expect(paths).toEqual([
      "C:\\Projects\\plasmid.sdna",
      "C:\\Users\\tester\\projects\\second.sdna",
    ]);
  });

  it("refuses the retired .opengene extension and unrelated files", () => {
    expect(normalizeOsOpenPath("/tmp/legacy.opengene")).toBeNull();
    expect(normalizeOsOpenPath("/tmp/notes.xyz")).toBeNull();
    expect(normalizeOsOpenPath("--flag=/tmp/file.sdna")).toBeNull();
    expect(normalizeOsOpenPath("/tmp/bad\u0000.sdna")).toBeNull();
  });

  it("routes every supported standalone Open-With format through the existing queue", () => {
    for (const association of OPEN_WITH_ASSOCIATIONS) {
      for (const extension of association.extensions) {
        const filePath = `/tmp/sample.${extension}`;
        expect(
          normalizeOsOpenPath(filePath, { platform: "linux", workingDirectory: "/work" }),
        ).toBe(filePath);
      }
    }
  });
});

describe("OsOpenQueue", () => {
  it("preserves order, deduplicates pending paths and delivers each token once", () => {
    const queue = new OsOpenQueue();
    expect(
      queue.enqueue([
        "/tmp/first.sdna",
        "/tmp/second.sdna",
        "/tmp/first.sdna",
        "/tmp/legacy.opengene",
        "/tmp/first.sdna",
      ]),
    ).toBe(2);
    expect(queue.pendingPaths()).toEqual(["/tmp/first.sdna", "/tmp/second.sdna"]);

    const first = queue.startNext("request-1");
    expect(first).toEqual({ requestId: "request-1", path: "/tmp/first.sdna" });
    // A second notification cannot overtake the active head.
    expect(queue.startNext("request-2")).toBeNull();
    // A duplicate of the in-flight path is not queued again.
    expect(queue.enqueue(["/tmp/first.sdna", "/tmp/third.sdna"])).toBe(1);
    expect(queue.pathForRequest("request-1")).toBe("/tmp/first.sdna");
    expect(queue.pathForRequest("request-2")).toBeNull();
    expect(queue.complete("request-1")).toBe("/tmp/first.sdna");
    expect(queue.complete("request-1")).toBeNull();

    expect(queue.startNext("request-2")).toEqual({
      requestId: "request-2",
      path: "/tmp/second.sdna",
    });
    expect(queue.complete("request-2")).toBe("/tmp/second.sdna");
    expect(queue.startNext("request-3")).toEqual({
      requestId: "request-3",
      path: "/tmp/third.sdna",
    });
    expect(queue.complete("request-3")).toBe("/tmp/third.sdna");
    expect(queue.startNext("request-4")).toBeNull();
    expect(queue.size).toBe(0);
  });

  it("is bounded and keeps the earliest accepted paths", () => {
    const queue = new OsOpenQueue();
    const paths = Array.from(
      { length: OS_OPEN_QUEUE_LIMIT + 5 },
      (_value, index) => `/tmp/file-${String(index)}.sdna`,
    );
    expect(queue.enqueue(paths)).toBe(OS_OPEN_QUEUE_LIMIT);
    expect(queue.size).toBe(OS_OPEN_QUEUE_LIMIT);
    expect(queue.pendingPaths()[0]).toBe("/tmp/file-0.sdna");
    expect(queue.pendingPaths().at(-1)).toBe(`/tmp/file-${String(OS_OPEN_QUEUE_LIMIT - 1)}.sdna`);
    expect(queue.enqueue(["/tmp/late.sdna"])).toBe(0);
  });

  it("releases an active reservation without losing the path", () => {
    const queue = new OsOpenQueue();
    queue.enqueue(["/tmp/first.sdna", "/tmp/second.sdna"]);
    expect(queue.startNext("stale-token")).toEqual({
      requestId: "stale-token",
      path: "/tmp/first.sdna",
    });
    expect(queue.cancelActive()).toBe("/tmp/first.sdna");
    expect(queue.complete("stale-token")).toBeNull();
    expect(queue.startNext("fresh-token")).toEqual({
      requestId: "fresh-token",
      path: "/tmp/first.sdna",
    });
  });
});

describe("focusOrRestoreWindow", () => {
  function fakeWindow(state: { minimized?: boolean; visible?: boolean; destroyed?: boolean }) {
    const calls: string[] = [];
    const stateNow = {
      minimized: state.minimized ?? false,
      visible: state.visible ?? true,
      destroyed: state.destroyed ?? false,
    };
    return {
      calls,
      state: stateNow,
      window: {
        isDestroyed: () => stateNow.destroyed,
        isMinimized: () => stateNow.minimized,
        isVisible: () => stateNow.visible,
        restore: () => {
          calls.push("restore");
          stateNow.minimized = false;
          stateNow.visible = true;
        },
        show: () => {
          calls.push("show");
          stateNow.visible = true;
        },
        focus: () => {
          calls.push("focus");
        },
      },
    };
  }

  it("restores, shows and focuses a minimized primary window", () => {
    const fake = fakeWindow({ minimized: true, visible: true });
    expect(focusOrRestoreWindow(fake.window, false)).toBe(true);
    expect(fake.calls).toEqual(["restore", "focus"]);
  });

  it("does not reveal a hidden startup window before its theme gate allows it", () => {
    const fake = fakeWindow({ visible: false });
    expect(focusOrRestoreWindow(fake.window, false)).toBe(false);
    expect(fake.calls).toEqual([]);
  });

  it("shows and focuses a hidden window once showing is allowed", () => {
    const fake = fakeWindow({ visible: false });
    expect(focusOrRestoreWindow(fake.window, true)).toBe(true);
    expect(fake.calls).toEqual(["show", "focus"]);
  });

  it("ignores a destroyed window", () => {
    const fake = fakeWindow({ destroyed: true });
    expect(focusOrRestoreWindow(fake.window, true)).toBe(false);
    expect(fake.calls).toEqual([]);
  });
});
