import {
  REQUIRES_DOCUMENT,
  command,
  unavailable,
  type MenuCapabilities,
  type MenuDefinition,
} from "./shared";

const TOOLS_REASON = "Analysis tools arrive with R6a and R6c";

export function toolsMenu(capabilities: MenuCapabilities): MenuDefinition {
  return {
    id: "tools",
    label: "Tools",
    items: [
      unavailable("blast-dna", "BLAST Selected DNA ▸", TOOLS_REASON),
      command("open-trace", "Open Sanger Trace…", "tools:trace", true, "", "Ctrl+Shift+T"),
      command(
        "contig-view",
        "Contig View…",
        "tools:contig",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command(
        "agarose-gel",
        "Simulate Agarose Gel…",
        "tools:gel",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
        "Ctrl+Shift+G",
      ),
      command(
        "fold-rna",
        "Fold RNA Secondary Structure…",
        "tools:rna-fold",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
      ),
      command(
        "find-orfs",
        "Find ORFs…",
        "tools:find-orfs",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command(
        "codon-usage",
        "Codon Usage…",
        "tools:codon-usage",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command(
        "codon-optimisation",
        "Optimise Codons…",
        "tools:codon-optimisation",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      // Reverse translation accepts a protein document, a translation or pasted
      // amino acids, so it needs no document at all; the dialog offers only the
      // sources it can prove.
      command(
        "silent-site",
        "Silent Site Editing…",
        "tools:silent-site",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command("reverse-translate", "Reverse Translate…", "tools:reverse-translate", true, ""),
      command(
        "crispr-guides",
        "CRISPR Guide Design…",
        "tools:crispr-guides",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command(
        "pcr-primers",
        "Design PCR Primers…",
        "tools:pcr-primers",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command(
        "dna-calculations",
        "Show DNA Calculations…",
        "tools:dna-calculations",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
        "Ctrl+Shift+M",
      ),
      command(
        "protein-properties",
        "Show Protein Properties…",
        "tools:protein-properties",
        capabilities.proteinDocumentOpen,
        "Open a protein document first",
      ),
      unavailable("assemble-contigs", "Assemble Contigs…", TOOLS_REASON),
      command(
        "align-two",
        "Align Two Sequences…",
        "tools:align-two",
        capabilities.dnaDocumentOpen || capabilities.proteinDocumentOpen,
        "Open a DNA or protein document first",
      ),
      unavailable("align-reference", "Align to Reference DNA Sequence ▸", TOOLS_REASON),
      unavailable("design-construct", "Design Synthetic Construct…", TOOLS_REASON),
      unavailable("order-construct", "Order Construct ▸", TOOLS_REASON),
      unavailable("letter-codes", "Letter Codes", TOOLS_REASON),
      unavailable("genetic-codes", "Genetic Codes", TOOLS_REASON),
    ],
  };
}
