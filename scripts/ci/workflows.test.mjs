// Static checks for the change-aware workflow contract.
//
// The repository has no workflow parser dependency, so these assertions keep
// the security and lifecycle invariants explicit: one required PR validate
// job, an explicit comprehensive gate, native OS validation and installable
// artifact builds, a private checksum-verified candidate, pinned actions,
// least-privilege permissions, gated publication and no stale rewrite
// workflows.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BASELINE_PLATFORM_TARGETS, PLATFORM_TARGETS } from "./classify.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WORKFLOW_DIR = path.join(REPO_ROOT, ".github/workflows");
const CI = path.join(WORKFLOW_DIR, "ci.yml");
const MAINTENANCE = path.join(WORKFLOW_DIR, "maintenance.yml");
const RELEASE = path.join(WORKFLOW_DIR, "release.yml");
const SECURITY = path.join(WORKFLOW_DIR, "security.yml");
const NODE_SETUP = path.join(REPO_ROOT, ".github/actions/node-setup/action.yml");

function read(file) {
  return readFileSync(file, "utf8");
}

const WINDOWS_RESERVED_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;

test("tracked paths avoid Windows reserved device names and trailing dot/space", () => {
  const listed = execFileSync("git", ["ls-files", "-z"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  const offenders = listed
    .split("\0")
    .filter(Boolean)
    .filter((file) =>
      file.split(/[\\/]/u).some((segment) => {
        if (/[ .]$/u.test(segment)) return true;
        const stem = segment.split(".")[0] ?? "";
        return WINDOWS_RESERVED_DEVICE.test(stem);
      }),
    );
  assert.deepEqual(offenders, []);
});

test("workflow set retires stale rewrite workflows and keeps four focused workflows", () => {
  const files = readdirSync(WORKFLOW_DIR).sort();
  assert.deepEqual(files, ["ci.yml", "maintenance.yml", "release.yml", "security.yml"]);
  for (const file of files) {
    const text = read(path.join(WORKFLOW_DIR, file));
    assert.doesNotMatch(text, /rewrite-(?:core|formats|ove|desktop)\.yml/, file);
    assert.doesNotMatch(text, /run-e2e/, file);
    assert.doesNotMatch(text, /PLATFORM_LEGS/, file);
    assert.doesNotMatch(text, /continue-on-error/, file);
  }
});

test("CI keeps one PR validate job, no path filters and an explicit comprehensive gate", () => {
  const text = read(CI);
  const onBlock = text.slice(text.indexOf("\non:"), text.indexOf("\npermissions:"));
  assert.doesNotMatch(onBlock, /^\s+paths:/m);
  assert.doesNotMatch(onBlock, /push:\s*\n {4}branches: \[main\]/);
  assert.match(onBlock, /pull_request:\s*\n {4}branches: \[main\]/);
  assert.match(
    onBlock,
    /pull_request:\s*\n {4}branches: \[main\]\n {4}types: \[[^\]]*\bready_for_review\b[^\]]*\]/,
  );
  assert.match(onBlock, /workflow_dispatch:/);
  const jobsBlock = text.slice(text.indexOf("\njobs:"));
  const jobs = [...jobsBlock.matchAll(/^ {2}([A-Za-z0-9_-]+):$/gm)].map((match) => match[1]);
  assert.deepEqual(jobs, ["scope", "focused", "comprehensive", "platform-package", "gate"]);
  assert.match(onBlock, /converted_to_draft/);
  assert.match(text, /name: candidate .*github\.event\.number.*github\.sha/);
  assert.match(text, /name: .*draft && 'draft summary' \|\| 'validate'/);
  assert.match(
    text,
    /needs: \[scope, focused, comprehensive, platform-package\]\n {4}if: always\(\)/,
  );
  assert.match(text, /if: github\.event\.pull_request\.draft && needs\.scope\.outputs\.docs_only/);
  assert.match(text, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
});

test("CI merge queue validates the combined merge group and reports validate", () => {
  const text = read(CI);
  const onBlock = text.slice(text.indexOf("\non:"), text.indexOf("\npermissions:"));
  assert.match(onBlock, /^\s+merge_group:$/m);
  const classify = text.slice(
    text.indexOf("      - name: Classify changed paths"),
    text.indexOf("      - name: Run documentation checks"),
  );
  assert.match(
    classify,
    /BASE_SHA: \$\{\{ github\.event_name == 'merge_group' && github\.event\.merge_group\.base_sha \|\| github\.event\.pull_request\.base\.sha \}\}/,
  );
  assert.doesNotMatch(
    classify,
    /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/,
    "merge_group has no pull_request base SHA",
  );
  const plan = text.slice(text.indexOf("      - name: Select checks"), text.indexOf("  focused:"));
  assert.match(plan, /merge_group\/\*\/\*\) echo "full=true"/);
  assert.match(plan, /DOCS: \$\{\{ steps\.scope\.outputs\.docs_only \}\}/);
  assert.equal(
    (
      text.match(
        /if: github\.event_name == 'pull_request' && steps\.scope\.outputs\.docs_only == 'true'/g,
      ) ?? []
    ).length,
    2,
    "docs-only checks stay pull_request-only",
  );
  const focused = text.slice(text.indexOf("  focused:"), text.indexOf("  comprehensive:"));
  assert.match(
    focused,
    /name: draft checks\n {4}needs: scope\n {4}if: github\.event\.pull_request\.draft && needs\.scope\.outputs\.docs_only == 'false'/,
    "focused draft checks are false on merge_group where pull_request is absent",
  );
  const comprehensive = text.slice(
    text.indexOf("  comprehensive:"),
    text.indexOf("  platform-package:"),
  );
  const platform = text.slice(text.indexOf("  platform-package:"), text.indexOf("  gate:"));
  assert.doesNotMatch(comprehensive, /github\.event\.pull_request/);
  assert.doesNotMatch(platform, /github\.event\.pull_request/);
  assert.match(
    platform,
    /\(github\.event_name == 'merge_group' \|\| needs\.scope\.outputs\.include_macos_x64 == 'true'\)/,
    "merge group always validates all five platform entries",
  );
  const gate = text.slice(text.indexOf("  gate:"));
  assert.match(
    gate,
    /name: \$\{\{ github\.event\.pull_request\.draft && 'draft summary' \|\| 'validate' \}\}/,
    "draft is empty on merge_group so the gate name resolves to validate",
  );
  assert.match(gate, /merge_group\/\*\/\*\) expected=skipped\/success\/success/);
  assert.match(text, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
});

test("CI classifies before setup and docs-only runs explicit docs checks and skips", () => {
  const text = read(CI);
  const classifyIndex = text.indexOf("scripts/ci/classify.mjs");
  const setupIndex = text.indexOf("uses: ./.github/actions/node-setup");
  assert.ok(classifyIndex > 0 && setupIndex > classifyIndex, "classifier must precede setup");
  assert.match(text, /git diff --check "\$BASE_SHA" HEAD/);
  assert.match(text, /scripts\/ci\/check-docs\.mjs --base "\$BASE_SHA" --head HEAD/);
  assert.match(text, /Record intentionally skipped gates for docs-only change/);
  assert.match(
    text,
    /uses: \.\/\.github\/actions\/node-setup[\s\S]*?Run CI workflow and classifier tests[\s\S]*?node --test scripts\/ci\/classify\.test\.mjs scripts\/ci\/docs\.test\.mjs scripts\/ci\/workflows\.test\.mjs/,
  );
  for (const key of [
    "docs_only",
    "broad",
    "workspaces",
    "workspace_names",
    "electron_smoke",
    "electron_specs",
    "package_verify",
    "include_macos_x64",
  ]) {
    assert.match(text, new RegExp(`steps\\.scope\\.outputs\\.${key}`), key);
  }
  assert.match(
    text,
    /if \[ "\$EVENT" = "workflow_dispatch" \]; then\n\s+node scripts\/ci\/classify\.mjs --all-platforms --github-output/,
  );
});

test("CI gates PR code with affected checks, broad validation and mapped Electron smoke", () => {
  const text = read(CI);
  const validate = text.slice(text.indexOf("  focused:"), text.indexOf("  comprehensive:"));
  assert.match(validate, /Validate full product \(broad pull request\)/);
  assert.match(validate, /run: make check/);
  assert.match(validate, /Validate affected workspaces/);
  assert.match(validate, /node_modules\/\.bin\/eslint/);
  assert.match(validate, /node_modules\/\.bin\/prettier --check/);
  assert.match(validate, /npm run typecheck --workspace "\$name" --if-present/);
  assert.match(validate, /npm test --workspace "\$name" --if-present/);
  assert.match(validate, /npm audit --omit=dev --audit-level=moderate/);
  assert.match(validate, /npm audit --audit-level=high/);
  assert.match(validate, /Run focused Electron smoke/);
  assert.match(validate, /playwright test --config apps\/desktop\/playwright\.config\.ts/);
  assert.match(validate, /Verify Linux package \(affected pull request\)/);
  assert.match(validate, /Install AppArmor profile for the packaged Electron/);
  assert.match(validate, /Run packaged Electron smoke \(affected pull request\)/);
  assert.match(validate, /needs\.scope\.outputs\.package_verify == 'true'/);
  assert.match(validate, /steps\.desktop_build\.outcome == 'success'/);
  assert.match(validate, /Fresh desktop build output is missing; refusing --skip-build/);
  assert.doesNotMatch(validate, /Run full Electron regression/);
  assert.doesNotMatch(validate, /package:deb/);
});

test("CI comprehensive gate runs full Linux validation and packaged smoke", () => {
  const text = read(CI);
  const comprehensive = text.slice(
    text.indexOf("  comprehensive:"),
    text.indexOf("  platform-package:"),
  );
  assert.match(comprehensive, /needs: scope\n {4}if: needs\.scope\.outputs\.full == 'true'/);
  for (const marker of [
    "Run CI workflow and classifier tests",
    "Validate full product (comprehensive gate)",
    "make check",
    "Enforce workspace coverage thresholds",
    "npm run test:coverage",
    "Audit dependencies and production runtime",
    "Verify generated SBOMs, licence texts and notices",
    "Install Electron runtime libraries and Xvfb",
    "Install AppArmor profile for the checkout Electron",
    "Install Electron binary",
    "Build formats and desktop bundles",
    "Run full Electron regression",
    "Verify Linux package (comprehensive gate)",
    "Run packaged Electron smoke (comprehensive gate)",
  ]) {
    assert.match(comprehensive, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), marker);
  }
  assert.match(
    comprehensive,
    /npm run package --workspace @slapgene\/desktop -- --target linux\/x64 --skip-build/,
  );
  assert.match(
    comprehensive,
    /npm run package:verify --workspace @slapgene\/desktop -- --platform linux --arch x64/,
  );
  assert.match(comprehensive, /Install AppArmor profile for the packaged Electron/);
  assert.match(comprehensive, /apps\/desktop\/test\/e2e\/packaged\.spec\.ts/);
  assert.match(
    comprehensive,
    /- name: Run full Electron regression\n\s+id: full_electron\n\s+timeout-minutes: 45/,
  );
  assert.match(comprehensive, /name: ci-comprehensive-electron-failure/);
});

test("CI platform package matrix validates and builds installables for x64 and arm64 runners", () => {
  const text = read(CI);
  const scope = text.slice(text.indexOf("  scope:"), text.indexOf("  focused:"));
  const platform = text.slice(text.indexOf("  platform-package:"));
  assert.match(platform, /needs: scope\n {4}if: needs\.scope\.outputs\.full == 'true'/);
  assert.match(scope, /include_macos_x64: \$\{\{ steps\.scope\.outputs\.include_macos_x64 \}\}/);
  assert.match(platform, /include: \$\{\{ fromJSON\(/);
  assert.match(platform, /needs\.scope\.outputs\.include_macos_x64 == 'true'/);
  assert.doesNotMatch(platform, /needs\.scope\.outputs\.platform_targets/);
  assert.ok(
    platform.includes(`'${JSON.stringify(PLATFORM_TARGETS)}'`),
    "full platform matrix targets are fixed in the workflow",
  );
  assert.ok(
    platform.includes(`'${JSON.stringify(BASELINE_PLATFORM_TARGETS)}'`),
    "baseline platform matrix targets are fixed in the workflow",
  );
  assert.doesNotMatch(
    platform,
    /include:[ \t]*\n\s+- os:/,
    "platform matrix targets come from the workflow constants",
  );
  assert.match(platform, /runs-on: \$\{\{ matrix\.os \}\}/);
  assert.deepEqual(
    PLATFORM_TARGETS.map(({ os: runner, platform: targetPlatform, arch }) => ({
      os: runner,
      platform: targetPlatform,
      arch,
    })),
    [
      { os: "ubuntu-24.04", platform: "linux", arch: "x64" },
      { os: "ubuntu-24.04-arm", platform: "linux", arch: "arm64" },
      { os: "windows-latest", platform: "win32", arch: "x64" },
      { os: "macos-latest", platform: "darwin", arch: "x64" },
      { os: "macos-latest", platform: "darwin", arch: "arm64" },
    ],
  );
  assert.deepEqual(
    BASELINE_PLATFORM_TARGETS.map(({ os: runner, platform: targetPlatform, arch }) => ({
      os: runner,
      platform: targetPlatform,
      arch,
    })),
    [
      { os: "ubuntu-24.04", platform: "linux", arch: "x64" },
      { os: "ubuntu-24.04-arm", platform: "linux", arch: "arm64" },
      { os: "windows-latest", platform: "win32", arch: "x64" },
      { os: "macos-latest", platform: "darwin", arch: "arm64" },
    ],
  );
  assert.match(platform, /Use LF line endings for Windows checkouts/);
  assert.match(platform, /git config --global core\.autocrlf false/);
  assert.match(platform, /Run workspace checks[\s\S]*?npm run check/);
  assert.match(platform, /npm run formats:build/);
  assert.match(platform, /npm run desktop:build/);
  assert.match(
    platform,
    /npm run package --workspace @slapgene\/desktop -- --target "\$\{\{ matrix\.platform \}\}\/\$\{\{ matrix\.arch \}\}" --skip-build/,
  );
  assert.match(
    platform,
    /npm run package:verify --workspace @slapgene\/desktop -- --platform "\$\{\{ matrix\.platform \}\}" --arch "\$\{\{ matrix\.arch \}\}"/,
  );
  for (const command of [
    'npm run package:deb --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
    'npm run package:rpm --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
    'npm run package:appimage --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
  ]) {
    assert.ok(platform.includes(command), command);
  }
  for (const marker of [
    "apt-get install -y --no-install-recommends rpm",
    "rpmbuild --version",
    "11d54c9acc7f246df1398050a4b880314ac76862",
    "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage",
    "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-aarch64.AppImage",
    "e8c1169c4af66c3184d7ee110713d4be04befe671fa358e2c1591ee840553b03",
    "d6a061996de690434996c2a523eafedd0a23780aaf02d69ce364537e71607e94",
    "https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64",
    "https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-aarch64",
    "617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46",
    "9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900",
    "sha256sum --check -",
    "APPIMAGE_TOOL: ${{ steps.appimage_tool.outputs.tool }}",
    "apps/desktop/dist/package/*.rpm",
    "apps/desktop/dist/package/*.AppImage",
    "Ensure NSIS installer tooling",
    "choco install nsis --no-progress -y",
  ]) {
    assert.ok(platform.includes(marker), marker);
  }
  assert.match(platform, /npm run package:windows --workspace @slapgene\/desktop/);
  assert.match(platform, /Verify Windows NSIS installer was produced/);
  assert.match(
    platform,
    /npm run package:dmg --workspace @slapgene\/desktop -- --arch "\$\{\{ matrix\.arch \}\}"/,
  );
  assert.match(platform, /Install Linux Electron runtime libraries, Xvfb and AppArmor profile/);
  assert.match(platform, /slapgene-appimage-ci/);
  assert.match(platform, /Run packaged native smoke on matching runner architecture/);
  assert.match(
    platform,
    /if: \(matrix\.arch == 'x64' && runner\.arch == 'X64'\) \|\| \(matrix\.arch == 'arm64' && runner\.arch == 'ARM64'\)/,
  );
  assert.match(platform, /runner\.arch == 'X64'/);
  assert.match(platform, /runner\.arch == 'ARM64'/);
  assert.match(platform, /SLAPGENE_PACKAGED_BINARY=/);
  assert.match(platform, /actual_arch=\$\(node -p 'process\.arch'\)/);
  assert.match(platform, /if \[ "\$actual_arch" != "\$\{\{ matrix\.arch \}\}" \]; then/);
  assert.match(platform, /appimage_arch=x86_64/);
  assert.match(platform, /appimage_arch=aarch64/);
  assert.match(platform, /SlapGene-0\.1\.0-\$\{appimage_arch\}\.AppImage/);
  assert.match(platform, /APPIMAGE_EXTRACT_AND_RUN=1/);
  assert.match(platform, /export TMPDIR=\/tmp/);
  assert.match(platform, /SlapGene-win32-x64\/slapgene\.exe/);
  assert.match(
    platform,
    /SlapGene-darwin-\$\{\{ matrix\.arch \}\}\/SlapGene\.app\/Contents\/MacOS\/slapgene/,
  );
  assert.match(
    platform,
    /xvfb-run -a[\s\S]*?npm exec --workspace @slapgene\/desktop -- playwright test/,
  );
  assert.match(platform, /--config playwright\.config\.ts test\/e2e\/packaged\.spec\.ts/);
  assert.doesNotMatch(platform, /--config apps\/desktop\/playwright\.config\.ts/);
  assert.match(
    platform,
    /name: ci-installable-\$\{\{ matrix\.platform \}\}-\$\{\{ matrix\.arch \}\}/,
  );
  assert.match(platform, /if-no-files-found: error/);
});

test("maintenance uses one bounded Linux job plus one setup per OS matrix runner", () => {
  const text = read(MAINTENANCE);
  assert.match(text, /schedule:\s*\n\s+- cron:/);
  assert.match(text, /workflow_dispatch:/);
  assert.match(text, /name: Linux maintenance \(adapter, performance, mutation\)/);
  assert.doesNotMatch(text, /Run full Electron suite/);
  assert.match(text, /npm audit --omit=dev/);
  assert.match(text, /npm run verify --workspace @slapgene\/ove-adapter/);
  assert.match(text, /os: \[ubuntu-24\.04, macos-latest, windows-latest\]/);
  assert.match(text, /apps\/desktop\/test\/perf\/app-budget\.bench\.ts/);
  assert.match(text, /apps\/desktop\/test\/perf\/history\.bench\.ts/);
  assert.match(text, /Run selected Stryker core target/);
  assert.match(text, /Run selected Stryker formats target/);
  assert.match(text, /mutate:core/);
  assert.match(text, /mutate:formats/);
  assert.match(text, /timeout-minutes: 150/);
  assert.match(text, /not required PR protection|scheduled signal/i);
  assert.match(text, /Use LF line endings for Windows checkouts/);
  assert.match(text, /git config --global core\.autocrlf false/);
  assert.equal((text.match(/uses: \.\/\.github\/actions\/node-setup/g) ?? []).length, 2);
  assert.equal((text.match(/- name: Run CI workflow and classifier tests/g) ?? []).length, 2);
});

const REQUIRED_COMPREHENSIVE_STEPS = [
  "Run CI workflow and classifier tests",
  "Validate full product (comprehensive gate)",
  "Enforce workspace coverage thresholds",
  "Audit dependencies and production runtime",
  "Verify generated SBOMs, licence texts and notices",
  "Install Electron runtime libraries and Xvfb",
  "Install AppArmor profile for the checkout Electron",
  "Install Electron binary",
  "Build formats and desktop bundles",
  "Run full Electron regression",
  "Verify Linux package (comprehensive gate)",
  "Install AppArmor profile for the packaged Electron",
  "Run packaged Electron smoke (comprehensive gate)",
];

const REQUIRED_PLATFORM_JOBS = [
  "platform package (darwin/arm64)",
  "platform package (darwin/x64)",
  "platform package (linux/arm64)",
  "platform package (linux/x64)",
  "platform package (win32/x64)",
];

test("release preflight proves comprehensive gate and platform packages ran", () => {
  const text = read(RELEASE);
  const ciText = read(CI);
  const lookup = read(path.join(REPO_ROOT, "scripts/ci/release-evidence.sh"));
  const rules = read(path.join(REPO_ROOT, "scripts/ci/complete-run.jq"));
  assert.match(text, /run: bash scripts\/ci\/release-evidence\.sh/);
  assert.match(text, /pull-requests: read/);
  assert.match(lookup, /actions\/workflows\/ci\.yml\/runs/);
  assert.match(lookup, /verify_runs workflow_dispatch/);
  assert.match(lookup, /verify_runs pull_request/);
  assert.match(lookup, /verify_runs merge_group "\$sha" 0/);
  assert.match(lookup, /candidate 0 \$sha/);
  assert.match(lookup, /\(\$event != "workflow_dispatch" or \.head_branch == "main"\)/);
  assert.match(lookup, /complete-run\.jq/);
  assert.match(rules, /select\(\.name == "validate"\)/);
  assert.match(rules, /select\(\.name == "comprehensive"\)/);
  assert.match(rules, /select\(\.name \| startswith\("platform package \("\)\)/);
  for (const jobName of REQUIRED_PLATFORM_JOBS) {
    assert.ok(rules.includes(`"${jobName}"`), jobName);
  }
  assert.match(
    rules,
    /all\(\$platforms\[\]; \.status == "completed" and \.conclusion == "success"\)/,
  );
  assert.match(
    rules,
    /all\(\$required\[\]; \. as \$name \| any\(\$job\.steps\[\]\?; \.name == \$name and \.conclusion == "success"\)\)/,
  );
  for (const stepName of REQUIRED_COMPREHENSIVE_STEPS) {
    assert.ok(rules.includes(stepName), stepName);
    assert.ok(ciText.includes(`- name: ${stepName}`), stepName);
  }
  assert.match(text, /THIRD-PARTY-LICENSE-TEXTS\.txt/);
  assert.match(text, /THIRD-PARTY-NOTICES\.md/);
  assert.match(text, /sbom-npm\.cdx\.json/);
  assert.match(text, /sbom-ove\.cdx\.json/);
  assert.match(text, /SHA256SUMS/);
  assert.match(text, /workflow_dispatch:\s*\n\s*inputs:/);
  assert.match(text, /create_draft:[\s\S]*?type: boolean[\s\S]*?default: false/);
  assert.match(text, /release_tag:[\s\S]*?type: string[\s\S]*?default: ""/);
  assert.match(
    text,
    /if: github\.event_name == 'workflow_dispatch' && inputs\.create_draft == true/,
  );
  assert.match(text, /environment: release-draft/);
  assert.match(text, /draft: true/);
  assert.match(text, /tag_name: \$\{\{ inputs\.release_tag \}\}/);
  assert.match(text, /git rev-parse "refs\/tags\/\$RELEASE_TAG\^\{commit\}"/);
  assert.match(text, /tagged_commit.*GITHUB_SHA/);
  assert.doesNotMatch(text, /push:\s*\n\s*tags:/);
  assert.match(text, /actions: read/);
});

test("release builds native installables and stages a checksum-verified candidate", () => {
  const release = read(RELEASE);
  const build = release.slice(release.indexOf("  build:"), release.indexOf("  candidate:"));
  const candidate = release.slice(release.indexOf("  candidate:"), release.indexOf("  publish:"));
  const publish = release.slice(release.indexOf("  publish:"));
  for (const os of ["ubuntu-24.04", "ubuntu-24.04-arm", "windows-latest", "macos-latest"]) {
    assert.match(build, new RegExp(`os: ${os.replace(/\./g, "\\.")}`), os);
  }
  for (const platformTarget of ["linux", "win32", "darwin"]) {
    assert.match(build, new RegExp(`platform: ${platformTarget}`), platformTarget);
  }
  assert.match(build, /artifact: linux-x64/);
  assert.match(build, /artifact: linux-arm64/);
  assert.match(build, /artifact: darwin-x64/);
  assert.match(build, /artifact: darwin-arm64/);
  assert.match(
    build,
    /- os: ubuntu-24\.04-arm\n\s+artifact: linux-arm64\n\s+platform: linux\n\s+arch: arm64/,
  );
  assert.match(build, /Build Debian package from verified Linux artifact/);
  for (const command of [
    'npm run package:deb --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
    'npm run package:rpm --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
    'npm run package:appimage --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
  ]) {
    assert.ok(build.includes(command), command);
  }
  for (const marker of [
    "apt-get install -y --no-install-recommends rpm",
    "rpmbuild --version",
    "11d54c9acc7f246df1398050a4b880314ac76862",
    "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage",
    "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-aarch64.AppImage",
    "e8c1169c4af66c3184d7ee110713d4be04befe671fa358e2c1591ee840553b03",
    "d6a061996de690434996c2a523eafedd0a23780aaf02d69ce364537e71607e94",
    "https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64",
    "https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-aarch64",
    "617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46",
    "9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900",
    "sha256sum --check -",
    "APPIMAGE_TOOL: ${{ steps.appimage_tool.outputs.tool }}",
    "deb_arch=amd64; rpm_arch=x86_64; appimage_arch=x86_64",
    "deb_arch=arm64; rpm_arch=aarch64; appimage_arch=aarch64",
    'package_dir="$PWD/apps/desktop/dist/package"',
    'debs=("$package_dir"/slapgene_*_"${deb_arch}".deb)',
    'rpms=("$package_dir"/slapgene-*-1."${rpm_arch}".rpm)',
    'appimages=("$package_dir"/SlapGene-*-"${appimage_arch}".AppImage)',
    'linux_artifact="SlapGene-${{ matrix.artifact }}"',
    'tar -czf "$stage/${linux_artifact}.tar.gz" -C apps/desktop/dist/package "$linux_artifact"',
    "expected one Linux .deb, one RPM and one AppImage",
    "Ensure NSIS installer tooling",
    "choco install nsis --no-progress -y",
  ]) {
    assert.ok(build.includes(marker), marker);
  }
  assert.match(build, /Build Windows portable archive and NSIS installer/);
  assert.match(build, /npm run package:windows --workspace @slapgene\/desktop/);
  assert.match(build, /Build macOS DMG from verified macOS artifact/);
  assert.match(
    build,
    /npm run package:dmg --workspace @slapgene\/desktop -- --arch "\$\{\{ matrix\.arch \}\}"/,
  );
  assert.match(build, /debs=\("\$package_dir"\/slapgene_\*_"\$\{deb_arch\}"\.deb\)/);
  assert.match(build, /SlapGene-\*-win32-x64-portable\.zip/);
  assert.match(build, /SlapGene-\*-win32-x64-setup\.exe/);
  assert.match(build, /SlapGene-\*-\$\{\{ matrix\.arch \}\}\.dmg/);
  assert.match(build, /name: candidate-\$\{\{ matrix\.artifact \}\}/);
  assert.match(build, /if-no-files-found: error/);
  assert.match(build, /Use LF line endings for Windows checkouts/);
  assert.match(build, /git config --global core\.autocrlf false/);

  assert.match(candidate, /needs: build/);
  assert.match(candidate, /uses: actions\/download-artifact@[0-9a-f]{40}/);
  assert.match(candidate, /pattern: candidate-\*/);
  assert.match(candidate, /merge-multiple: true/);
  assert.match(candidate, /SlapGene-\*-x64\.dmg/);
  assert.match(candidate, /SlapGene-\*-arm64\.dmg/);
  for (const marker of [
    'linux_tar_x64=("$downloaded"/SlapGene-linux-x64.tar.gz)',
    'linux_tar_arm64=("$downloaded"/SlapGene-linux-arm64.tar.gz)',
    'debs_x64=("$downloaded"/slapgene_*_amd64.deb)',
    'debs_arm64=("$downloaded"/slapgene_*_arm64.deb)',
    'rpms_x64=("$downloaded"/slapgene-*-1.x86_64.rpm)',
    'rpms_arm64=("$downloaded"/slapgene-*-1.aarch64.rpm)',
    'appimages_x64=("$downloaded"/SlapGene-*-x86_64.AppImage)',
    'appimages_arm64=("$downloaded"/SlapGene-*-aarch64.AppImage)',
    'win_portable=("$downloaded"/SlapGene-*-win32-x64-portable.zip)',
    'win_setup=("$downloaded"/SlapGene-*-win32-x64-setup.exe)',
    'dmg_x64=("$downloaded"/SlapGene-*-x64.dmg)',
    'dmg_arm64=("$downloaded"/SlapGene-*-arm64.dmg)',
    'downloaded_files=("$downloaded"/*)',
    'if [ "${#downloaded_files[@]}" -ne 12 ]; then',
    "candidate allowlist expected exactly 12 packaged artifacts",
    '"${linux_tar_arm64[0]}"',
    '"${debs_arm64[0]}"',
    '"${rpms_arm64[0]}"',
    '"${appimages_arm64[0]}"',
    '"${rpms_x64[0]}"',
    '"${appimages_x64[0]}"',
  ]) {
    assert.ok(candidate.includes(marker), marker);
  }
  assert.match(candidate, /THIRD-PARTY-LICENSE-TEXTS\.txt/);
  assert.match(candidate, /THIRD-PARTY-NOTICES\.md/);
  assert.match(candidate, /docs\/sbom-npm\.cdx\.json/);
  assert.match(candidate, /docs\/sbom-ove\.cdx\.json/);
  assert.ok(candidate.includes(`'"bomFormat": "CycloneDX"'`));
  assert.match(candidate, /sha256sum -- \* > SHA256SUMS/);
  assert.match(candidate, /sha256sum --check SHA256SUMS/);
  assert.match(candidate, /name: slapgene-rc-candidate/);
  assert.match(candidate, /path: \$\{\{ steps\.stage_candidate\.outputs\.stage \}\}\/\*/);
  assert.match(publish, /needs: candidate/);
  assert.match(publish, /name: slapgene-rc-candidate/);
});

test("AppImage jobs verify pinned x86_64 and aarch64 tools and Type 2 runtimes before building", () => {
  const toolCommit = "11d54c9acc7f246df1398050a4b880314ac76862";
  const runtimeCommit = "fedfad51acc2860b2916a1eef32ba4a500ff31ef";
  const assets = [
    {
      arch: "x86_64",
      toolUrl:
        "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage",
      toolDigest: "e8c1169c4af66c3184d7ee110713d4be04befe671fa358e2c1591ee840553b03",
      runtimeUrl:
        "https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64",
      runtimeDigest: "617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46",
    },
    {
      arch: "aarch64",
      toolUrl:
        "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-aarch64.AppImage",
      toolDigest: "d6a061996de690434996c2a523eafedd0a23780aaf02d69ce364537e71607e94",
      runtimeUrl:
        "https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-aarch64",
      runtimeDigest: "9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900",
    },
  ];
  for (const [file, text] of [
    ["ci.yml", read(CI)],
    ["release.yml", read(RELEASE)],
  ]) {
    for (const asset of assets) {
      for (const marker of [
        asset.toolUrl,
        asset.toolDigest,
        asset.runtimeUrl,
        asset.runtimeDigest,
      ]) {
        assert.ok(text.includes(marker), `${file} must contain ${marker}`);
      }
      assert.equal(
        text.split(asset.runtimeUrl).length - 1,
        1,
        `${file} has one ${asset.arch} runtime source URL`,
      );
      assert.equal(
        text.split(asset.toolUrl).length - 1,
        1,
        `${file} has one ${asset.arch} tool source URL`,
      );
    }
    for (const marker of [
      toolCommit,
      runtimeCommit,
      'tool="$RUNNER_TEMP/appimagetool-${appimage_arch}.AppImage"',
      'runtime="$RUNNER_TEMP/appimage-type2-runtime-${appimage_arch}"',
      "tool_url=",
      "tool_sha256=",
      "runtime_url=",
      "runtime_sha256=",
      '"$tool_url"',
      '"$runtime_url"',
      '"$tool_sha256" "$tool" | sha256sum --check -',
      '"$runtime_sha256" "$runtime" | sha256sum --check -',
      'echo "tool=$tool" >> "$GITHUB_OUTPUT"',
      'echo "runtime=$runtime" >> "$GITHUB_OUTPUT"',
      "APPIMAGE_TOOL: ${{ steps.appimage_tool.outputs.tool }}",
      "APPIMAGETOOL_RUNTIME_FILE: ${{ steps.appimage_tool.outputs.runtime }}",
    ]) {
      assert.ok(text.includes(marker), `${file} must contain ${marker}`);
    }
    assert.match(
      text,
      /--location \\\n\s+"\$tool_url" \\\n\s+--output "\$tool"/,
      `${file} downloads the pinned tool URL`,
    );
    assert.match(
      text,
      /--location \\\n\s+"\$runtime_url" \\\n\s+--output "\$runtime"/,
      `${file} downloads the pinned runtime URL`,
    );
    assert.match(
      text,
      /if \[ ! -x "\$APPIMAGE_TOOL" \] \|\| \[ ! -s "\$APPIMAGETOOL_RUNTIME_FILE" \]; then/,
    );
  }
  const appImageScript = read(path.join(REPO_ROOT, "apps/desktop/scripts/package-appimage.mjs"));
  assert.match(
    appImageScript,
    /const APPIMAGE_ARCHITECTURES = \{ x64: "x86_64", arm64: "aarch64" \};/,
  );
  assert.match(
    appImageScript,
    /env: \{ \.\.\.process\.env, ARCH: appImageArch, APPIMAGE_EXTRACT_AND_RUN: "1" \}/,
  );
  assert.doesNotMatch(
    appImageScript,
    /runtime-x86_64|type2-runtime|APPIMAGETOOL_RUNTIME_FILE\s*=/,
    "runtime acquisition stays in the verified workflow, not the packager",
  );
});

test("release builds Linux package formats only after verified Linux packaging", () => {
  const release = read(RELEASE);
  const ci = read(CI);
  const maintenance = read(MAINTENANCE);
  const build = release.slice(release.indexOf("  build:"), release.indexOf("  candidate:"));
  const packageIndex = build.indexOf(
    'npm run package --workspace @slapgene/desktop -- --target "${{ matrix.platform }}/${{ matrix.arch }}"',
  );
  const debIndex = build.indexOf("npm run package:deb --workspace @slapgene/desktop");
  const rpmIndex = build.indexOf("npm run package:rpm --workspace @slapgene/desktop");
  const appImageIndex = build.indexOf("npm run package:appimage --workspace @slapgene/desktop");
  assert.ok(
    packageIndex > 0 && debIndex > packageIndex && rpmIndex > debIndex && appImageIndex > rpmIndex,
    "Linux package formats must follow verified packaging in deb, rpm, appimage order",
  );
  assert.match(
    build,
    /Package and verify target artifact[\s\S]*?npm run package --workspace @slapgene\/desktop[\s\S]*?npm run package:verify --workspace @slapgene\/desktop[\s\S]*?Build Debian package from verified Linux artifact/,
  );
  assert.doesNotMatch(maintenance, /package:deb/);
  const validate = ci.slice(ci.indexOf("  focused:"), ci.indexOf("  comprehensive:"));
  assert.doesNotMatch(validate, /package:deb/);
  const ciPlatform = ci.slice(ci.indexOf("  platform-package:"));
  for (const command of [
    'npm run package:deb --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
    'npm run package:rpm --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
    'npm run package:appimage --workspace @slapgene/desktop -- --arch "${{ matrix.arch }}"',
  ]) {
    assert.ok(ciPlatform.includes(command), command);
  }
  const desktopScripts = JSON.parse(
    read(path.join(REPO_ROOT, "apps/desktop/package.json")),
  ).scripts;
  assert.equal(
    desktopScripts["package:deb"],
    "node scripts/package-deb.mjs",
    "existing Debian packager script is preserved",
  );
  assert.ok(existsSync(path.join(REPO_ROOT, "apps/desktop/scripts/package-deb.mjs")));
  const rpmScript = read(path.join(REPO_ROOT, "apps/desktop/scripts/package-rpm.mjs"));
  assert.match(rpmScript, /const RPM_ARCHITECTURES = \{ x64: "x86_64", arm64: "aarch64" \};/);
  assert.ok(
    rpmScript.includes("`slapgene-${version}-1.${rpmArch}.rpm`"),
    "RPM output name must match the release candidate glob",
  );
  assert.equal(desktopScripts["package:rpm"], "node scripts/package-rpm.mjs");
  assert.equal(desktopScripts["package:appimage"], "node scripts/package-appimage.mjs");
  assert.equal(desktopScripts["package:windows"], "node scripts/package-windows.mjs");
  assert.equal(desktopScripts["package:dmg"], "node scripts/package-dmg.mjs");
});

test("release installs deps per build job and stages without destructive cleanup", () => {
  const text = read(RELEASE);
  assert.equal((text.match(/uses: \.\/\.github\/actions\/node-setup/g) ?? []).length, 1);
  assert.doesNotMatch(text, /rm -rf/);
  assert.match(
    text,
    /stage="\.opencode\/work\/slapgene-release-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}-\$\{\{ matrix\.artifact \}\}"/,
  );
  assert.match(text, /if \[ -e "\$stage" \]; then/);
  assert.match(text, /echo "stage=\$stage" >> "\$GITHUB_OUTPUT"/);
  assert.match(text, /path: \$\{\{ steps\.stage_platform\.outputs\.stage \}\}\/\*/);
  assert.match(
    text,
    /stage="\$RUNNER_TEMP\/slapgene-rc-candidate-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}"/,
  );
  assert.match(text, /path: \$\{\{ steps\.stage_candidate\.outputs\.stage \}\}\/\*/);
  const preflight = text.slice(text.indexOf("  preflight:"), text.indexOf("  build:"));
  assert.doesNotMatch(preflight, /node-setup|make check|npm audit|generate-sbom/);
  const build = text.slice(text.indexOf("  build:"), text.indexOf("  candidate:"));
  for (const marker of [
    "npm run check",
    "npm audit --omit=dev",
    "generate-sbom.mjs --check",
    "Run CI workflow and classifier tests",
  ]) {
    assert.doesNotMatch(
      build,
      new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      `release build must not repeat preflight-proven step: ${marker}`,
    );
  }
  assert.doesNotMatch(build, /make check/, "release build must not require make on Windows");
});

test("workflows remain credential-free, least privilege and publication is gated", () => {
  for (const file of [CI, MAINTENANCE, RELEASE, SECURITY, NODE_SETUP]) {
    const text = read(file);
    assert.doesNotMatch(text, /secrets\./, path.basename(file));
    assert.doesNotMatch(text, /--no-sandbox/, path.basename(file));
    assert.doesNotMatch(text, /package:flatpak/, path.basename(file));
  }
  for (const file of [CI, MAINTENANCE, RELEASE, SECURITY]) {
    const text = read(file);
    assert.match(text, /permissions:\s*\n\s+contents: read/, path.basename(file));
    assert.doesNotMatch(
      text,
      /pull-requests: write|packages: write|id-token: write|attestations: write|security-events: write/,
      path.basename(file),
    );
  }
  const release = read(RELEASE);
  assert.equal((release.match(/contents: write/g) ?? []).length, 1);
  assert.match(
    release,
    /publish:[\s\S]*?environment: release-draft[\s\S]*?permissions:\s*\n\s+contents: write/,
  );
  assert.match(
    release,
    /if: github\.event_name == 'workflow_dispatch' && inputs\.create_draft == true/,
  );
  assert.match(release, /draft: true/);
  assert.doesNotMatch(release, /draft: false/);
  assert.doesNotMatch(release, /gh release create|gh release upload/);
  assert.doesNotMatch(read(CI), /contents: write/);
  assert.doesNotMatch(read(MAINTENANCE), /contents: write/);
  assert.doesNotMatch(read(SECURITY), /contents: write/);
});

test("CI and maintenance setup runs the workflow tests; release preflight proves them", () => {
  for (const [file, text] of [
    ["ci.yml", read(CI)],
    ["maintenance.yml", read(MAINTENANCE)],
  ]) {
    const setups = (text.match(/uses: \.\/\.github\/actions\/node-setup/g) ?? []).length;
    const testRuns = (text.match(/- name: Run CI workflow and classifier tests/g) ?? []).length;
    assert.equal(testRuns, setups, file);
  }
  const release = read(RELEASE);
  assert.equal((release.match(/uses: \.\/\.github\/actions\/node-setup/g) ?? []).length, 1);
  assert.equal(
    (release.match(/- name: Run CI workflow and classifier tests/g) ?? []).length,
    0,
    "release artifact jobs must not repeat the workflow tests proven by preflight",
  );
  const rules = read(path.join(REPO_ROOT, "scripts/ci/complete-run.jq"));
  assert.ok(rules.includes("Run CI workflow and classifier tests"));
});

test("dependency review runs only for public repositories and does not request write permissions", () => {
  const text = read(SECURITY);
  assert.match(text, /on:\s*\n\s+pull_request:\s*\n\s+branches: \[main\]/);
  assert.match(text, /if: github\.event\.repository\.private == false/);
  assert.match(text, /uses: actions\/dependency-review-action@[0-9a-f]{40}/);
  assert.match(text, /fail-on-severity: high/);
  assert.match(text, /comment-summary-in-pr: never/);
  assert.doesNotMatch(text, /permissions:\s*\n\s+contents: write/);
  assert.doesNotMatch(text, /pull-requests: write/);
});

test("workflow actions are pinned to Node 24-compatible releases", () => {
  const expectedActions = {
    "actions/checkout": {
      sha: "3d3c42e5aac5ba805825da76410c181273ba90b1",
      version: "7.0.1",
    },
    "actions/setup-node": {
      sha: "8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
      version: "7.2.0",
    },
    "actions/upload-artifact": {
      sha: "cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      version: "7.0.2",
    },
    "actions/download-artifact": {
      sha: "9000827ccba6bdab643e8b6fd33ac0654aef8333",
      version: "8.0.2",
    },
    "actions/dependency-review-action": {
      sha: "bbc44d14a204704ccc493733616cd1e93a0321ec",
      version: "5.0.1",
    },
    "softprops/action-gh-release": {
      sha: "4b16ca36ffa01f3b44351ceb81325d21f48602d5",
      version: "3.1.1",
    },
  };
  const seen = new Map(Object.keys(expectedActions).map((action) => [action, 0]));
  for (const file of [CI, MAINTENANCE, RELEASE, SECURITY, NODE_SETUP]) {
    const text = read(file);
    const relative = path.relative(REPO_ROOT, file);
    for (const match of text.matchAll(/^\s*-?\s*uses:\s*([^\s#@]+)@([^\s#]+)(?:\s+#\s*(.*))?$/gm)) {
      const [, action, ref, comment] = match;
      const expected = expectedActions[action];
      if (!expected) continue;
      assert.equal(ref, expected.sha, `${relative} pins ${action} to ${expected.version}`);
      assert.equal(
        comment?.trim(),
        `v${expected.version}`,
        `${relative} comments ${action} version accurately`,
      );
      seen.set(action, seen.get(action) + 1);
    }
  }
  for (const [action, count] of seen) {
    assert.ok(count > 0, `${action} is referenced by active workflow or composite action`);
  }
});

test("workflows keep SHA-pinned actions and reference existing command paths", () => {
  const workflowFiles = [CI, MAINTENANCE, RELEASE, SECURITY, NODE_SETUP];
  for (const file of workflowFiles) {
    const text = read(file);
    const uses = [...text.matchAll(/^\s*-?\s*uses:\s*(.+)$/gm)].map((match) => match[1].trim());
    for (const use of uses) {
      if (use.startsWith("./")) continue;
      assert.match(
        use,
        /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}(\s+#.*)?$/,
        `${path.relative(REPO_ROOT, file)} has an unpinned action: ${use}`,
      );
    }
  }
  for (const file of [CI, MAINTENANCE, RELEASE]) {
    const text = read(file);
    for (const match of text.matchAll(
      /(?:^|[\s"'`])((?:scripts|apps\/desktop\/test|apps\/desktop\/packaging)\/[A-Za-z0-9_./-]+\.(?:mjs|js|py|sh|ts|apparmor))/gm,
    )) {
      const relative = match[1];
      assert.ok(existsSync(path.join(REPO_ROOT, relative)), `${relative} referenced by ${file}`);
    }
  }
  const rootScripts = JSON.parse(read(path.join(REPO_ROOT, "package.json"))).scripts;
  for (const script of [
    "check",
    "formats:build",
    "desktop:build",
    "package",
    "mutate:core",
    "mutate:formats",
  ]) {
    assert.equal(typeof rootScripts[script], "string", `root script ${script}`);
  }
  const adapterScripts = JSON.parse(
    read(path.join(REPO_ROOT, "packages/ove-adapter/package.json")),
  ).scripts;
  assert.equal(typeof adapterScripts.verify, "string");
});
