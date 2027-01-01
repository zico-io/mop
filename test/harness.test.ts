import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ESLint } from "eslint";
import { addedLines } from "../src/changes";
import { harness, loadConfig, sortRule } from "../src";

test("layers merge strict < user taste < org < repo", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mop-"));
  const user = path.join(dir, "user");
  const repo = path.join(dir, "repo");
  await Promise.all([mkdir(user), mkdir(repo)]);
  await writeFile(path.join(user, "mop.config.json"), JSON.stringify({ limits: { params: 4, depth: 6 } }));
  await writeFile(path.join(dir, "org.json"), JSON.stringify({ limits: { params: 3 }, mop: { leave: { "unicorn/no-null": null } } }));
  await writeFile(path.join(repo, "mop.config.json"), JSON.stringify({ extends: ["../org.json"], limits: { complexity: 15 } }));

  const config = await loadConfig({ cwd: repo, user });

  assert.deepEqual(
    [config.limits.params, config.limits.depth, config.limits.complexity, config.limits.fileLines],
    [3, 6, 15, 250],
  );
  assert.deepEqual(
    ["unicorn/no-null", "unicorn/filename-case", "unicorn/no-nested-ternary", "no-console"].map(
      (rule) => sortRule(config, rule).action,
    ),
    ["review", "leave", "fix", "review"],
  );
});

test("lints with the configured taste and reads added lines from a diff", async () => {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: harness({ comments: { allow: ["ponytail:"] } }),
  });
  const code = "// ponytail: kept\n// dropped\nexport const pick = (a, b) => (a ? 'a' : b ? 'b' : 'c');\n";
  const results = await eslint.lintText(code, { filePath: "pick.mjs" });
  const rules = results.flatMap(({ messages }) => messages).map(({ ruleId, line }) => `${line}:${ruleId}`);

  assert.ok(rules.includes("2:no-comments/disallowComments"), rules.join(", "));
  assert.ok(!rules.includes("1:no-comments/disallowComments"), rules.join(", "));
  assert.ok(rules.includes("3:unicorn/no-nested-ternary"), rules.join(", "));
  assert.deepEqual([...addedLines("@@ -1,0 +4,2 @@\n+a\n+b\n@@ -9 +12 @@\n+c")], [4, 5, 12]);
});

const hasTailwindRules = (entryPoint?: string) =>
  harness({ tailwind: { entryPoint } }).some(({ settings }) => settings?.tailwindcss);

test("turns on the Tailwind rules only when tailwindcss resolves from the entry point", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "mop-"));
  const app = path.join(directory, "app");
  const tailwind = path.join(app, "node_modules", "tailwindcss");
  await mkdir(tailwind, { recursive: true });
  await writeFile(path.join(tailwind, "index.js"), "");
  await Promise.all(["app.css", "app/app.css"].map((file) => writeFile(path.join(directory, file), '@import "tailwindcss";\n')));

  assert.deepEqual(
    [undefined, path.join(directory, "app.css"), path.join(app, "app.css")].map((entryPoint) => hasTailwindRules(entryPoint)),
    [false, false, true],
  );
});

test("property tests count as assertions, and only awaited ones pass", async () => {
  const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: harness() });
  const code = [
    'import { test } from "@playwright/test";',
    'test("awaited", async () => { await fc.assert(claim); });',
    'test("returned", () => fc.assert(claim));',
    'test("unawaited", () => { fc.assert(claim); });',
    'test("never run", async () => { fc.property(fc.nat(), holds); await fc.assert(claim); });',
    'test("asserts nothing", async () => { await page.goto("/"); });',
  ].join("\n");
  const results = await eslint.lintText(code, { filePath: "a.test.ts" });
  const rules = new Set(["no-restricted-syntax", "vitest/expect-expect", "sonarjs/assertions-in-tests"]);

  assert.deepEqual(
    results.flatMap(({ messages }) => messages).filter(({ ruleId }) => rules.has(ruleId ?? "")).map(({ line, ruleId }) => `${line}:${ruleId}`),
    ["4:no-restricted-syntax", "5:no-restricted-syntax", "6:sonarjs/assertions-in-tests"],
  );
});
