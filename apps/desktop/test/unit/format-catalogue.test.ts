import {
  EMBL_CAPABILITIES,
  FASTA_CAPABILITIES,
  FASTQ_CAPABILITIES,
  FORMAT_IDS,
  GENBANK_CAPABILITIES,
  PLAIN_TEXT_CAPABILITIES,
  PLAIN_TEXT_FORMAT_ID,
  PROJECT_CAPABILITIES,
  SNAPGENE_CAPABILITIES,
} from "@slapgene/formats";
import { describe, expect, it } from "vitest";

import { DOCUMENT_FORMAT_IDS, type DocumentFormatId } from "../../src/shared/ipc";
import {
  BATCH_SOURCE_FORMATS,
  BATCH_TARGET_FORMATS,
  EXPORT_FORMATS,
  FORMAT_CATALOGUE,
  FORMAT_LABELS,
  IMPORT_FORMATS,
  formatCatalogueEntry,
  formatExtensions,
  primaryExtension,
} from "../../src/shared/format-catalogue";
import {
  detectDocumentFormat,
  documentExtension,
  documentExtensions,
  isBatchSourceFormat,
  pathMatchesFormat,
} from "../../src/main/document-format";

const CAPABILITIES: Readonly<Record<DocumentFormatId, unknown>> = Object.freeze({
  [DOCUMENT_FORMAT_IDS.snapgeneDna]: SNAPGENE_CAPABILITIES,
  [DOCUMENT_FORMAT_IDS.genbank]: GENBANK_CAPABILITIES,
  [DOCUMENT_FORMAT_IDS.fasta]: FASTA_CAPABILITIES,
  [DOCUMENT_FORMAT_IDS.fastq]: FASTQ_CAPABILITIES,
  [DOCUMENT_FORMAT_IDS.embl]: EMBL_CAPABILITIES,
  [DOCUMENT_FORMAT_IDS.plainText]: PLAIN_TEXT_CAPABILITIES,
  [DOCUMENT_FORMAT_IDS.opengeneProject]: PROJECT_CAPABILITIES,
});

const CAPABILITY_IDS = Object.freeze({
  [DOCUMENT_FORMAT_IDS.snapgeneDna]: FORMAT_IDS.snapgeneDna,
  [DOCUMENT_FORMAT_IDS.genbank]: FORMAT_IDS.genbank,
  [DOCUMENT_FORMAT_IDS.fasta]: FORMAT_IDS.fasta,
  [DOCUMENT_FORMAT_IDS.fastq]: FORMAT_IDS.fastq,
  [DOCUMENT_FORMAT_IDS.embl]: FORMAT_IDS.embl,
  [DOCUMENT_FORMAT_IDS.plainText]: PLAIN_TEXT_FORMAT_ID,
  [DOCUMENT_FORMAT_IDS.opengeneProject]: FORMAT_IDS.opengeneProject,
});

describe("format catalogue", () => {
  it("covers every document format exactly once", () => {
    const ids = FORMAT_CATALOGUE.map((entry) => entry.formatId);
    expect(new Set(ids)).toEqual(new Set(Object.values(DOCUMENT_FORMAT_IDS)));
    expect(ids).toHaveLength(Object.values(DOCUMENT_FORMAT_IDS).length);
  });

  it("mirrors the repository capabilities instead of a hand-written list", () => {
    for (const entry of FORMAT_CATALOGUE) {
      const capabilities = CAPABILITIES[entry.formatId] as {
        readonly formatId: string;
        readonly preserves: readonly string[];
        readonly omissions: readonly { readonly feature: string }[];
      };
      expect(entry.formatId).toBe(CAPABILITY_IDS[entry.formatId]);
      expect(capabilities.formatId).toBe(CAPABILITY_IDS[entry.formatId]);
      expect([...entry.preserves]).toEqual([...capabilities.preserves]);
      expect([...entry.omissions]).toEqual(
        capabilities.omissions.map((omission) => omission.feature),
      );
    }
  });

  it("declares the text formats as losing history, primers, methylation and edit markers", () => {
    for (const formatId of [
      DOCUMENT_FORMAT_IDS.fasta,
      DOCUMENT_FORMAT_IDS.fastq,
      DOCUMENT_FORMAT_IDS.embl,
    ]) {
      expect(formatCatalogueEntry(formatId).omissions).toEqual(
        expect.arrayContaining(["history", "primer-ids", "methylation", "edit-markers"]),
      );
    }
  });

  it("uses one extension table for detection, export names and dialog lists", () => {
    for (const entry of FORMAT_CATALOGUE) {
      expect(entry.extensions.length).toBeGreaterThan(0);
      for (const extension of entry.extensions) {
        expect(extension).toBe(extension.toLowerCase());
        expect(extension.startsWith(".")).toBe(true);
        expect(detectDocumentFormat(`/virtual/file${extension}`)).toBe(entry.formatId);
        expect(pathMatchesFormat(`/virtual/file${extension}`, entry.formatId)).toBe(true);
      }
    }
    expect(primaryExtension(DOCUMENT_FORMAT_IDS.fasta)).toBe(".fasta");
    expect(documentExtension(DOCUMENT_FORMAT_IDS.fasta)).toBe(".fasta");
    expect(documentExtensions(DOCUMENT_FORMAT_IDS.genbank)).toEqual([".gb", ".gbk", ".genbank"]);
    expect(formatExtensions(DOCUMENT_FORMAT_IDS.fastq)).toEqual([".fastq", ".fq"]);
    expect(detectDocumentFormat("/virtual/file.fa")).toBe(DOCUMENT_FORMAT_IDS.fasta);
    expect(detectDocumentFormat("/virtual/file.fq")).toBe(DOCUMENT_FORMAT_IDS.fastq);
    expect(detectDocumentFormat("/virtual/file.embl")).toBe(DOCUMENT_FORMAT_IDS.embl);
    expect(detectDocumentFormat("/virtual/file.txt")).toBe(DOCUMENT_FORMAT_IDS.plainText);
    expect(detectDocumentFormat("/virtual/file.seq")).toBe(DOCUMENT_FORMAT_IDS.plainText);
    expect(detectDocumentFormat("/virtual/file.TXT")).toBe(DOCUMENT_FORMAT_IDS.plainText);
    expect(detectDocumentFormat("/virtual/file.xyz")).toBeNull();
    expect(detectDocumentFormat("/virtual/file.project.sdna")).toBe(
      DOCUMENT_FORMAT_IDS.opengeneProject,
    );
    expect(detectDocumentFormat("/virtual/file.project.opengene")).toBeNull();
    expect(documentExtensions(DOCUMENT_FORMAT_IDS.opengeneProject)).toEqual([".sdna"]);
  });

  it("keeps plain text import-only while every other format stays writable", () => {
    const plain = formatCatalogueEntry(DOCUMENT_FORMAT_IDS.plainText);
    expect(plain.extensions).toEqual([".txt", ".seq"]);
    expect(plain.importable).toBe(true);
    expect(plain.exportable).toBe(false);
    expect(plain.batchSource).toBe(false);
    expect(plain.batchTarget).toBe(false);
    expect(plain.preserves).toEqual([]);
    expect(plain.omissions).toHaveLength(10);
    expect(IMPORT_FORMATS).toContain(DOCUMENT_FORMAT_IDS.plainText);
    expect(EXPORT_FORMATS).not.toContain(DOCUMENT_FORMAT_IDS.plainText);
    expect(BATCH_SOURCE_FORMATS).not.toContain(DOCUMENT_FORMAT_IDS.plainText);
    expect(BATCH_TARGET_FORMATS).not.toContain(DOCUMENT_FORMAT_IDS.plainText);
    expect(pathMatchesFormat("/virtual/file.txt", DOCUMENT_FORMAT_IDS.plainText)).toBe(true);
  });

  it("derives labels and availability lists from the catalogue", () => {
    for (const entry of FORMAT_CATALOGUE) {
      expect(FORMAT_LABELS[entry.formatId]).toBe(entry.label);
    }
    const importable = FORMAT_CATALOGUE.filter((entry) => entry.importable).map(
      (entry) => entry.formatId,
    );
    const exportable = FORMAT_CATALOGUE.filter((entry) => entry.exportable).map(
      (entry) => entry.formatId,
    );
    expect(IMPORT_FORMATS).toEqual(importable);
    expect(IMPORT_FORMATS).toEqual(FORMAT_CATALOGUE.map((entry) => entry.formatId));
    expect(EXPORT_FORMATS).toEqual(exportable);
    expect(BATCH_SOURCE_FORMATS).toEqual(
      FORMAT_CATALOGUE.filter((entry) => entry.batchSource).map((entry) => entry.formatId),
    );
    expect(BATCH_TARGET_FORMATS).toEqual(
      FORMAT_CATALOGUE.filter((entry) => entry.batchTarget).map((entry) => entry.formatId),
    );
    expect(isBatchSourceFormat(DOCUMENT_FORMAT_IDS.opengeneProject)).toBe(true);
    expect(isBatchSourceFormat(DOCUMENT_FORMAT_IDS.fastq)).toBe(true);
  });
});
