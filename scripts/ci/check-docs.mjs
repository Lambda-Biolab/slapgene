#!/usr/bin/env node
/**
 * Lightweight documentation checks for the docs-only CI tier.
 *
 * Whitespace is checked by `git diff --check` in the workflow. This script
 * checks changed Markdown files for broken local links without installing
 * dependencies or touching product code. External URLs, anchors and links
 * inside fenced or inline code are ignored.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const LINK_PATTERN = /!?\[[^\]]*\]\(([^)\n]+)\)/g;

function stripCode(content) {
  return content
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gmu, (block) =>
      "\n".repeat((block.match(/\n/g) ?? []).length - 1),
    )
    .replace(/`[^`\n]*`/g, (code) => " ".repeat(code.length));
}

function linkTarget(raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("<")) return trimmed.split(/\s+/)[0] ?? "";
  const end = trimmed.indexOf(">");
  return end === -1 ? trimmed.slice(1) : trimmed.slice(1, end);
}

function resolveTarget(raw, filePath, root) {
  const target = linkTarget(raw);
  if (target === "" || target.startsWith("#") || target.startsWith("//")) return null;
  if (URL_SCHEME.test(target)) return null;
  const pathPart = target.split("#")[0]?.split("?")[0] ?? "";
  if (pathPart === "") return null;
  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    // An invalid escape is handled as a literal path; the existence check
    // still refuses it when it does not point to a file.
  }
  const resolved = decoded.startsWith("/")
    ? path.resolve(root, decoded.slice(1))
    : path.resolve(path.dirname(filePath), decoded);
  return { target, resolved };
}

/** Return broken local links for one Markdown file. */
export function findBrokenLinks(content, filePath, root) {
  const withoutCode = stripCode(content);
  const broken = [];
  let match;
  while ((match = LINK_PATTERN.exec(withoutCode)) !== null) {
    const link = resolveTarget(match[1], filePath, root);
    if (link === null || existsSync(link.resolved)) continue;
    const line = withoutCode.slice(0, match.index).split("\n").length;
    broken.push({ line, ...link });
  }
  return broken;
}

function gitChangedMarkdown(base, head) {
  const output = execFileSync(
    "git",
    ["diff", "--name-only", "--diff-filter=ACMR", "--no-renames", base, head],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && line.endsWith(".md"));
}

function parseArgs(args) {
  let base;
  let head = "HEAD";
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--base") {
      base = args[index + 1];
      index += 1;
      if (base === undefined) throw new Error("--base needs a value");
    } else if (argument === "--head") {
      head = args[index + 1] ?? head;
      index += 1;
    } else if (argument.startsWith("--")) {
      throw new Error(`unknown option: ${argument}`);
    } else {
      positional.push(argument);
    }
  }
  return { base, head, positional };
}

function checkFiles(files, root) {
  let linkCount = 0;
  const failures = [];
  for (const relativeFile of files) {
    const absoluteFile = path.resolve(root, relativeFile);
    if (!existsSync(absoluteFile) || !statSync(absoluteFile).isFile()) continue;
    const content = readFileSync(absoluteFile, "utf8");
    linkCount += [...stripCode(content).matchAll(LINK_PATTERN)].length;
    for (const broken of findBrokenLinks(content, absoluteFile, root)) {
      failures.push(`${relativeFile}:${String(broken.line)}: broken link ${broken.target}`);
    }
  }
  return { linkCount, failures };
}

function main() {
  const { base, head, positional } = parseArgs(process.argv.slice(2));
  const root = process.cwd();
  const files =
    positional.length > 0 ? positional : base === undefined ? [] : gitChangedMarkdown(base, head);
  const { linkCount, failures } = checkFiles(files, root);
  for (const failure of failures) process.stderr.write(`${failure}\n`);
  if (failures.length > 0) {
    process.stderr.write(
      `docs-check: ${String(failures.length)} broken local link(s) in ${String(files.length)} markdown file(s)\n`,
    );
    return 1;
  }
  process.stdout.write(
    `docs-check: ${String(files.length)} markdown file(s), ${String(linkCount)} link(s) checked\n`,
  );
  return 0;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
