import { describe, expect, it } from "vitest";
import { isResourcesAppPayloadPath } from "../e2e/packaged-app-path";

describe("isResourcesAppPayloadPath", () => {
  it.each([
    ["Linux payload", "/opt/SlapGene/resources/app"],
    ["Windows payload", "C:\\Program Files\\SlapGene\\resources\\app"],
    ["macOS bundle payload", "/Applications/SlapGene.app/Contents/Resources/app"],
    ["mixed separators and casing", "C:/Program Files/SlapGene/Resources\\App"],
  ])("accepts %s", (_label, appPath) => {
    expect(isResourcesAppPayloadPath(appPath)).toBe(true);
  });

  it.each([
    ["an empty path", ""],
    ["a path without the app segment", "/opt/SlapGene/resources"],
    ["a path with an extra trailing segment", "/opt/SlapGene/resources/app/dist"],
    ["a prefix without a directory boundary", "/opt/SlapGene/myresources/app"],
    ["an asar archive instead of the payload directory", "/opt/SlapGene/resources/app.asar"],
    ["a lookalike app segment", "/opt/SlapGene/resources/application"],
    ["a resources segment that is not immediately before app", "/opt/SlapGene/resources/old/app"],
    ["a custom payload directory name", "/opt/SlapGene/resources/app-copy"],
  ])("rejects %s", (_label, appPath) => {
    expect(isResourcesAppPayloadPath(appPath)).toBe(false);
  });
});
