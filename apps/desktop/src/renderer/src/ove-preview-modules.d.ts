/**
 * Renderer-local declaration for `react-redux`.
 *
 * CU02 moved every read-only preview behind the adapter's
 * `mountReadOnlySurface`, so no renderer file imports the pinned fork or
 * `react-redux` directly anymore. The fork's `@teselagen/ove/*` specifiers are
 * declared by the adapter's own `ove-modules.d.ts`, which
 * `tsconfig.renderer.json` includes because the adapter source is part of this
 * program. `react-redux` exists only in `packages/ove-adapter/node_modules`,
 * so the adapter source inside this program keeps resolving it through this
 * declaration; the runtime module graph is the vendored OVE source through the
 * Vite aliases, and no new dependency is declared.
 */
declare module "react-redux" {
  import type { ComponentType, ReactNode } from "react";

  export const Provider: ComponentType<{
    readonly store: unknown;
    readonly children?: ReactNode;
  }>;
}
