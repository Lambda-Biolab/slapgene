/**
 * New-document rules shared by the main process and the renderer.
 *
 * Creation is deliberately narrow: this slice mints DNA and RNA documents.
 * Protein documents, and every analysis product whose persistence needs a
 * document kind of its own (trace, contig, `.gel`), are not part of it.
 *
 * The default format is the one Save writes until the user chooses another
 * through Save As. It is chosen from what the shipped writers can actually
 * preserve: the SnapGene `.dna` writer refuses anything but DNA, and the EMBL
 * writer is the only one of the annotation-carrying formats that writes RNA.
 */
import type { Feature, Primer, ProvenanceRecord } from "@slapgene/core";

import { DOCUMENT_FORMAT_IDS, type CreateDocumentPayload, type DocumentFormatId } from "./ipc";

/** The molecule types a new document can be created as in this slice. */
export const CREATABLE_MOLECULES = ["dna", "rna"] as const;
export type CreatableMolecule = (typeof CREATABLE_MOLECULES)[number];

export function isCreatableMolecule(value: unknown): value is CreatableMolecule {
  return value === "dna" || value === "rna";
}

/** Default save format per molecule; Save As may change it afterwards. */
export const NEW_DOCUMENT_FORMATS: Readonly<Record<CreatableMolecule, DocumentFormatId>> =
  Object.freeze({
    dna: DOCUMENT_FORMAT_IDS.snapgeneDna,
    rna: DOCUMENT_FORMAT_IDS.embl,
  });

/**
 * The part of a science result that identifies a product as a document.
 *
 * PCR and ligation handlers return `{ product, length }` (plus `topology` for
 * ligation); the name and the provenance are the calling workflow's, because a
 * product string has neither. Keeping this shape here means the PCR and
 * cloning slices convert their output with the same function the dialog uses,
 * instead of each inventing a document.
 */
export interface ScienceProduct {
  /** The product residues, already in the product's own 5' to 3' orientation. */
  readonly product: string;
  readonly name: string;
  readonly topology: "linear" | "circular";
  readonly molecule?: CreatableMolecule;
  /** Annotations the calling workflow remapped onto the product's coordinates. */
  readonly features?: readonly Feature[];
  /**
   * Primers the calling workflow designed for the product, with their 3'
   * annealing footprints already written in product coordinates. The payload
   * and the create channel have always accepted them; forwarding them here is
   * what lets a created product keep its pair through a save and reopen.
   */
  readonly primers?: readonly Primer[];
  readonly provenance?: readonly ProvenanceRecord[];
  /**
   * The one creation History event the workflow names. A workflow whose
   * product should start its History with the operation (delete fragment,
   * ligation, Golden Gate) passes this; a plain create leaves the core root
   * event untouched.
   */
  readonly creation?: CreateDocumentPayload["creation"];
}

/**
 * Turn a science product into the payload the create channel accepts.
 *
 * Pure: it copies the residues verbatim (the science operation already oriented
 * them), applies no trimming or case change, and never derives a name or an id.
 */
export function createPayloadFromProduct(product: ScienceProduct): CreateDocumentPayload {
  return {
    name: product.name,
    molecule: product.molecule ?? "dna",
    topology: product.topology,
    residues: product.product,
    ...(product.features === undefined ? {} : { features: product.features }),
    ...(product.primers === undefined ? {} : { primers: product.primers }),
    ...(product.provenance === undefined ? {} : { provenance: product.provenance }),
    ...(product.creation === undefined ? {} : { creation: product.creation }),
  };
}
