/**
 * NCBI BLAST result reader for the XML and JSON (outfmt 13 / `BlastOutput2`)
 * envelope.
 *
 * Only the fields SlapGene surfaces are typed: hit accession, definition,
 * subject length, bit score, e-value, identity percentage and alignment spans.
 * The input is untrusted network text, so the XML budget comes from
 * `parseXml`, the JSON blob is size-bounded, and every required field is
 * checked. A payload that does not have one of the two known shapes is a named
 * `codec.blast.unsupported-shape` failure; a payload with the right wrapper but
 * a missing or non-numeric field is `codec.blast.invalid`. Neither is repaired
 * or guessed.
 */
import type { Diagnostic } from "@slapgene/core";

import { diagnostic, fail, succeed, type CodecResult } from "./diagnostics.js";
import { FORMAT_LIMITS } from "./limits.js";
import { childElements, parseXml, type XmlElement } from "./xml.js";

/** A hit count ceiling for one response; a hostile payload cannot allocate freely. */
const MAX_HITS = 10_000;
const MAX_HSPS_PER_HIT = 1_000;
/**
 * The BLAST JSON envelope is shallow (a handful of levels). A ceiling well
 * above that keeps deeply nested hostile JSON from being parsed at all.
 */
const MAX_JSON_DEPTH = 128;
/** BLAST numeric elements are decimal; `Number("")` and `Number("0x10")` are not. */
const DECIMAL_NUMBER = /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u;

export interface BlastHit {
  readonly accession: string;
  readonly definition: string;
  /** Subject sequence length reported by BLAST. */
  readonly subjectLength: number;
  readonly bitScore: number;
  readonly evalue: number;
  /** `identity / alignmentLength * 100`, rounded to two decimals. */
  readonly identityPercent: number;
  /** Alignment length in residues. */
  readonly alignmentLength: number;
  /** 1-based inclusive query span, as BLAST reports it. */
  readonly queryStart: number;
  readonly queryEnd: number;
  /** 1-based inclusive subject span, as BLAST reports it. */
  readonly subjectStart: number;
  readonly subjectEnd: number;
  readonly queryAlignment: string;
  readonly subjectAlignment: string;
}

export interface BlastResult {
  readonly program: string | null;
  readonly hits: readonly BlastHit[];
}

interface DraftHit {
  accession: string;
  definition: string;
  subjectLength: number;
  bitScore: number;
  evalue: number;
  identityPercent: number;
  alignmentLength: number;
  queryStart: number;
  queryEnd: number;
  subjectStart: number;
  subjectEnd: number;
  queryAlignment: string;
  subjectAlignment: string;
}

class BlastShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlastShapeError";
  }
}

function invalid(message: string): never {
  throw new BlastShapeError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordField(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) invalid(`${path} must be an object`);
  return value;
}

function arrayField(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) invalid(`${path} must be an array`);
  return value;
}

/** Advance past a JSON string starting at `start`; returns the index after it. */
function skipJsonString(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    const character = text.charAt(index);
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === '"') {
      return index + 1;
    }
    index += 1;
  }
  return text.length;
}

/**
 * Scan the raw JSON text for nesting before `JSON.parse` allocates a tree. The
 * scanner is string- and escape-aware so braces inside hit descriptions do not
 * count, and it is linear in the payload size.
 */
function jsonDepthExceeded(text: string): boolean {
  let depth = 0;
  let index = 0;
  while (index < text.length) {
    const character = text.charAt(index);
    if (character === '"') {
      index = skipJsonString(text, index);
      continue;
    }
    if (character === "{" || character === "[") {
      depth += 1;
      if (depth > MAX_JSON_DEPTH) return true;
    } else if (character === "}" || character === "]") {
      depth -= 1;
    }
    index += 1;
  }
  return false;
}

function finiteNumber(value: unknown, path: string, minimum: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum) {
    invalid(`${path} must be a finite number >= ${String(minimum)}`);
  }
  return value;
}

function integer(value: unknown, path: string, minimum: number): number {
  const parsed = finiteNumber(value, path, minimum);
  if (!Number.isInteger(parsed)) invalid(`${path} must be an integer`);
  return parsed;
}

function identityPercent(identity: number, alignLength: number, path: string): number {
  if (identity > alignLength) {
    invalid(`${path}.identity must not exceed ${path}.align_len`);
  }
  return Math.round((identity / alignLength) * 10_000) / 100;
}

function hitFrom(values: {
  readonly accession: string | null;
  readonly identifier: string | null;
  readonly definition: string;
  readonly subjectLength: number;
  readonly bitScore: number;
  readonly evalue: number;
  readonly identity: number;
  readonly alignmentLength: number;
  readonly queryStart: number;
  readonly queryEnd: number;
  readonly subjectStart: number;
  readonly subjectEnd: number;
  readonly queryAlignment: string;
  readonly subjectAlignment: string;
  readonly path: string;
}): DraftHit {
  const accession =
    values.accession !== null && values.accession.length > 0 ? values.accession : values.identifier;
  if (accession === null || accession.length === 0) {
    invalid(`${values.path} must carry an accession or a hit identifier`);
  }
  if (values.alignmentLength <= 0) {
    invalid(`${values.path}.align_len must be positive`);
  }
  return {
    accession,
    definition: values.definition,
    subjectLength: values.subjectLength,
    bitScore: values.bitScore,
    evalue: values.evalue,
    identityPercent: identityPercent(values.identity, values.alignmentLength, values.path),
    alignmentLength: values.alignmentLength,
    queryStart: values.queryStart,
    queryEnd: values.queryEnd,
    subjectStart: values.subjectStart,
    subjectEnd: values.subjectEnd,
    queryAlignment: values.queryAlignment,
    subjectAlignment: values.subjectAlignment,
  };
}

function xmlText(element: XmlElement, name: string): string | null {
  const found = childElements(element, name)[0];
  return found === undefined ? null : found.text.trim();
}

function xmlRequiredText(element: XmlElement, name: string, path: string): string {
  const value = xmlText(element, name);
  if (value === null) invalid(`${path}.${name} is missing`);
  return value;
}

function xmlNumber(element: XmlElement, name: string, path: string, minimum: number): number {
  const text = xmlRequiredText(element, name, path);
  if (!DECIMAL_NUMBER.test(text)) {
    invalid(`${path}.${name} must be a decimal number`);
  }
  const value = Number(text);
  if (!Number.isFinite(value) || value < minimum) {
    invalid(`${path}.${name} must be a finite number >= ${String(minimum)}`);
  }
  return value;
}

function xmlInteger(element: XmlElement, name: string, path: string, minimum: number): number {
  const value = xmlNumber(element, name, path, minimum);
  if (!Number.isInteger(value)) invalid(`${path}.${name} must be an integer`);
  return value;
}

function parseXmlHsps(hit: XmlElement, path: string, result: DraftHit[]): void {
  const hspsElement = childElements(hit, "Hit_hsps")[0];
  if (hspsElement === undefined) invalid(`${path}.Hit_hsps is missing`);
  const hsps = childElements(hspsElement, "Hsp");
  if (hsps.length === 0) invalid(`${path}.Hit_hsps must contain at least one Hsp`);
  if (hsps.length > MAX_HSPS_PER_HIT) invalid(`${path} has too many HSPs`);
  const accession = xmlText(hit, "Hit_accession");
  const identifier = xmlText(hit, "Hit_id");
  const definition = xmlRequiredText(hit, "Hit_def", path);
  const subjectLength = xmlInteger(hit, "Hit_len", path, 0);
  for (const hsp of hsps) {
    const hspPath = `${path}.Hsp`;
    const alignmentLength = xmlInteger(hsp, "Hsp_align-len", hspPath, 1);
    result.push(
      hitFrom({
        accession,
        identifier,
        definition,
        subjectLength,
        bitScore: xmlNumber(hsp, "Hsp_bit-score", hspPath, 0),
        evalue: xmlNumber(hsp, "Hsp_evalue", hspPath, 0),
        identity: xmlInteger(hsp, "Hsp_identity", hspPath, 0),
        alignmentLength,
        queryStart: xmlInteger(hsp, "Hsp_query-from", hspPath, 1),
        queryEnd: xmlInteger(hsp, "Hsp_query-to", hspPath, 1),
        subjectStart: xmlInteger(hsp, "Hsp_hit-from", hspPath, 1),
        subjectEnd: xmlInteger(hsp, "Hsp_hit-to", hspPath, 1),
        queryAlignment: xmlRequiredText(hsp, "Hsp_qseq", hspPath),
        subjectAlignment: xmlRequiredText(hsp, "Hsp_hseq", hspPath),
        path: hspPath,
      }),
    );
  }
}

/** Map XML budget refusals onto BLAST's own diagnostic codes. */
function xmlFailureDiagnostics(entries: readonly Diagnostic[]): Diagnostic[] {
  return entries.map((entry) =>
    entry.code === "codec.xml.too-large" || entry.code === "codec.xml.too-deep"
      ? diagnostic("codec.blast.too-large", entry.path, entry.message)
      : diagnostic("codec.blast.invalid", entry.path, entry.message),
  );
}

/** Collect the HSPs of every hit in every iteration, enforcing the budgets. */
function collectXmlHits(root: XmlElement): DraftHit[] {
  const iterationsElement = childElements(root, "BlastOutput_iterations")[0];
  if (iterationsElement === undefined) {
    invalid("$.BlastOutput_iterations is missing");
  }
  const iterations = childElements(iterationsElement, "Iteration");
  if (iterations.length === 0) {
    invalid("$.BlastOutput_iterations must contain at least one Iteration");
  }
  const hits: DraftHit[] = [];
  let hitCount = 0;
  for (const iteration of iterations) {
    const hitsElement = childElements(iteration, "Iteration_hits")[0];
    if (hitsElement === undefined) invalid("$.Iteration_hits is missing");
    for (const hit of childElements(hitsElement, "Hit")) {
      hitCount += 1;
      if (hitCount > MAX_HITS) invalid("The BLAST response contains too many hits");
      parseXmlHsps(hit, "$.Hit", hits);
    }
  }
  return hits;
}

/** Run a shape-checking body, converting `BlastShapeError` into a refusal. */
function withShapeGuard<T>(body: () => CodecResult<T>): CodecResult<T> {
  try {
    return body();
  } catch (error) {
    if (error instanceof BlastShapeError) {
      return fail([diagnostic("codec.blast.invalid", "$", error.message)]);
    }
    throw error;
  }
}

export function parseBlastXml(xml: string): CodecResult<BlastResult> {
  const parsed = parseXml(xml, "$");
  const root = parsed.root;
  if (root === null) {
    return fail(xmlFailureDiagnostics(parsed.diagnostics));
  }
  if (root.name !== "BlastOutput") {
    return fail([
      diagnostic(
        "codec.blast.unsupported-shape",
        "$",
        `Expected a BlastOutput root element, found ${root.name}`,
      ),
    ]);
  }
  return withShapeGuard(() =>
    succeed({
      program: xmlText(root, "BlastOutput_program"),
      hits: collectXmlHits(root),
    }),
  );
}

function jsonDescription(
  hit: Record<string, unknown>,
  path: string,
): {
  readonly accession: string | null;
  readonly title: string;
} {
  const descriptions = arrayField(hit["description"], `${path}.description`);
  if (descriptions.length === 0) invalid(`${path}.description must not be empty`);
  const first = descriptions[0];
  if (first === undefined) invalid(`${path}.description must not be empty`);
  const description = recordField(first, `${path}.description[0]`);
  const rawAccession = description["accession"];
  if (rawAccession !== undefined && typeof rawAccession !== "string") {
    invalid(`${path}.description[0].accession must be a string`);
  }
  const rawTitle = description["title"];
  if (typeof rawTitle !== "string") {
    invalid(`${path}.description[0].title must be a string`);
  }
  const accession = typeof rawAccession === "string" ? rawAccession.trim() : null;
  const title = rawTitle.trim();
  return { accession: accession === "" ? null : accession, title };
}

interface JsonHitBudget {
  hitCount: number;
}

function parseJsonHits(
  search: Record<string, unknown>,
  path: string,
  hits: DraftHit[],
  budget: JsonHitBudget,
): void {
  const rawHits = arrayField(search["hits"], `${path}.hits`);
  budget.hitCount += rawHits.length;
  if (budget.hitCount > MAX_HITS) {
    invalid(`The BLAST response contains more than ${String(MAX_HITS)} hits`);
  }
  for (const [index, rawHit] of rawHits.entries()) {
    const hitPath = `${path}.hits[${String(index)}]`;
    const hit = recordField(rawHit, hitPath);
    const description = jsonDescription(hit, hitPath);
    const identifier =
      typeof hit["id"] === "string" && hit["id"].trim() !== "" ? hit["id"].trim() : null;
    const subjectLength = integer(hit["len"], `${hitPath}.len`, 0);
    const hsps = arrayField(hit["hsps"], `${hitPath}.hsps`);
    if (hsps.length === 0) invalid(`${hitPath}.hsps must contain at least one Hsp`);
    if (hsps.length > MAX_HSPS_PER_HIT) invalid(`${hitPath}.hsps has too many entries`);
    for (const [hspIndex, rawHsp] of hsps.entries()) {
      const hspPath = `${hitPath}.hsps[${String(hspIndex)}]`;
      const hsp = recordField(rawHsp, hspPath);
      const alignmentLength = integer(hsp["align_len"], `${hspPath}.align_len`, 1);
      const queryAlignment = hsp["qseq"];
      const subjectAlignment = hsp["hseq"];
      if (typeof queryAlignment !== "string" || typeof subjectAlignment !== "string") {
        invalid(`${hspPath}.qseq and .hseq must be strings`);
      }
      hits.push(
        hitFrom({
          accession: description.accession,
          identifier,
          definition: description.title,
          subjectLength,
          bitScore: finiteNumber(hsp["bit_score"], `${hspPath}.bit_score`, 0),
          evalue: finiteNumber(hsp["evalue"], `${hspPath}.evalue`, 0),
          identity: integer(hsp["identity"], `${hspPath}.identity`, 0),
          alignmentLength,
          queryStart: integer(hsp["query_from"], `${hspPath}.query_from`, 1),
          queryEnd: integer(hsp["query_to"], `${hspPath}.query_to`, 1),
          subjectStart: integer(hsp["hit_from"], `${hspPath}.hit_from`, 1),
          subjectEnd: integer(hsp["hit_to"], `${hspPath}.hit_to`, 1),
          queryAlignment,
          subjectAlignment,
          path: hspPath,
        }),
      );
    }
  }
}

/** Walk the reports of a BlastOutput2 envelope and collect their hits. */
function collectJsonHits(wrapper: Record<string, unknown>): {
  readonly hits: DraftHit[];
  readonly program: string | null;
} {
  const reports = arrayField(wrapper["BlastOutput2"], "$.BlastOutput2");
  if (reports.length === 0) {
    invalid("$.BlastOutput2 must contain at least one report");
  }
  const hits: DraftHit[] = [];
  const budget: JsonHitBudget = { hitCount: 0 };
  let program: string | null = null;
  for (const [index, rawReport] of reports.entries()) {
    const reportPath = `$.BlastOutput2[${String(index)}].report`;
    const reportWrapper = recordField(rawReport, `$.BlastOutput2[${String(index)}]`);
    const report = recordField(reportWrapper["report"], reportPath);
    if (program === null && typeof report["program"] === "string") {
      program = report["program"];
    }
    const results = recordField(report["results"], `${reportPath}.results`);
    const search = recordField(results["search"], `${reportPath}.results.search`);
    parseJsonHits(search, `${reportPath}.results.search`, hits, budget);
  }
  return { hits, program };
}

export function parseBlastJson(text: string): CodecResult<BlastResult> {
  if (new TextEncoder().encode(text).length > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        "codec.blast.too-large",
        "$",
        `BLAST JSON is larger than the ${String(FORMAT_LIMITS.maxFileBytes)} byte limit`,
      ),
    ]);
  }
  if (jsonDepthExceeded(text)) {
    return fail([
      diagnostic(
        "codec.blast.too-large",
        "$",
        `BLAST JSON nesting exceeds the ${String(MAX_JSON_DEPTH)} level limit`,
      ),
    ]);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    return fail([
      diagnostic("codec.blast.invalid", "$", "BLAST JSON is not valid JSON (truncated?)"),
    ]);
  }
  if (!isRecord(decoded) || !("BlastOutput2" in decoded)) {
    return fail([
      diagnostic(
        "codec.blast.unsupported-shape",
        "$",
        "Expected an NCBI BlastOutput2 JSON envelope",
      ),
    ]);
  }
  return withShapeGuard(() => succeed(collectJsonHits(decoded)));
}

/** True when a codec diagnostic means the payload exceeded a budget. */
export function isBlastOverflowDiagnostic(entry: Diagnostic): boolean {
  return entry.code === "codec.xml.too-large" || entry.code === "codec.blast.too-large";
}
