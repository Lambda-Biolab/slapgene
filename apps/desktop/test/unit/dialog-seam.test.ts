import { describe, expect, it } from "vitest";

import { createDialogSeam } from "../../src/main/dialog-seam";

describe("dialog seam History PDF target", () => {
  it("shares the save-path slot with the other text exports and publishes only controls", async () => {
    const seam = createDialogSeam({ isPackaged: false, seamEnabled: true, userDataDir: null });
    expect(seam).not.toBeNull();
    if (seam === null) return;

    seam.setNextSavePath("/tmp/history.pdf");
    await expect(seam.pickHistoryPdfPath("history.pdf")).resolves.toBe("/tmp/history.pdf");
    await expect(seam.pickHistoryPdfPath("history.pdf")).resolves.toBeNull();

    seam.setNextSavePath("/tmp/history.txt");
    await expect(seam.pickTextSavePath("history.txt")).resolves.toBe("/tmp/history.txt");
    await expect(seam.pickTextSavePath("history.txt")).resolves.toBeNull();
  });

  it("never exists when packaged or when the test seam is disabled", () => {
    expect(createDialogSeam({ isPackaged: true, seamEnabled: true, userDataDir: null })).toBeNull();
    expect(
      createDialogSeam({ isPackaged: false, seamEnabled: false, userDataDir: null }),
    ).toBeNull();
  });
});
