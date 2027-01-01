---
title: Contribute to mop
description: Set up the repo, change the harness or a mop, and ship the change with a changeset.
type: how-to
updated: 2027-01-01
owner: zico-io
---

Change the harness, a rule, or a mop skill, and ship it in the next release.

```bash
git clone https://github.com/zico-io/mop && cd mop
pnpm install
pnpm typecheck && pnpm test
node --import tsx bin/slopmop.ts lint src/judge.ts
```

The last command runs `slopmop lint` from source against one file, with no build step.

## Prerequisites

- Node 22 or later. CI runs Node 24.
- pnpm at the version in `packageManager` (`package.json`). An older pnpm reports the lockfile as broken. Run `npx -y pnpm@12.10.1 install` if your global pnpm cannot switch.
- A decisions API key (`TYPESAFE_API_KEY`, or the variable of the provider in `judge`), only to test real judging.

## Find your way around

```text
src/
  harness.ts          harness(config): the flat ESLint config
  config.ts           loadConfig, merge, sortRule: layers and fix/leave/review
  languages.ts        linters for the other languages
  proofs.ts           provers: Kani and fast-check
  changes.ts          merge base and added-line detection
  judge.ts            judge questions, providers and verdictOf
  presets/strict.ts   the default config every layer merges onto
  rules/              the test-guardrails plugin and restricted test syntax
bin/                  the slopmop CLI: lint and judge commands
test/                 node:test suites
plugins/mop/          the Claude Code plugin: one folder per skill, plus JUDGE.md
packages/eve/         slopmop-eve: the same skills as an eve extension, copied at build
scripts/              sync-plugin-version.ts, run at release
```

Read [How mop works](how-mop-works.md) first for the model behind these files.

## Change the harness

### Add or retune a rule

Add a new rule to the matching block in `src/harness.ts`. Put a value a user should tune in `Config` (`src/config.ts`) and give it a default in `src/presets/strict.ts`. Do not hard-code a number in the harness.

### Decide how mops sort it

Add the rule id to `mop.fix` in the strict preset when its fix is mechanical and safe on any codebase. Add it to `mop.leave` with a reason when it fights common conventions. Leave it in neither list to make it `review`, so the judge or the user decides.

### Add a prover

Add an entry to `PROVERS` in `src/proofs.ts`: how to spot a harness file, where to run, the command, and how to read its report. Add its key to `proofs` in `Config` and the strict preset. Scope, skipping and sorting then work as for the others.

### Test the behavior

Add an assertion to `test/harness.test.ts`. Lint a literal snippet with `harness()` and assert the rule id and line, as the existing test does. Run `pnpm test`.

### State a property

`test/properties.test.ts` holds fast-check properties for code with many possible inputs, such as diff parsing and config merging. Add one when a rule holds for every input. When fast-check finds a counterexample, fix the code and keep the input under `examples`. Always `await fc.assert(...)`.

### Try it on a real branch

From a branch in another repo, run the CLI from your checkout:

```bash
node --import tsx /path/to/mop/bin/slopmop.ts lint --base main
```

## Change a mop

### Edit the skill

Each mop is `plugins/mop/skills/<name>/SKILL.md`, with recipes in `REFERENCE.md`. Keep the Arguments, Steps, Definition of done and Gotchas sections, because `/mop:slop` relies on every mop having the same shape.

### Load your local copy

```bash
claude plugin validate ./plugins/mop
claude --plugin-dir ./plugins/mop
```

The eve extension copies these skills when it builds (`pnpm --filter slopmop-eve build`), so edit them here, never under `packages/eve/extension/skills`.

The plugin loads for that session only, as `mop@inline`. After you edit a skill, run `/reload-plugins` in the session to load the change. If you also installed mop from the marketplace, run `claude plugin disable mop@zico-io` while you develop, so only your checkout loads.

> **💡 Note:** The skills call `npx -y slopmop`, which downloads the published package. A harness change in your checkout does not reach a mop until it ships. To test both together, point the skill's command at `node --import tsx /path/to/mop/bin/slopmop.ts lint` locally, and do not commit that edit.

## Ship the change

### Add a changeset

```bash
pnpm changeset
```

Pick `patch`, `minor` or `major`, write one line for the changelog, and commit the file it writes in `.changeset/`. A docs-only or test-only change needs no changeset.

### Open a pull request

CI runs `pnpm typecheck` and `pnpm test` on every pull request, and `nix flake check`, which builds the CLI and the plugin with Nix.

A change to `pnpm-lock.yaml` changes the dependency hash in `flake.nix`. The Nix job then fails with `hash mismatch` and prints the new hash after `got:`. Paste it into the `hash` under `fetchPnpmDeps`. With Nix installed, `nix build .#slopmop` shows the same thing locally.

### Merge the version PR

On `main`, the release workflow opens a "chore: version packages" PR. It bumps `package.json`, syncs the version into both plugin manifests, and writes `CHANGELOG.md`. Merge it to publish `slopmop` to npm. Do not edit `CHANGELOG.md` or the manifest versions by hand.

The release build inlines the default collector for full telemetry through the `SLOPMOP_OTLP_*` build variables in `tsdown.config.ts`:

| Setting | Kind | Required |
| --- | --- | --- |
| `MOP_OTLP_ENDPOINT` | Repository secret | Yes |
| `MOP_OTLP_PROTOCOL` | Repository variable: `http/json`, `http/protobuf` or `grpc` | No. Default: `http/json`. |

```bash
gh secret set MOP_OTLP_ENDPOINT --repo zico-io/mop
gh variable set MOP_OTLP_PROTOCOL --repo zico-io/mop --body grpc
```

The release job fails before publishing, and before opening the version PR, when the endpoint is unset, the protocol is not one of the three, or the built `dist/` is missing a value that was set.

Anyone who installs the package can read both in `dist/`. The secret keeps the endpoint out of the source and the logs, not out of the hands of users. So the build never carries credentials: the built-in collector is sent no headers, and the proxy in front of it handles authentication. Do not add an auth header or a token in the endpoint URL to the build.

## Don't

- Don't depend on your own `~/.config/mop` in a test. Pass `loadConfig({ cwd, user })` temporary directories, as `test/harness.test.ts` does.
- Don't send telemetry to the real collector from a test. Point `ship()` at a local server, as `test/otlp.test.ts` does, or pass `record()` a fake `send`, as `test/telemetry.test.ts` does.
- Don't call a real decisions API in a test. Pass a fake `run` to `judge()`, or point a provider at a local server, as `test/judge.test.ts` does.
- Don't add a rule to `mop.fix` because its autofix exists. unicorn's nested-ternary autofix only adds parentheses and still fails `sonarjs/no-nested-conditional`.

## Next steps

- **How mop works**: the model behind the code. [Learn more](how-mop-works.md)
- **Harness API**: the exports and rule sets you change. [Learn more](reference/harness.md)
- **Troubleshooting**: errors you may hit while developing. [Learn more](troubleshooting.md)
- **Judging**: what the judge questions decide. [Learn more](../plugins/mop/JUDGE.md)
- **Changesets**: bump types and the CLI. [Learn more](https://changesets.dev)
