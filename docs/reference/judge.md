---
title: slopmop judge
description: The slopmop judge command: input, decision questions, providers, verdict rules, output format and the judge() API.
type: reference
updated: 2027-01-01
owner: zico-io
---

`judge` asks a decisions model whether each finding should be fixed, and returns a verdict for each one.

```bash
npx -y slopmop lint --base main --json > findings.json
npx -y slopmop judge --mop code findings.json
```

```text title="Output"
4 enforce, 2 waive, 1 human
human  src/cart.ts:42  sonarjs/no-nested-conditional  the fix could change behaviour, copy, an API or a test
```

## Usage

```text
slopmop judge [--base <ref>] [--covered-by <report>] [--mop <name>] [--json] [--run <id>] [<file>]
```

| Argument | Description |
| --- | --- |
| `<file>` | JSON input. When absent, `judge` reads stdin. |
| `--base <ref>` | Skip service mock reports outside the added lines. Keep judging proposed test deletions. |
| `--covered-by <report>` | Read the code judge JSON from this run. Skip a service mock already reported by the internal module mock rule at the same location with the same finding ID for that rule. |
| `--mop <name>` | Mop name sent to the model as context: `code`, `ui`, `tests` or `docs`. A finding's own `mop` field wins. Default: `code`. |
| `--json` | Print counts and every judged finding as JSON. |
| `--run <id>` | Tag the telemetry event with this run id. |

### Environment

| Variable | Effect |
| --- | --- |
| `MOP_JUDGE=0` | Skip judging. Every finding is `unjudged`. |
| `MOP_TELEMETRY=0` | Do not append a `judge` event to the local telemetry file. See [Run telemetry](telemetry.md). |
| `MOP_TELEMETRY=full` | Also ship the event, with each finding's message, snippet and `why`, to `MOP_OTLP_ENDPOINT`. |

`judge` calls the decisions API of the provider in the [`judge`](config.md#judge) key of `mop.config`, read from the git root. It reads the provider's API key from the environment:

| Provider | API key variable | Default model |
| --- | --- | --- |
| `typesafe` (default) | `TYPESAFE_API_KEY` | `jev-latest` |
| `openrouter` | `OPENROUTER_API_KEY` | `typesafe/jev-1.13` |
| `vercel` | `AI_GATEWAY_API_KEY` | `typesafe-ai/jev` |
| `cloudflare` | `CLOUDFLARE_API_TOKEN`, plus `CLOUDFLARE_ACCOUNT_ID` | `clef-flash` |
| `custom` | `MOP_JUDGE_API_KEY` | None; set `judge.model` and `judge.endpoint` |

## Input

A JSON array of findings, or an object with a `findings` array, as `slopmop lint --json` prints.

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `rule` | `string` | Yes | Rule id or detector name. |
| `message` | `string` | Yes | What is wrong. |
| `file` | `string` | No | Path from the git root, as `lint` writes it. Outside a git repository, from the current directory. |
| `line` | `number` | No | 1-based line. |
| `snippet` | `string` | No | Code to show the model. When absent, `judge` reads 4 lines on each side of `line` from `file`. |
| `mop` | `string` | No | Overrides `--mop` for this finding. |

The CLI keeps `action: "leave"` out of the provider queue. It also groups a `service-mock` report with a matching `test-guardrails/no-internal-module-mock` finding in the same input. Other properties pass through to the output.

## How a verdict is chosen

`judge` sends one decisions API request per finding, with up to 8 in flight and a 60 second timeout each. The model answers three yes-or-no questions per finding, each as a probability:

| Question | Yes means |
| --- | --- |
| `slop` | The finding is real, and a careful reviewer would ask for the change. |
| `deliberate` | The surrounding code follows the flagged pattern on purpose. |
| `risky` | The fix could change behavior, copy, layout, a public API, a file format, or a test's assertions. |

An answer is sure when its probability is at least `0.9` or at most `0.1`. The rules run in this order, and the first match wins:

| Check | Verdict | `why` |
| --- | --- | --- |
| `slop` not sure | `human` | the judge is unsure whether this is slop |
| `slop` is no | `waive` | not slop on this line |
| `deliberate` not sure | `human` | the judge is unsure whether the pattern is deliberate here |
| `deliberate` is yes | `waive` | the code around it follows this pattern on purpose |
| `risky` not sure, or yes | `human` | the fix could change behaviour, copy, an API or a test |
| Otherwise | `enforce` | real slop with a mechanical fix |

When the API call fails or returns no answer for a finding, that finding is `unjudged`, and `why` holds the error. When every finding is `unjudged`, `judge` also prints a warning with the first error on stderr.

## Output

Text output prints the verdict counts, then one line for each `human` finding: `human  <file>:<line>  <rule>  <why>`.

JSON output:

| Property | Type | Description |
| --- | --- | --- |
| `counts` | `Partial<Record<Verdict, number>>` | Findings per verdict. |
| `skipped` | `Finding[]` | Items kept out of the queue with `skipReason` of `leave`, `existing`, `duplicate` or `proof`. A failed `proof/` finding is a fact, not taste, so the judge never rules on it. |
| `findings` | `Judged[]` | Each queued finding, plus `id`, `verdict`, `why`, and `probabilities` when the model answered. |

`probabilities` has the keys `slop`, `deliberate` and `risky`, exactly as the model returned them. `id` is the one `lint --json` gave the finding, or is computed the same way when the input has none.

The exit code is `0` unless the input cannot be read or parsed. A judging failure does not change it.

## `judge()`

`judge(findings, { root, run })` in `src/judge.ts` does the work behind the CLI. It is internal: the package entry does not export it. The CLI passes `decisionsRun(config.judge, process.env)` as `run`. Tests pass a fake `run`, or point a provider at a local server, as `test/judge.test.ts` does.

## Don't

- Don't read `unjudged` as `waive`. It means nobody judged the finding. The mops fall back to the config sort and say so.
- Don't treat a verdict as an override. A config `leave` and the mop's own rules still win over `enforce`.

## Next steps

- **Act on verdicts**: what each mop does with them. [Learn more](../../plugins/mop/JUDGE.md)
- **Produce findings**: `slopmop lint --json`. [Learn more](lint.md)
- **Judge errors**: `unjudged` causes and fixes. [Learn more](../troubleshooting.md)
- **Source**: the questions and `verdictOf`. [Learn more](../../src/judge.ts)
