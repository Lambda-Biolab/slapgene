import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { OVE_UPSTREAM_REPOSITORY, OVE_UPSTREAM_REVISION } from "./helpers/fixtures.js";
import {
  validateVendoredTree,
  validateVendorManifest,
  type VendorManifest,
} from "./helpers/vendor-provenance.js";

const vendorRoot = fileURLToPath(new URL("../../../web/ove/", import.meta.url));
const manifestPath = fileURLToPath(
  new URL("../../../web/ove/VENDORED-SOURCE.json", import.meta.url),
);
const parserFile = fileURLToPath(
  new URL("../../../web/ove/packages/bio-parsers/src/genbankToJson.js", import.meta.url),
);
const writerFile = fileURLToPath(
  new URL("../../../web/ove/packages/bio-parsers/src/jsonToGenbank.js", import.meta.url),
);

async function sha256(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function readVendorManifest(): Promise<VendorManifest> {
  return validateVendorManifest(JSON.parse(await readFile(manifestPath, "utf8")));
}

async function withTempTree(
  files: Readonly<Record<string, string>>,
  run: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "slapgene-ove-"));
  try {
    for (const [relativePath, contents] of Object.entries(files)) {
      const target = join(root, relativePath);
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, contents);
    }
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function syntheticManifest(files: Readonly<Record<string, string>>): VendorManifest {
  return {
    upstreamRepository: OVE_UPSTREAM_REPOSITORY,
    upstreamRevision: OVE_UPSTREAM_REVISION,
    license: "MIT",
    patchInventory: ["test fixture"],
    excludedPatterns: [],
    files,
  };
}

describe("pinned bio-parsers source", () => {
  it("records the approved public OVE upstream repository, exact revision and license", async () => {
    const manifest = await readVendorManifest();
    expect(manifest.upstreamRepository).toBe(OVE_UPSTREAM_REPOSITORY);
    expect(manifest.upstreamRevision).toBe("a72264c8e681c3aa91050abbeafc635c429cbbae");
    expect(manifest.upstreamRevision).toMatch(/^[0-9a-f]{40}$/u);
    expect(manifest.upstreamRevision).toBe(OVE_UPSTREAM_REVISION);
    expect(manifest.license).toBe("MIT");
    expect(manifest.patchInventory.length).toBeGreaterThan(0);
  });

  it("rejects abbreviated or malformed upstream revisions", () => {
    for (const revision of [
      "a72264c",
      "a72264c8",
      "a72264c8e681c3aa91050abbeafc635c429cbba",
      "a72264c8e681c3aa91050abbeafc635c429cbbae0",
      "A72264C8E681C3AA91050ABBEAF635C429CBBAE",
    ]) {
      expect(() =>
        validateVendorManifest({
          ...syntheticManifest({ "a.js": "a".repeat(64) }),
          upstreamRevision: revision,
        }),
      ).toThrow(/40-character lowercase commit SHA/u);
    }
    expect(() =>
      validateVendorManifest({
        ...syntheticManifest({ "a.js": "a".repeat(64) }),
        upstreamRevision: "0".repeat(40),
      }),
    ).toThrow(/must be a72264c8e681c3aa91050abbeafc635c429cbbae/u);
  });

  it("rejects private, fork and invalid upstream URLs", () => {
    for (const url of [
      "https://github.com/private-fork/tg-oss",
      "https://github.com/private-fork/tg-oss.git",
      "https://github.com/TeselaGen/tg-oss/tree/private-integration-branch",
      "http://github.com/TeselaGen/tg-oss",
      "git@github.com:TeselaGen/tg-oss.git",
      "https://gitlab.com/TeselaGen/tg-oss",
      "",
    ]) {
      expect(() =>
        validateVendorManifest({
          ...syntheticManifest({ "a.js": "a".repeat(64) }),
          upstreamRepository: url,
        }),
      ).toThrow(/upstreamRepository/u);
    }
  });

  it("rejects manifests with a private branch or malformed file entries", () => {
    expect(() =>
      validateVendorManifest({
        ...syntheticManifest({ "a.js": "a".repeat(64) }),
        branch: "private/integration-branch",
      }),
    ).toThrow(/branch/u);
    expect(() => validateVendorManifest({ ...syntheticManifest({}), files: {} })).toThrow(
      /no files/u,
    );
    expect(() =>
      validateVendorManifest({
        ...syntheticManifest({ "../outside.js": "a".repeat(64) }),
      }),
    ).toThrow(/invalid file path/u);
    expect(() => validateVendorManifest({ ...syntheticManifest({ "a.js": "not-a-sha" }) })).toThrow(
      /invalid sha256/u,
    );
  });

  it("hashes every vendored file against the committed source manifest", async () => {
    const manifest = await readVendorManifest();
    const paths = Object.keys(manifest.files).sort();
    expect(paths.length).toBeGreaterThan(0);
    expect(manifest.excludedPatterns.length).toBeGreaterThan(0);
    await expect(validateVendoredTree(vendorRoot, manifest)).resolves.toBeUndefined();
  });

  it("fails when a manifest-referenced file is absent", async () => {
    const manifest = syntheticManifest({ "missing.js": "a".repeat(64) });
    await withTempTree({}, async (root) => {
      await expect(validateVendoredTree(root, manifest)).rejects.toThrow(
        /missing=\[missing\.js\]/u,
      );
    });
  });

  it("fails when a vendored file hash does not match the manifest", async () => {
    const manifest = syntheticManifest({ "present.js": "a".repeat(64) });
    await withTempTree({ "present.js": "actual bytes\n" }, async (root) => {
      await expect(validateVendoredTree(root, manifest)).rejects.toThrow(/hash mismatch/u);
    });
  });

  it("fails when the vendored tree has an unlisted file", async () => {
    const manifest = syntheticManifest({ "listed.js": "a".repeat(64) });
    await withTempTree({ "listed.js": "x", "extra.js": "y" }, async (root) => {
      await expect(validateVendoredTree(root, manifest)).rejects.toThrow(/extra=\[extra\.js\]/u);
    });
  });

  it("ignores excluded private-only vendored extras when public files match", async () => {
    const manifest = validateVendorManifest({
      ...syntheticManifest({ "packages/app/src/index.js": sha256Text("public bytes\n") }),
      excludedPatterns: ["**/project.json", "**/cypress/**", "**/test/testData/**"],
    });
    await withTempTree(
      {
        "packages/app/src/index.js": "public bytes\n",
        "packages/app/project.json": "{}",
        "packages/app/cypress/e2e/private.js": "private-only",
        "packages/app/test/testData/private.gb": "private-only",
      },
      async (root) => {
        await expect(validateVendoredTree(root, manifest)).resolves.toBeUndefined();
      },
    );
  });

  it("fails when an unexpected public vendored file is neither hashed nor excluded", async () => {
    const manifest = validateVendorManifest({
      ...syntheticManifest({ "packages/app/src/index.js": sha256Text("public bytes\n") }),
      excludedPatterns: ["**/project.json"],
    });
    await withTempTree(
      {
        "packages/app/src/index.js": "public bytes\n",
        "packages/app/project.json": "{}",
        "packages/app/src/extra.js": "unexpected\n",
      },
      async (root) => {
        await expect(validateVendoredTree(root, manifest)).rejects.toThrow(
          /extra=\[packages\/app\/src\/extra\.js\]/u,
        );
      },
    );
  });

  it("does not allow the manifest to hash a path covered by an exclusion pattern", async () => {
    const manifest = validateVendorManifest({
      ...syntheticManifest({ "packages/app/project.json": sha256Text("{}") }),
      excludedPatterns: ["**/project.json"],
    });
    await withTempTree({ "packages/app/project.json": "{}" }, async (root) => {
      await expect(validateVendoredTree(root, manifest)).rejects.toThrow(
        /missing=\[packages\/app\/project\.json\]/u,
      );
    });
  });

  it("rejects malformed exclusion patterns", () => {
    for (const excludedPatterns of [
      "**/project.json",
      [""],
      ["/packages/app/project.json"],
      ["../outside/**"],
      [42],
    ]) {
      expect(() =>
        validateVendorManifest({
          ...syntheticManifest({ "a.js": "a".repeat(64) }),
          excludedPatterns,
        }),
      ).toThrow(/excludedPatterns/u);
    }
  });

  it("hashes the exact GenBank reader and writer used", async () => {
    const manifest = await readVendorManifest();
    expect(await sha256(parserFile)).toBe(
      manifest.files["packages/bio-parsers/src/genbankToJson.js"],
    );
    expect(await sha256(writerFile)).toBe(
      manifest.files["packages/bio-parsers/src/jsonToGenbank.js"],
    );
  });
});
