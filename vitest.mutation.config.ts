import { defineConfig } from "vitest/config";

// Mutation-run configuration.
//
// Stryker copies the project into a sandbox and runs from inside it, and its
// sandbox mirrors the tree it was started from. The science package's own
// configs compute the repository root from `import.meta.url`, which points
// outside the sandbox once copied, so mutation runs use this root-anchored
// config instead: cwd is the sandbox root during a run and the repository root
// by hand.
//
// Scope is the science suite only. `enzyme-catalog.test.ts` is excluded because
// its wall-clock budget fails under instrumentation for load, not behaviour.
export default defineConfig({
  root: process.cwd(),
  test: {
    environment: "node",
    // Instrumented bundles run slower; the suite default of 5 s times out in
    // the dry run for a deterministic-but-heavy folding test.
    testTimeout: 30000,
    include: ["packages/science/test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "packages/science/test/enzyme-catalog.test.ts"],
  },
});
