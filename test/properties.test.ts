import * as fc from "fast-check";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addedLines } from "../src/changes";
import { merge } from "../src/config";
import { LANGUAGES } from "../src/languages";
import { findingIds } from "../src/telemetry";

const LINES = { maxLength: 6 };

type Settings = { [key: string]: unknown };

const leaf = fc.oneof(fc.integer(), fc.string(), fc.boolean(), fc.constant(null), fc.array(fc.integer(), LINES));
const settingKey = fc.oneof(fc.constantFrom("a", "b", "c"), fc.string()).filter((key) => key !== "extends");
const { settings } = fc.letrec<{ settings: Settings }>((tie) => ({
  settings: fc.dictionary(settingKey, fc.oneof({ depthSize: "small" }, leaf, tie("settings")), { maxKeys: 5 }),
}));

const isSettings = (value: unknown): value is Settings => typeof value === "object" && value !== null && !Array.isArray(value);

const assertWins = (layer: Settings, merged: Settings): void => {
  for (const [key, value] of Object.entries(layer)) {
    assert.ok(Object.hasOwn(merged, key), key);
    if (isSettings(value)) assertWins(value, merged[key] as Settings);
    else assert.deepEqual(merged[key], value);
  }
};

test("every value in the last config layer wins, and an empty layer changes nothing", async () => {
  await fc.assert(
    fc.property(settings, settings, settings, (base, middle, last) => {
      const merged = merge(base, middle, last);
      assertWins(last, merged);
      assert.deepEqual(merge(base, {}, middle, undefined, last), merged);
    }),
    { examples: [[{}, {}, JSON.parse('{ "__proto__": { "a": 1 } }') as Settings]] },
  );
});

// An edit keeps some lines, then replaces `removed` lines with `added` ones.
const edits = fc.array(
  fc.record({ kept: fc.integer({ min: 1, max: 9 }), removed: fc.nat(4), added: fc.nat(4) }).filter(({ removed, added }) => removed + added > 0),
  LINES,
);
const content = fc.constantFrom("x", "", "@@ -1 +1 @@", "-y", "+z", "+++ b/file");

const range = (before: number, count: number): string => {
  const start = count === 0 ? before : before + 1;
  return count === 1 ? String(start) : `${start},${count}`;
};

test("addedLines returns exactly the lines a diff adds, whatever they contain", async () => {
  await fc.assert(
    fc.property(edits, content, (script, text) => {
      const expected: number[] = [];
      const diff = ["--- a/file", "+++ b/file"];
      let before = 0;
      let after = 0;
      for (const { kept, removed, added } of script) {
        before += kept;
        after += kept;
        diff.push(`@@ -${range(before, removed)} +${range(after, added)} @@ ${text}`);
        for (let line = 0; line < removed; line += 1) diff.push(`-${text}`);
        for (let line = 1; line <= added; line += 1) {
          diff.push(`+${text}`);
          expected.push(after + line);
        }
        before += removed;
        after += added;
      }
      assert.deepEqual([...addedLines(diff.join("\n"))], expected);
    }),
  );
});

test("rustfmt ranges stay inside the original file and cover every line it would rewrite", async () => {
  const rustfmt = LANGUAGES.rust.tools.find(({ linter }) => linter === "rustfmt");
  assert.ok(rustfmt);
  await fc.assert(
    fc.property(edits, fc.nat(3), content, (script, tail, text) => {
      const rewritten: number[] = [];
      const diff: string[] = [];
      let row = 0;
      for (const { kept, removed, added } of script) {
        diff.push(`Diff in /r/lib.rs:${row + 1}:`, ...Array.from({ length: kept }, () => ` ${text}`));
        row += kept;
        for (let line = 0; line < removed; line += 1) {
          row += 1;
          rewritten.push(row);
          diff.push(`-${text}`);
        }
        diff.push(...Array.from({ length: added }, () => `+${text}`));
      }
      diff.push(...Array.from({ length: tail }, () => ` ${text}`), "");
      const length = row + tail;

      const ranges = rustfmt.parse(diff.join("\n")).map(({ line, endLine = line }) => ({ line, endLine }));
      assert.equal(ranges.length, script.length);
      for (const { line, endLine } of ranges) assert.ok(line >= 1 && line <= endLine && endLine <= length, `${line}-${endLine} of ${length}`);
      for (const line of rewritten) assert.ok(ranges.some((item) => item.line <= line && line <= item.endLine), `line ${line}`);
    }),
  );
});

test("finding ids are unique and survive unrelated lines moving them", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mop-ids-"));
  const line = fc.string().filter((text) => !text.includes("\n"));
  const rows = fc.array(fc.record({ text: line, inserted: fc.array(line, { maxLength: 3 }), rule: fc.constantFrom(undefined, "a", "b") }), { minLength: 1 });
  const idsOf = (lines: string[], findings: { rule: string; line: number }[]) => {
    writeFileSync(path.join(root, "file"), lines.join("\n"));
    return findingIds(root, findings.map((finding) => ({ file: "file", ...finding })));
  };
  await fc.assert(
    fc.property(rows, (script) => {
      const findings = script.flatMap(({ rule }, index) => (rule ? [{ rule, line: index + 1, index }] : []));
      const shift = (index: number) => script.slice(0, index + 1).reduce((sum, { inserted }) => sum + inserted.length, 0);
      const ids = idsOf(script.map(({ text }) => text), findings);
      const moved = idsOf(
        script.flatMap(({ text, inserted }) => [...inserted, text]),
        findings.map(({ rule, line: row, index }) => ({ rule, line: row + shift(index) })),
      );
      assert.deepEqual(moved, ids);
      assert.equal(new Set(ids).size, ids.length);
    }),
  );
});
