import { useEffect, useState } from "react";
import type { LicenceInventorySource } from "../../shared/ipc";
import { buildLicenceData, type LicenceData } from "./licences";

/**
 * Loads the committed licence inventory through the main process (R8j).
 *
 * The inventory ships beside the application payload because the generated
 * notices document names the legacy Qt/Python packages that
 * `verify-package.mjs` refuses inside `resources/app`. Main returns text only;
 * this hook validates the payload again before parsing it, so a malformed reply
 * is an explained error instead of a partial list.
 */
export type LicenceInventoryState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly data: LicenceData;
      readonly projectLicence: string;
    }
  | { readonly status: "error"; readonly message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readSources(value: unknown): LicenceInventorySource[] | null {
  if (!Array.isArray(value)) return null;
  const sources: LicenceInventorySource[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const { id, source, text } = entry;
    if (id !== "npm" && id !== "ove") return null;
    if (typeof source !== "string" || typeof text !== "string") return null;
    sources.push({ id, source, text });
  }
  return sources;
}

function parseResponse(response: unknown): { data: LicenceData; projectLicence: string } {
  if (!isRecord(response) || response["ok"] !== true) {
    throw new Error("The main process refused to read the bundled licence inventory");
  }
  const notices = response["notices"];
  const projectLicence = response["projectLicence"];
  const sources = readSources(response["sources"]);
  if (typeof notices !== "string" || typeof projectLicence !== "string" || sources === null) {
    throw new Error("The bundled licence inventory reply is malformed");
  }
  return { data: buildLicenceData(notices, sources), projectLicence: projectLicence.trim() };
}

export function useLicenceInventory(open: boolean): LicenceInventoryState {
  const [state, setState] = useState<LicenceInventoryState>({ status: "idle" });

  // Read on every open. The request is cheap (four committed files) and a close
  // before the reply cancels only that reply; caching a "requested" flag here
  // would leave the dialog stuck on "Reading…" after such a close. A ready
  // inventory is reused while the refresh is in flight.
  useEffect(() => {
    if (!open) return undefined;
    setState((current) => (current.status === "ready" ? current : { status: "loading" }));
    const bridge = window.slapgene;
    if (bridge === undefined) {
      setState({ status: "error", message: "Preload bridge unavailable" });
      return undefined;
    }
    let cancelled = false;
    bridge.readLicenceInventory().then(
      (response) => {
        if (cancelled) return;
        try {
          const { data, projectLicence } = parseResponse(response);
          setState({ status: "ready", data, projectLicence });
        } catch (error) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "Licence data is unreadable",
          });
        }
      },
      (error: unknown) => {
        if (cancelled) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Licence data request failed",
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open]);

  return state;
}
