/**
 * Behavioural regression spec for the CU11 capture measurement helpers.
 *
 * Runs against plain Chromium (no Electron) so the geometry and scroll-state
 * contracts are tested directly, without launching the capture matrix.
 */
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";

import { measureControlFit } from "../fixtures/cu11/measurement";
import { measureContrast } from "../fixtures/cu11/representative-capture";

function installedChromium(): string | undefined {
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(os.homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return undefined;
  for (const name of readdirSync(cache)
    .filter((entry) => /^chromium-\d+$/u.test(entry))
    .sort((left, right) => Number(right.split("-")[1]) - Number(left.split("-")[1]))) {
    const candidate = path.join(cache, name, "chrome-linux64", "chrome");
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function launchChromium(): Promise<{ browser: Browser; page: Page }> {
  const executablePath = installedChromium();
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
    ...(executablePath === undefined ? {} : { executablePath }),
  });
  const page = await browser.newPage({ viewport: { width: 640, height: 420 } });
  return { browser, page };
}

test.describe("CU11 capture measurement", () => {
  let browser: Browser;
  let page: Page;

  test.beforeEach(async () => {
    ({ browser, page } = await launchChromium());
  });

  test.afterEach(async () => {
    await browser.close();
  });

  test("reports an initially visible control with its own geometry", async () => {
    await page.setContent(`
      <button data-testid="visible-control"
        style="display:block;width:120px;height:32px;margin:20px">Visible</button>
    `);
    const facts = await measureControlFit(
      page,
      page.getByTestId("visible-control"),
      "visible control",
    );
    expect(facts.state).toBe("visible");
    expect(facts.blockers).toEqual([]);
    expect(facts.scrollOwners.some((owner) => owner.identity === "document")).toBe(true);
  });

  test("classifies a control clipped by an overflow-hidden ancestor as clipped", async () => {
    await page.setContent(`
      <div data-testid="clipper"
        style="width:220px;height:50px;overflow:hidden;border:1px solid #000">
        <div style="height:40px"></div>
        <button data-testid="clipped-control"
          style="display:block;width:120px;height:32px">Target</button>
      </div>
      <div style="height:400px"></div>
    `);
    const facts = await measureControlFit(
      page,
      page.getByTestId("clipped-control"),
      "clipped control",
    );
    expect(facts.state).toBe("clipped");
    expect(
      facts.blockers.some(
        (blocker) =>
          blocker.kind === "ancestor" &&
          blocker.identity.includes("clipper") &&
          blocker.overflowY === "hidden" &&
          (blocker.cut?.bottom ?? 0) > 0,
      ),
    ).toBe(true);
    const clipper = facts.scrollOwners.find((owner) => owner.identity.includes("clipper"));
    expect(clipper?.hiddenOverflow.y).toBe(true);
    expect(clipper?.userScrollable.y).toBe(false);
    expect(clipper?.effective).toBe(false);
    expect(
      await page.getByTestId("clipper").evaluate((node) => (node as HTMLElement).scrollTop),
      "programmatic hidden-overflow scrolling is not used",
    ).toBe(0);
  });

  test("keeps inner and outer scroll while classifying a genuinely reachable control", async () => {
    await page.setContent(`
      <div data-testid="outer"
        style="width:300px;height:180px;overflow:auto;border:1px solid #000">
        <div style="height:120px">header</div>
        <div data-testid="inner"
          style="width:240px;height:100px;overflow:auto;border:1px solid #000">
          <div style="height:100px">inner header</div>
          <button data-testid="reachable-control"
            style="display:block;width:140px;height:32px">Reachable</button>
          <div style="height:160px">tail</div>
        </div>
        <div style="height:200px">outer tail</div>
      </div>
    `);
    const initial = await page.evaluate(() => {
      const outer = document.querySelector('[data-testid="outer"]') as HTMLElement;
      const inner = document.querySelector('[data-testid="inner"]') as HTMLElement;
      outer.scrollTop = 24;
      inner.scrollTop = 12;
      return { outer: outer.scrollTop, inner: inner.scrollTop };
    });
    expect(initial).toEqual({ outer: 24, inner: 12 });

    const facts = await measureControlFit(
      page,
      page.getByTestId("reachable-control"),
      "reachable control",
    );
    expect(facts.state).toBe("reachable");
    expect(facts.blockers).toEqual([]);
    const outerOwner = facts.scrollOwners.find((owner) => owner.identity.includes("outer"));
    const innerOwner = facts.scrollOwners.find((owner) => owner.identity.includes("inner"));
    expect(outerOwner).toMatchObject({
      userScrollable: { y: true },
      effective: true,
      offset: { y: 24 },
    });
    expect(innerOwner).toMatchObject({
      userScrollable: { y: true },
      effective: true,
      offset: { y: 12 },
    });
    expect(facts.nestedUi.length).toBeGreaterThan(0);

    const after = await page.evaluate(() => {
      const outer = document.querySelector('[data-testid="outer"]') as HTMLElement;
      const inner = document.querySelector('[data-testid="inner"]') as HTMLElement;
      return { outer: outer.scrollTop, inner: inner.scrollTop };
    });
    expect(after, "measurement preserves the intended inner and outer scroll").toEqual(initial);
  });

  test("keeps inner and outer scroll when contrast probing needs a temporary reveal", async () => {
    await page.setContent(`
      <div id="scope" data-testid="scope"
        style="position:relative;width:360px;height:220px">
        <div data-testid="outer"
          style="width:360px;height:180px;overflow:auto;background:rgb(30,31,34)">
          <div style="height:140px"></div>
          <div data-testid="inner"
            style="width:300px;height:160px;overflow:auto;background:rgb(30,31,34)">
            <div style="height:220px"></div>
            <div class="static-sequence-preview"
              style="width:280px;height:100px;background:rgb(30,31,34)">
              <svg width="260" height="80">
                <g class="ve-row-item-sequence">
                  <text x="4" y="24"
                    style="fill:rgb(232,233,234);font-size:18px">ACGTACGT</text>
                </g>
              </svg>
            </div>
          </div>
        </div>
      </div>
    `);
    await page.evaluate(() => {
      (document.querySelector('[data-testid="outer"]') as HTMLElement).scrollTop = 40;
      (document.querySelector('[data-testid="inner"]') as HTMLElement).scrollTop = 80;
    });
    const before = await page.evaluate(() => ({
      outer: (document.querySelector('[data-testid="outer"]') as HTMLElement).scrollTop,
      inner: (document.querySelector('[data-testid="inner"]') as HTMLElement).scrollTop,
    }));

    const results = await measureContrast(page, '[data-testid="scope"]', [
      {
        label: "synthetic sequence bases",
        selector: ".ve-row-item-sequence text",
        property: "fill",
        surface: ".static-sequence-preview",
        threshold: 4.5,
      },
    ]);

    expect(results).toHaveLength(1);
    expect(results[0]?.found).toBe(1);
    const after = await page.evaluate(() => ({
      outer: (document.querySelector('[data-testid="outer"]') as HTMLElement).scrollTop,
      inner: (document.querySelector('[data-testid="inner"]') as HTMLElement).scrollTop,
    }));
    expect(after, "contrast probing restores every scroll ancestor").toEqual(before);
  });

  test("separates overlapping UI scrollports from scrollable OVE content", async () => {
    await page.setContent(`
      <div data-testid="ui-outer"
        style="width:320px;height:180px;overflow:auto;border:1px solid #000">
        <div style="height:40px"></div>
        <div data-testid="ui-inner"
          style="width:260px;height:150px;overflow:auto;border:1px solid #000">
          <div style="height:50px"></div>
          <div class="static-sequence-preview"
            style="width:240px;height:130px;background:rgb(30,31,34)">
            <div class="veRowView" style="height:90px;overflow-y:auto">
              <div style="height:80px"></div>
              <button data-testid="nested-target"
                style="display:block;width:140px;height:32px">Target</button>
              <div style="height:120px"></div>
            </div>
          </div>
        </div>
      </div>
    `);
    const facts = await measureControlFit(page, page.getByTestId("nested-target"), "nested target");
    expect(facts.scrollOwners.some((owner) => owner.identity.includes("ui-outer"))).toBe(true);
    expect(facts.scrollOwners.some((owner) => owner.identity.includes("ui-inner"))).toBe(true);
    expect(facts.scrollOwners.some((owner) => owner.ove)).toBe(true);
    expect(facts.nestedUi.length).toBeGreaterThan(0);
    expect(facts.nestedUi.every((pair) => !pair.ove)).toBe(true);
    expect(facts.nestedOve.some((pair) => pair.ove)).toBe(true);
  });

  test("reports a sticky occluder as a clipped blocker", async () => {
    await page.setContent(`
      <div style="position:relative;width:300px;height:200px">
        <div style="position:sticky;top:0;height:60px;background:#fff;z-index:2">Header</div>
        <button data-testid="covered-control"
          style="display:block;width:140px;height:32px;margin-top:-32px">Covered</button>
      </div>
    `);
    const facts = await measureControlFit(
      page,
      page.getByTestId("covered-control"),
      "covered control",
    );
    expect(facts.state).toBe("clipped");
    expect(facts.blockers.some((blocker) => blocker.kind === "occlusion")).toBe(true);
  });
});
