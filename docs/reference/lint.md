---
title: slopmop lint
description: The slopmop lint command: flags, scope, output format and exit codes.
type: reference
updated: 2026-11-05
owner: zico-io
---

`lint` lints the lines a branch added with the harness, and tags each finding `fix`, `leave` or `review`.

```bash
npx -y slopmop lint --base main
```

```text title="Output"
5 findings in 2 files (lines added since origin/main)
    3  review  id-length
    1  fix     no-comments/disallowComments
    1  leave   unicorn/no-null  (Leave where the codebase uses null.)
```

## Usage

```text
slopmop lint [--base <ref>] [--fix] [--json] [--run <id>]
slopmop lint [--base <ref>] --mechanical [--json] [--run <id>] -- <command> [args...]
slopmop lint <file...> [--fix] [--json] [--run <id>]
slopmop lint --print-config
```

Run it anywhere inside a git repository. It loads config from the git root, not the current directory.

## Flags

| Flag | Description |
| --- | --- |
| `--base <ref>` | Branch to compare with. `lint` uses `origin/<ref>` when it exists, else `<ref>`. Default: `origin/HEAD`. |
| `--fix` | Autofix findings tagged `fix` in JS and TS, only on lines in scope. Other findings stay. |
| `--json` | Print one JSON object instead of the summary. |
| `--print-config` | Print the merged config and its `sources`, then exit 0. |
| `--run <id>` | Tag the telemetry event with this run id, so `stats` can compare the first and last `lint` of a run. |
| `<file...>` | Lint these whole files. `--base` is ignored. |

## Verified edits

Run `slopmop lint --base main --mechanical --json -- npm test` from a trusted checkout. Choose a read-only verification command that covers the changed packages. Mop runs that command directly from the git root, sends its output to stderr and prints the new lint results on stdout. It skips the command if it found no edits.

Mop tries ESLint fixes for redundant `return undefined`, single arrow parameter names and Vitest mock imports. It checks the entire replacement range against added lines and respects `mop.leave`. This mode requires branch scope and cannot run with `--fix`.

A failing command stops the run. Mop restores the original contents of each edited file that still matches its proposed edit. It warns about concurrent changes and leaves those files alone. Review the diff before retrying. The command must handle its own side effects.

## Scope

With no file arguments, `lint` checks:

- Files that are added or modified between the merge base and the working tree, and untracked files that are not ignored.
- Only files in a supported language, below.
- Only the lines that the diff adds. An untracked file counts as fully added.

The merge base is fixed, so commits that land on the base after you branch do not count. Deleted lines and context lines are never in scope.

## Languages

| Language | Files | Linter | Rule prefix | Runs from |
| --- | --- | --- | --- | --- |
| JS, TS | `.js`, `.jsx`, `.ts`, `.tsx`, `.c*`, `.m*` | ESLint with the harness | plugin name | git root |
| Python | `.py`, `.pyi` | `ruff check --isolated` | `ruff/` | git root |
| Go | `.go` | `staticcheck` | `staticcheck/` | each package directory |
| Rust | `.rs` | `cargo clippy` | `clippy/`, `rustc/` | each cargo workspace |
| Terraform | `.tf` | `tflint` | `tflint/` | each module directory |
| YAML | `.yml`, `.yaml` | `yamllint` | `yamllint/` | git root |

Every language other than JS and TS also gets `mop/no-comments`: a full-line comment on an added line, unless it matches `comments.allow`. Each linter takes its arguments from the `linters` key of the config.

The linter must be on `PATH`. When it is missing or crashes, `lint` skips that language and says so; the run still exits by its findings. `--fix` applies to JS and TS only; fix the other languages by hand.

## Output

### Text

The first line counts findings and files. Each next line is one rule: count, action, rule id, and the `leave` reason in parentheses. Rules sort by count, highest first.

### JSON

| Property | Type | Description |
| --- | --- | --- |
| `base` | `string \| undefined` | The resolved base ref. Absent when files were passed. |
| `sources` | `string[]` | Taste and repo config files that loaded. `extends` targets are not listed. |
| `files` | `number` | Files checked. |
| `skipped` | `{ language, reason }[]` | Languages whose linter was missing or failed. |
| `mechanical` | `{ file, line, rule }[]` | Verified edits with their original line numbers, only in mechanical mode. |
| `byRule` | `Record<string, { count, action, reason? }>` | Totals per rule. |
| `findings` | `Finding[]` | One entry per finding, as below. |

| Finding property | Type | Description |
| --- | --- | --- |
| `file` | `string` | Path from the git root. |
| `line` | `number` | 1-based line. |
| `rule` | `string` | ESLint rule id, or the prefixed id from another language's linter. `parse-error` when ESLint could not parse the file. `eslint-directive` for a notice about an inline `eslint-` comment. |
| `message` | `string` | ESLint message. |
| `action` | `"fix" \| "leave" \| "review"` | From `mop.fix` and `mop.leave`. |
| `reason` | `string` | Present when `action` is `leave`. |

`judge` reads this JSON as it is.

## Telemetry

Each run except `--print-config` appends one `lint` event to the local telemetry file: paths, rule ids, finding ids, counts and timings, never file contents. `MOP_TELEMETRY=0` turns it off, and `MOP_TELEMETRY=full` also ships it with finding messages to an OTLP endpoint. Each finding in `--json` output carries an `id`, which `judge` and `slopmop resolve` reuse. See [Run telemetry](telemetry.md).

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | No finding is tagged `fix`. `leave` and `review` findings do not fail the run. |
| `1` | At least one `fix` finding remains, or the run crashed. |

## Don't

- Don't read exit code `1` as a crash. Check the output first. A crash prints a stack trace.
- Don't trust `--fix` blind. Lint autofixes can rewrite more than the flagged line. Review the diff.
- Don't pass a file list when you want the branch scope. File arguments lint every line of those files.

## Next steps

- **Config keys**: what decides `fix`, `leave` and `review`. [Learn more](config.md)
- **Judge the findings**: pipe the JSON into `judge`. [Learn more](judge.md)
- **Telemetry**: what each run records, and `stats`. [Learn more](telemetry.md)
- **Errors**: what each crash means. [Learn more](../troubleshooting.md)
- **Source**: the CLI. [Learn more](../../bin/lint.ts)
