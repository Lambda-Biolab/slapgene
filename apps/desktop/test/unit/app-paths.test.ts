import path from "node:path";

import { describe, expect, it } from "vitest";

import { slapGeneSessionDataPath, slapGeneUserDataPath } from "../../src/main/app-paths";

describe("SlapGene application data paths", () => {
  it("uses a separate product root rather than OpenGene's legacy profile", () => {
    const userData = slapGeneUserDataPath(path.join("/home/tester", ".config"));

    expect(userData).toBe(path.join("/home/tester", ".config", "SlapGene"));
    expect(userData).not.toContain("@opengene");
    expect(userData).not.toBe(path.join("/home/tester", ".config", "@opengene", "desktop"));
  });

  it("keeps Chromium session data below the SlapGene root", () => {
    const userData = slapGeneUserDataPath(path.join("/home/tester", ".config"));

    expect(slapGeneSessionDataPath(userData)).toBe(path.join(userData, "Session Data"));
  });
});
