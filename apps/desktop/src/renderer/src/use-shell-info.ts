import { useEffect, useState } from "react";
import type { ShellInfo } from "../../shared/ipc";

export type ShellInfoState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly info: ShellInfo }
  | { readonly status: "error"; readonly message: string };

export function useShellInfo(): ShellInfoState {
  const [state, setState] = useState<ShellInfoState>({ status: "loading" });

  useEffect(() => {
    const bridge = window.slapgene;
    if (bridge === undefined) {
      setState({ status: "error", message: "Preload bridge unavailable" });
      return;
    }

    let cancelled = false;
    bridge.getShellInfo().then(
      (info) => {
        if (!cancelled) setState({ status: "ready", info });
      },
      (error: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "Shell information request failed",
          });
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
