---
name: code
description: "Slop mop for code: lints a branch's changed lines with `lint` (a strict ESLint harness tuned per repo, org and taste through mop.config files), and Python, Go, Rust, Terraform and YAML with ruff, staticcheck, clippy, rustfmt, tflint and yamllint, runs the repo's Kani and fast-check proofs, then fixes the findings that are real slop (comments the branch added, nested ternaries, dead code, non-null assertions, implicit length checks, array lookups that should be Sets) and leaves the ones the config marks as fighting the repo's conventions, with typecheck and tests as proof. Use when the user says code slop, harness lint, de-slop the code, lint my changes, strip the comments I added, or /mop:code. Not for over-engineering review (use /ponytail-review) or bugs (use /code-review). Usage - /mop:code, /mop:code main, /mop:code packages/api --no-commit"
---

Fix the slop the branch added to its code, on the lines it owns.

**Arguments:** `$ARGUMENTS`
- `BASE_REF`: the name of the branch the PR targets, without `origin/`. Default: the open PR's base, else the repo's default branch. Or a path to lint everything under it.
- `--run <id>`: telemetry run id; `/mop:slop` passes one. See [TELEMETRY.md](../../TELEMETRY.md).
- `--no-commit`: stop after verification.

## Steps

1. **Lint changed lines.** From the repo root:
   ```bash
   npx -y slopmop@latest lint --base "$BASE_REF" --run "$RUN_ID" --json > /tmp/mop-findings.json
   ```
   `RUN_ID` is the run id from [TELEMETRY.md](../../TELEMETRY.md); pass it to every `slopmop` call. Pass paths instead of `--base` to lint whole files. `lint` compares the working tree with the merge base, keeps only findings on lines the branch added, and tags each one `fix`, `leave` (with the reason) or `review` from the merged config. Report `byRule` counts, `sources` (which config files applied) and `skipped` (linters that are missing or failed, with the reason).

2. **Verify mechanical edits before judging.** For a branch run, choose a read-only command that typechecks the affected packages and runs their touched suites. For several commands, put them in a temporary script outside the checkout that stops on failure. Run the following with that script. Keep the initial lint for the before count.

   ```bash
   npx -y slopmop@latest lint --base "$BASE_REF" --run "$RUN_ID" --mechanical --json -- bash "$CHECK_SCRIPT" > "/tmp/$RUN_ID-verified.json"
   ```

   Read `mechanical` for the verified edits. Check the diff, format those edits with the repo formatter and lint again for current line numbers. Exit 1 with valid JSON means `fix` items remain. If verification fails, check the rollback and report the failure. If checks are unavailable, the user requested a path, or verification failed, use ordinary lint and leave those candidates for review. Keep `leave` findings untouched.

3. **Judge.** Send the remaining `fix` and `review` findings with `--mop code` following [JUDGE.md](../../JUDGE.md). Save the JSON report for the tests pass. Leave `human` and `waive` untouched. If judging is unavailable, use the config sort and review each change. Show the split and wait for a go-ahead when it is over about 100 fixes.

4. **Fix** only `enforce` findings, and the `proof/*` failures the branch caused, using [REFERENCE.md](REFERENCE.md#fix-recipes). Check that every line of each edit belongs to the branch. Avoid blanket `--fix` because it can also change findings the judge left for review. Check edited files with their formatter.

5. **Verify.** Format, typecheck, run the touched suites, rerun `lint` and report before and after counts for the fixed rules. In a monorepo, typecheck only the packages that hold changed files, with each package's own typecheck script or `tsc --noEmit -p <package>`, not the whole repo from the root.

6. **Report and commit.** Fixed counts by rule, what was left and why (config `leave` and judge `waive`), and **Needs your call**. Commit unless `--no-commit`. Push only when asked. Then log the run with `slopmop record`, following [TELEMETRY.md](../../TELEMETRY.md).

## Definition of done

- [ ] `lint` ran on every changed code file, filtered to lines the branch added.
- [ ] Every `enforce` finding is fixed, or listed with the reason it stays.
- [ ] Every `human` verdict is listed under **Needs your call** and left untouched, or the report says judging was skipped and why.
- [ ] Every `leave` rule is named in the report with its reason from the config.
- [ ] Every remaining `review` finding has a judge verdict, or a decision of yours when judging was skipped.
- [ ] Every `proof/*` failure is fixed in the code, or listed under **Needs your call**. No harness or property was weakened to pass.
- [ ] Rerunning `lint` shows zero `fix` findings, apart from `waive`, `human` and the listed exceptions.
- [ ] `prettier --check` or the language's formatter parses every edited file.
- [ ] Typecheck and the touched suites pass, apart from failures listed as pre-existing on `BASE_REF`.

## Gotchas

- `lint` exits 1 while `fix` findings remain. That is the signal, not a crash.
- `skipped` means the linter is not on `PATH` or failed before it could report, for example on a syntax error. For a prover it means those proofs went unchecked, not that they passed. Report it with its reason; do not install tools unasked. `mop/no-comments` still ran for that language.
- `proof/*` ignores the added-lines filter, so it can report a proof that already failed on `BASE_REF`. Check there before you blame the branch.
- A repo's own `eslint.config.mjs` and ruff config are ignored; `lint` applies the harness. Put repo taste in `mop.config.mjs` instead.
- unicorn's autofix for nested ternaries only adds parentheses, which still trips `sonarjs/no-nested-conditional`. Rewrite by hand.
- Destructuring to omit a key (`const { [key]: _removed, ...rest } = obj`) trips unused-variable rules but is the idiom; leave it.
