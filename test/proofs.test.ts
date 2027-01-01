import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { strict } from "../src";

const harnessReport = (name: string, outcome: object, extra: object = {}) => ({
  name, file: "proofs.rs", line: 2, attributes: { should_panic: false }, outcome, failed_properties: [], ...extra,
});

const KANI_REPORT = JSON.stringify({
  harnesses: [
    harnessReport("proofs::ok", { kind: "COMPLETED", verdict: "SUCCESS" }),
    harnessReport("proofs::divides", { kind: "COMPLETED", verdict: "FAILURE" }, {
      failed_properties: [{ description: "attempt to divide by zero", file: "lib.rs", line: "24" }],
    }),
    harnessReport("proofs::panics", { kind: "COMPLETED", verdict: "FAILURE" }, { attributes: { should_panic: true } }),
    harnessReport("proofs::slow", { kind: "TIMEOUT" }),
  ],
});

const PROPERTY_FAILURE = [
  "Error: Property failed after 3 tests",
  '{ seed: 7, path: "2:1:0", endOnFailure: true }',
  "Counterexample: [50]",
  "Shrunk 23 time(s)",
].join("\n");

const propertyReport = (directory: string) => {
  const result = (title: string, failure?: string, line: number | undefined = 4) => ({
    title, status: failure ? "failed" : "passed", location: line && { line }, failureMessages: failure ? [failure] : [],
  });
  return JSON.stringify({
    testResults: [
      {
        name: `${directory}/a.test.ts`, status: "failed", message: "",
        assertionResults: [
          result("holds"),
          result("ordinary", "AssertionError: expected 1 to be 2"),
          result("below fifty", PROPERTY_FAILURE),
          result("rejects all", "Error: Failed to run property, too many pre-condition failures encountered\n{ seed: 9 }"),
          { ...result("hangs", 'thrown: "Exceeded timeout of 500 ms for a test."'), location: null },
        ],
      },
      { name: `${directory}/b.test.ts`, status: "failed", message: "  ● Test suite failed to run\n\n    Cannot find module './x'", assertionResults: [] },
    ],
  });
};

const script = async (file: string, body: string) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
};

const fakeRunner = (bin: string, { report = "", output = "", status = 1 }) =>
  script(bin, `echo "$(basename "$0") $(basename "$PWD") $*" | sed 's|=/[^ ]*|=REPORT|' > "$0.call"
for arg in "$@"; do case "$arg" in
  --outputFile*=*) printf '%s' '${report.replaceAll("'", String.raw`'\''`)}' > "\${arg#*=}" ;;
esac; done
echo '${output}' >&2
exit ${status}`);

const repo = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mop-proofs-"));
  const write = (name: string, body: string) => writeFile(path.join(root, name), body);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  await write(".gitignore", "node_modules\nbin\n");
  await write("package.json", "{}\n");
  await write("lib.rs", "one\n");
  await write("lib.mjs", "export {};\n");
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "initial");
  };
  const lint = () => {
    const { stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), path.resolve("bin/slopmop.ts"), "lint", "--base", "HEAD", "--json"],
      {
        cwd: root, encoding: "utf8",
        env: { ...process.env, PATH: `${root}/bin${path.delimiter}${process.env.PATH}`, XDG_CONFIG_HOME: root, MOP_TELEMETRY: "0" },
      },
    );
    assert.ok(stdout, stderr);
    const { findings, skipped } = JSON.parse(stdout) as {
      findings: { file: string; line: number; rule: string; action: string; message: string }[];
      skipped: { linter: string; reason: string }[];
    };
    return {
      proofs: findings.filter(({ rule }) => rule.startsWith("proof/"))
        .map(({ file, line, rule, action, message }) => `${file}:${line} ${rule} ${action} ${message}`),
      skipped: skipped.map(({ linter, reason }) => `${linter}: ${reason}`),
    };
  };
  return { root, write, commit, lint };
};

test("a Rust change reports every failed Kani proof, even in an untouched file", async () => {
  const { root, write, commit, lint } = await repo();
  await script(path.join(root, "bin", "cargo"), `case "$1" in
  locate-project) echo "$PWD/Cargo.toml" ;;
  kani)
    while [ "$1" != "--export-json" ]; do shift; done
    printf '%s' '${KANI_REPORT}' > "$2"
    exit 1 ;;
esac`);
  commit();
  await write("lib.rs", "two\n");
  assert.deepEqual(lint(), { proofs: [], skipped: [] });

  await write("lib.rs", "one\n");
  await write("proofs.rs", "\n#[kani::proof]\n");
  commit();
  await write("lib.rs", "two\n");
  assert.deepEqual(lint(), {
    proofs: [
      "proofs.rs:2 proof/kani review Proof proofs::divides failed: attempt to divide by zero at lib.rs:24",
      "proofs.rs:2 proof/kani review Proof proofs::panics failed: expected a panic, found none",
      "proofs.rs:2 proof/kani review Proof proofs::slow failed: timed out",
    ],
    skipped: [],
  });
});

test("a TypeScript change reports failed fast-check properties with their replay seed, and lists what never got a verdict", async () => {
  const { root, write, commit, lint } = await repo();
  await write("a.test.ts", 'import * as fc from "fast-check";\n');
  await write("b.test.ts", 'import { test } from "@fast-check/vitest";\n');
  await write("c.test.ts", 'import {\n  assert,\n} from "fast-check";\n');
  await write("text.test.ts", "const text = 'import fc from \"fast-check\"';\n");
  commit();
  await write("lib.mjs", "export const two = 2;\n");
  assert.deepEqual(lint(), {
    proofs: [], skipped: ["fast-check: no Vitest, Jest or node --test setup found to run the property tests"],
  });

  await fakeRunner(path.join(root, "node_modules/.bin/vitest"), { report: propertyReport(root) });
  assert.deepEqual(lint(), {
    proofs: [
      'a.test.ts:4 proof/fast-check review Proof below fifty failed: Property failed after 3 tests { seed: 7, path: "2:1:0", endOnFailure: true } Counterexample: [50]',
      "a.test.ts:4 proof/fast-check review Proof rejects all failed: Failed to run property, too many pre-condition failures encountered { seed: 9 }",
    ],
    skipped: [
      "fast-check: a.test.ts has tests that failed or stopped without a fast-check verdict: ordinary, hangs",
      "fast-check: b.test.ts did not finish: Cannot find module './x'",
      "fast-check: c.test.ts did not run; the test runner excludes it or crashed",
    ],
  });

  await write("mop.config.json", JSON.stringify({ proofs: { "fast-check": false } }));
  assert.deepEqual(lint(), { proofs: [], skipped: [] });
});

test("a property that fails in an unawaited promise never counts as proved", async () => {
  const { root, write, commit, lint } = await repo();
  await write("a.test.ts", 'import * as fc from "fast-check";\n');
  commit();
  await write("lib.mjs", "export const two = 2;\n");
  const report = JSON.stringify({ testResults: [{ name: "a.test.ts", status: "passed", assertionResults: [{ title: "x", status: "passed" }] }] });
  await fakeRunner(path.join(root, "node_modules/.bin/vitest"), { report, output: `Unhandled Rejection\n${PROPERTY_FAILURE}` });
  assert.deepEqual(lint(), {
    proofs: [], skipped: ["fast-check: a property failed in a promise nobody awaited; await every fc.assert()"],
  });
  await fakeRunner(path.join(root, "node_modules/.bin/vitest"), { report, status: 0 });
  assert.deepEqual(lint(), { proofs: [], skipped: [] });
});

test("each package runs its own property tests with its own runner", async () => {
  const { root, write, commit, lint } = await repo();
  const bins = path.join(root, "node_modules", ".bin");
  for (const [name, runner] of [["one", "jest"], ["two", "vitest"]] as const) {
    await mkdir(path.join(root, name));
    await write(`${name}/package.json`, JSON.stringify({ scripts: { test: runner } }));
    await write(`${name}/a.test.ts`, 'import * as fc from "fast-check";\n');
    const report = JSON.stringify({ testResults: [{ name: path.join(root, name, "a.test.ts"), status: "passed", assertionResults: [{ title: "holds", status: "passed" }] }] });
    await fakeRunner(path.join(bins, runner), { report, status: 0 });
  }
  commit();
  await write("lib.mjs", "export const two = 2;\n");

  assert.deepEqual(lint(), { proofs: [], skipped: [] });
  const calls = await Promise.all(["jest", "vitest"].map((runner) => readFile(path.join(bins, `${runner}.call`), "utf8")));
  assert.deepEqual(calls.map((call) => call.trim()), [
    "jest one --json --outputFile=REPORT --testLocationInResults --runTestsByPath a.test.ts",
    "vitest two run --reporter=default --reporter=json --outputFile.json=REPORT --includeTaskLocation a.test.ts",
  ]);
});

test("node --test packages report verdicts, and every way a property can go unchecked", async () => {
  const { root, write, commit, lint } = await repo();
  await write("package.json", JSON.stringify({ scripts: { test: "tsc && node --import ./setup.mjs --test" }, devDependencies: { "@vitest/eslint-plugin": "1" } }));
  await write("setup.mjs", "globalThis.ready = true;\n");
  const library = pathToFileURL(createRequire(import.meta.url).resolve("fast-check")).href;
  await mkdir(path.join(root, "node_modules", "fast-check"), { recursive: true });
  await write("node_modules/fast-check/package.json", JSON.stringify({ type: "module", exports: "./index.js" }));
  await write("node_modules/fast-check/index.js", `export * from "${library}";\n`);
  const suite = (name: string, body: string) =>
    write(`${name}.test.mjs`, `import * as fc from "fast-check";\nimport { before, describe, test } from "node:test";\nconst small = fc.property(fc.nat(), (value) => value < 50);\n${body}\n`);
  await suite("false", 'describe("group", () => { test("small", async () => { await fc.assert(small); }); });');
  await suite("good", 'test("ready", async () => { await fc.assert(fc.property(fc.nat(), () => globalThis.ready)); });');
  await suite("hook", 'before(() => { throw new Error("down"); });\ntest("hooked", async () => { await fc.assert(small); });');
  await suite("killed", 'test("dies", () => { process.kill(process.pid, "SIGKILL"); });');
  await suite("none", "");
  await suite("unawaited", 'test("quiet", () => { fc.assert(small); });');
  commit();
  await write("lib.mjs", "export const two = 2;\n");

  const { proofs, skipped } = lint();
  assert.equal(proofs.length, 1, proofs.join("\n"));
  assert.match(proofs[0] ?? "", /^false\.test\.mjs:4 proof\/fast-check review Proof small failed: Property failed .*seed.*Counterexample: \[50\]$/);
  assert.deepEqual(skipped.map((reason) => /^fast-check: (\w+)/.exec(reason)?.[1]), ["hook", "killed", "none", "unawaited", "a"]);
});
