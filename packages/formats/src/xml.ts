/**
 * Small ordered-XML layer for SnapGene packets.
 *
 * `fast-xml-parser` runs in `preserveOrder` mode so qualifier and segment order
 * is never reordered by object keys, then the result is normalised into a
 * private tree that can also be serialised back for unknown child elements.
 * Size and nesting are bounded before parsing.
 */
import { XMLParser } from "fast-xml-parser";

import type { Diagnostic } from "@slapgene/core";

import { diagnostic } from "./diagnostics.js";
import { FORMAT_LIMITS } from "./limits.js";

const ATTRIBUTE_PREFIX = "@_";
/** XML 1.0 forbids C0 controls other than tab, line feed and carriage return. */
// eslint-disable-next-line no-control-regex -- the guard must match the controls XML 1.0 forbids
const FORBIDDEN_XML_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u;
/**
 * A ceiling on element nodes, independent of the byte budget. The parser builds
 * one object per node, so a tiny self-closing-tag storm would otherwise bypass
 * the size limit with millions of allocations.
 */
const MAX_XML_NODES = 500_000;
/** Entity declarations are never needed by the codecs and enable expansion. */
const ENTITY_DECLARATION = /<!ENTITY\b/iu;

export interface XmlElement {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  readonly text: string;
}

export interface XmlParseResult {
  readonly root: XmlElement | null;
  readonly diagnostics: readonly Diagnostic[];
}

type RawNode = Readonly<Record<string, unknown>>;

function rawTagName(node: RawNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ":@" && key !== "#text") {
      return key;
    }
  }
  return null;
}

function rawAttributes(node: RawNode): Record<string, string> {
  const source = node[":@"];
  const attributes: Record<string, string> = {};
  if (typeof source !== "object" || source === null) {
    return attributes;
  }
  for (const [key, value] of Object.entries(source)) {
    if (key.startsWith(ATTRIBUTE_PREFIX)) {
      attributes[key.slice(ATTRIBUTE_PREFIX.length)] = String(value);
    }
  }
  return attributes;
}

function toElement(node: RawNode): XmlElement | null {
  const name = rawTagName(node);
  if (name === null) {
    return null;
  }
  const rawChildren = node[name];
  const children: XmlElement[] = [];
  let text = "";
  if (Array.isArray(rawChildren)) {
    for (const child of rawChildren) {
      if (typeof child !== "object" || child === null) {
        continue;
      }
      const record = child as RawNode;
      const textValue = record["#text"];
      if (typeof textValue === "string" || typeof textValue === "number") {
        text += String(textValue);
      }
      const element = toElement(record);
      if (element !== null) {
        children.push(element);
      }
    }
  }
  return { name, attributes: rawAttributes(node), children, text };
}

/**
 * Find the `>` that closes a tag, respecting quoted attribute values. A `<`
 * before that point means the tag is malformed; returning -1 lets the budget
 * check fail closed instead of scanning the rest of the payload for every tag.
 */
function findTagEnd(xml: string, from: number): number {
  let quote: '"' | "'" | null = null;
  for (let index = from; index < xml.length; index += 1) {
    const character = xml.charAt(index);
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === ">") return index;
    if (character === "<") return -1;
  }
  return -1;
}

/**
 * Find the end of a `<!...>` declaration. An unquoted `[` opens a DTD internal
 * subset, which is never accepted: internal entity declarations are the vector
 * for expansion attacks and the codecs do not need a DTD.
 */
function findDeclarationEnd(xml: string, open: number): number {
  let quote: '"' | "'" | null = null;
  for (let index = open + 2; index < xml.length; index += 1) {
    const character = xml.charAt(index);
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "[") return -1;
    if (character === ">") return index;
    if (character === "<") return -1;
  }
  return -1;
}

function invalidXml(path: string, message: string): readonly Diagnostic[] {
  return [diagnostic("codec.xml.invalid", path, message)];
}

/** Outcome of scanning one markup construct: the next offset, or a refusal. */
type MarkupStep = { readonly next: number } | { readonly diagnostics: readonly Diagnostic[] };

interface BudgetScanState {
  depth: number;
  maxDepth: number;
  nodes: number;
}

function skipDelimited(
  xml: string,
  from: number,
  terminator: string,
  message: string,
  path: string,
): MarkupStep {
  const end = xml.indexOf(terminator, from);
  if (end < 0) {
    return { diagnostics: invalidXml(path, message) };
  }
  return { next: end + terminator.length };
}

function scanBang(xml: string, open: number, path: string): MarkupStep {
  if (xml.startsWith("<!--", open)) {
    return skipDelimited(xml, open + 4, "-->", "XML contains an unterminated comment", path);
  }
  if (xml.startsWith("<![CDATA[", open)) {
    return skipDelimited(xml, open + 9, "]]>", "XML contains unterminated CDATA", path);
  }
  const end = findDeclarationEnd(xml, open);
  if (end < 0) {
    return {
      diagnostics: invalidXml(
        path,
        "XML declaration is unterminated or declares a DTD internal subset",
      ),
    };
  }
  if (ENTITY_DECLARATION.test(xml.slice(open, end + 1))) {
    return { diagnostics: invalidXml(path, "XML entity declarations are not allowed") };
  }
  return { next: end + 1 };
}

function scanStartTag(xml: string, open: number, path: string, state: BudgetScanState): MarkupStep {
  const end = findTagEnd(xml, open + 1);
  if (end < 0) {
    return { diagnostics: invalidXml(path, "XML contains an unterminated start tag") };
  }
  state.nodes += 1;
  if (state.nodes > MAX_XML_NODES) {
    return {
      diagnostics: [
        diagnostic(
          "codec.xml.too-large",
          path,
          `XML contains more than ${String(MAX_XML_NODES)} elements`,
        ),
      ],
    };
  }
  // A self-closing element opens and closes at the same position.
  const selfClosing = xml.charAt(end - 1) === "/";
  state.depth += 1;
  state.maxDepth = Math.max(state.maxDepth, state.depth);
  if (selfClosing) {
    state.depth -= 1;
  }
  if (state.maxDepth > FORMAT_LIMITS.maxXmlDepth) {
    return {
      diagnostics: [
        diagnostic(
          "codec.xml.too-deep",
          path,
          `XML nesting exceeds the ${String(FORMAT_LIMITS.maxXmlDepth)} level limit`,
        ),
      ],
    };
  }
  return { next: end + 1 };
}

function scanClosingTag(
  xml: string,
  open: number,
  path: string,
  state: BudgetScanState,
): MarkupStep {
  const end = findTagEnd(xml, open + 2);
  if (end < 0) {
    return { diagnostics: invalidXml(path, "XML contains an unterminated closing tag") };
  }
  state.depth = Math.max(0, state.depth - 1);
  return { next: end + 1 };
}

/** Classify the construct at `open` and advance past it. */
function scanMarkup(xml: string, open: number, path: string, state: BudgetScanState): MarkupStep {
  const next = xml.charAt(open + 1);
  if (next === "!") {
    return scanBang(xml, open, path);
  }
  if (next === "?") {
    return skipDelimited(
      xml,
      open + 2,
      "?>",
      "XML contains an unterminated processing instruction",
      path,
    );
  }
  if (next === "/") {
    return scanClosingTag(xml, open, path, state);
  }
  return scanStartTag(xml, open, path, state);
}

/**
 * Reject oversized, over-noded, deeply nested or entity-bearing XML before the
 * parser runs. The scan is linear: each tag is located once and skipped, so a
 * payload full of unterminated tags cannot turn the budget check quadratic.
 */
export function checkXmlBudget(xml: string, path: string): readonly Diagnostic[] {
  if (xml.length > FORMAT_LIMITS.maxXmlBytes) {
    return [
      diagnostic(
        "codec.xml.too-large",
        path,
        `XML payload is ${String(xml.length)} bytes; the limit is ${String(FORMAT_LIMITS.maxXmlBytes)}`,
      ),
    ];
  }
  if (FORBIDDEN_XML_CONTROLS.test(xml)) {
    return invalidXml(path, "XML contains a C0 control character that XML 1.0 forbids");
  }
  const state: BudgetScanState = { depth: 0, maxDepth: 0, nodes: 0 };
  let index = 0;
  while (index < xml.length) {
    const open = xml.indexOf("<", index);
    if (open < 0) break;
    if (open + 1 >= xml.length) {
      return invalidXml(path, "XML contains an unterminated tag");
    }
    const step = scanMarkup(xml, open, path, state);
    if ("diagnostics" in step) {
      return step.diagnostics;
    }
    index = step.next;
  }
  return [];
}

/** The first element in an ordered parse result, skipping the XML declaration. */
function findDocumentRoot(parsed: readonly unknown[]): XmlElement | null {
  for (const node of parsed) {
    if (typeof node !== "object" || node === null) {
      continue;
    }
    const record = node as RawNode;
    const name = rawTagName(record);
    if (name === null || name === "?xml") {
      continue;
    }
    const root = toElement(record);
    if (root !== null) {
      return root;
    }
  }
  return null;
}

export function parseXml(xml: string, path: string): XmlParseResult {
  const budget = checkXmlBudget(xml, path);
  if (budget.length > 0) {
    return { root: null, diagnostics: budget };
  }
  try {
    const parser = new XMLParser({
      preserveOrder: true,
      ignoreAttributes: false,
      attributeNamePrefix: ATTRIBUTE_PREFIX,
      trimValues: false,
      parseTagValue: false,
      parseAttributeValue: false,
      processEntities: true,
    });
    const parsed: unknown = parser.parse(xml);
    if (!Array.isArray(parsed)) {
      return {
        root: null,
        diagnostics: [
          diagnostic("codec.xml.invalid", path, "XML root is not in the expected ordered form"),
        ],
      };
    }
    const root = findDocumentRoot(parsed);
    if (root !== null) {
      return { root, diagnostics: [] };
    }
    return {
      root: null,
      diagnostics: [diagnostic("codec.xml.invalid", path, "XML document has no element root")],
    };
  } catch (error) {
    return {
      root: null,
      diagnostics: [
        diagnostic(
          "codec.xml.invalid",
          path,
          error instanceof Error ? error.message : String(error),
        ),
      ],
    };
  }
}

export function childElements(element: XmlElement, name: string): XmlElement[] {
  return element.children.filter((child) => child.name === name);
}

export function firstAttribute(element: XmlElement, name: string): string | undefined {
  return element.attributes[name];
}

export function escapeXmlAttribute(value: string): string {
  // Every attribute this layer writes is double-quoted, so an apostrophe needs
  // no escaping. Leaving it literal keeps retained elements byte-faithful to
  // SnapGene files that spell it literally (for example the `pGEX 3'` primer
  // name), while `&apos;` input still decodes to the same value.
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function escapeXmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Serialise an element, used to retain unknown child XML verbatim. */
export function serializeElement(element: XmlElement): string {
  const attributes = Object.entries(element.attributes)
    .map(([key, value]) => ` ${key}="${escapeXmlAttribute(value)}"`)
    .join("");
  if (element.children.length === 0 && element.text === "") {
    return `<${element.name}${attributes}/>`;
  }
  const children = element.children.map((child) => serializeElement(child)).join("");
  return `<${element.name}${attributes}>${escapeXmlText(element.text)}${children}</${element.name}>`;
}
