/**
 * Shared platform association metadata for packaged builds.
 *
 * `.sdna` is SlapGene's native project extension and is registered as the
 * owned association. Every other currently supported standalone format is
 * offered through "Open With" only, so user defaults stay untouched. The
 * extension list mirrors the shared desktop format catalogue; a unit test
 * compares the two so packaging cannot drift from what the app can open.
 */
export const APP_ID = "io.github.lambda_biolab.SlapGene";
export const MACOS_BUNDLE_ID = "io.github.lambda-biolab.SlapGene";
export const EXECUTABLE_NAME = "slapgene";
export const WINDOWS_PROG_ID = "SlapGene.Project";

export const NATIVE_ASSOCIATION = Object.freeze({
  id: "project",
  name: "SlapGene Project",
  extensions: Object.freeze(["sdna"]),
  linuxMimeTypes: Object.freeze(["application/x-slapgene-project"]),
  macosUti: "io.github.lambda-biolab.slapgene.project",
});

export const OPEN_WITH_ASSOCIATIONS = Object.freeze([
  Object.freeze({
    id: "snapgene-dna",
    name: "SnapGene DNA",
    extensions: Object.freeze(["dna"]),
    linuxMimeTypes: Object.freeze(["application/x-snapgene-dna"]),
  }),
  Object.freeze({
    id: "genbank",
    name: "GenBank",
    extensions: Object.freeze(["gb", "gbk", "genbank"]),
    linuxMimeTypes: Object.freeze(["chemical/x-genbank"]),
  }),
  Object.freeze({
    id: "fasta",
    name: "FASTA",
    extensions: Object.freeze(["fasta", "fa", "fas", "fna"]),
    linuxMimeTypes: Object.freeze(["text/x-fasta"]),
  }),
  Object.freeze({
    id: "fastq",
    name: "FASTQ",
    extensions: Object.freeze(["fastq", "fq"]),
    linuxMimeTypes: Object.freeze(["text/x-fastq"]),
  }),
  Object.freeze({
    id: "embl",
    name: "EMBL",
    extensions: Object.freeze(["embl", "emb"]),
    linuxMimeTypes: Object.freeze(["chemical/x-embl-dl-nucleotide"]),
  }),
  Object.freeze({
    id: "plain-sequence",
    name: "Plain sequence",
    extensions: Object.freeze(["txt", "seq"]),
    linuxMimeTypes: Object.freeze(["text/plain", "application/x-slapgene-sequence"]),
  }),
]);

export const ALL_ASSOCIATIONS = Object.freeze([NATIVE_ASSOCIATION, ...OPEN_WITH_ASSOCIATIONS]);

/** Every registered extension without the leading dot. */
export function allExtensions() {
  return ALL_ASSOCIATIONS.flatMap((entry) => [...entry.extensions]);
}

/** Open-With-only extensions without the leading dot. */
export function openWithExtensions() {
  return OPEN_WITH_ASSOCIATIONS.flatMap((entry) => [...entry.extensions]);
}

/** All Linux shared MIME types SlapGene offers to open, native first. */
export function linuxMimeTypes() {
  return [...new Set(ALL_ASSOCIATIONS.flatMap((entry) => [...entry.linuxMimeTypes]))];
}

/** Semicolon-terminated MimeType value for the Linux desktop entry. */
export function linuxMimeTypeLine() {
  return `MimeType=${linuxMimeTypes().join(";")};`;
}

/** Linux shared-mime-info definitions for the native and Open-With formats. */
export function linuxMimeTypesXml() {
  const entries = [
    {
      mime: NATIVE_ASSOCIATION.linuxMimeTypes[0],
      comment: "SlapGene project",
      globs: NATIVE_ASSOCIATION.extensions.map((ext) => `*.${ext}`),
    },
    ...OPEN_WITH_ASSOCIATIONS.flatMap((entry) =>
      entry.linuxMimeTypes
        .filter((mime) => mime !== "text/plain")
        .map((mime) => ({
          mime,
          comment: `${entry.name} document`,
          globs:
            mime === "application/x-slapgene-sequence"
              ? ["*.seq"]
              : entry.extensions.map((ext) => `*.${ext}`),
        })),
    ),
  ];
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">',
  ];
  for (const entry of entries) {
    lines.push(`  <mime-type type="${entry.mime}">`);
    lines.push(`    <comment>${entry.comment}</comment>`);
    for (const glob of entry.globs) {
      lines.push(`    <glob pattern="${glob}"/>`);
    }
    lines.push("  </mime-type>");
  }
  lines.push("</mime-info>", "");
  return lines.join("\n");
}

/** macOS Info.plist merge: owned .sdna, Open-With-only other formats. */
export function macosExtendInfo() {
  const documentTypes = [
    {
      CFBundleTypeName: NATIVE_ASSOCIATION.name,
      CFBundleTypeRole: "Editor",
      LSHandlerRank: "Owner",
      LSItemContentTypes: [NATIVE_ASSOCIATION.macosUti],
      CFBundleTypeExtensions: [...NATIVE_ASSOCIATION.extensions],
    },
    ...OPEN_WITH_ASSOCIATIONS.map((entry) => ({
      CFBundleTypeName: entry.name,
      CFBundleTypeRole: "Editor",
      LSHandlerRank: "Alternate",
      CFBundleTypeExtensions: [...entry.extensions],
    })),
  ];
  return {
    CFBundleDocumentTypes: documentTypes,
    UTExportedTypeDeclarations: [
      {
        UTTypeIdentifier: NATIVE_ASSOCIATION.macosUti,
        UTTypeDescription: NATIVE_ASSOCIATION.name,
        UTTypeConformsTo: ["public.data"],
        UTTypeTagSpecification: {
          "public.filename-extension": [...NATIVE_ASSOCIATION.extensions],
        },
      },
    ],
  };
}
