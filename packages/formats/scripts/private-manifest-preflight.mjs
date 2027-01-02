/**
 * Preflight the private manifest environment before `check:private` starts
 * Vitest. Missing, blank, unreadable, empty or non-file inputs are reported by
 * variable name only; configured paths and their values are never printed.
 */
import { closeSync, openSync, statSync } from "node:fs";

const DRIVE_MANIFEST_ENV_VARS = [
  "SLAPGENE_NATIVE_DRIVE_HISTORY_MANIFEST",
  "SLAPGENE_DRIVE_NATIVE_FIXTURE_MANIFEST",
];

const MANIFEST_INPUT_VARIABLES = [
  ["SLAPGENE_NATIVE_HISTORY_WAVE_MANIFEST"],
  DRIVE_MANIFEST_ENV_VARS,
  ["SLAPGENE_NATIVE_IMPORT_MANIFEST"],
  ["SLAPGENE_NATIVE_HISTORY_D_REFERENCE_MANIFEST"],
  ["SLAPGENE_D_POSITIVE_REFERENCE_MANIFEST"],
  ["SLAPGENE_D4_REFERENCE_RUN_MANIFEST"],
  ["SLAPGENE_D5A_REFERENCE_RUN_MANIFEST"],
  ["SLAPGENE_D5B_REFERENCE_ACCEPTANCE_RUN_MANIFEST"],
  ["SLAPGENE_NATIVE_PRESERVATION_ACCEPTANCE_MANIFEST"],
];

function selectConfiguredPath(variableNames, env) {
  for (const name of variableNames) {
    const value = env[name]?.trim() ?? "";
    if (value.length > 0) return { name, path: value };
  }
  return null;
}

function statFailureReason(filePath) {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) return "not a regular file";
    if (stats.size === 0) return "empty file";
  } catch {
    return "missing or unreadable file";
  }
  try {
    closeSync(openSync(filePath, "r"));
  } catch {
    return "unreadable file";
  }
  return null;
}

function formatPreflightFailure(failures) {
  const lines = [
    "Private check manifest preflight failed. Configure readable, non-empty regular files for:",
  ];
  for (const failure of failures) {
    lines.push(`- ${failure.variableNames.join(" or ")} (${failure.reason})`);
  }
  return lines.join("\n");
}

const failures = [];
for (const variableNames of MANIFEST_INPUT_VARIABLES) {
  const selected = selectConfiguredPath(variableNames, process.env);
  if (selected === null) {
    failures.push({ variableNames, reason: "missing or blank" });
    continue;
  }
  const reason = statFailureReason(selected.path);
  if (reason !== null) {
    failures.push({ variableNames: [selected.name], reason });
  }
}

if (failures.length > 0) {
  process.stderr.write(`${formatPreflightFailure(failures)}\n`);
  process.exitCode = 1;
}
