/**
 * The implemented science handlers, registered exactly once.
 *
 * R5c declared the ten operation contracts; R5a implemented the five cloning and
 * PCR operations, R5b implements the remaining analysis operations plus the
 * methylation-aware `enzyme-site-search` operation, R6a adds pairwise alignment
 * and the contig overlap check, R5d adds CRISPR guide enumeration (with an
 * explicitly unsupported off-target operation) and codon usage, R5e adds
 * exact primer binding-site mapping and R5g adds the clean-room oligo
 * hairpin/homodimer/heterodimer thermodynamics. Every handler is value-only and
 * the engine advertises exactly this list.
 */
import type { ScienceEngine } from "@slapgene/core";

import { runPairwiseAlignment } from "./alignment.js";
import { runDnaCalculations } from "./calculations.js";
import { runCloningDigest, runCloningLigation } from "./cloning.js";
import { runCodonOptimisation, runCodonUsage } from "./codon-usage.js";
import { runContigOverlap } from "./contig.js";
import { runCrisprGuideFinding, runCrisprOffTargetScan } from "./crispr.js";
import { createScienceEngine, defineScienceHandler, type ScienceHandler } from "./engine.js";
import { runGelSimulation } from "./gel.js";
import { runGatewayBp, runGatewayBpLr, runGatewayLr } from "./gateway.js";
import { runGcCloning } from "./gc-cloning.js";
import { runGibsonAssembly, runInFusionAssembly } from "./gibson.js";
import { runGoldenGateAssembly } from "./golden-gate.js";
import {
  cloningDigestSpec,
  cloningLigationSpec,
  codonOptimisationSpec,
  codonUsageSpec,
  contigOverlapSpec,
  crisprGuideFindingSpec,
  crisprOffTargetScanSpec,
  dnaCalculationsSpec,
  enzymeSiteSearchSpec,
  gatewayBpLrSpec,
  gatewayBpSpec,
  gatewayLrSpec,
  gcCloningSpec,
  gelSimulationSpec,
  gibsonAssemblySpec,
  goldenGateAssemblySpec,
  inFusionAssemblySpec,
  meltingTemperatureSpec,
  mutagenesisApplySpec,
  mutagenesisPrimerDesignSpec,
  oligoHairpinSpec,
  oligoHeterodimerSpec,
  oligoHomodimerSpec,
  orfFindingSpec,
  overlappingPrimerDesignSpec,
  pairwiseAlignmentSpec,
  pcrAmplificationSpec,
  pcrInverseSpec,
  pcrOverlapExtensionSpec,
  pcrPrimerDesignSpec,
  primerBindingSitesSpec,
  primerHybridizationSpec,
  proteinPropertiesSpec,
  restrictionDigestSpec,
  reverseComplementSpec,
  rnaFoldSpec,
  silentSiteEditSpec,
  taCloningSpec,
  topoBluntCloningSpec,
  topoDirectionalCloningSpec,
  topoTaCloningSpec,
  translationSpec,
} from "./operations.js";
import { runInversePcr, runOverlapExtension, runPcrAmplification } from "./pcr.js";
import { runMutagenesisApply, runMutagenesisPrimerDesign } from "./mutagenesis.js";
import { runOligoHairpin, runOligoHeterodimer, runOligoHomodimer } from "./oligo-structure.js";
import { runPrimerBindingSites } from "./primer-binding-sites.js";
import { runPrimerHybridization } from "./primer-hybridization.js";
import { runOverlappingPrimerDesign, runPcrPrimerDesign } from "./primer-design.js";
import { runProteinProperties } from "./proteins.js";
import { runEnzymeSiteSearch, runRestrictionDigest } from "./restriction.js";
import { runRnaFold } from "./rna-fold.js";
import { runOrfFinding, runReverseComplement, runTranslation } from "./sequence.js";
import { runSilentSiteEdit } from "./silent-site.js";
import { runTaCloning } from "./ta-cloning.js";
import { runMeltingTemperature } from "./thermo.js";
import {
  runTopoBluntCloning,
  runTopoDirectionalCloning,
  runTopoTaCloning,
} from "./topo-cloning.js";

export const SCIENCE_HANDLERS: readonly ScienceHandler[] = [
  defineScienceHandler(reverseComplementSpec, runReverseComplement),
  defineScienceHandler(translationSpec, runTranslation),
  defineScienceHandler(meltingTemperatureSpec, runMeltingTemperature),
  defineScienceHandler(restrictionDigestSpec, runRestrictionDigest),
  defineScienceHandler(pcrAmplificationSpec, runPcrAmplification),
  defineScienceHandler(orfFindingSpec, runOrfFinding),
  defineScienceHandler(cloningDigestSpec, runCloningDigest),
  defineScienceHandler(cloningLigationSpec, (parameters) => runCloningLigation(parameters)),
  defineScienceHandler(gibsonAssemblySpec, runGibsonAssembly),
  defineScienceHandler(goldenGateAssemblySpec, runGoldenGateAssembly),
  defineScienceHandler(inFusionAssemblySpec, runInFusionAssembly),
  defineScienceHandler(taCloningSpec, runTaCloning),
  defineScienceHandler(gcCloningSpec, runGcCloning),
  defineScienceHandler(gatewayBpSpec, runGatewayBp),
  defineScienceHandler(gatewayLrSpec, runGatewayLr),
  defineScienceHandler(gatewayBpLrSpec, runGatewayBpLr),
  defineScienceHandler(topoTaCloningSpec, runTopoTaCloning),
  defineScienceHandler(topoBluntCloningSpec, runTopoBluntCloning),
  defineScienceHandler(topoDirectionalCloningSpec, runTopoDirectionalCloning),
  defineScienceHandler(pcrOverlapExtensionSpec, runOverlapExtension),
  defineScienceHandler(pcrInverseSpec, runInversePcr),
  defineScienceHandler(enzymeSiteSearchSpec, runEnzymeSiteSearch),
  defineScienceHandler(pairwiseAlignmentSpec, runPairwiseAlignment),
  defineScienceHandler(contigOverlapSpec, runContigOverlap),
  defineScienceHandler(crisprGuideFindingSpec, runCrisprGuideFinding),
  defineScienceHandler(crisprOffTargetScanSpec, runCrisprOffTargetScan),
  defineScienceHandler(codonUsageSpec, runCodonUsage),
  defineScienceHandler(codonOptimisationSpec, runCodonOptimisation),
  defineScienceHandler(gelSimulationSpec, runGelSimulation),
  defineScienceHandler(rnaFoldSpec, runRnaFold),
  defineScienceHandler(primerBindingSitesSpec, runPrimerBindingSites),
  defineScienceHandler(primerHybridizationSpec, runPrimerHybridization),
  defineScienceHandler(oligoHairpinSpec, runOligoHairpin),
  defineScienceHandler(oligoHomodimerSpec, runOligoHomodimer),
  defineScienceHandler(oligoHeterodimerSpec, runOligoHeterodimer),
  defineScienceHandler(pcrPrimerDesignSpec, runPcrPrimerDesign),
  defineScienceHandler(overlappingPrimerDesignSpec, runOverlappingPrimerDesign),
  defineScienceHandler(dnaCalculationsSpec, runDnaCalculations),
  defineScienceHandler(proteinPropertiesSpec, runProteinProperties),
  defineScienceHandler(mutagenesisPrimerDesignSpec, runMutagenesisPrimerDesign),
  defineScienceHandler(mutagenesisApplySpec, runMutagenesisApply),
  defineScienceHandler(silentSiteEditSpec, runSilentSiteEdit),
];

export const IMPLEMENTED_SCIENCE_OPERATIONS: readonly string[] = SCIENCE_HANDLERS.map(
  (handler) => handler.spec.operation,
);

/** Engine with every science handler this slice implements. */
export function createSlapGeneScienceEngine(): ScienceEngine {
  return createScienceEngine({
    id: "opengene-science",
    version: "0.1.0",
    handlers: SCIENCE_HANDLERS,
  });
}
