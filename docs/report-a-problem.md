---
title: Report a problem with your run stats
description: Find the run in your local telemetry, print its stats, save its events without local paths, and attach them to a GitHub issue.
type: how-to
updated: 2026-12-02
owner: zico-io
---

Attach the stats of a failed or slow run to your issue. They show what ran, how long it took, and which rules fired.

```bash
npx -y slopmop stats --run mop-20261202T190000Z
```

```text title="Output"
1 runs: 3 lint, 1 judge, 1 record, 0 resolve events in /Users/you/.local/state/mop/runs.jsonl
median lint 6.2s, median judge 34.0s
```

## Prerequisites

- Telemetry was on for the run. It is on unless `MOP_TELEMETRY=0` is set. See [Run telemetry](reference/telemetry.md).
- `jq` is installed.

## Steps

### Find the run id

Every mop gives its `slopmop` calls one run id: `mop-<UTC time>` from `/mop:slop`, or `<mop>-<UTC time>` from a single mop such as `/mop:code`. List the ten most recent ids:

```bash
jq -r 'select(.run) | "\(.at) \(.run)"' ~/.local/state/mop/runs.jsonl | sort -u -k2,2 | sort | tail -n 10
```

```text title="Output"
2026-12-02T19:00:04.112Z mop-20261202T190000Z
```

Pick the id whose time matches the problem. If you ran `slopmop lint` or `judge` directly, without `--run`, the run has no id; see [Gotchas](#gotchas).

If `XDG_STATE_HOME` is set, the file is `$XDG_STATE_HOME/mop/runs.jsonl`. Use that path in every command on this page.

### Print the stats for the run

```bash
npx -y slopmop stats --run mop-20261202T190000Z
```

Paste the whole output into the **Run stats** field of the issue.

### Save the run's events

The events hold timings, file counts, rule ids and per-file finding lines. The command below removes `repo`, the absolute path of your checkout:

```bash
jq -c --arg run mop-20261202T190000Z 'select(.run == $run) | del(.repo)' ~/.local/state/mop/runs.jsonl > mop-run.txt
```

If your file paths or config paths are private too, remove them as well:

```bash
jq -c --arg run mop-20261202T190000Z 'select(.run == $run) | del(.repo, .sources, .origin, .findings[]?.file)' ~/.local/state/mop/runs.jsonl > mop-run.txt
```

Open `mop-run.txt` and read it before you attach it.

### Measure memory for a slow run

Telemetry records time, not memory. To report memory, run the slow command again under `/usr/bin/time`:

```bash
/usr/bin/time -l npx -y slopmop lint --base main   # macOS: maximum resident set size, in bytes
/usr/bin/time -v npx -y slopmop lint --base main   # Linux: Maximum resident set size (kbytes)
```

Put the number and its unit in the **Peak memory** field. If a mop such as `/mop:tests` filled memory and `lint` alone does not, say so. Several subagents that run tests at the same time use more memory than `lint`.

### Open the issue

1. Go to [New issue](https://github.com/zico-io/mop/issues/new/choose) and pick **Bug or slow run**.
2. Paste the stats into **Run stats**.
3. Drag `mop-run.txt` into **Run events**.
4. Fill in the branch size and the environment. Get your slopmop version from the last event: `tail -n 1 ~/.local/state/mop/runs.jsonl | jq -r .version`.

## Verify

The saved file has one line per event of the run, and none of them has a `repo` key:

```bash
wc -l < mop-run.txt
jq -s 'map(has("repo")) | any' mop-run.txt
```

```text title="Expected output"
5
false
```

## Gotchas

- **Do not attach `runs.jsonl` itself.** It holds 90 days of runs from every repo you mopped, with the absolute path of each checkout. Attach the filtered `mop-run.txt` only.
- **`slopmop stats` with no `--run` mixes every run.** Its counts then include other repos and other days. Use `--run` when the run has an id.
- **The run has no id.** A direct `slopmop lint` call without `--run` writes an event with no `run`. Take the last events instead, as in `tail -n 3 ~/.local/state/mop/runs.jsonl | jq -c 'del(.repo)' > mop-run.txt`, and check their `at` times.
- **`stats` prints `telemetry is off`.** `MOP_TELEMETRY=0` was set, so nothing was recorded. Unset it, run the command again, and then follow these steps.
- **Full mode does not replace this.** `MOP_TELEMETRY=full` sends events to a collector that issue triage does not read. Attach the file anyway.
- **Keep the `.txt` name.** GitHub accepts `.txt` attachments. Renaming the file to `.jsonl` can make GitHub reject it.

## Next steps

- [Run telemetry](reference/telemetry.md): every property in an event, and what `stats` counts.
- [Troubleshooting](troubleshooting.md): match an error message to its fix before you file.
- [`slopmop lint` reference](reference/lint.md): the `--run` and `--base` flags.
- [Logging a mop run](../plugins/mop/TELEMETRY.md): how the mops make run ids and call `record`.
