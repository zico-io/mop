import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ESLint, Linter } from "eslint";
import { CODE, type Lines, type Target } from "./changes";
import { sortRule, type Config } from "./config";

interface Edit {
  file: string;
  line: number;
  rule: string;
}

const unchanged = (file: string, expected: string) => realpathSync(file) === file && readFileSync(file, "utf8") === expected;

const candidate = (source: string, rule: string, { range: [start, end], text }: NonNullable<Linter.LintMessage["fix"]>) => {
  if (rule === "vitest/prefer-import-in-mock") return text.startsWith("import(");
  if (rule === "unicorn/no-useless-undefined") {
    return text === "" && source.slice(start, end).trim() === "undefined" && /\breturn$/.test(source.slice(0, start));
  }
  return rule === "unicorn/name-replacements" && /\(\s*$/.test(source.slice(0, start)) &&
    /^\w+\s*(?::[^()\n]+)?\s*\)\s*=>/.test(source.slice(start));
};

const inScope = (source: string, lines: Lines, [start, end]: readonly number[]): boolean => {
  if (lines === "all") return true;
  const first = source.slice(0, start).split("\n").length;
  return source.slice(start, end).split("\n").every((_, offset) => lines.has(first + offset));
};

export async function verifyMechanical(
  root: string, targets: Target[], eslint: ESLint, config: Config, command: string[],
): Promise<Edit[]> {
  const [program, ...args] = command;
  if (!program) throw new Error("--mechanical requires a verification command after --");
  const edits: Edit[] = [];
  const written = new Map<string, { before: string; after: string }>();
  try {
    for (const { file, lines } of targets) {
      if (!CODE.test(file)) continue;
      const filename = path.join(root, file);
      if (realpathSync(filename) !== filename) continue;
      const before = readFileSync(filename, "utf8");
      if (before.startsWith("\uFEFF")) continue;
      const [result] = await eslint.lintText(before, { filePath: filename });
      if (!result || result.fatalErrorCount) continue;
      let after = before;
      let boundary = before.length + 1;
      for (const { line, ruleId, fix } of result.messages.toReversed()) {
        if (!fix || !ruleId || sortRule(config, ruleId).action === "leave") continue;
        const [start, end] = fix.range;
        if (end >= boundary || !candidate(before, ruleId, fix) || !inScope(before, lines, fix.range)) continue;
        after = after.slice(0, start) + fix.text + after.slice(end);
        edits.push({ file, line, rule: ruleId });
        boundary = start;
      }
      if (after === before) continue;
      if (!unchanged(filename, before)) throw new Error(`File changed during lint: ${file}`);
      writeFileSync(filename, after);
      written.set(filename, { before, after });
    }
    if (written.size > 0) {
      const result = spawnSync(program, args, { cwd: root, stdio: ["ignore", 2, 2] });
      if (result.status !== 0) throw new Error("Mechanical fix verification failed", { cause: result.error });
      for (const [file, { after }] of written) {
        if (!unchanged(file, after)) throw new Error(`File changed during verification: ${file}`);
      }
    }
    return edits;
  } catch (error) {
    for (const [file, { before, after }] of written) {
      try {
        if (unchanged(file, after)) writeFileSync(file, before);
        else console.error(`Kept concurrent changes in ${file}`);
      } catch (failure) {
        console.error(`Could not restore ${file}`, failure);
      }
    }
    throw error;
  }
}
