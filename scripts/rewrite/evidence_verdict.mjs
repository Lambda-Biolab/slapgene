#!/usr/bin/env node
/**
 * Consensus verdict aggregator for the Electron evidence harness.
 *
 * One capture is graded by at least three independent grader artifacts. A
 * single optimistic grader can never produce a recorded verdict:
 *
 *   - every grader is validated against the documented schema;
 *   - a missing reference image yields NO_REFERENCE, never a pass;
 *   - fewer than three valid graders yields UNRESOLVED;
 *   - any grader reporting a functional break yields UNRESOLVED;
 *   - otherwise a strict majority (> half of the valid graders) decides;
 *   - a tie, or a split with no strict majority, yields UNRESOLVED and the
 *     verdict is null. Verdicts are never averaged and a tie is never upgraded.
 *
 * Usage:
 *   node scripts/rewrite/evidence_verdict.mjs \
 *     --capture main-window-puc19-1600x1000 \
 *     --grader a.json --grader b.json --grader c.json \
 *     --reference evidence/rewrite/<run>/reference.png \
 *     [--out evidence/rewrite/<run>/verdicts.json]
 *
 * Exit codes: 0 = a conditioned verdict was written, 1 = UNRESOLVED or
 * NO_REFERENCE, 2 = usage error.
 *
 * Plain `node:test` tests live beside this file:
 *   node --test scripts/rewrite/evidence_verdict.test.mjs
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const GRADER_VERDICTS = Object.freeze(["STRONG", "PARTIAL", "WEAK"]);
export const REQUIRED_GRADERS = 3;

export const CONSENSUS_RULE =
  "Three or more validated grader artifacts are required. Any functional break, " +
  "tie or split without a strict majority is UNRESOLVED; the consensus verdict is " +
  "one of the reported verdicts (never an average) and is never upgraded.";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function scalarGraderErrors(value) {
  const errors = [];
  if (!nonEmptyString(value.grader)) errors.push("grader must be a non-empty string");
  if (!nonEmptyString(value.model)) errors.push("model must be a non-empty string");
  if (!GRADER_VERDICTS.includes(value.verdict)) {
    errors.push(`verdict must be one of ${GRADER_VERDICTS.join(", ")}`);
  }
  if (!nonEmptyString(value.reference_path)) {
    errors.push("reference_path must be a non-empty string");
  }
  if (value.functional_break !== undefined && typeof value.functional_break !== "boolean") {
    errors.push("functional_break, when present, must be a boolean");
  }
  return errors;
}

function gapErrors(gap, index) {
  const errors = [];
  if (typeof gap === "string") return errors;
  if (!isRecord(gap)) {
    errors.push(`gaps[${String(index)}] must be a string or an object`);
    return errors;
  }
  if (!nonEmptyString(gap.code)) {
    errors.push(`gaps[${String(index)}].code must be a non-empty string`);
  }
  if (!nonEmptyString(gap.note)) {
    errors.push(`gaps[${String(index)}].note must be a non-empty string`);
  }
  if (gap.functional !== undefined && typeof gap.functional !== "boolean") {
    errors.push(`gaps[${String(index)}].functional must be a boolean when present`);
  }
  return errors;
}

function gapsErrors(gaps) {
  if (!Array.isArray(gaps)) return ["gaps must be an array"];
  const errors = [];
  gaps.forEach((gap, index) => {
    errors.push(...gapErrors(gap, index));
  });
  return errors;
}

function codeRefErrors(codeRefs) {
  if (Array.isArray(codeRefs) && codeRefs.every((ref) => nonEmptyString(ref))) {
    return [];
  }
  return ["code_refs must be an array of non-empty strings"];
}

/** Validates one parsed grader artifact. */
export function validateGrader(value) {
  if (!isRecord(value)) return { ok: false, errors: ["grader artifact must be a JSON object"] };
  const errors = [
    ...scalarGraderErrors(value),
    ...gapsErrors(value.gaps),
    ...codeRefErrors(value.code_refs),
  ];
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, grader: value };
}

function reportsFunctionalBreak(grader) {
  if (grader.functional_break === true) return true;
  return grader.gaps.some((gap) => isRecord(gap) && gap.functional === true);
}

function tallyOf(graders) {
  const tally = Object.fromEntries(GRADER_VERDICTS.map((verdict) => [verdict, 0]));
  for (const grader of graders) tally[grader.verdict] += 1;
  return tally;
}

function result(input) {
  return {
    schema_version: 1,
    capture_id: input.captureId,
    status: input.status,
    verdict: input.verdict ?? null,
    reason: input.reason ?? null,
    grader_count: input.graders.length,
    tally: input.tally,
    functional_break: input.functionalBreak ?? false,
    rule: CONSENSUS_RULE,
    graders: input.graders,
    ...(input.invalidGraders === undefined ? {} : { invalid_graders: input.invalidGraders }),
  };
}

/**
 * Aggregates parsed grader artifacts for one capture.
 *
 * `referenceAvailable` is a boolean the caller computes from the filesystem so
 * this function stays pure and testable without a temp directory.
 */
export function aggregateVerdicts({ captureId, graders, referenceAvailable }) {
  if (!nonEmptyString(captureId)) throw new Error("captureId must be a non-empty string");
  if (!Array.isArray(graders)) throw new Error("graders must be an array");

  const valid = [];
  const invalidGraders = [];
  graders.forEach((value, index) => {
    const validation = validateGrader(value);
    if (validation.ok) {
      valid.push(validation.grader);
    } else {
      invalidGraders.push({ index, errors: validation.errors });
    }
  });

  const tally = tallyOf(valid);
  const base = { captureId, graders: valid, tally };

  if (invalidGraders.length > 0) {
    return result({
      ...base,
      status: "UNRESOLVED",
      reason: "invalid-grader",
      invalidGraders,
    });
  }

  if (referenceAvailable !== true) {
    return result({ ...base, status: "NO_REFERENCE", reason: "missing-reference" });
  }

  const functionalBreak = valid.some(reportsFunctionalBreak);
  if (functionalBreak) {
    return result({
      ...base,
      status: "UNRESOLVED",
      reason: "functional-break",
      functionalBreak: true,
    });
  }

  if (valid.length < REQUIRED_GRADERS) {
    return result({ ...base, status: "UNRESOLVED", reason: "insufficient-graders" });
  }

  const highest = Math.max(...GRADER_VERDICTS.map((verdict) => tally[verdict]));
  const leaders = GRADER_VERDICTS.filter((verdict) => tally[verdict] === highest);
  if (leaders.length !== 1) {
    return result({ ...base, status: "UNRESOLVED", reason: "tie" });
  }
  if (highest * 2 <= valid.length) {
    return result({ ...base, status: "UNRESOLVED", reason: "no-majority" });
  }

  return result({ ...base, status: "CONDITIONED", verdict: leaders[0] });
}

function parseArguments(argv) {
  const options = { capture: null, graders: [], reference: null, out: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${flag} requires a value`);
      return argv[index];
    };
    switch (flag) {
      case "--capture":
        options.capture = next();
        break;
      case "--grader":
        options.graders.push(next());
        break;
      case "--reference":
        options.reference = next();
        break;
      case "--out":
        options.out = next();
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`unknown argument ${flag}`);
    }
  }
  return options;
}

function readGraderFile(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { __read_error: `${file}: ${error.message}` };
  }
}

function resolveReferencePath(options, values) {
  const firstReference = values
    .filter((value) => isRecord(value) && nonEmptyString(value.reference_path))
    .map((value) => value.reference_path)[0];
  return options.reference ?? firstReference ?? null;
}

function writeVerdict(options, verdict) {
  const outputPath =
    options.out ?? path.join("evidence", "rewrite", options.capture, "verdicts.json");
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(verdict, null, 2)}\n`, "utf8");
  return outputPath;
}

function verdictSummary(capture, verdict) {
  if (verdict.status === "CONDITIONED") {
    return `${capture}: ${verdict.verdict} (${String(verdict.tally[verdict.verdict])}/${String(verdict.grader_count)} graders)`;
  }
  const reason = verdict.reason === null ? "" : ` (${verdict.reason})`;
  return `${capture}: ${verdict.status}${reason}`;
}

function main(argv) {
  let options;
  try {
    options = parseArguments(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(`${CONSENSUS_RULE}\n`);
    return 0;
  }
  if (!nonEmptyString(options.capture) || options.graders.length === 0) {
    process.stderr.write("--capture and at least one --grader are required\n");
    return 2;
  }

  const values = options.graders.map(readGraderFile);
  const referencePath = resolveReferencePath(options, values);
  const verdict = aggregateVerdicts({
    captureId: options.capture,
    graders: values,
    referenceAvailable: referencePath !== null && existsSync(referencePath),
  });

  const outputPath = writeVerdict(options, verdict);
  process.stdout.write(`${verdictSummary(options.capture, verdict)}\n${outputPath}\n`);
  return verdict.status === "CONDITIONED" ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
