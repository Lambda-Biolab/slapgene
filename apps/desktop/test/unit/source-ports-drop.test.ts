/**
 * The assembly source-port drop seam.
 *
 * The desktop unit suite has no jsdom or @testing-library, so the component is
 * invoked as a plain function and its own drag handlers are driven with small
 * stand-in events. That exercises the real single-file rule and callback wiring
 * without a browser: one file resolves to a callback with that file, while a
 * non-file, empty or multi-file drag only reports a named refusal and leaves the
 * current source alone. Static markup proves the affordance and the unchanged
 * Browse/Recent buttons still reach the window.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  SOURCE_DROP_REFUSALS,
  SourcePorts,
} from "../../src/renderer/src/components/wizard/SourcePorts";
import type { RecentEntry } from "../../src/shared/ipc";

type Handlers = {
  readonly onDrop: (event: unknown) => void;
  readonly onDragOver: (event: unknown) => void;
};

function file(name: string): File {
  return { name, size: 12, type: "application/octet-stream" } as unknown as File;
}

function drag(transfer: unknown): unknown {
  return { preventDefault: () => undefined, dataTransfer: transfer };
}

function transfer(files: readonly File[], types: readonly string[] = ["Files"]): unknown {
  return { files, types };
}

function setup(overrides: Partial<Parameters<typeof SourcePorts>[0]> = {}): {
  readonly handlers: Handlers;
  readonly onDropFile: ReturnType<typeof vi.fn>;
  readonly onDropRefusal: ReturnType<typeof vi.fn>;
  readonly props: Parameters<typeof SourcePorts>[0];
} {
  const onDropFile = vi.fn();
  const onDropRefusal = vi.fn();
  const props: Parameters<typeof SourcePorts>[0] = {
    scope: "fragments",
    recent: [],
    onBrowse: vi.fn(),
    onChooseRecent: vi.fn(),
    onDropFile,
    onDropRefusal,
    busy: false,
    open: false,
    onToggleOpen: () => undefined,
    ...overrides,
  };
  const element = SourcePorts(props);
  return { handlers: element.props as Handlers, onDropFile, onDropRefusal, props };
}

describe("SourcePorts drop behavior", () => {
  it("invokes the drop callback with exactly one dropped file", () => {
    const { handlers, onDropFile, onDropRefusal } = setup();
    const only = file("fragment.dna");
    handlers.onDrop(drag(transfer([only])));
    expect(onDropFile).toHaveBeenCalledExactlyOnceWith(only);
    expect(onDropRefusal).not.toHaveBeenCalled();
  });

  it.each([
    ["several files", transfer([file("a.dna"), file("b.dna")]), "drop-multiple"],
    ["an empty file drop", transfer([]), "drop-empty"],
    ["a non-file drag", transfer([], ["text/plain"]), "drop-non-file"],
    ["a missing data transfer", null, "drop-non-file"],
  ] as const)("refuses %s and preserves the current source", (_label, payload, code) => {
    const { handlers, onDropFile, onDropRefusal } = setup();
    handlers.onDrop(drag(payload));
    expect(onDropFile).not.toHaveBeenCalled();
    expect(onDropRefusal).toHaveBeenCalledExactlyOnceWith(code);
  });

  it("names every refusal with a visible, non-empty message", () => {
    for (const code of ["drop-non-file", "drop-empty", "drop-multiple"] as const) {
      expect(SOURCE_DROP_REFUSALS[code].length).toBeGreaterThan(0);
    }
  });

  it("ignores a drop while a pick is busy", () => {
    const { handlers, onDropFile, onDropRefusal } = setup({ busy: true });
    handlers.onDrop(drag(transfer([file("fragment.dna")])));
    expect(onDropFile).not.toHaveBeenCalled();
    expect(onDropRefusal).not.toHaveBeenCalled();
  });

  it("allows the drag-over default to be suppressed", () => {
    const { handlers } = setup();
    const preventDefault = vi.fn();
    handlers.onDragOver({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it("keeps Browse and Recent buttons and adds an accessible drop hint", () => {
    const recent: RecentEntry[] = [
      {
        recentId: "r1",
        name: "vector.dna",
        formatId: "snapgene-dna",
        openedAt: "2026-01-02T00:00:00Z",
      },
    ];
    const { props } = setup({ recent, open: true });
    const html = renderToStaticMarkup(createElement(SourcePorts, props));
    expect(html).toContain('data-testid="assembly-source-browse-fragments"');
    expect(html).toContain('data-testid="assembly-source-recent-fragments"');
    expect(html).toContain('data-testid="assembly-source-drop-hint-fragments"');
    expect(html).toContain("single-record DNA file");
    expect(html).toContain("multi-record");
    expect(html).toContain("Browse");
    expect(html).toContain('data-drop-scope="fragments"');
    expect(html).toContain('type="button"');
    expect(html).toContain('data-testid="assembly-source-recent-fragments-0"');
  });
});
