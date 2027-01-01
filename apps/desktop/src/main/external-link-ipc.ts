/**
 * IPC registration for the allowlisted external links used by About.
 *
 * The renderer can ask the operating system browser to open only the project,
 * publisher and contributor URLs in `EXTERNAL_LINKS`. The sender is authorized
 * first, and the exact URL is validated before `openExternal` is called, so the
 * bridge cannot be used to launch arbitrary URLs or a browser with attacker
 * controlled text.
 */
import { documentRefusal, type OperationResponse } from "../shared/ipc";
import { EXTERNAL_LINK_CHANNEL, isAllowedExternalUrl } from "../shared/external-links";

export interface ExternalLinkIpcOptions {
  readonly handle: (
    channel: string,
    listener: (event: unknown, payload: unknown) => unknown,
  ) => void;
  readonly isTrustedSender: (event: unknown) => boolean;
  readonly openExternal: (url: string) => Promise<void>;
}

export function registerExternalLinkIpc(options: ExternalLinkIpcOptions): void {
  options.handle(EXTERNAL_LINK_CHANNEL, async (event, payload): Promise<OperationResponse> => {
    let trusted = false;
    try {
      trusted = options.isTrustedSender(event);
    } catch {
      trusted = false;
    }
    if (!trusted) {
      return documentRefusal(
        "untrusted-sender",
        "The request did not come from the application window",
      );
    }
    let url: unknown;
    if (
      typeof payload === "object" &&
      payload !== null &&
      !Array.isArray(payload) &&
      Object.keys(payload).length === 1 &&
      "url" in payload
    ) {
      url = (payload as { readonly url: unknown }).url;
    }
    if (!isAllowedExternalUrl(url)) {
      return documentRefusal(
        "invalid-payload",
        "Only approved SlapGene, Lambda Biolab and Lamb Consulting links can open in the browser",
      );
    }
    try {
      await options.openExternal(url);
    } catch (error) {
      console.error("slapgene: external link failed", error);
      return documentRefusal("internal-error", "The system browser could not open the link");
    }
    return { ok: true };
  });
}
