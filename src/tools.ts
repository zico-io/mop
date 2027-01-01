import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";

export type Command = [string, ...string[]];

export interface Diagnostic {
  file: string;
  line: number;
  endLine?: number;
  rule: string;
  message: string;
}

export interface Skipped {
  language: string;
  linter: string;
  reason: string;
}

export interface Checked {
  diagnostics: Diagnostic[];
  skipped: Skipped[];
}

export const exec = (cwd: string, [command, ...args]: Command) => {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
    // Node sets this inside a test run, where it stops a nested node --test from running anything.
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
  if (result.error) throw new Error(`${command} not found on PATH`);
  return result;
};

const nonEmptyLines = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);

export const failureReason = (stdout: string, stderr: string): string => {
  const errors = nonEmptyLines(stderr);
  const output = nonEmptyLines(stdout);
  return [...errors, ...output].find((line) => /^error|\berror: /.test(line)) ?? errors.at(-1) ?? output.at(-1) ?? "unreadable output";
};

export const groupBy = <Item>(items: Item[], key: (item: Item) => string): Map<string, Item[]> => {
  const groups = new Map<string, Item[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};

export const cargoWorkspace = (root: string, file: string): string => {
  const directory = path.dirname(path.join(root, file));
  const manifest = exec(directory, ["cargo", "locate-project", "--workspace", "--message-format", "plain"]);
  if (manifest.status !== 0) throw new Error(failureReason(manifest.stdout, manifest.stderr));
  return path.dirname(manifest.stdout.trim());
};

// Tools print paths relative to where they ran, or absolute through symlinks like /tmp, so both sides go through realpath.
export const fromRoot = (root: string, cwd: string, file: string): string => {
  const absolute = path.resolve(cwd, file);
  try {
    return path.relative(realpathSync(root), realpathSync(absolute));
  } catch {
    return path.relative(root, absolute);
  }
};
