import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

export default defineConfig({
  resolve: {
    alias: {
      // Reason: the pinned `web/ove` source also imports `lodash-es`, and the
      // fork's own `web/ove/node_modules` copy shadows the declared npm
      // dependency when Yarn dependencies are installed. Resolve the bare
      // package to the locked workspace copy so the audit fix reaches the
      // formats bundle.
      "lodash-es": fileURLToPath(new URL("../../node_modules/lodash-es", import.meta.url)),
      "@teselagen/sequence-utils": fileURLToPath(
        new URL("./src/vendor/sequence-utils.ts", import.meta.url),
      ),
      "@teselagen/range-utils": fileURLToPath(
        new URL("../../web/ove/packages/range-utils/src/index.js", import.meta.url),
      ),
    },
  },
  build: {
    target: "node22",
    lib: {
      entry: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
      formats: ["es"],
      fileName: "index",
    },
    rollupOptions: {
      external: [
        "assert",
        "buffer",
        "crypto",
        "fs",
        "node:assert",
        "node:buffer",
        "node:crypto",
        "node:fs",
        "node:path",
        "node:string_decoder",
        "node:url",
        "path",
        "string_decoder",
        "url",
        "util",
      ],
    },
  },
});
