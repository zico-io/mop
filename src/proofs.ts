import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "./config";
import { NODE_TEST_REPORTER } from "./node-test-reporter";
import { TEST_FILES } from "./rules/test-syntax";
import { cargoWorkspace, exec, failureReason, fromRoot, type Checked, type Command, type Diagnostic } from "./tools";

export type ProverName = keyof Config["proofs"];

interface Run {
  root: string;
  cwd: string;
  harnesses: string[];
  args: string[];
  report: string;
}

interface FailedProof {
  file: string;
  line: number;
  name: string;
  reason: string;
}

interface Report {
  failed: FailedProof[];
  // Claims the prover never reached a verdict on. They are not failures, and they must not read as passes either.
  unchecked: string[];
}

// A prover checks claims the repo already states in harness files. It never runs in a repo that states none.
interface Prover {
  language: string;
  changed: RegExp;
  harness: { pattern: string; files: string[] };
  unit: (root: string, harness: string) => string;
  command: (run: Run) => Command;
  parse: (report: string, run: Run) => Report;
}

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

// The shape Jest and Vitest share in their JSON reports.
interface TestReport {
  testResults: {
    name: string;
    status: string;
    message?: string;
    assertionResults: {
      title: string;
      status: string;
      location?: { line: number } | null;
      failureMessages?: string[] | null;
    }[];
  }[];
}

const COUNTEREXAMPLE_LENGTH = 300;
const PROPERTY = /(?:Property (?:failed|interrupted) after \d+ tests|Failed to run property[^\n]*)(?:\n\{[^\n]*\})?/;

// Vitest heads the error with "Unhandled Rejection"; node --test reports it as activity after the test ended.
const UNAWAITED = new RegExp(
  String.raw`(?:Unhandled Rejection[^\n]*\n[^\n]*|generated asynchronous activity after the test ended[^\n]*)${PROPERTY.source}`,
);

const propertyReason = (message: string): string | undefined => {
  const summary = PROPERTY.exec(message)?.[0].replace("\n", " ");
  if (!summary) return;
  const counterexample = /^Counterexample: .*$/m.exec(message)?.[0].slice(0, COUNTEREXAMPLE_LENGTH);
  return [summary, counterexample].filter(Boolean).join(" ");
};

const loadError = (message = ""): string =>
  message.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("●")) ?? "it stopped without an error message";

const upward = (root: string, from: string): string[] => {
  const parent = path.dirname(from);
  return from === root || parent === from ? [from] : [from, ...upward(root, parent)];
};

type Runner = "vitest" | "jest" | "node";

interface Manifest {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const manifestOf = (directory: string): Manifest | undefined => {
  const manifest = path.join(directory, "package.json");
  return existsSync(manifest) ? (JSON.parse(readFileSync(manifest, "utf8")) as Manifest) : undefined;
};

const nodeTestScript = (directory: string): string | undefined =>
  Object.values(manifestOf(directory)?.scripts ?? {})
    .flatMap((script) => script.split(/&&|\|\||[;|]/))
    .find((command) => /\b(?:node|tsx)\s(?:.*\s)?--test(?:\s|$)/.test(command));

const runnerOf = (directory: string): Runner | undefined => {
  const names = readdirSync(directory);
  const { scripts = {}, dependencies, devDependencies } = manifestOf(directory) ?? {};
  const commands = Object.values(scripts).join("\n");
  const installed = { ...dependencies, ...devDependencies };
  const signs: [boolean, Runner][] = [
    [names.some((name) => name.startsWith("vitest.config.")), "vitest"],
    [names.some((name) => name.startsWith("jest.config.")), "jest"],
    [/\bvitest\b/.test(commands), "vitest"],
    [/\bjest\b/.test(commands), "jest"],
    [nodeTestScript(directory) !== undefined, "node"],
    ["vitest" in installed, "vitest"],
    ["jest" in installed, "jest"],
    [names.some((name) => name.startsWith("vite.config.")), "vitest"],
  ];
  return signs.find(([found]) => found)?.[1];
};

const LOADER_FLAG = /^(?:--import|--require|-r|--loader|--experimental-loader|--conditions|-C)$/;
const SETUP_FLAG = /^--(?:(?:import|require|loader|experimental-[\w-]+|conditions)=.+|experimental-[\w-]+|no-experimental-[\w-]+)$/;

// The package's own test script says how its tests load, for example through tsx, so those flags carry over.
const loaderFlags = (script: string): string[] => {
  const words = script.trim().split(/\s+/).map((word) => word.replaceAll(/^["']|["']$/g, ""));
  const flags = words.flatMap((word, index) => {
    if (LOADER_FLAG.test(word)) return [word, words[index + 1] ?? ""];
    return SETUP_FLAG.test(word) ? [word] : [];
  });
  return words.some((word) => path.basename(word) === "tsx" && !flags.includes(word)) ? ["--import", "tsx", ...flags] : flags;
};

const testPackage = (root: string, harness: string): string => {
  const directories = upward(root, path.dirname(path.join(root, harness)));
  return directories.find((directory) => runnerOf(directory)) ?? directories.find((directory) => manifestOf(directory)) ?? root;
};

// Only Vitest's default reporter prints rejections nobody awaited; its JSON reporter drops them.
const RUNNERS: Record<Exclude<Runner, "node">, (report: string) => string[]> = {
  vitest: (report) => ["run", "--reporter=default", "--reporter=json", `--outputFile.json=${report}`, "--includeTaskLocation"],
  jest: (report) => ["--json", `--outputFile=${report}`, "--testLocationInResults", "--runTestsByPath"],
};

const nodeTest = ({ cwd, report }: Run): Command => [
  "node", ...loaderFlags(nodeTestScript(cwd) ?? ""), "--enable-source-maps", "--test",
  "--test-reporter=spec", "--test-reporter-destination=stdout",
  `--test-reporter=${NODE_TEST_REPORTER}`, `--test-reporter-destination=${report}`,
];

const testRunner = (run: Run): Command => {
  const { root, cwd, report } = run;
  const named = runnerOf(cwd);
  if (named === "node") return nodeTest(run);
  for (const runner of named ? [named] : (["vitest", "jest"] as const)) {
    const bin = upward(root, cwd).map((directory) => path.join(directory, "node_modules", ".bin", runner)).find((file) => existsSync(file));
    if (bin) return [bin, ...RUNNERS[runner](report)];
  }
  throw new Error(named ? `no ${named} in node_modules to run the property tests` : "no Vitest, Jest or node --test setup found to run the property tests");
};

const propertyReport = (report: string, { root, cwd, harnesses }: Run): Report => {
  const results = new Map(
    (JSON.parse(report) as TestReport).testResults.map((result) => [fromRoot(root, cwd, result.name), result]),
  );
  const failed: FailedProof[] = [];
  const unchecked: string[] = [];
  for (const harness of harnesses) {
    const file = fromRoot(root, cwd, harness);
    const result = results.get(file);
    if (!result) {
      unchecked.push(`${file} did not run; the test runner excludes it or crashed`);
      continue;
    }
    if (result.status === "passed" && result.assertionResults.length === 0) unchecked.push(`${file} has no tests`);
    const broken = result.status === "failed" ? result.assertionResults.filter(({ status }) => status !== "passed") : [];
    const verdicts = broken.map((test) => ({ ...test, reason: propertyReason((test.failureMessages ?? []).join("\n")) }));
    for (const { title, location, reason } of verdicts) {
      if (reason) failed.push({ file: harness, line: location?.line ?? 1, name: title, reason });
    }
    const silent = verdicts.filter(({ reason }) => !reason).map(({ title }) => title);
    if (silent.length > 0) unchecked.push(`${file} has tests that failed or stopped without a fast-check verdict: ${silent.join(", ")}`);
    else if (result.status === "failed" && verdicts.length === 0) unchecked.push(`${file} did not finish: ${loadError(result.message)}`);
  }
  return { failed, unchecked };
};

export const PROVERS: Record<ProverName, Prover> = {
  kani: {
    language: "rust",
    changed: /\.rs$/,
    harness: { pattern: "kani::proof", files: ["**/*.rs"] },
    unit: cargoWorkspace,
    command: ({ args, report }) => [
      "cargo", "kani", "--workspace", "--output-format=terse", "-Z", "unstable-options", "-Z", "export-json",
      "--export-json", report, ...args,
    ],
    parse: (report) => ({
      failed: (JSON.parse(report) as { harnesses: KaniHarness[] }).harnesses
        .filter(({ outcome }) => outcome.kind !== "COMPLETED" || outcome.verdict !== "SUCCESS")
        .map((harness) => ({ file: harness.file, line: harness.line, name: harness.name, reason: kaniReason(harness) })),
      unchecked: [],
    }),
  },
  "fast-check": {
    language: "javascript",
    changed: /\.[cm]?[jt]sx?$/,
    harness: {
      pattern: "^[[:space:]]*(import[[:space:]{*]|import['\"]|[}] from|(const|let|var) .*require[(]).*['\"]?(fast-check|@fast-check/[a-z]+)['\"]",
      files: TEST_FILES,
    },
    unit: testPackage,
    command: (run) => [...testRunner(run), ...run.args, ...run.harnesses],
    parse: propertyReport,
  },
};

const harnessesOf = (root: string, { pattern, files }: Prover["harness"]): string[] =>
  exec(root, ["git", "grep", "-lzE", "--untracked", pattern])
    .stdout.split("\0")
    .filter((file) => file && files.some((glob) => path.matchesGlob(file, glob)));

const UNAWAITED_REASON = "a property failed in a promise nobody awaited; await every fc.assert()";

const prove = (prover: Prover, settings: Omit<Run, "report">): Report => {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "mop-report-"));
  const run = { ...settings, report: path.join(scratch, "report.json") };
  try {
    const { status, stdout, stderr } = exec(run.cwd, prover.command(run));
    const output = `${stdout}\n${stderr}`;
    const { failed, unchecked } = existsSync(run.report)
      ? prover.parse(readFileSync(run.report, "utf8"), run)
      : { failed: [], unchecked: [] };
    // Without an awaited assertion the failure shows only in the runner's output, next to a passing test or a crash.
    const unawaited = UNAWAITED.test(output) || (failed.length === 0 && PROPERTY.test(output));
    if (unawaited) return { failed, unchecked: [...unchecked, UNAWAITED_REASON] };
    const silent = failed.length === 0 && unchecked.length === 0;
    if (!existsSync(run.report) || (status !== 0 && silent)) throw new Error(failureReason(stdout, stderr));
    return { failed, unchecked };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

// A change in one file can break a proof in another, so every proof in the repo counts, not only those on added lines.
export const runProofs = (
  root: string, changed: string[], { proofs, ignores }: Pick<Config, "proofs" | "ignores">,
): Checked => {
  const diagnostics: Diagnostic[] = [];
  const skipped: Checked["skipped"] = [];
  for (const [name, prover] of Object.entries(PROVERS) as [ProverName, Prover][]) {
    const args = proofs[name];
    if (args === false || !changed.some((file) => prover.changed.test(file))) continue;
    const skip = (reason: string) => skipped.push({ language: prover.language, linter: name, reason });
    const attempt = (work: () => void) => {
      try {
        work();
      } catch (error) {
        skip((error as Error).message);
      }
    };
    const harnesses = harnessesOf(root, prover.harness).filter((file) => !ignores.some((glob) => path.matchesGlob(file, glob)));
    const units = new Map<string, string[]>();
    for (const file of harnesses) {
      attempt(() => {
        const cwd = prover.unit(root, file);
        units.set(cwd, [...(units.get(cwd) ?? []), path.relative(cwd, path.join(root, file))]);
      });
    }
    for (const [cwd, files] of units) {
      attempt(() => {
        const { failed, unchecked } = prove(prover, { root, cwd, harnesses: files, args });
        diagnostics.push(...failed.map(({ file, line, name: claim, reason }) => ({
          file: fromRoot(root, cwd, file), line, rule: `proof/${name}`, message: `Proof ${claim} failed: ${reason}`,
        })));
        for (const reason of unchecked) skip(reason);
      });
    }
  }
  return { diagnostics, skipped };
};
