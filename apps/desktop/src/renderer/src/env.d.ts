import type { SlapGeneBridge } from "../../shared/ipc";

declare global {
  interface Window {
    readonly slapgene?: SlapGeneBridge;
  }
}

export {};
