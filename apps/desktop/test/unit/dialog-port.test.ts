import { beforeEach, describe, expect, it, vi } from "vitest";

const showOpenDialog = vi.hoisted(() => vi.fn());
const showSaveDialog = vi.hoisted(() => vi.fn());

vi.mock("electron", () => ({
  dialog: { showOpenDialog, showSaveDialog },
}));

import { createElectronDialogPort } from "../../src/main/dialog-port";

beforeEach(() => {
  showOpenDialog.mockReset();
  showSaveDialog.mockReset();
});

describe("document dialog branding", () => {
  it("names the open dialog for SlapGene", async () => {
    showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ["/tmp/pUC19.dna"],
    });
    const port = createElectronDialogPort(() => null);

    await expect(port.pickOpenPath()).resolves.toBe("/tmp/pUC19.dna");

    expect(showOpenDialog).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Open SlapGene File" }),
    );
  });
});

describe("save dialog filters", () => {
  it("opens the feature export sheet for a tab-delimited suggestion", async () => {
    showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: "/tmp/Features from pUC19.txt",
    });
    const port = createElectronDialogPort(() => null);

    await port.pickSavePath("Features from pUC19.txt");

    expect(showSaveDialog).toHaveBeenCalledWith({
      title: "Export Feature Data",
      defaultPath: "Features from pUC19.txt",
      filters: [
        { name: "Tab-delimited values", extensions: ["txt"] },
        { name: "Comma-separated values", extensions: ["csv"] },
      ],
    });
  });

  it("opens a primer order sheet with the tab filter only", async () => {
    showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: "/tmp/Primers from pUC19.txt",
    });
    const port = createElectronDialogPort(() => null);

    await port.pickSavePath("Primers from pUC19.txt", "primer-export");

    expect(showSaveDialog).toHaveBeenCalledWith({
      title: "Export Primer Data",
      defaultPath: "Primers from pUC19.txt",
      filters: [{ name: "Tab-delimited values", extensions: ["txt"] }],
    });
  });

  it("puts the comma filter first for a comma-separated suggestion", async () => {
    showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: "/tmp/Features from pUC19.csv",
    });
    const port = createElectronDialogPort(() => null);

    await port.pickSavePath("Features from pUC19.csv");

    expect(showSaveDialog).toHaveBeenCalledWith({
      title: "Export Feature Data",
      defaultPath: "Features from pUC19.csv",
      filters: [
        { name: "Comma-separated values", extensions: ["csv"] },
        { name: "Tab-delimited values", extensions: ["txt"] },
      ],
    });
  });

  it("opens a PDF save sheet for the History-only PDF export", async () => {
    showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: "/tmp/history.pdf",
    });
    const port = createElectronDialogPort(() => null);

    await expect(port.pickHistoryPdfPath("history.pdf")).resolves.toBe("/tmp/history.pdf");

    expect(showSaveDialog).toHaveBeenCalledWith({
      title: "Export History as PDF",
      defaultPath: "history.pdf",
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
  });

  it("keeps the document filters for a gene-file suggestion", async () => {
    showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: "/tmp/pUC19.dna",
    });
    const port = createElectronDialogPort(() => null);

    await port.pickSavePath("pUC19.dna");

    expect(showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Save SlapGene File",
        defaultPath: "pUC19.dna",
        filters: expect.arrayContaining([
          expect.objectContaining({ name: "SlapGene sequence files" }),
        ]),
      }),
    );
  });
});
