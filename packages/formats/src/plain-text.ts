/**
 * Plain-text sequence reader (`.txt`, `.seq`).
 *
 * A plain-text sequence file is nothing but residues: line wrapping and other
 * white space are the only syntax. It therefore becomes exactly one validated
 * linear document with no features, primers, translations or edit markers, and
 * no metadata beyond the reader's own note that the file did or did not state a
 * molecule. Nothing is inferred from the residue string.
 *
 * The molecule is never guessed. It comes from the caller's explicit `molecule`
 * option or from a declaration line the file states (`MOLECULE: DNA`), and the
 * two disagreeing is an error. When neither states one the read is refused with
 * `codec.plain-text.molecule-unknown`: most short residue strings are valid in
 * more than one IUPAC alphabet (the tripeptide `DNA` is the obvious example), so
 * "looks like nucleotides" is not evidence.
 *
 * FASTA is a different format with its own header and multi-record rules. A file
 * whose first non-blank character is `>` is refused by name here
 * (`codec.plain-text.fasta-input`); the caller routes it to the FASTA reader,
 * which `looksLikeFastaText` lets it decide before calling this module. A
 * GenBank or EMBL record is refused the same way, as residues are the only thing
 * plain text may contain.
 */
import {
  DNA_IUPAC_ALPHABET,
  PROTEIN_IUPAC_ALPHABET,
  RNA_IUPAC_ALPHABET,
  parseMoleculeDocument,
  type Diagnostic,
  type JsonObject,
  type MoleculeDocument,
  type MoleculeType,
  type RepositoryCapabilities,
} from "@slapgene/core";

import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { FORMAT_LIMITS } from "./limits.js";

/** Format identity shared with the desktop catalogue and detection table. */
export const PLAIN_TEXT_FORMAT_ID = "plain-text" as const;

/** Extensions that select this reader when content is plain residues. */
export const PLAIN_TEXT_EXTENSIONS: readonly string[] = Object.freeze([".txt", ".seq"]);

/**
 * Plain text has no writer: Save As writes a molecule format, so every
 * preservation category is an explicit omission rather than an untracked loss.
 * The reader creates no features, primers, translations, qualifiers or history to
 * preserve in the first place.
 */
export const PLAIN_TEXT_CAPABILITIES: RepositoryCapabilities = Object.freeze({
  formatId: PLAIN_TEXT_FORMAT_ID,
  formatVersion: "1",
  preserves: Object.freeze([] as const),
  omissions: Object.freeze([
    {
      feature: "feature-ids",
      reason:
        "Plain text carries residues only. The reader invents no features, so no feature or stable feature ID exists to preserve.",
    },
    {
      feature: "primer-ids",
      reason:
        "Plain text carries residues only. The reader invents no primers, so no primer or stable primer ID exists to preserve.",
    },
    {
      feature: "primer-preparation-metadata",
      reason:
        "Plain text carries residues only. It has no primer record, so no preparation facts (tail, annealer split, Tm, GC) or binding span exist to preserve.",
    },
    {
      feature: "translation-ids",
      reason:
        "Plain text carries residues only. The reader invents no translations, so no translation or stable translation ID exists to preserve.",
    },
    {
      feature: "qualifiers",
      reason: "Plain text has no qualifier syntax; there is no annotation table to preserve.",
    },
    {
      feature: "unknown-metadata",
      reason:
        "Nothing in a plain-text file is preserved as unknown metadata: everything except the residues, wrapping and an explicit MOLECULE declaration is refused, not stored.",
    },
    {
      feature: "history",
      reason:
        "Plain text has no SlapGene History graph; the opened document starts with an empty History.",
    },
    {
      feature: "methylation",
      reason:
        "Plain text has no Dam/Dcm/EcoKI flag representation, so methylation state starts unset.",
    },
    {
      feature: "provenance",
      reason: "Plain text carries no provenance records and the reader fabricates none.",
    },
    {
      feature: "edit-markers",
      reason:
        "Plain text has no edit-marker representation; edit markers are preserved only in SlapGene project files.",
    },
  ] as const),
});

export interface PlainTextParseOptions {
  readonly documentId: string;
  readonly revision: number;
  /** Display name, normally the chosen file's base name. */
  readonly name?: string;
  /**
   * Explicit molecule context. Required unless the file states its own molecule
   * with a `MOLECULE:` line; a conflicting declaration is a named error.
   */
  readonly molecule?: MoleculeType;
}

const ALPHABETS: Readonly<Record<MoleculeType, string>> = Object.freeze({
  dna: DNA_IUPAC_ALPHABET,
  rna: RNA_IUPAC_ALPHABET,
  protein: PROTEIN_IUPAC_ALPHABET,
});

/**
 * A switch, not an object lookup: the token comes from the file, so an
 * inherited name like `constructor` or `toString` must be refused rather than
 * returned as if it were a molecule.
 */
function moleculeFromToken(token: string): MoleculeType | null {
  switch (token.toLowerCase()) {
    case "dna":
      return "dna";
    case "rna":
      return "rna";
    case "protein":
    case "aa":
      return "protein";
    default:
      return null;
  }
}

/** `MOLECULE: DNA`, `molecule=rna`, `MOLECULE : Protein`. */
const MOLECULE_DECLARATION = /^\s*molecule\s*[:=]\s*(.+?)\s*$/iu;

/** Control bytes and DEL are never residues; a file containing them is binary. */
// eslint-disable-next-line no-control-regex -- the guard must match the control bytes that mark a binary file
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

/**
 * A residue is one ASCII letter (or `*` for protein). Validating the original
 * character matters: Unicode case mapping is not a residue normalizer, because
 * `ß` uppercases to `SS` and `ſ` to `S`, which would invent residues the file
 * did not contain.
 */
const ASCII_RESIDUE = /^[A-Za-z*]$/u;

/**
 * True when the text's first non-blank character opens a FASTA header, so the
 * caller must use the FASTA reader (including its multi-record path).
 */
export function looksLikeFastaText(text: string): boolean {
  return /^\s*>/u.test(text.replace(/^\uFEFF/u, ""));
}

function bytesOf(text: string): number {
  return new TextEncoder().encode(text).length;
}

interface ResidueScan {
  readonly headerMolecule: MoleculeType | null;
  readonly residues: string;
}

function scanLines(text: string, diagnostics: Diagnostic[]): CodecResult<ResidueScan> {
  let headerMolecule: MoleculeType | null = null;
  let sawDeclaration = false;
  const parts: string[] = [];
  for (const [index, line] of text.split(/\r\n|\r|\n/u).entries()) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const declaration = MOLECULE_DECLARATION.exec(trimmed);
    if (declaration !== null) {
      if (sawDeclaration || parts.length > 0) {
        return fail([
          ...diagnostics,
          diagnostic(
            "codec.plain-text.misplaced-header",
            `$.lines[${String(index)}]`,
            "A MOLECULE declaration must be the first non-blank line",
          ),
        ]);
      }
      const token = declaration[1] ?? "";
      const molecule = moleculeFromToken(token);
      if (molecule === null) {
        return fail([
          ...diagnostics,
          diagnostic(
            "codec.plain-text.invalid-header",
            `$.lines[${String(index)}]`,
            `Molecule ${JSON.stringify(token)} is not one of DNA, RNA or PROTEIN`,
          ),
        ]);
      }
      sawDeclaration = true;
      headerMolecule = molecule;
      continue;
    }
    parts.push(trimmed);
  }
  return succeed({ headerMolecule, residues: parts.join("") });
}

function resolveMolecule(
  headerMolecule: MoleculeType | null,
  requested: MoleculeType | undefined,
  diagnostics: Diagnostic[],
): MoleculeType | null {
  if (requested !== undefined && headerMolecule !== null && requested !== headerMolecule) {
    diagnostics.push(
      diagnostic(
        "codec.plain-text.molecule-mismatch",
        "$.molecule",
        `The file declares ${headerMolecule} but the caller requested ${requested}`,
      ),
    );
    return null;
  }
  const molecule = requested ?? headerMolecule;
  if (molecule === null) {
    diagnostics.push(
      diagnostic(
        "codec.plain-text.molecule-unknown",
        "$.molecule",
        'The file states no molecule and the caller supplied none; pass molecule: "dna", "rna" or "protein", or start the file with a MOLECULE: DNA|RNA|PROTEIN line. DNA is not assumed because the same residues can be a valid protein sequence',
      ),
    );
    return null;
  }
  return molecule;
}

function normalizeResidues(
  raw: string,
  molecule: MoleculeType,
  diagnostics: Diagnostic[],
): string | null {
  const compact = raw.replace(/\s+/gu, "");
  const residues = compact.toUpperCase();
  if (compact.length === 0) {
    diagnostics.push(
      diagnostic(
        "codec.plain-text.no-residues",
        "$.residues",
        "File contains no residue characters",
      ),
    );
    return null;
  }
  const alphabet = ALPHABETS[molecule];
  const invalid = [...compact].find(
    (residue) => !ASCII_RESIDUE.test(residue) || !alphabet.includes(residue.toUpperCase()),
  );
  if (invalid !== undefined) {
    if (
      molecule === "dna" &&
      [...compact].every(
        (residue) =>
          ASCII_RESIDUE.test(residue) && PROTEIN_IUPAC_ALPHABET.includes(residue.toUpperCase()),
      ) &&
      [...compact].some((residue) => !DNA_IUPAC_ALPHABET.includes(residue.toUpperCase()))
    ) {
      diagnostics.push(
        diagnostic(
          "codec.plain-text.protein-in-dna",
          "$.residues",
          'Residues contain amino-acid letters but the molecule context is DNA; pass molecule: "protein" to read a protein sequence',
        ),
      );
      return null;
    }
    diagnostics.push(
      diagnostic(
        "codec.plain-text.invalid-residues",
        "$.residues",
        `Residue ${JSON.stringify(invalid)} is not in the ${molecule} IUPAC alphabet`,
      ),
    );
    return null;
  }
  if (residues !== compact) {
    diagnostics.push(
      warning(
        "codec.plain-text.normalized-case",
        "$.residues",
        "Uppercase conversion applied to match the core IUPAC alphabet",
      ),
    );
  }
  if (residues.length > FORMAT_LIMITS.maxResidues) {
    diagnostics.push(
      diagnostic(
        "codec.plain-text.residues-too-long",
        "$.residues",
        `Sequence has ${String(residues.length)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
      ),
    );
    return null;
  }
  return residues;
}

interface PlainTextPreflight {
  readonly body: string;
  /** Set when the file cannot be read at all; `diagnostics` already includes it. */
  readonly failure: CodecResult<MoleculeDocument> | null;
}

/**
 * Strip the BOM and refuse binary or FASTA input. Each refusal carries the
 * diagnostics gathered so far, so the caller returns one complete list.
 */
function preflightPlainText(text: string, diagnostics: Diagnostic[]): PlainTextPreflight {
  let body = text;
  if (body.startsWith("\uFEFF")) {
    body = body.slice(1);
    diagnostics.push(
      warning(
        "codec.plain-text.bom-stripped",
        "$",
        "A leading UTF-8 byte-order mark was removed before reading",
      ),
    );
  }
  if (FORBIDDEN_CONTROL.test(body)) {
    const forbidden = FORBIDDEN_CONTROL.exec(body);
    const codePoint = forbidden?.[0]?.codePointAt(0) ?? 0;
    return {
      body,
      failure: fail([
        ...diagnostics,
        diagnostic(
          "codec.plain-text.binary",
          "$",
          `File contains control character U+${codePoint.toString(16).padStart(4, "0").toUpperCase()} and is not a plain-text sequence`,
        ),
      ]),
    };
  }
  if (looksLikeFastaText(body)) {
    return {
      body,
      failure: fail([
        ...diagnostics,
        diagnostic(
          "codec.plain-text.fasta-input",
          "$",
          "The file starts with a FASTA header; read it with the FASTA reader instead of the plain-text reader",
        ),
      ]),
    };
  }
  return { body, failure: null };
}

function documentName(options: PlainTextParseOptions): string {
  return options.name !== undefined && options.name.trim().length > 0 ? options.name : "Untitled";
}

function strandednessOf(molecule: MoleculeType): "double" | "single" {
  return molecule === "dna" ? "double" : "single";
}

export function parsePlainTextSequence(
  text: string,
  options: PlainTextParseOptions,
): CodecResult<MoleculeDocument> {
  if (text.length === 0) {
    return fail([diagnostic("codec.plain-text.empty-file", "$", "File is empty")]);
  }
  const byteLength = bytesOf(text);
  if (byteLength > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        "codec.plain-text.too-large",
        "$",
        `File is ${String(byteLength)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }

  const diagnostics: Diagnostic[] = [];
  const preflight = preflightPlainText(text, diagnostics);
  if (preflight.failure !== null) {
    return preflight.failure;
  }
  const scanned = scanLines(preflight.body, diagnostics);
  if (!scanned.ok) {
    return scanned;
  }
  const molecule = resolveMolecule(scanned.value.headerMolecule, options.molecule, diagnostics);
  if (molecule === null) {
    return fail(diagnostics);
  }
  const residues = normalizeResidues(scanned.value.residues, molecule, diagnostics);
  if (residues === null) {
    return fail(diagnostics);
  }

  const metadata: JsonObject = {
    "plain-text": {
      moleculeDeclared: scanned.value.headerMolecule !== null,
    },
  };
  const document = {
    schemaVersion: 1,
    documentId: options.documentId,
    revision: options.revision,
    name: documentName(options),
    molecule,
    topology: "linear" as const,
    strandedness: strandednessOf(molecule),
    residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata,
    provenance: [],
  };
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    return fail([...diagnostics, ...validated.diagnostics]);
  }
  return succeed(validated.value, diagnostics);
}
