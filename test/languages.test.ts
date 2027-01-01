import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strict } from "../src";
import { commentFindings, LANGUAGES, languageOf, lintLanguages } from "../src/languages";

const RUSTFMT_DIFF = [
  "Diff in /r/src/lib.rs:21:",
  "     unsafe { *p }",
  " }",
  " ",
  "-pub fn half(x: u8) -> u8 { 100 / x }",
  "+pub fn half(x: u8) -> u8 {",
  "+    100 / x",
  "+}",
  " ",
  "Diff in /r/src/lib.rs:40:",
  " }",
  "+",
  "",
].join("\n");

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

const fakeCargo = async (clippy: string) => {
  const bin = await mkdtemp(path.join(os.tmpdir(), "mop-bin-"));
  const cargo = path.join(bin, "cargo");
  await writeFile(cargo, `#!/bin/sh
case "$1" in
  locate-project) echo "$PWD/Cargo.toml" ;;
  clippy) ${clippy} ;;
  fmt) printf 'Diff in %s/lib.rs:2:\\n-two\\n-three\\n+2\\n+3\\n' "$PWD"; exit 1 ;;
  kani)
    while [ "$1" != "--export-json" ]; do shift; done
    printf '%s' '${KANI_REPORT}' > "$2"
    exit 1 ;;
esac
`);
  await chmod(cargo, 0o755);
  return `${bin}${path.delimiter}${process.env.PATH}`;
};

const crate = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mop-crate-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await writeFile(path.join(root, "lib.rs"), "one\ntwo\nthree\n");
  return root;
};

test("a linter that fails without findings is skipped, never read as clean", async (context) => {
  const original = process.env.PATH;
  context.after(() => {
    process.env.PATH = original;
  });
  process.env.PATH = await fakeCargo("echo 'warning: x' >&2; echo 'error: could not load the manifest' >&2; exit 101");
  const root = await crate();
  const lint = (linters = strict.linters) => {
    const { diagnostics, skipped } = lintLanguages(root, ["lib.rs"], linters);
    return { rules: diagnostics.map(({ rule }) => rule), skipped: skipped.map(({ linter, reason }) => `${linter}: ${reason}`) };
  };

  assert.deepEqual(lint(), { rules: ["rustfmt/format"], skipped: ["rust: error: could not load the manifest"] });
  assert.deepEqual(lint({ ...strict.linters, rust: false }), { rules: [], skipped: [] });
  await writeFile(path.join(root, "proofs.rs"), "#[kani::proof]\n");
  assert.deepEqual(lint().rules, ["rustfmt/format", "kani/proof", "kani/proof", "kani/proof"]);
});

test("branch scope keeps a rewrite overlapping an added line and a failed proof anywhere", async () => {
  const root = await crate();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  await writeFile(path.join(root, "proofs.rs"), "\n#[kani::proof]\n");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "initial");
  await writeFile(path.join(root, "lib.rs"), "one\ntwo\nTHREE\n");

  const { stdout } = spawnSync(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), path.resolve("bin/slopmop.ts"), "lint", "--base", "HEAD", "--json"],
    {
      cwd: root, encoding: "utf8",
      env: { ...process.env, PATH: await fakeCargo("exit 0"), XDG_CONFIG_HOME: root, MOP_TELEMETRY: "0" },
    },
  );
  const { findings } = JSON.parse(stdout) as { findings: Record<string, unknown>[] };

  assert.deepEqual(findings.map(({ file, line, rule }) => `${file}:${line}:${rule}`), [
    "lib.rs:3:rustfmt/format",
    "proofs.rs:2:kani/proof",
    "proofs.rs:2:kani/proof",
    "proofs.rs:2:kani/proof",
  ]);
  assert.ok(findings.every((finding) => !("endLine" in finding) && !("anywhere" in finding)));
});

test("a Rust safety argument and the rest of its comment block are not slop", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mop-"));
  await writeFile(path.join(root, "a.rs"), [
    "// narrate",
    "// SAFETY: p is non-null",
    "// and aligned.",
    "unsafe { *p };",
    "// narrate",
    "/// Reads.",
    "/// # Safety",
    "///",
    "/// p must be valid.",
  ].join("\n"));

  assert.deepEqual(commentFindings(root, "a.rs", []).map(({ line }) => line), [1, 5, 6]);
});

test("flags full-line comments per language and keeps directives", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mop-"));
  await writeFile(path.join(root, "a.py"), "#!/usr/bin/env python\n# narrate\nx = 1  # trailing\n# noqa: E501\n");
  await writeFile(path.join(root, "a.go"), "//go:build linux\n// narrate\npackage a\n");
  await writeFile(path.join(root, "a.tf"), "# narrate\n// narrate\n# tflint-ignore: x\n");

  const lines = ["a.py", "a.go", "a.tf"].flatMap((file) =>
    commentFindings(root, file, strict.comments.allow).map(({ line }) => `${file}:${line}`),
  );

  assert.deepEqual(lines, ["a.py:2", "a.go:2", "a.tf:1", "a.tf:2"]);
  assert.deepEqual(["x.rs", "x.yml", "x.pyi", "x.ts", "x.md"].map(languageOf), ["rust", "yaml", "python", undefined, undefined]);
});

test("reads each linter's output into rule-prefixed diagnostics", () => {
  const outputs = {
    python: '[{"code":"F401","message":"unused","filename":"/r/a.py","location":{"row":3}}]',
    go: '{"code":"U1000","message":"unused","location":{"file":"/r/a.go","line":4}}\n',
    rust: [
      '{"reason":"compiler-artifact"}',
      '{"reason":"compiler-message","message":{"message":"unneeded return","code":{"code":"clippy::needless_return"},"spans":[{"file_name":"src/a.rs","line_start":3,"is_primary":true}]}}',
    ].join("\n"),
    terraform: '{"issues":[{"rule":{"name":"terraform_unused_declarations"},"message":"unused","range":{"filename":"a.tf","start":{"line":1}}}],"errors":[]}',
    yaml: "a.yaml:2:5: [error] too many spaces after colon (colons)\n",
  };
  const toolOf = (linter: string) => Object.values(LANGUAGES).flatMap(({ tools }) => tools).find((tool) => tool.linter === linter) ?? assert.fail(`no ${linter} tool`);

  const parsed = Object.entries(outputs).map(([name, stdout]) =>
    toolOf(name).parse(stdout).map(({ file, line, rule }) => `${file}:${line}:${rule}`),
  );
  const rewrites = toolOf("rustfmt").parse(RUSTFMT_DIFF).map(({ line, endLine }) => [line, endLine]);
  const proofs = toolOf("kani").parse(KANI_REPORT).map(({ message }) => message);

  assert.deepEqual(parsed, [
    ["/r/a.py:3:ruff/F401"],
    ["/r/a.go:4:staticcheck/U1000"],
    ["src/a.rs:3:clippy/needless_return"],
    ["a.tf:1:tflint/terraform_unused_declarations"],
    ["a.yaml:2:yamllint/colons"],
  ]);
  assert.deepEqual(rewrites, [[24, 24], [40, 41]]);
  assert.deepEqual(proofs, [
    "Proof proofs::divides failed: attempt to divide by zero at lib.rs:24",
    "Proof proofs::panics failed: expected a panic, found none",
    "Proof proofs::slow failed: timed out",
  ]);
});
