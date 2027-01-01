import { readFileSync } from "node:fs";
import path from "node:path";
import type { Config } from "./config";
import { cargoWorkspace, exec, failureReason, fromRoot, groupBy, type Checked, type Command, type Diagnostic } from "./tools";

type Linter = keyof Config["linters"];

export type LanguageName = "python" | "go" | "rust" | "terraform" | "yaml";

interface Run {
  files: string[];
  args: string[];
}

interface Tool {
  linter: Linter;
  command: (run: Run) => Command;
  parse: (stdout: string) => Diagnostic[];
}

interface Language {
  extensions: RegExp;
  comment: RegExp;
  safety?: RegExp;
  unit: (root: string, file: string) => string;
  tools: Tool[];
}

const jsonLines = (stdout: string): unknown[] =>
  stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));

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
  // An insertion at the end of the file has no line after it, so only a context line extends the range past it.
  const flush = (next?: "context") => {
    if (!change) return;
    const { start, removed } = change;
    const line = removed ? start : Math.max(1, start - 1);
    const endLine = removed || !next ? Math.max(line, start + removed - 1) : start;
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
    } else if (text.startsWith(" ")) {
      flush("context");
      row += 1;
    }
  }
  flush();
  return diagnostics;
};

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
    safety: /^\s*SAFETY:|^\/\s*# Safety\b/,
    unit: cargoWorkspace,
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
  const { comment, safety } = LANGUAGES[language];
  let arguing = false;
  return readFileSync(path.join(root, file), "utf8")
    .split("\n")
    .flatMap((text, index) => {
      const body = comment.exec(text)?.[1];
      arguing = body !== undefined && (arguing || safety?.test(body) === true);
      return body === undefined || arguing || allowed.test(body)
        ? []
        : [{ file, line: index + 1, rule: "mop/no-comments", message: "Comments are forbidden" }];
    });
};

const runTool = (tool: Tool, { cwd, files, args }: Run & { cwd: string }): Diagnostic[] => {
  const { status, stdout, stderr } = exec(cwd, tool.command({ files, args }));
  const parsed = () => {
    try {
      return tool.parse(stdout);
    } catch {
      throw new Error(failureReason(stdout, stderr));
    }
  };
  const found = parsed();
  // A failing exit with nothing to show means the tool never checked the code.
  if (status !== 0 && found.length === 0) throw new Error(failureReason(stdout, stderr));
  return found;
};

export const lintLanguages = (
  root: string,
  files: string[],
  linters: Config["linters"],
): Checked => {
  const diagnostics: Diagnostic[] = [];
  const skipped: Checked["skipped"] = [];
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
          const relative = unitFiles.map((file) => path.relative(cwd, path.join(root, file)));
          const found = runTool(tool, { cwd, files: relative, args });
          diagnostics.push(...found.map((item) => ({ ...item, file: fromRoot(root, cwd, item.file) })));
        }
      } catch (error) {
        skipped.push({ language: name as LanguageName, linter: tool.linter, reason: (error as Error).message });
      }
    }
  }
  return { diagnostics, skipped };
};
