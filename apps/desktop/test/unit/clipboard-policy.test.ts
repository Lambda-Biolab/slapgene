import { describe, expect, it } from "vitest";

import { CLIPBOARD_TEXT_LIMIT, clipboardReadResponse } from "../../src/shared/ipc";

describe("clipboardReadResponse", () => {
  it("returns clipboard text that fits the shared bound", () => {
    expect(clipboardReadResponse("ACGT")).toEqual({ ok: true, text: "ACGT" });
  });

  it("accepts text exactly at the bound", () => {
    const text = "A".repeat(CLIPBOARD_TEXT_LIMIT);
    expect(clipboardReadResponse(text)).toEqual({ ok: true, text });
  });

  it("refuses oversized text by name before it reaches the renderer", () => {
    const text = "A".repeat(CLIPBOARD_TEXT_LIMIT + 1);
    expect(clipboardReadResponse(text)).toEqual({
      ok: false,
      code: "clipboard.too-large",
      message: `Clipboard text is ${String(CLIPBOARD_TEXT_LIMIT + 1)} characters; the editor accepts at most ${String(CLIPBOARD_TEXT_LIMIT)}`,
    });
  });
});
