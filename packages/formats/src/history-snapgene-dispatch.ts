/**
 * Shared disabled dispatch status for the production-owned native SnapGene
 * History writer. This module deliberately has no writer/candidate imports so
 * `snapgene.ts` can read the disabled status without a runtime import cycle.
 * No user or public activation toggle is exposed by the package entry point.
 */
export const NATIVE_HISTORY_WRITER_DISPATCH = Object.freeze({
  enabled: false,
  emitsNativeBytes: false,
  reasonCode: "native.writer.dispatch-disabled",
});
