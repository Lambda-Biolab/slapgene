/**
 * The aggregate every shortcut path reads, proven field by field.
 *
 * The fixture is typed as `OpenDialogs`, and the field list under test comes
 * from `Object.keys` of the open fixture. There is deliberately no second list
 * of dialogs here: a field added to the interface has to be added to the
 * fixtures, and the walk then proves the aggregate counts it. A test that
 * carried its own list of dialog names would keep passing while the aggregate
 * silently ignored the new one.
 *
 * `assemblyEntry` is the one exception, and the assertion below names it so the
 * exception has to be argued if anyone later makes it a signal.
 */
import { describe, expect, it } from "vitest";

import { dialogsOpen } from "../../src/renderer/src/dialogs/dialogs-open";
import type { OpenDialogs } from "../../src/renderer/src/dialogs/registry";
import type { RecordInspectionSuccess } from "../../src/shared/ipc";

const RECORD_INSPECTION: RecordInspectionSuccess = {
  ok: true,
  kind: "records",
  inspectionId: "inspection-1",
  formatId: "genbank",
  fileName: "records.gb",
  records: [],
  failures: [],
  diagnostics: [],
};

/** Every field at its closed value; the optional fields are absent. */
const CLOSED: OpenDialogs = {
  fileDialog: null,
  closeRequest: null,
  recovery: null,
  records: null,
  primerDatabase: false,
  preferences: false,
  goldenGateSettings: false,
  gel: false,
  enzymePicker: false,
  enzymeSets: false,
  digest: false,
  methylation: false,
  dnaEnds: false,
  rnaFold: false,
  dnaCalculations: false,
  proteinProperties: false,
  topology: false,
  orf: false,
  crispr: false,
  pcrPrimer: false,
  pcr: null,
  mutagenesis: false,
  assembly: null,
  physicalCloningMode: null,
  gatewayCommand: null,
  primerEditor: null,
  primerSelection: false,
  primerColor: false,
  hybridizationParameters: false,
  featureEditor: null,
  featureColor: false,
  translationEditor: null,
  featureExport: false,
  annotationRefusal: null,
  trace: false,
  contig: false,
  alignTwo: false,
  aboutTab: null,
};

/**
 * Every field at its open value, including the optional ones, so setting one
 * alone is a meaningful test of the aggregate.
 */
const OPENED: OpenDialogs = {
  fileDialog: "export",
  closeRequest: {
    documentId: "doc-1",
    documentName: "Dirty document",
    busy: false,
    error: null,
    canCloseWithRecovery: true,
  },
  recovery: [
    {
      recoveryId: "recovery-1",
      documentName: "Recovered document",
      formatId: "genbank",
      journalRevision: 1,
      savedRevision: 0,
      createdAt: "2026-01-02T03:04:05.000Z",
      action: "promote",
      reason: "newer-unsaved",
    },
  ],
  records: RECORD_INSPECTION,
  primerDatabase: true,
  preferences: true,
  goldenGateSettings: true,
  gel: true,
  enzymePicker: true,
  enzymeSets: true,
  digest: true,
  deleteFragment: true,
  insertLigation: "insert-fragment",
  coordinateDialog: "go-to",
  methylation: true,
  dnaEnds: true,
  rnaFold: true,
  dnaCalculations: true,
  proteinProperties: true,
  topology: true,
  orf: true,
  codonUsage: true,
  codonOptimisation: true,
  silentSite: true,
  reverseTranslate: true,
  crispr: true,
  pcrPrimer: true,
  pcr: "amplify",
  mutagenesis: true,
  assembly: "gibson",
  assemblyEntry: "multi",
  physicalCloningMode: "ta",
  gatewayCommand: { mode: "lr", arity: 2 },
  primerEditor: "add",
  primerSelection: true,
  primerColor: true,
  hybridizationParameters: true,
  featureEditor: "add",
  featureColor: true,
  translationEditor: "add",
  featureExport: true,
  annotationRefusal: { title: "Refused", message: "The gesture cannot run" },
  trace: true,
  contig: true,
  alignTwo: true,
  aboutTab: "about",
};

const NO_EXTRAS = { primerRemoval: false, featureRemoval: false };

describe("dialogsOpen", () => {
  it("is false when every dialog field is closed", () => {
    expect(dialogsOpen(CLOSED, NO_EXTRAS)).toBe(false);
  });

  it("is true for every open signal in OpenDialogs", () => {
    for (const key of Object.keys(OPENED) as readonly (keyof OpenDialogs)[]) {
      if (key === "assemblyEntry") continue;
      const only = { ...CLOSED, [key]: OPENED[key] };
      expect(dialogsOpen(only, NO_EXTRAS), String(key)).toBe(true);
    }
  });

  it("does not count assemblyEntry, which is set while its dialog is closed", () => {
    const closedWithEntry = {
      ...CLOSED,
      assemblyEntry: "multi",
    } as OpenDialogs;
    expect(dialogsOpen(closedWithEntry, NO_EXTRAS)).toBe(false);
  });

  it("counts each removal confirmation while its id is set", () => {
    expect(dialogsOpen(CLOSED, { primerRemoval: true, featureRemoval: false })).toBe(true);
    expect(dialogsOpen(CLOSED, { primerRemoval: false, featureRemoval: true })).toBe(true);
  });
});
