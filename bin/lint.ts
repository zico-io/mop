import { readFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { ESLint } from "eslint";
import { changedCode, CODE, git, resolveBase, type Lines, type Target } from "../src/changes";
import { commentFindings, lintLanguages } from "../src/languages";
import { runProofs } from "../src/proofs";
import type { Diagnostic } from "../src/tools";
import { harness, loadConfig, sortRule, type Sorting } from "../src";
import { verifyMechanical } from "../src/mechanical";
import type { Finding } from "../src/judge";
import { configHash, findingIds, record, runContext } from "../src/telemetry";

type LintFinding = Finding & Sorting & { file: string; line: number };

const args = process.argv.slice(2);
const separator = args.indexOf("--");
const verifying = args.slice(0, separator < 0 ? args.length : separator).includes("--mechanical");
const { values, positionals } = parseArgs({
  args: verifying && separator >= 0 ? args.slice(0, separator) : args,
  allowPositionals: true,
  options: {
    base: { type: "string" },
    json: { type: "boolean" },
    fix: { type: "boolean" },
    mechanical: { type: "boolean" },
    "print-config": { type: "boolean" },
    run: { type: "string" },
  },
});

const started = performance.now();
const root = git(process.cwd(), "rev-parse", "--show-toplevel");
const config = await loadConfig({ cwd: root });

if (values["print-config"]) {
  console.log(JSON.stringify(config, undefined, 2));
  process.exit(0);
}

const base = positionals.length > 0 ? undefined : resolveBase(root, values.base);
let targets = base
  ? changedCode(root, base)
  : positionals.map((file): Target => ({ file: path.relative(root, path.resolve(file)), lines: "all" }));
const overrideConfig = harness(config);
const owns = (lines: Lines, line: number): boolean => lines === "all" || lines.has(line);

// ponytail: targets lint one at a time, so the fix filter reads the lines of the file being linted.
let fixable: Lines = new Set();
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig,
  errorOnUnmatchedPattern: false,
  fix: values.fix && ((message) => sortRule(config, message.ruleId).action === "fix" && owns(fixable, message.line)),
});

let mechanical;
if (values.mechanical) {
  if (!base || values.fix) throw new Error("--mechanical requires branch scope without --fix");
  mechanical = await verifyMechanical(root, targets, eslint, config, separator < 0 ? [] : args.slice(separator + 1));
  if (mechanical.length > 0) targets = changedCode(root, base);
}

const lintTarget = async ({ file, lines }: Target): Promise<LintFinding[]> => {
  fixable = lines;
  const results = await eslint.lintFiles([file]);
  if (values.fix) await ESLint.outputFixes(results);
  return results.flatMap((result) =>
    result.messages
      .filter((message) => owns(lines, message.line))
      .map((message): LintFinding => ({
        file,
        line: message.line,
        rule: message.ruleId ?? (message.fatal ? "parse-error" : "eslint-directive"),
        message: message.message,
        ...sortRule(config, message.ruleId),
      })),
  );
};

const scripts = targets.filter(({ file }) => CODE.test(file));
const others = targets.filter(({ file }) => !CODE.test(file) && !config.ignores.some((glob) => path.matchesGlob(file, glob)));
const linesOf = new Map(others.map(({ file, lines }) => [file, lines]));
const languagesStarted = performance.now();
const linted = lintLanguages(root, others.map(({ file }) => file), config.linters);
const languagesMs = performance.now() - languagesStarted;
const proofsStarted = performance.now();
const proved = runProofs(root, targets.map(({ file }) => file), config);
const proofsMs = performance.now() - proofsStarted;
const skipped = [...linted.skipped, ...proved.skipped];

const findings: LintFinding[] = [];
const eslintStarted = performance.now();
for (const target of scripts) findings.push(...(await lintTarget(target)));
const eslintMs = performance.now() - eslintStarted;
const ownedLine = ({ file, line, endLine = line }: Diagnostic): number | undefined => {
  const lines = linesOf.get(file);
  if (!lines) return;
  for (let candidate = line; candidate <= endLine; candidate += 1) if (owns(lines, candidate)) return candidate;
};
for (const diagnostic of [...linted.diagnostics, ...others.flatMap(({ file }) => commentFindings(root, file, config.comments.allow))]) {
  const line = ownedLine(diagnostic);
  const { file, rule, message } = diagnostic;
  if (line !== undefined) findings.push({ file, line, rule, message, ...sortRule(config, rule) });
}
for (const proof of proved.diagnostics) findings.push({ ...proof, ...sortRule(config, proof.rule) });

const ids = findingIds(root, findings);
const identified = findings.map((finding, index) => ({ id: ids[index], ...finding }));

const byRule: Record<string, Pick<LintFinding, "action" | "reason"> & { count: number }> = {};
for (const { rule, action, reason } of findings) {
  byRule[rule] ??= { count: 0, action, reason };
  byRule[rule].count += 1;
}

const lineCount = ({ file, lines }: Target): number => {
  if (lines !== "all") return lines.size;
  try {
    return readFileSync(path.join(root, file), "utf8").split("\n").length;
  } catch {
    return 0;
  }
};
const byExt: Record<string, { files: number; lines: number; findings: number }> = {};
const extOf = (file: string): string => path.extname(file) || path.basename(file);
for (const target of targets) {
  const entry = (byExt[extOf(target.file)] ??= { files: 0, lines: 0, findings: 0 });
  entry.files += 1;
  entry.lines += lineCount(target);
}
for (const { file } of findings) {
  const entry = byExt[extOf(file)];
  if (entry) entry.findings += 1;
}

record({
  event: "lint",
  ...runContext(root, values.run),
  base,
  fix: Boolean(values.fix),
  mechanical,
  files: targets.length,
  lines: Object.values(byExt).reduce((sum, { lines }) => sum + lines, 0),
  sources: config.sources,
  configHash: configHash(config),
  skipped: skipped.map(({ linter }) => linter),
  durationMs: Math.round(performance.now() - started),
  phasesMs: { eslint: Math.round(eslintMs), languages: Math.round(languagesMs), proofs: Math.round(proofsMs) },
  byExt,
  byRule,
  findings: identified.map(({ id, file, line, rule, action, message }) => ({ id, file, line, rule, action, message })),
});

if (values.json) {
  console.log(JSON.stringify({ base, sources: config.sources, files: targets.length, skipped, byRule, mechanical, findings: identified }, undefined, 2));
} else {
  if (mechanical) console.log(`Verified ${mechanical.length} mechanical fixes`);
  const rows = Object.entries(byRule).sort(([, a], [, b]) => b.count - a.count);
  console.log(`${findings.length} findings in ${targets.length} files${base ? ` (lines added since ${base})` : ""}`);
  for (const [rule, { count, action, reason }] of rows) {
    console.log(`${String(count).padStart(5)}  ${action.padEnd(6)}  ${rule}${reason ? `  (${reason})` : ""}`);
  }
  for (const { linter, reason } of skipped) console.log(`skipped ${linter}: ${reason}`);
}

process.exitCode = findings.some((finding) => finding.action === "fix") ? 1 : 0;
