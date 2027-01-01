# Refresh the manual screenshots

Use these steps when a control or layout changes. Compare the current figures
with the running desktop app and replace only the affected images.

## Run the capture pass

Use a clean checkout with Node 24.13.1, npm 11.8.0 and an Electron desktop
session. Follow [development setup](../../DEVELOPMENT.md). Run these commands
from the repository root in Bash. The temporary spec uses the repository's
isolated Electron fixture and file chooser. It reads only checked-in examples.
The History suite has its own output directory and a six-minute test timeout.
If it times out, check which images finished and report the incomplete run
separately from any figures you reviewed. On headless Linux prefix
each Playwright invocation with `xvfb-run -a`.

```bash
set -eu
npm ci --legacy-peer-deps
npm run build
export SLAPGENE_ARTIFACTS_DIR="$(mktemp -d)"
export SLAPGENE_E2E_WINDOW_SIZE=large
echo "Review captures in $SLAPGENE_ARTIFACTS_DIR"
spec=apps/desktop/test/e2e/manual-local.spec.ts
test ! -e "$spec"
awk '/^~~~ts$/{copy=1;next} /^~~~$/{copy=0} copy' docs/development/manual-captures.md > "$spec"
trap 'rm -f "$spec"' EXIT
(
  cd apps/desktop
  ../../node_modules/.bin/playwright test manual-local.spec.ts --workers=1
  export SLAPGENE_HV07_CAPTURE_DIR="$SLAPGENE_ARTIFACTS_DIR/history"
  mkdir -p "$SLAPGENE_HV07_CAPTURE_DIR"
  ../../node_modules/.bin/playwright test --config playwright.evidence.config.ts hv07-history-prototype-capture.spec.ts
)
rm -f "$spec"
trap - EXIT
```

### Temporary Playwright spec

~~~ts
import path from "node:path";
import { test, expect, APP_ROOT } from "./fixtures";

test("manual controls", async ({ electronApp, appWindow: page, artifactsDir }) => {
  test.setTimeout(120_000);
  const id = (name: string) => page.getByTestId(name);
  const menu = async (name: string, item: string) => {
    for (const label of [name, item]) {
      await page.getByRole("menuitem", { name: label, exact: true }).click();
    }
  };
  const view = (name: string) => page.getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true }).click();
  const shot = async (name: string) => {
    await page.mouse.move(1, 1);
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.screenshot({ path: path.join(artifactsDir, name + ".png"),
      animations: "disabled", scale: "css" });
  };
  const open = async (file: string, count: number) => {
    await electronApp.evaluate((_electron, target) => {
      const g = globalThis as typeof globalThis & {
        __slapgeneTestSeam: { setNextOpenPath(path: string): void }
      };
      g.__slapgeneTestSeam.setNextOpenPath(target);
    }, path.resolve(APP_ROOT, "../..", file));
    await page.getByRole("button", { name: "Open File", exact: true }).click();
    await expect(id("document-tab")).toHaveCount(count);
  };
  await open("docs/media/pUC19-M77789.2.gb", 1);
  await view("Features");
  await page.getByPlaceholder("Filter features").fill("pBR322");
  await expect(id("features-table-row")).toHaveCount(3);
  await shot("filtered-features");
  await id("features-table-row").first().click();
  await menu("Features", "Edit Feature…");
  await expect(id("feature-edit-dialog")).toBeVisible();
  await shot("feature-editor");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await view("Sequence");
  await menu("Edit", "Find…");
  await id("find-input").fill("pBR322");
  await expect(id("find-count")).toContainText("of");
  await shot("find");
  await id("find-close").click();
  await view("Enzymes");
  await expect(id("enzyme-overview-row").first()).toBeVisible();
  await shot("numbers");
  await id("overview-lines").click();
  await expect(id("overview-lines")).toHaveAttribute("aria-pressed", "true");
  await shot("lines");
  await menu("File", "Export ▸");
  await expect(id("export-target")).toBeVisible();
  await shot("export");
  await page.keyboard.press("Escape");
  await expect(id("export-target")).toHaveCount(0);
  await menu("Edit", "Preferences…");
  await expect(id("preferences-dialog")).toBeVisible();
  await id("preference-section-display").click();
  await expect(id("preference-show-info-panel")).toBeVisible();
  await shot("preferences");
  await id("preferences-dialog").getByRole("button", { name: "Cancel" }).click();
  await open("packages/formats/test/fixtures/annotated_preservation.dna", 2);
  await view("Primers");
  await expect(id("primers-table-row")).toHaveCount(2);
  await id("primers-table-row").first().click();
  await expect(id("inspector-primer-sequence")).toBeVisible();
  await shot("primer-table");
  await id("pane-split-side-by-side").click();
  await expect(id("pane-close").first()).toBeVisible();
  await shot("split");
});
~~~

## Turn the captures into figures

Use the left-hand caption style in [the toolbar figure](../media/guide-toolbar.png).
Crop the control and its consequence together. Keep screenshots at readable
scale, use a white panel with a pale teal gutter and dark teal headings,
and retain the exact UI wording. Explain the same point in the prose and
provide descriptive alt text. Never redraw a state or stage a mock dialog.

| Raw image or local source | Placement and acceptance check |
| --- | --- |
| filtered-features | [Tour](../user-guide.md#find-a-feature-by-name). Keep the filter, count and three locations together. |
| feature-editor | [Features](../tables.md#add-or-correct-a-label). Show Name, Type and the controls for applying or cancelling. |
| find, split, preferences | [Workspace](../workspace.md). Pair Find with its count. Show both view tabs and the different row counts. Show a working preference with the Save button. |
| numbers, lines | [Enzymes](../tables.md#enzymes). Pair the same rows in the two modes. Keep the Sites heading and visibility control. |
| primer-table | [Primers](../tables.md#primers). Keep the selected row and selection label visible. Include the inspector if the caption mentions it. Identify this as a different example from the tour. |
| export | [Export](../files.md#export-and-verify-a-copy). Show Range, Target format and the preservation summary. |
| History evidence suite | [History](../files.md#read-history). Pick a legible graph and selected event. Show an available recovery action. Use the graph and table cases in history-graph.spec.ts if more context is needed. |
| Extra captures | Use the isolated examples in trace.spec.ts and close-recovery.spec.ts under apps/desktop/test/e2e for the recovery choices. For the trace figure, import the checked-in real trace `docs/media/3730.ab1` (a Biopython test sample; see [attribution](../attribution.md#documentation-trace-sample)) and capture the loaded peaks with a live base readout. Never use a personal session. |

If a locator changes, inspect the corresponding e2e test and running UI.
Correct the temporary spec and rerun. If Info is hidden, open it before
checking the primer inspector. If a capture contains a spinner, blank pane,
private path or clipped text, recapture it. Keep raw images, reports and
the temporary spec out of Git.

Commit final `docs/media/guide-*.png` figures and their Markdown references
together. Review each page at GitHub reading width. Run the following from
the repository root against the updated branch.

```bash
git diff --check origin/main HEAD
node scripts/ci/check-docs.mjs --base origin/main --head HEAD
```

Report the tested commit, OS, display scale, screenshots replaced and any
remaining gaps on the documentation PR. Leave application code and tests unchanged.
