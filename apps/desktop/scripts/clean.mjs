import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const outputs = ["dist", "test-results", "playwright-report"];

for (const output of outputs) {
  await rm(path.join(here, "..", output), { recursive: true, force: true });
}
