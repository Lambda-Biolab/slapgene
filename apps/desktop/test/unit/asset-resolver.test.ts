import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveAppAsset } from "../../src/main/asset-resolver";

let baseDir: string;
let rootDir: string;

beforeEach(async () => {
  baseDir = await mkdtemp(path.join(tmpdir(), "opengene-assets-"));
  rootDir = path.join(baseDir, "renderer");
  await mkdir(path.join(rootDir, "assets"), { recursive: true });
  await writeFile(path.join(rootDir, "index.html"), "<!doctype html><title>shell</title>");
  await writeFile(path.join(rootDir, "assets", "app.js"), "console.log('shell');");
  await writeFile(path.join(rootDir, "assets", "app.css"), "body { margin: 0; }");
  await writeFile(path.join(rootDir, ".env"), "SECRET=hidden");
  await writeFile(path.join(baseDir, "secret.txt"), "outside the renderer root");
  await mkdir(path.join(baseDir, "outside"), { recursive: true });
  await writeFile(path.join(baseDir, "outside", "outside.js"), "console.log('outside');");
});

afterEach(async () => {
  await rm(baseDir, { recursive: true, force: true });
});

async function resolve(url: string): Promise<Awaited<ReturnType<typeof resolveAppAsset>>> {
  return resolveAppAsset(url, rootDir);
}

describe("resolveAppAsset", () => {
  it("serves the packaged entry document and allowlisted assets", async () => {
    const rootReal = await realpath(rootDir);
    const index = await resolve("app://bundle/index.html");
    expect(index.ok).toBe(true);
    if (index.ok) {
      expect(index.contentType).toBe("text/html; charset=utf-8");
      // The resolver returns canonical paths. Compare against the canonical
      // root because macOS temp directories are aliased through /var.
      expect(index.filePath).toBe(path.join(rootReal, "index.html"));
    }

    const script = await resolve("app://bundle/assets/app.js");
    expect(script.ok).toBe(true);
    if (script.ok) expect(script.contentType).toBe("text/javascript; charset=utf-8");

    const root = await resolve("app://bundle/");
    expect(root.ok).toBe(true);
    if (root.ok) expect(path.basename(root.filePath)).toBe("index.html");
  });

  it("resolves assets under an aliased renderer root at its canonical path", async () => {
    const aliasRoot = path.join(baseDir, "renderer-alias");
    await symlink(rootDir, aliasRoot, process.platform === "win32" ? "junction" : "dir");
    const canonicalRoot = await realpath(rootDir);

    const index = await resolveAppAsset("app://bundle/index.html", aliasRoot);
    expect(index.ok).toBe(true);
    if (index.ok) {
      expect(index.contentType).toBe("text/html; charset=utf-8");
      expect(index.filePath).toBe(path.join(canonicalRoot, "index.html"));
    }
  });

  it("rejects other schemes, hosts, ports and credentials", async () => {
    expect((await resolve("https://bundle/index.html")).ok).toBe(false);
    expect((await resolve("file:///etc/passwd")).ok).toBe(false);
    expect((await resolve("app://other/index.html")).ok).toBe(false);
    expect((await resolve("app://bundle:8080/index.html")).ok).toBe(false);
    expect((await resolve("app://user:pass@bundle/index.html")).ok).toBe(false); // pragma: allowlist secret
  });

  it("rejects lexical traversal, encoded traversal and encoded separators", async () => {
    const attempts = [
      "app://bundle/../secret.txt",
      "app://bundle/%2e%2e/secret.txt",
      "app://bundle/%2e%2e%2fsecret.txt",
      "app://bundle/assets/%2e%2e/%2e%2e/secret.txt",
      "app://bundle/assets%2f..%2f..%2fsecret.txt",
      "app://bundle/..%5csecret.txt",
      "app://bundle/%00index.html",
    ];

    for (const attempt of attempts) {
      const result = await resolve(attempt);
      expect(result.ok, attempt).toBe(false);
    }
  });

  it("rejects hidden files and disallowed extensions", async () => {
    expect((await resolve("app://bundle/.env")).ok).toBe(false);
    expect((await resolve("app://bundle/assets/app.js.map")).ok).toBe(false);
    expect((await resolve("app://bundle/assets/missing.js")).ok).toBe(false);
  });

  // File symlinks need Developer Mode or elevation on Windows. The directory
  // junction test below still exercises escape containment there unprivileged.
  it.skipIf(process.platform === "win32")(
    "rejects an allowlisted file symlink instead of serving its outside target",
    async () => {
      // The extension is allowed, so a pass would mean the resolver followed the
      // link. The file symlink itself is rejected as not a regular file.
      await symlink(
        path.join(baseDir, "outside", "outside.js"),
        path.join(rootDir, "assets", "leak.js"),
      );
      const result = await resolve("app://bundle/assets/leak.js");
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("not-a-regular-file");
    },
  );

  it("rejects an ancestor-directory link that escapes the renderer root", async () => {
    // Directory junctions work on unprivileged Windows, so this escape case
    // runs there too instead of being skipped like file symlinks.
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(path.join(baseDir, "outside"), path.join(rootDir, "assets", "linked"), linkType);

    const result = await resolve("app://bundle/assets/linked/outside.js");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("symlink-escape");
  });

  it("rejects malformed URLs and malformed percent encoding", async () => {
    expect((await resolve("not a url")).ok).toBe(false);
    expect((await resolve("app://bundle/%E0%A4%A.js")).ok).toBe(false);
  });
});
