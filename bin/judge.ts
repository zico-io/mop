import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { changedCode, git, resolveBase } from "../src/changes";
import { loadConfig } from "../src/config";
import { AUTO, decisionsRun, judge, modelOf, snippetOf, type Finding, type Judged } from "../src/judge";
import { configHash, findingIds, record, runContext, telemetryMode } from "../src/telemetry";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: "boolean" },
    mop: { type: "string" },
    run: { type: "string" },
    base: { type: "string" },
    "covered-by": { type: "string" },
  },
});

const raw = positionals[0] ? await readFile(positionals[0], "utf8") : await text(process.stdin);
type Report = Finding[] | { findings: Finding[] };
const input: Report = JSON.parse(raw);
const findings = (Array.isArray(input) ? input : input.findings).map((finding) => ({ mop: values.mop, ...finding }));
// `lint` writes paths from the git root, so snippets resolve from there too.
const repoRoot = (): string => {
  try {
    return git(process.cwd(), "rev-parse", "--show-toplevel");
  } catch {
    return process.cwd();
  }
};

const started = performance.now();
const root = repoRoot();
const config = await loadConfig({ cwd: root });
const ids = findingIds(root, findings);
const identified = findings.map((finding, index) => ({ ...finding, id: finding.id ?? ids[index] }));
const prior: Report = values["covered-by"] ? JSON.parse(await readFile(values["covered-by"], "utf8")) : [];
const mockRule = "test-guardrails/no-internal-module-mock";
const covered = new Map(
  [...identified, ...(Array.isArray(prior) ? prior : prior.findings)]
    .filter(({ rule, action }) => rule === mockRule && action !== "leave")
    .map(({ file, line, id }) => [`${file}:${line}`, id]),
);
const scope = values.base
  ? new Map(changedCode(root, resolveBase(root, values.base)).map(({ file, lines }) => [file, lines]))
  : undefined;
const skipReason = ({ file, line, rule, action }: Finding) => {
  if (action === "leave") return "leave";
  if (rule.startsWith("proof/")) return "proof";
  if (rule !== "service-mock" || !file || !line) return;
  const lines = scope?.get(file);
  if (scope && lines !== "all" && !lines?.has(line)) return "existing";
  const previous = covered.get(`${file}:${line}`);
  if (previous && findingIds(root, [{ file, line, rule: mockRule }])[0] === previous) return "duplicate";
};
const skipped: (Finding & { skipReason: string })[] = [];
const pending = identified.filter((item) => {
  const reason = skipReason(item);
  if (reason) skipped.push({ ...item, skipReason: reason });
  return !reason;
});
const enabled = process.env.MOP_JUDGE !== "0";
const judged: Judged<Finding>[] = enabled && pending.length > 0
  ? await judge(pending, { root, run: decisionsRun(config.judge, process.env) })
  : pending.map((finding) => ({ ...finding, verdict: "unjudged", why: "MOP_JUDGE=0" }));

const counts: Partial<Record<Judged<Finding>["verdict"], number>> = {};
for (const { verdict } of judged) counts[verdict] = (counts[verdict] ?? 0) + 1;
if (judged.length > 0 && counts.unjudged === judged.length) {
  console.error(`warning: none of the ${judged.length} findings were judged: ${judged[0]?.why}`);
}

record({
  event: "judge",
  ...runContext(process.cwd(), values.run),
  mop: values.mop ?? "code",
  judge: enabled && { provider: config.judge.provider, model: modelOf(config.judge) },
  auto: AUTO,
  configHash: configHash(config),
  durationMs: Math.round(performance.now() - started),
  counts,
  findings: await Promise.all(
    judged.map(async (finding) => ({
      id: finding.id,
      file: finding.file,
      line: finding.line,
      rule: finding.rule,
      verdict: finding.verdict,
      probabilities: "probabilities" in finding ? finding.probabilities : undefined,
      message: finding.message,
      why: finding.why,
      snippet: telemetryMode() === "full" ? (finding.snippet ?? (await snippetOf(root, finding))) : undefined,
    })),
  ),
});

if (values.json) {
  console.log(JSON.stringify({ counts, findings: judged, skipped }, undefined, 2));
} else {
  for (const item of skipped) console.log(`skipped  ${item.file}:${item.line}  ${item.rule}  ${item.skipReason}`);
  console.log(Object.entries(counts).map(([verdict, count]) => `${count} ${verdict}`).join(", ") || "0 findings");
  for (const finding of judged.filter(({ verdict }) => verdict === "human")) {
    console.log(`human  ${finding.file}:${finding.line}  ${finding.rule}  ${finding.why}`);
  }
}
