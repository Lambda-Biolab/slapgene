/**
 * Test-only adapter for the production-owned controlled native History
 * candidate emitter.
 *
 * Reusable validation, planning, assembly, verification and evidence layers
 * live in `packages/formats/src/history-snapgene-candidate.ts`. This adapter
 * only maps the historical D1/D3/D4/D5 fixture variant selectors onto the
 * production declarative profile emitter.
 */
import { diagnostic, fail, succeed, type CodecResult } from "../src/diagnostics.js";
import { nativeHistoryWriter } from "../src/history-snapgene-writer.js";
import type { NativeExchangeSource } from "./history-snapgene-exchange.js";
import {
  CONTROLLED_HISTORY_CANDIDATE_PROFILES,
  FIXED_INSERT_5_POSITION,
  FIXED_INSERT_POSITION,
  FIXED_REPLACE_POSITION,
  NATIVE_HISTORY_FIXED_INSERT_5_PROFILE,
  NATIVE_HISTORY_FIXED_INSERT_PROFILE,
  NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
  selectControlledHistoryCandidateProfile,
  type ControlledHistoryCandidateEdit,
  type ControlledHistoryCandidateProfile,
  type ControlledHistoryCandidateVariant,
  type ControlledHistoryOperationLabel,
  type ControlledHistoryOperationProfile,
  type ControlledHistoryReferenceAcceptance,
} from "./history-snapgene-positive-profiles.js";

export {
  CONTROLLED_HISTORY_CANDIDATE_PROFILES,
  FIXED_INSERT_5_POSITION,
  FIXED_INSERT_POSITION,
  FIXED_REPLACE_POSITION,
  NATIVE_HISTORY_FIXED_INSERT_5_PROFILE,
  NATIVE_HISTORY_FIXED_INSERT_PROFILE,
  NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
  selectControlledHistoryCandidateProfile,
  type ControlledHistoryCandidateEdit,
  type ControlledHistoryCandidateProfile,
  type ControlledHistoryCandidateVariant,
  type ControlledHistoryOperationLabel,
  type ControlledHistoryOperationProfile,
  type ControlledHistoryReferenceAcceptance,
};

type EmitResult = ReturnType<typeof nativeHistoryWriter.emitControlledHistoryCandidateForProfile>;
export type ControlledHistoryEmission = Extract<EmitResult, { readonly ok: true }>["value"];
export type ControlledHistoryCandidateEvidence = ControlledHistoryEmission["evidence"];

/**
 * Emit one controlled synthetic candidate for a declarative operation profile.
 * The returned evidence reports internal verification and the profile's
 * separate, unverified reference-acceptance status.
 */
export function emitControlledHistoryCandidateForProfile(
  source: NativeExchangeSource,
  profile: ControlledHistoryOperationProfile,
): CodecResult<ControlledHistoryEmission> {
  return nativeHistoryWriter.emitControlledHistoryCandidateForProfile(source, profile);
}

function legacyCandidateProfile(
  variant: ControlledHistoryCandidateVariant,
): CodecResult<ControlledHistoryCandidateProfile> {
  const profile = selectControlledHistoryCandidateProfile(variant);
  if (profile === null) {
    return fail([
      diagnostic(
        "codec.history.native-positive-invalid",
        "$.candidate.variant",
        `Unknown controlled native History candidate variant: ${String(variant)}`,
      ),
    ]);
  }
  return succeed(profile);
}

/**
 * Emit one controlled synthetic candidate from an exact bound controlled
 * linear native History source. The explicit legacy variant selects the D1
 * empty summary, the D3 replacement operation information, the D4 insert
 * operation information or the D5 repeated insert profile through the shared
 * declarative serializer. This entry point is test-only and is not re-exported
 * by the formats package index or called by the exchange decision gate.
 */
export function emitControlledNativeHistoryCandidate(
  source: NativeExchangeSource,
  variant: ControlledHistoryCandidateVariant,
): CodecResult<Uint8Array> {
  const profile = legacyCandidateProfile(variant);
  if (!profile.ok) return profile;
  const emitted = emitControlledHistoryCandidateForProfile(source, profile.value);
  if (!emitted.ok) return emitted;
  return succeed(emitted.value.bytes);
}
