/**
 * History-specific clipboard path.
 *
 * Copy History uses the same derived text as the text view, but reports a
 * History-specific size refusal instead of leaking the generic editor
 * clipboard error. The clipboard write itself stays injected, so this module
 * performs no IPC registration and changes no document or History state.
 */
import type { HistoryGraph } from "@slapgene/core";
import { CLIPBOARD_TEXT_LIMIT } from "../../shared/ipc";
import { historyCopyText, type HistoryTextProjectionOptions } from "./history-text-projection";

export const HISTORY_CLIPBOARD_TEXT_LIMIT = CLIPBOARD_TEXT_LIMIT;

type ClipboardPortResponse =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

interface HistoryClipboardPort {
  copyText(payload: { readonly text: string }): Promise<ClipboardPortResponse>;
}

type HistoryClipboardResult =
  | { readonly ok: true; readonly characters: number }
  | {
      readonly ok: false;
      readonly code:
        | "history.invalid-text"
        | "history.clipboard-too-large"
        | "history.clipboard-failed";
      readonly message: string;
    };

function tooLargeMessage(characters: number): string {
  return (
    `History text is ${String(characters)} characters; ` +
    `Copy History accepts at most ${String(HISTORY_CLIPBOARD_TEXT_LIMIT)} characters`
  );
}

/** Copy the canonical History text through an injected clipboard bridge. */
export async function copyHistoryText(
  history: HistoryGraph,
  port: HistoryClipboardPort,
  options?: HistoryTextProjectionOptions,
): Promise<HistoryClipboardResult> {
  const text = historyCopyText(history, options);
  if (text.length === 0) {
    return {
      ok: false,
      code: "history.invalid-text",
      message: "History text is empty and cannot be copied",
    };
  }
  if (text.length > HISTORY_CLIPBOARD_TEXT_LIMIT) {
    return {
      ok: false,
      code: "history.clipboard-too-large",
      message: tooLargeMessage(text.length),
    };
  }
  try {
    const response = await port.copyText({ text });
    if (!response.ok) {
      return response.code === "clipboard.too-large"
        ? {
            ok: false,
            code: "history.clipboard-too-large",
            message: tooLargeMessage(text.length),
          }
        : {
            ok: false,
            code: "history.clipboard-failed",
            message: "The system clipboard refused Copy History",
          };
    }
    return { ok: true, characters: text.length };
  } catch {
    return {
      ok: false,
      code: "history.clipboard-failed",
      message: "The system clipboard refused Copy History",
    };
  }
}
