import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const fixture = () => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "mop-mechanical-"));
  const write = (name: string, body: string) => writeFileSync(path.join(cwd, name), body);
  const read = (name: string) => readFileSync(path.join(cwd, name), "utf8");
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  write("existing.ts", "export const existing = (ctx: string) => {\n  return ctx;\n}\n");
  git("add", "existing.ts");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "initial");
  write("existing.ts", "export const existing = (ctx: string ) => {\n  return ctx;\n}\n");
  write("new.ts", "export const read = (ctx: string) => ctx;\n");
  const cli = (...args: string[]) =>
    execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), path.resolve("bin/slopmop.ts"), ...args], {
      cwd, encoding: "utf8", stdio: "pipe", env: { ...process.env, XDG_CONFIG_HOME: cwd, MOP_TELEMETRY: "0", MOP_JUDGE: "0" },
    });
  const apply = (check: string) => cli("lint", "--base", "HEAD", "--mechanical", "--json", "--", process.execPath, "-e", check);
  return { read, write, apply, cli, cwd };
};

test("verified fixes stay inside the diff and the next lint sees remaining findings", () => {
  const { read, write, apply } = fixture();
  const existing = read("existing.ts");
  write("returns.ts", "export function idle() { return undefined; }\nexport function send() { return transmit(undefined); }\n");
  write("test.test.ts", 'import { vi, expect } from "vitest";\nvi.mock("thing");\nexpect(vi.fn()).toHaveBeenCalledOnce();\n');
  const output = JSON.parse(apply('console.log("check ran"); if (!require("fs").readFileSync("new.ts","utf8").includes("context")) process.exit(1)'));
  assert.equal(read("existing.ts"), existing);
  assert.match(read("test.test.ts"), /vi\.mock\(import\(/);
  assert.match(read("test.test.ts"), /toHaveBeenCalledOnce/);
  assert.equal(read("returns.ts"), "export function idle() { return; }\nexport function send() { return transmit(undefined); }\n");
  assert.equal(output.mechanical.length, 3);
  assert.equal(output.byRule["vitest/prefer-called-with"].count, 1);
  assert.equal(output.byRule["unicorn/name-replacements"].count, 1);
});

test("failed verification restores the batch, respecting local changes and config leave", () => {
  const { read, write, apply, cli } = fixture();
  const before = read("new.ts");
  assert.throws(() => apply("process.exit(1)"), /verification failed/i);
  assert.equal(read("new.ts"), before);
  assert.throws(() => cli("lint", "--base", "HEAD", "--mechanical"), /verification command/i);
  write("other.ts", "export function other() { return undefined; }\n");
  assert.throws(() => apply('require("fs").writeFileSync("other.ts", "concurrent edit"); process.exit(1)'), /verification failed/i);
  assert.equal(read("other.ts"), "concurrent edit");
  assert.equal(read("new.ts"), before);
  write("other.ts", "export const value = 1;\n");
  write("mop.config.json", JSON.stringify({ mop: { leave: { "unicorn/name-replacements": "house style" } } }));
  assert.deepEqual(JSON.parse(apply("process.exit(1)")).mechanical, []);
  assert.equal(read("new.ts"), before);
});

test("rollback leaves a replacement symlink and its target alone", () => {
  const { read, apply } = fixture();
  assert.throws(() => apply(`
    const fs = require("node:fs");
    fs.renameSync("new.ts", "other.ts");
    fs.symlinkSync("other.ts", "new.ts");
  `), /changed during verification/i);
  assert.equal(read("other.ts"), "export const read = (context: string) => context;\n");
});

test("branch judging keeps existing and duplicate mock reports out of the provider queue", () => {
  const { cli, write, cwd } = fixture();
  const internal = { file: "new.ts", line: 1, rule: "test-guardrails/no-internal-module-mock", message: "mock" };
  const service = { ...internal, rule: "service-mock" };
  const testFindings = [service, { ...service, file: "existing.ts", line: 2 }, { ...service, rule: "other" }];
  const run = (...args: string[]) => JSON.parse(cli("judge", "--json", "--base", "HEAD", "report.json", ...args));
  write("report.json", JSON.stringify([...testFindings, internal, { ...service, action: "leave" }, { ...service, rule: "kani/proof" }]));
  const combined = run();
  assert.deepEqual(combined.counts, { unjudged: 2 });
  assert.deepEqual(combined.skipped.map((item: { skipReason: string }) => item.skipReason), ["duplicate", "existing", "leave", "proof"]);
  write("code.json", JSON.stringify(combined));
  write("report.json", JSON.stringify(testFindings));
  assert.deepEqual(run("--covered-by", path.join(cwd, "code.json")).counts, { unjudged: 1 });
  write("new.ts", "export const replaced = 1;\n");
  assert.deepEqual(run("--covered-by", "code.json").counts, { unjudged: 2 });
});
