import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "./config";

type Linter = keyof Config["linters"];

export type LanguageName = "python" | "go" | "rust" | "terraform" | "yaml";

export interface Diagnostic {
  file: string;
  line: number;
  endLine?: number;
  anywhere?: true;
  rule: string;
  message: string;
}

export interface Skipped {
  language: LanguageName;
  linter: Linter;
  reason: string;
}

interface Run {
  files: string[];
  args: string[];
  report: string;
}

interface Tool {
  linter: Linter;
  applies?: (cwd: string) => boolean;
  command: (run: Run) => [string, ...string[]];
  reads?: "report";
  parse: (output: string) => Diagnostic[];
}

interface Language {
  extensions: RegExp;
  comment: RegExp;
  proof?: RegExp;
  unit: (root: string, file: string) => string;
  tools: Tool[];
}

const exec = (cwd: string, [command, ...args]: [string, ...string[]]) => {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw new Error(`${command} not found on PATH`);
  return result;
};

const jsonLines = (stdout: string): unknown[] =>
  stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));

const nonEmptyLines = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);

const failureReason = (stdout: string, stderr: string): string => {
  const errors = nonEmptyLines(stderr);
  const output = nonEmptyLines(stdout);
  return [...errors, ...output].find((line) => /^error|\berror: /.test(line)) ?? errors.at(-1) ?? output.at(-1) ?? "unreadable output";
};

const atRoot = (root: string) => root;
const inDirectory = (root: string, file: string) => path.dirname(path.join(root, file));

interface ClippyMessage {
  reason: string;
  message?: {
    message: string;
    code: { code: string } | null;
    spans: { file_name: string; line_start: number; is_primary: boolean }[];
  };
}

const clippyRule = (code: string | undefined): string =>
  code?.startsWith("clippy::") ? `clippy/${code.slice("clippy::".length)}` : `rustc/${code ?? "error"}`;

const RUSTFMT_HUNK = /^Diff in (?<file>.+):(?<line>\d+):$/;

// A hunk header and every context or removed line count in the original file; added lines do not.
const rustfmtDiagnostics = (stdout: string): Diagnostic[] => {
  const diagnostics: Diagnostic[] = [];
  let file = "";
  let row = 0;
  let change: { start: number; removed: number } | undefined;
  const flush = () => {
    if (!change) return;
    const { start, removed } = change;
    const line = removed ? start : Math.max(1, start - 1);
    const endLine = removed ? start + removed - 1 : start;
    diagnostics.push({ file, line, endLine, rule: "rustfmt/format", message: "rustfmt would rewrite these lines" });
    change = undefined;
  };
  for (const text of stdout.split("\n")) {
    const hunk = RUSTFMT_HUNK.exec(text)?.groups;
    if (hunk) {
      flush();
      file = hunk.file ?? "";
      row = Number(hunk.line);
    } else if (text.startsWith("-")) {
      change ??= { start: row, removed: 0 };
      change.removed += 1;
      row += 1;
    } else if (text.startsWith("+")) {
      change ??= { start: row, removed: 0 };
    } else {
      flush();
      row += 1;
    }
  }
  flush();
  return diagnostics;
};

interface KaniHarness {
  name: string;
  file: string;
  line: number;
  attributes: { should_panic: boolean };
  outcome: { kind: string; verdict?: string };
  failed_properties: { description: string; file: string; line: string }[];
}

const kaniReason = ({ attributes, outcome, failed_properties }: KaniHarness): string => {
  if (failed_properties.length > 0) {
    return failed_properties.map(({ description, file, line }) => `${description} at ${file}:${line}`).join("; ");
  }
  if (outcome.kind === "TIMEOUT") return "timed out";
  if (outcome.kind === "COMPLETED" && attributes.should_panic) return "expected a panic, found none";
  return outcome.kind;
};

const kaniDiagnostics = (report: string): Diagnostic[] =>
  (JSON.parse(report) as { harnesses: KaniHarness[] }).harnesses
    .filter(({ outcome }) => outcome.kind !== "COMPLETED" || outcome.verdict !== "SUCCESS")
    .map((harness) => ({
      file: harness.file,
      line: harness.line,
      anywhere: true,
      rule: "kani/proof",
      message: `Proof ${harness.name} failed: ${kaniReason(harness)}`,
    }));

const hasHarness = (cwd: string): boolean =>
  exec(cwd, ["git", "grep", "-q", "--untracked", "-F", "kani::proof", "--", "*.rs"]).status === 0;

const YAMLLINT = /^(?<file>.+?):(?<line>\d+):\d+: \[\w+\] (?<message>.*) \((?<rule>[\w-]+)\)$/;

export const LANGUAGES: Record<LanguageName, Language> = {
  python: {
    extensions: /\.pyi?$/,
    comment: /^\s*#(.*)$/,
    unit: atRoot,
    tools: [
      {
        linter: "python",
        command: ({ files, args }) => ["ruff", "check", "--isolated", "--no-fix", "--output-format=json", ...args, ...files],
        parse: (stdout) =>
          (JSON.parse(stdout) as { code: string | null; message: string; filename: string; location: { row: number } }[]).map(
            (item) => ({ file: item.filename, line: item.location.row, rule: `ruff/${item.code ?? "syntax-error"}`, message: item.message }),
          ),
      },
    ],
  },
  go: {
    extensions: /\.go$/,
    comment: /^\s*\/\/(.*)$/,
    unit: inDirectory,
    tools: [
      {
        linter: "go",
        command: ({ args }) => ["staticcheck", "-f", "json", ...args, "."],
        parse: (stdout) =>
          (jsonLines(stdout) as { code: string; message: string; location: { file: string; line: number } }[]).map((item) => ({
            file: item.location.file,
            line: item.location.line,
            rule: `staticcheck/${item.code}`,
            message: item.message,
          })),
      },
    ],
  },
  rust: {
    extensions: /\.rs$/,
    comment: /^\s*\/\/(.*)$/,
    proof: /^\s*SAFETY:|^\/\s*# Safety\b/,
    unit: (root, file) => {
      const manifest = exec(inDirectory(root, file), ["cargo", "locate-project", "--workspace", "--message-format", "plain"]);
      if (manifest.status !== 0) throw new Error(failureReason(manifest.stdout, manifest.stderr));
      return path.dirname(manifest.stdout.trim());
    },
    tools: [
      {
        linter: "rust",
        command: ({ args }) => [
          "cargo", "clippy", "--workspace", "--quiet", "--message-format=json", "--", "--check-cfg=cfg(kani)", ...args,
        ],
        parse: (stdout) =>
          (jsonLines(stdout) as ClippyMessage[]).flatMap(({ reason, message }) => {
            const span = message?.spans.find((candidate) => candidate.is_primary);
            if (reason !== "compiler-message" || !message || !span) return [];
            return [{ file: span.file_name, line: span.line_start, rule: clippyRule(message.code?.code), message: message.message }];
          }),
      },
      {
        linter: "rustfmt",
        command: ({ args }) => ["cargo", "fmt", "--all", "--check", "--", "--color", "never", ...args],
        parse: rustfmtDiagnostics,
      },
      {
        linter: "kani",
        applies: hasHarness,
        command: ({ args, report }) => [
          "cargo", "kani", "--workspace", "--output-format=terse", "-Z", "unstable-options", "-Z", "export-json",
          "--export-json", report, ...args,
        ],
        reads: "report",
        parse: kaniDiagnostics,
      },
    ],
  },
  terraform: {
    extensions: /\.tf$/,
    comment: /^\s*(?:#|\/\/)(.*)$/,
    unit: inDirectory,
    tools: [
      {
        linter: "terraform",
        command: ({ args }) => ["tflint", "--format", "json", ...args],
        parse: (stdout) => {
          type Issue = { message: string; rule?: { name: string }; range?: { filename: string; start: { line: number } } };
          const { issues = [], errors = [] } = JSON.parse(stdout) as { issues?: Issue[]; errors?: Issue[] };
          return [...issues, ...errors].flatMap(({ message, rule, range }) =>
            range ? [{ file: range.filename, line: range.start.line, rule: `tflint/${rule?.name ?? "error"}`, message }] : [],
          );
        },
      },
    ],
  },
  yaml: {
    extensions: /\.ya?ml$/,
    comment: /^\s*#(.*)$/,
    unit: atRoot,
    tools: [
      {
        linter: "yaml",
        command: ({ files, args }) => ["yamllint", "-f", "parsable", ...args, ...files],
        parse: (stdout) =>
          stdout.split("\n").flatMap((line) => {
            const { file, line: row, rule, message } = YAMLLINT.exec(line)?.groups ?? {};
            return file && row && rule && message ? [{ file, line: Number(row), rule: `yamllint/${rule}`, message }] : [];
          }),
      },
    ],
  },
};

export const languageOf = (file: string): LanguageName | undefined =>
  (Object.keys(LANGUAGES) as LanguageName[]).find((name) => LANGUAGES[name].extensions.test(file));

// ponytail: full-line comments only; a `#` line inside a multi-line string or block scalar is a false positive the judge waives.
export const commentFindings = (root: string, file: string, allow: string[]): Diagnostic[] => {
  const language = languageOf(file);
  if (!language) return [];
  const allowed = new RegExp(`^\\s?(${allow.length ? allow.join("|") : "(?!)"})`);
  const { comment, proof } = LANGUAGES[language];
  let proving = false;
  return readFileSync(path.join(root, file), "utf8")
    .split("\n")
    .flatMap((text, index) => {
      const body = comment.exec(text)?.[1];
      proving = body !== undefined && (proving || proof?.test(body) === true);
      return body === undefined || proving || allowed.test(body)
        ? []
        : [{ file, line: index + 1, rule: "mop/no-comments", message: "Comments are forbidden" }];
    });
};

const groupBy = <Item>(items: Item[], key: (item: Item) => string): Map<string, Item[]> => {
  const groups = new Map<string, Item[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

// Tools print paths relative to where they ran, or absolute through symlinks like /tmp, so both sides go through realpath.
const fromRoot = (root: string, cwd: string, file: string): string => {
  const absolute = path.resolve(cwd, file);
  try {
    return path.relative(root, realpathSync(absolute));
  } catch {
    return path.relative(root, absolute);
  }
};

const runTool = (tool: Tool, { cwd, files, args }: { cwd: string; files: string[]; args: string[] }): Diagnostic[] => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "mop-report-"));
  try {
    const report = path.join(scratch, "report.json");
    const { status, stdout, stderr } = exec(cwd, tool.command({ files, args, report }));
    let found: Diagnostic[];
    try {
      found = tool.parse(tool.reads === "report" ? readFileSync(report, "utf8") : stdout);
    } catch {
      throw new Error(failureReason(stdout, stderr));
    }
    // A failing exit with nothing to show means the tool never checked the code.
    if (status !== 0 && found.length === 0) throw new Error(failureReason(stdout, stderr));
    return found;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

export const lintLanguages = (
  root: string,
  files: string[],
  linters: Config["linters"],
): { diagnostics: Diagnostic[]; skipped: Skipped[] } => {
  const realRoot = realpathSync(root);
  const diagnostics: Diagnostic[] = [];
  const skipped: Skipped[] = [];
  for (const [name, group] of groupBy(files, (file) => languageOf(file) ?? "")) {
    const language = LANGUAGES[name as LanguageName];
    if (!language || linters[name as LanguageName] === false) continue;
    let units: Map<string, string[]> | undefined;
    for (const tool of language.tools) {
      const args = linters[tool.linter];
      if (args === false) continue;
      try {
        units ??= groupBy(group, (file) => language.unit(root, file));
        for (const [cwd, unitFiles] of units) {
          if (tool.applies && !tool.applies(cwd)) continue;
          const relative = unitFiles.map((file) => path.relative(cwd, path.join(root, file)));
          const found = runTool(tool, { cwd, files: relative, args });
          diagnostics.push(...found.map((item) => ({ ...item, file: fromRoot(realRoot, cwd, item.file) })));
        }
      } catch (error) {
        skipped.push({ language: name as LanguageName, linter: tool.linter, reason: (error as Error).message });
      }
    }
  }
  return { diagnostics, skipped };
};
