/**
 * SnapGene `.dna` `0x06` Notes: the document-properties translation.
 *
 * Notes is the only `.dna` packet that carries the fields a SnapGene user edits
 * in the info panel. This module decodes the block into the format-neutral
 * `DocumentProperties` contract (`document.metadata.properties`) and rebuilds it
 * canonically. Elements it does not map (`UUID`, `CustomMapLabel`, unknown
 * children) are retained verbatim in the format's own record
 * (`document.metadata.snapgene.notes`), so a save never discards them.
 *
 * The record stores a fingerprint of the parsed properties. A document whose
 * properties still match that fingerprint re-emits the original packet bytes;
 * anything else is rebuilt in one fixed element order. That is what keeps an
 * untouched file byte-identical while still writing a real edit.
 */
import {
  EMPTY_DOCUMENT_PROPERTIES,
  type Diagnostic,
  type DocumentProperties,
  type DocumentReference,
} from "@slapgene/core";

import { canonicalJson } from "./canonical-json.js";
import { warning } from "./diagnostics.js";
import {
  childElements,
  escapeXmlAttribute,
  escapeXmlText,
  parseXml,
  serializeElement,
  type XmlElement,
} from "./xml.js";

const FNV_OFFSET_BASIS = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = 0xffffffffffffffffn;

/** FNV-1a 64-bit over the UTF-8 bytes, as fixed-width lowercase hex. */
function fnv1a64Hex(text: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (const byte of new TextEncoder().encode(text)) {
    hash = ((hash ^ BigInt(byte)) * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

/** The identity of a properties value; equal properties give equal fingerprints. */
export function propertiesFingerprint(properties: DocumentProperties): string {
  return fnv1a64Hex(canonicalJson(properties));
}

/**
 * The format's retained Notes record. `extras` holds the raw XML of every
 * `<Notes>` child this module does not map, in file order.
 */
export interface SnapgeneNotesRecord {
  readonly fingerprint: string;
  readonly extras: readonly string[];
  readonly createdUtc?: string;
  readonly modifiedUtc?: string;
}

export interface ParsedSnapgeneNotes {
  readonly properties: DocumentProperties;
  readonly record: SnapgeneNotesRecord;
}

interface SnapgeneNotesParse {
  readonly parsed: ParsedSnapgeneNotes | null;
  readonly diagnostics: readonly Diagnostic[];
}

const HTML_ENTITIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/&lt;/gu, "<"],
  [/&gt;/gu, ">"],
  [/&quot;/gu, '"'],
  [/&apos;/gu, "'"],
  [/&#39;/gu, "'"],
  [/&nbsp;/gu, " "],
  // Ampersands are decoded last so a doubly escaped entity stays literal text.
  [/&amp;/gu, "&"],
];

function decodeHtmlEntities(text: string): string {
  return HTML_ENTITIES.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    text,
  );
}

/**
 * Unwrap the escaped HTML SnapGene stores in Notes text fields. Newlines in the
 * stored HTML are `<br>` or block boundaries, and a run of blank lines collapses
 * to one so a text field survives a plain -> HTML -> plain round trip.
 */
function htmlToPlainText(value: string): string {
  const unwrapped = value
    .replace(/^\s*<html[^>]*>/iu, "")
    .replace(/<\/html>\s*$/iu, "")
    .replace(/^\s*<body[^>]*>/iu, "")
    .replace(/<\/body>\s*$/iu, "")
    .replace(/<br\s*\/?>/giu, "\n")
    .replace(/<\/(?:div|p|li|h[1-6])>/giu, "\n");
  const plain = decodeHtmlEntities(unwrapped.replace(/<[^>]*>/gu, ""));
  return plain.replace(/\n{3,}/gu, "\n\n").trim();
}

/** Wrap plain text the way SnapGene expects it in a Notes text field. */
function plainTextToHtml(value: string): string {
  return `<html><body>${escapeXmlText(value).replaceAll("\n", "<br>")}</body></html>`;
}

function referenceFromElement(element: XmlElement): DocumentReference {
  return {
    title: htmlToPlainText(element.attributes["title"] ?? ""),
    authors: htmlToPlainText(element.attributes["authors"] ?? ""),
    journal: htmlToPlainText(element.attributes["journal"] ?? ""),
    pubmedId: htmlToPlainText(element.attributes["pubMedID"] ?? ""),
  };
}

interface NotesFields {
  readonly properties: DocumentProperties;
  readonly createdUtc: string | undefined;
  readonly modifiedUtc: string | undefined;
  readonly extras: string[];
}

/** Scalar `<Notes>` elements and the properties field each one fills. */
type ScalarNotesField =
  | "organism"
  | "host"
  | "sequenceClass"
  | "author"
  | "description"
  | "comments"
  | "created"
  | "modified";

const SCALAR_FIELD_BY_ELEMENT: Readonly<Record<string, ScalarNotesField>> = {
  Organism: "organism",
  TransformedInto: "host",
  SequenceClass: "sequenceClass",
  CreatedBy: "author",
  Description: "description",
  Comments: "comments",
  Created: "created",
  LastModified: "modified",
};

interface NotesAccumulator {
  natural: boolean | null;
  organism: string;
  host: string;
  sequenceClass: string;
  author: string;
  description: string;
  comments: string;
  created: string;
  modified: string;
  createdUtc: string | undefined;
  modifiedUtc: string | undefined;
  references: readonly DocumentReference[];
}

function emptyAccumulator(): NotesAccumulator {
  return {
    natural: null,
    organism: "",
    host: "",
    sequenceClass: "",
    author: "",
    description: "",
    comments: "",
    created: "",
    modified: "",
    createdUtc: undefined,
    modifiedUtc: undefined,
    references: [],
  };
}

const SCALAR_FIELD_READERS: Readonly<
  Record<ScalarNotesField, (element: XmlElement, into: NotesAccumulator) => void>
> = {
  organism: (element, into) => {
    into.organism = element.text;
  },
  host: (element, into) => {
    into.host = element.text;
  },
  sequenceClass: (element, into) => {
    into.sequenceClass = element.text;
  },
  author: (element, into) => {
    into.author = element.text;
  },
  description: (element, into) => {
    into.description = htmlToPlainText(element.text);
  },
  comments: (element, into) => {
    into.comments = htmlToPlainText(element.text);
  },
  created: (element, into) => {
    into.created = element.text;
    into.createdUtc = element.attributes["UTC"];
  },
  modified: (element, into) => {
    into.modified = element.text;
    into.modifiedUtc = element.attributes["UTC"];
  },
};

/** Only the two documented tokens map to the core boolean. */
function naturalFromText(text: string): boolean | null {
  if (text === "Natural") return true;
  if (text === "Synthetic") return false;
  return null;
}

/** Map one `<Notes>` root onto core properties plus retained unknown children. */
function readNotesFields(root: XmlElement): NotesFields {
  const extras: string[] = [];
  const seen = new Set<string>();
  const into = emptyAccumulator();
  for (const child of root.children) {
    const first = !seen.has(child.name);
    seen.add(child.name);
    if (child.name === "Type" && first) {
      const natural = naturalFromText(child.text);
      if (natural !== null) {
        into.natural = natural;
        continue;
      }
    }
    if (child.name === "References" && first) {
      into.references = childElements(child, "Reference").map(referenceFromElement);
      continue;
    }
    const field = first ? SCALAR_FIELD_BY_ELEMENT[child.name] : undefined;
    if (field === undefined) {
      extras.push(serializeElement(child));
      continue;
    }
    SCALAR_FIELD_READERS[field](child, into);
  }
  return {
    properties: {
      ...EMPTY_DOCUMENT_PROPERTIES,
      natural: into.natural,
      organism: into.organism,
      host: into.host,
      sequenceClass: into.sequenceClass,
      author: into.author,
      description: into.description,
      comments: into.comments,
      created: into.created,
      modified: into.modified,
      references: into.references,
    },
    createdUtc: into.createdUtc,
    modifiedUtc: into.modifiedUtc,
    extras,
  };
}

const NOTES_UNREADABLE = "codec.dna.notes-unreadable";

/**
 * Parse the `0x06` payload. A block that is not well-formed `Notes` XML is not
 * a failed import: the packet is retained verbatim and one warning says why the
 * properties are unavailable.
 */
export function parseSnapgeneNotes(xml: string | null, path: string): SnapgeneNotesParse {
  const unreadable = (detail: string): SnapgeneNotesParse => ({
    parsed: null,
    diagnostics: [
      warning(
        NOTES_UNREADABLE,
        path,
        `${detail}; the notes packet is retained verbatim and document properties are unavailable`,
      ),
    ],
  });
  if (xml === null) {
    return unreadable("Notes packet is not valid UTF-8");
  }
  const parsed = parseXml(xml, path);
  if (parsed.root === null) {
    return unreadable("Notes packet is not well-formed XML");
  }
  if (parsed.root.name !== "Notes") {
    return unreadable(`Expected a Notes root, found ${parsed.root.name}`);
  }
  const fields = readNotesFields(parsed.root);
  const record: SnapgeneNotesRecord = {
    fingerprint: propertiesFingerprint(fields.properties),
    extras: fields.extras,
    ...(fields.createdUtc === undefined ? {} : { createdUtc: fields.createdUtc }),
    ...(fields.modifiedUtc === undefined ? {} : { modifiedUtc: fields.modifiedUtc }),
  };
  return { parsed: { properties: fields.properties, record }, diagnostics: [] };
}

function referenceXml(reference: DocumentReference): string {
  const attributes: string[] = [];
  const fields: ReadonlyArray<readonly [string, string]> = [
    ["title", reference.title],
    ["authors", reference.authors],
    ["journal", reference.journal],
    ["pubMedID", reference.pubmedId],
  ];
  for (const [name, value] of fields) {
    if (value !== "") {
      attributes.push(`${name}="${escapeXmlAttribute(plainTextToHtml(value))}"`);
    }
  }
  return attributes.length === 0 ? "<Reference/>" : `<Reference ${attributes.join(" ")}/>`;
}

/** A date element, keeping the stored UTC time attribute when there is one. */
function dateXml(name: string, text: string, utc: string | undefined): string | null {
  if (text === "") {
    return null;
  }
  const attribute = utc === undefined ? "" : ` UTC="${escapeXmlAttribute(utc)}"`;
  return `<${name}${attribute}>${escapeXmlText(text)}</${name}>`;
}

function textElement(name: string, text: string): string | null {
  return text === "" ? null : `<${name}>${escapeXmlText(text)}</${name}>`;
}

function htmlElement(name: string, text: string): string | null {
  return text === "" ? null : `<${name}>${escapeXmlText(plainTextToHtml(text))}</${name}>`;
}

/**
 * Rebuild `<Notes>` in the fixed element order. Mapped fields come first, in
 * the order SnapGene writes them, followed by the retained extras in their
 * original order. Empty optional elements are omitted, never invented.
 */
export function buildNotesXml(
  properties: DocumentProperties,
  record: SnapgeneNotesRecord | null,
): string {
  const elements = mappedNotesElements(properties, record);
  elements.push(...(record?.extras ?? []));
  return `<Notes>\n${elements.join("\n")}\n</Notes>`;
}

/** The mapped elements in the order SnapGene writes them. */
function mappedNotesElements(
  properties: DocumentProperties,
  record: SnapgeneNotesRecord | null,
): string[] {
  const optional = [
    htmlElement("Description", properties.description),
    dateXml("Created", properties.created, record?.createdUtc),
    dateXml("LastModified", properties.modified, record?.modifiedUtc),
    textElement("CreatedBy", properties.author),
    textElement("Organism", properties.organism),
    textElement("TransformedInto", properties.host),
    textElement("SequenceClass", properties.sequenceClass),
  ].filter((element): element is string => element !== null);
  const comments = htmlElement("Comments", properties.comments);
  return [
    ...(properties.natural === null
      ? []
      : [`<Type>${properties.natural ? "Natural" : "Synthetic"}</Type>`]),
    ...optional,
    ...(properties.references.length === 0
      ? []
      : [
          "<References>",
          ...properties.references.map((reference) => referenceXml(reference)),
          "</References>",
        ]),
    ...(comments === null ? [] : [comments]),
  ];
}

/** Scalar keys that must be empty for a properties value to describe nothing. */
const EMPTY_ONLY_KEYS = [
  "description",
  "comments",
  "author",
  "organism",
  "host",
  "sequenceClass",
  "accession",
  "code",
  "created",
  "modified",
] as const satisfies readonly (keyof DocumentProperties)[];

/** True when a properties value describes nothing, so no Notes block is due. */
export function isEmptyDocumentProperties(properties: DocumentProperties): boolean {
  return (
    properties.natural === null &&
    properties.references.length === 0 &&
    EMPTY_ONLY_KEYS.every((key) => properties[key] === "")
  );
}
