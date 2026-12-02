---
title: Troubleshooting
description: lint, judge and config errors, what causes them, and how to fix them.
type: troubleshooting
updated: 2026-10-08
owner: zico-io
---

Find your error message below. Each entry gives the cause, the fix, and how to stop it coming back.

## `fatal: ref refs/remotes/origin/HEAD is not a symbolic ref`

**Cause.** You ran `lint` with no `--base`, and the clone has no `origin/HEAD`. Local-only repos and some CI checkouts lack it.

**Fix.** Pass the base branch:

```bash
npx -y slopmop lint --base main
```

**Prevent.** Run `git remote set-head origin --auto` once in the clone.

## `fatal: Not a valid object name <ref>`

**Cause.** The `--base` ref does not exist locally as `origin/<ref>` or `<ref>`. Shallow CI clones often lack the base branch.

**Fix.** Fetch it, then run again:

```bash
git fetch origin main
npx -y slopmop lint --base main
```

**Prevent.** In CI, check out with full history, for example `fetch-depth: 0` on `actions/checkout`.

## `fatal: not a git repository`

**Cause.** `lint` finds the config and the diff from the git root, so it needs a repository.

**Fix.** Run it inside the repository.

## `lint` exits 1 with no stack trace

**Cause.** At least one finding is tagged `fix`. This is the signal for "slop remains", not a crash.

**Fix.** Run `/mop:code`, or `slopmop lint --base main --fix` and review the diff. To stop a rule failing the run, move it to [`mop.leave`](reference/config.md#mopleave).

## `<comment> has no effect because you have 'noInlineConfig' setting in your config`

**Cause.** `strict` sets `inlineConfig: false`, so ESLint ignores `eslint-disable` comments and reports each one. `lint` shows this finding under the rule `eslint-directive`.

**Fix.** Delete the comment. Turn the rule off in [`rules`](reference/config.md#rules) if it does not fit the repo.

**Prevent.** Set `inlineConfig: true` in the repo `mop.config` only if the repo depends on disable comments.

## `Parsing error: <message>` under `parse-error`

**Cause.** ESLint could not parse the file. Every other rule is skipped for that file.

**Fix.** Fix the syntax error first, then run `lint` again.

## `Comments are forbidden` on a comment you want to keep

**Cause.** The comment does not start with a [`comments.allow`](reference/config.md#commentsallow) entry. JSDoc blocks fail too, because their text starts with `*`.

**Fix.** Add the prefix, and keep the defaults, because the array replaces them:

```js title="mop.config.mjs"
export default {
  comments: { allow: ["eslint", "global", "@ts-", "@vitest-environment", "prettier-ignore", "ponytail:"] },
};
```

**Prevent.** Run `slopmop lint --print-config` after you edit an array, and check that the defaults stayed.

## A default rule or `fix` entry disappeared

**Cause.** Arrays replace whole. A repo `mop.fix: ["unicorn/*"]` drops the 15 `strict` entries.

**Fix.** Copy the current list from `slopmop lint --print-config` into your config, then add your entries.

## `Mocking first-party module '<path>'`

**Cause.** `test-guardrails/no-internal-module-mock` treats relative paths, `@/`, `~/`, `#/`, `src/` and workspace package names as first-party.

**Fix.** Use the real module and mock the process boundary it reaches. If `<path>` is that boundary, allow it:

```js title="mop.config.mjs"
export default { tests: { allowMocks: ["^@acme/payments-sdk$"] } };
```

## `Direct process.env access forbidden`

**Cause.** The [`env`](reference/config.md#env) ban is on in `strict`.

**Fix.** Read config in one environment module and pass values in. In a repo with no such module, set `env: false`.

## `Error: Cannot find module '<name>'`

**Cause.** An `extends` entry names a package that does not resolve from the config file's directory.

**Fix.** Install the package in that repo, or use a relative path that starts with `./`.

## `Error: ENOENT: no such file or directory, open '<path>'`

**Cause.** An `extends` path, or the input file to `judge`, does not exist. `extends` paths resolve from the config that names them, not from the current directory.

**Fix.** Correct the path.

## `SyntaxError: ... in JSON at position <n>`

**Cause.** A `mop.config.json` file, or the `judge` input, is not valid JSON.

**Fix.** Fix the JSON. A `.mjs` config allows comments and trailing commas.

## A rule from my `eslint.config.mjs` does not run

**Cause.** `lint` reads only `mop.config` and ignores the repo's ESLint config.

**Fix.** Put the rule in [`rules`](reference/config.md#rules) in `mop.config`.

## Every verdict is `unjudged`

**Cause.** `judge` could not reach its decisions model. `judge` prints a warning with the first error, and the `why` field says which case applies.

| `why` | Fix |
| --- | --- |
| `judging failed: <VARIABLE> is not set ...` | Export the provider's API key, or point [`judge.apiKeyVariable`](reference/config.md#judge) at the variable that holds it. |
| `judging failed: unknown judge provider ...` | Set `judge.provider` to `typesafe`, `openrouter`, `vercel`, `cloudflare` or `custom`. |
| `judging failed: the custom provider needs judge.model ...` or `... judge.endpoint ...` | Set `judge.model` and `judge.endpoint` in `mop.config`. |
| `judging failed: the cloudflare provider needs CLOUDFLARE_ACCOUNT_ID` | Export `CLOUDFLARE_ACCOUNT_ID`, or set `judge.endpoint`. |
| `HTTP 401: ...` or `HTTP 403: ...` | The key is wrong for this provider. Check the key and `judge.provider`. |
| Any other error | Check the network, `judge.endpoint` and `judge.model`. |
| `MOP_JUDGE=0` | Unset `MOP_JUDGE`. |
| `the decisions API returned no answer` | The API skipped that finding. Run the command again. |

The mops still run without the judge. They fall back to the config sort and say so in the report.

## A mop ignores my local harness change

**Cause.** The mop skills run `npx -y slopmop`, which downloads the published package.

**Fix.** Run your checkout directly with `node --import tsx /path/to/mop/bin/slopmop.ts lint`. See [Contribute to mop](contributing.md#load-your-local-copy).

## `ERR_PNPM_BROKEN_LOCKFILE ... expected a single document in the stream`

**Cause.** Your pnpm is older than the version in `packageManager` and cannot read the lockfile.

**Fix.** Run `npx -y pnpm@12.10.1 install`.

## Next steps

- [Report a problem with your run stats](report-a-problem.md): open an issue with the command, the full output, your `slopmop lint --print-config`, and the run's stats.
- [`slopmop lint` reference](reference/lint.md): flags, scope and exit codes.
- [mop.config reference](reference/config.md): every key and default.
- [`slopmop judge` reference](reference/judge.md): verdict rules.
