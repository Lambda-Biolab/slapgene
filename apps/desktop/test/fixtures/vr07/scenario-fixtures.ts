/**
 * VR07 scenario fixtures (separate from the shared VR07 matrix fixture module).
 *
 * Writes the synthetic 17-feature and 30-feature sequence-overview GenBank
 * documents and the realistic annotated Golden Gate pair from the reviewed
 * VR04 constants. Nothing here is a private plasmid or a production import.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  VR04_GG_INSERT,
  VR04_GG_INSERT_FEATURES,
  VR04_GG_INSERT_NAME,
  VR04_GG_VECTOR,
  VR04_GG_VECTOR_FEATURES,
  VR04_GG_VECTOR_NAME,
} from "../vr04-golden-gate";

interface FixtureFeatureSegment {
  readonly start: number;
  readonly end: number;
}

interface FixtureFeature {
  readonly name: string;
  readonly type: string;
  readonly location: {
    readonly kind: string;
    readonly segments: readonly FixtureFeatureSegment[];
  };
}

function writeGenbankDocument(
  directory: string,
  file: string,
  name: string,
  topology: "linear" | "circular",
  residues: string,
  featureLines: readonly string[],
  definition: string,
): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    origin.push(`${String(index + 1).padStart(9)} ${chunk.join(" ")}`);
  }
  const target = path.join(directory, file);
  writeFileSync(
    target,
    [
      `LOCUS       ${name.slice(0, 16).padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 19-DEC-2026`,
      `DEFINITION  ${definition}`,
      "FEATURES             Location/Qualifiers",
      ...featureLines,
      "ORIGIN",
      ...origin,
      "//",
      "",
    ].join("\n"),
    "utf8",
  );
  return target;
}

function locationText(location: string, label: string): string[] {
  return [`     misc_feature    ${location}`, `                     /label="${label}"`];
}

function singleSegmentFeatures(features: readonly FixtureFeature[]): string[] {
  return features.flatMap((feature) => {
    const [segment] = feature.location.segments;
    if (feature.location.kind !== "single" || segment === undefined) {
      throw new Error(`VR07 fixture feature ${feature.name} must be a single segment`);
    }
    return [
      `     ${feature.type.padEnd(16)}${String(segment.start + 1)}..${String(segment.end)}`,
      `                     /label="${feature.name}"`,
    ];
  });
}

export const VR07_DENSE_FEATURE_COUNT = 17;
export const VR07_STRESS_FEATURE_COUNT = 30;

const DENSE_FEATURES: readonly { readonly location: string; readonly label: string }[] = [
  { location: "1..260", label: "UnbrokenDenseFeatureLabelWithoutSpaces" },
  { location: "1..180", label: "tsPurple-DET-F" },
  { location: "6..220", label: "M13-F" },
  { location: "12..240", label: "pIDM-PROM-DET-F" },
  { location: "18..260", label: "DensePromoterVariantOne" },
  { location: "24..280", label: "DensePromoterVariantTwo" },
  { location: "30..290", label: "DenseTerminatorVariantOne" },
  { location: "36..300", label: "DenseTerminatorVariantTwo" },
  { location: "42..290", label: "DenseMarkerVariantOne" },
  { location: "48..280", label: "DenseMarkerVariantTwo" },
  { location: "54..270", label: "DenseReporterVariantOne" },
  { location: "60..260", label: "DenseReporterVariantTwo" },
  { location: "66..250", label: "DenseEnzymeVariantOne" },
  { location: "72..240", label: "DenseEnzymeVariantTwo" },
  { location: "78..230", label: "DenseTagVariantOne" },
  { location: "84..220", label: "DenseTagVariantTwo" },
  { location: "1500..2400", label: "DENSE_TARGET_FEATURE" },
];

const STRESS_FEATURES: readonly { readonly location: string; readonly label: string }[] = [
  { location: "1..400", label: "VeryLongUnbrokenStressFeatureLabelThatCannotBreakAcrossTheRow" },
  { location: "1..400", label: "DuplicateStressName" },
  { location: "1..400", label: "DuplicateStressName" },
  { location: "51..350", label: "Nested Forward" },
  { location: "complement(101..300)", label: "Nested Reverse" },
  { location: "121..280", label: "Nested C" },
  { location: "complement(141..260)", label: "Nested D" },
  { location: "161..240", label: "Nested E" },
  { location: "181..220", label: "Nested F" },
  { location: "201..210", label: "Tiny Nested G" },
  { location: "1..400", label: "DuplicateStressName" },
  { location: "402..700", label: "Disjoint One" },
  { location: "402..700", label: "Disjoint Coincident" },
  { location: "751..1000", label: "Disjoint Two" },
  { location: "1051..1300", label: "Disjoint Three" },
  { location: "complement(1501..1800)", label: "Reverse Tail" },
  { location: "1501..1800", label: "DuplicateForwardName" },
  { location: "1551..1750", label: "DuplicateForwardName" },
  { location: "1901..2200", label: "Nested Cluster A" },
  { location: "1951..2250", label: "Nested Cluster B" },
  { location: "complement(2001..2300)", label: "Nested Cluster C" },
  { location: "2051..2350", label: "Nested Cluster D" },
  { location: "2101..2400", label: "Nested Cluster E" },
  { location: "2151..2450", label: "Nested Cluster F" },
  { location: "2201..2500", label: "Nested Cluster G" },
  { location: "join(3551..3600,1..50)", label: "Origin Wrap Stress Feature" },
  { location: "join(2651..2700,2901..2950)", label: "Joined Stress Feature" },
  { location: "3201..3400", label: "Terminal A" },
  { location: "complement(3251..3450)", label: "Terminal B" },
  { location: "3351..3550", label: "AnotherVeryLongUnbrokenStressFeatureLabelWithoutBreaks" },
];

export function writeVr07DenseOverviewFixture(root: string): string {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return writeGenbankDocument(
    directory,
    "vr07-dense-overview.gb",
    "DENSE_OVERVIEW",
    "circular",
    "ACGT".repeat(900),
    DENSE_FEATURES.flatMap((feature) => locationText(feature.location, feature.label)),
    "Synthetic 17-feature dense sequence overview fixture.",
  );
}

export function writeVr07StressOverviewFixture(root: string): string {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return writeGenbankDocument(
    directory,
    "vr07-stress-overview.gb",
    "STRESS_OVERVIEW",
    "circular",
    "ACGT".repeat(900),
    STRESS_FEATURES.flatMap((feature) => locationText(feature.location, feature.label)),
    "Synthetic 30-feature stress overview fixture.",
  );
}

export interface Vr07GoldenGateFixtures {
  readonly vector: string;
  readonly insert: string;
}

export function writeVr07GoldenGateFixtures(root: string): Vr07GoldenGateFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    vector: writeGenbankDocument(
      directory,
      "vr07-golden-gate-vector.gb",
      VR04_GG_VECTOR_NAME,
      "circular",
      VR04_GG_VECTOR,
      singleSegmentFeatures(VR04_GG_VECTOR_FEATURES),
      "Synthetic annotated Golden Gate vector fixture (2,400 bp).",
    ),
    insert: writeGenbankDocument(
      directory,
      "vr07-golden-gate-insert.gb",
      VR04_GG_INSERT_NAME,
      "linear",
      VR04_GG_INSERT,
      singleSegmentFeatures(VR04_GG_INSERT_FEATURES),
      "Synthetic annotated Golden Gate insert fixture (464 bp).",
    ),
  };
}
