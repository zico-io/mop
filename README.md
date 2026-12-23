# mop

agents love making a mess, give yours a mop to clean up their slop.

New here? Read [How mop works](docs/how-mop-works.md). The [docs index](docs/README.md) lists every page.

## Install the plugin

```text
/plugin marketplace add zico-io/mop
/plugin install mop@zico-io
```

In Codex:

```sh
codex plugin marketplace add zico-io/mop
codex plugin add mop@zico-io
```

| Skill | Cleans |
|---|---|
| `/mop:slop` | Everything the branch changed, routed by file type |
| `/mop:tests` | Test files: one test per behaviour, no service mocks |
| `/mop:code` | Code: `lint` findings on changed lines |
| `/mop:docs` | Markdown and MDX: doc lint and AI prose tells |
| `/mop:ui` | Components: Impeccable detector findings |
| `/mop:break` | Code: tries to break it, fixes what it can reproduce |

## Install with Nix

The repo is a flake. Its Home Manager module installs the plugin in Claude Code and Codex, each when its own Home Manager module is on, and puts `slopmop` on `PATH`:

```nix
# flake.nix
inputs.mop = {
  url = "github:zico-io/mop";
  inputs.nixpkgs.follows = "nixpkgs";
};

# your Home Manager modules
imports = [ inputs.mop.homeManagerModules.default ];
programs.mop.enable = true;
```

The plugin it installs calls the `slopmop` built from the same commit instead of `npx -y slopmop`, so the skills and the CLI always match and a mop fetches nothing from npm. `nix flake update mop` moves to the newest commit.

Without Home Manager, `nix run github:zico-io/mop -- lint` runs the CLI, and `packages.<system>.plugin` is the plugin folder. A Nix build has no default collector for `MOP_TELEMETRY=full`, so set `MOP_OTLP_ENDPOINT` to use it.

## Use with eve

The same skills ship as an [eve extension](https://eve.dev/docs/extensions), `slopmop-eve`. Install it in your agent and mount it:

```bash
npm i slopmop-eve
```

```ts title="agent/extensions/mop.ts"
export { default } from "slopmop-eve";
```

The filename sets the prefix, so `mop.ts` exposes `mop__slop`, `mop__code` and the rest, and the agent loads them on `/mop:slop` and `/mop:<name>`. The skills run `npx -y slopmop` and `git` in the agent's sandbox, so it needs Node 22+ and network access to npm. `/mop:ui` needs the Impeccable detector, which the eve sandbox does not have, so it stops and says so.

## `slopmop init`

Inspects the git repo, then asks about each setting and writes `mop.config.json` at the git root. It detects Tailwind and its CSS entry point, the Playwright test directory and an `env` module from tracked files, and offers those as defaults. It writes only the keys that differ from `strict`.

```bash
npx -y slopmop init           # asks, with detected defaults
npx -y slopmop init --yes     # takes every default
```

It stops if a `mop.config` file exists. `--force` replaces an existing `mop.config.json`.

## `slopmop lint`

Lints only the lines a branch added, and tags each finding `fix`, `leave` or `review` from your config.

```bash
npx -y slopmop lint                 # vs origin/HEAD
npx -y slopmop lint --base main --json
npx -y slopmop lint --base main --fix   # fix rules, branch lines only
npx -y slopmop lint src/app.ts      # whole files
npx -y slopmop lint --print-config
```

Exits 1 while `fix` findings remain. See the [`slopmop lint` reference](docs/reference/lint.md) and [troubleshooting](docs/troubleshooting.md).

Use `--mechanical -- <check command>` to try a small set of JS and TS edits before judging. Mop runs your checks and rolls back failed edits. Plain lint stays read-only.

## `slopmop judge`

Asks a decisions model, through one API request per finding, whether each finding should be enforced. Verdicts are `enforce`, `waive`, `human` (you decide) or `unjudged` (the model was unavailable). See the [`slopmop judge` reference](docs/reference/judge.md). The provider and model come from [`judge`](docs/reference/config.md#judge): TypeSafe's Jev by default (`TYPESAFE_API_KEY`; OpenRouter and Vercel AI Gateway serve it too), Cloudflare's Clef on Workers AI, or any model behind a custom endpoint.

```bash
npx -y slopmop lint --base main --mechanical --json -- npm test > findings.json
npx -y slopmop judge --mop code findings.json
```

## `slopmop stats`

`slopmop stats --calibrate` compares candidate thresholds with recorded human decisions offline. It leaves the live 90% threshold in place.

`lint`, `judge` and `record` append rule ids, paths, counts, verdicts and timings to `~/.local/state/mop/runs.jsonl`, never file contents. Nothing is sent anywhere unless you opt in with `MOP_TELEMETRY=full`, which also ships every event, with finding messages and snippets, to the project's OTLP collector, or the one in `MOP_OTLP_ENDPOINT`. `stats` shows which rules fire, what the judge decides, what the mops cleared, and which rules to move into `mop.fix` or `mop.leave`. `MOP_TELEMETRY=0` turns recording off. See [Run telemetry](docs/reference/telemetry.md).

```bash
npx -y slopmop stats
npx -y slopmop stats --run mop-20261105T120000Z --json
```

## Config

Four layers, last wins. Objects merge key by key; arrays replace.

| Layer | Where |
|---|---|
| Preset | `strict` ([src/presets/strict.ts](src/presets/strict.ts)) |
| Taste | `~/.config/mop/mop.config.{mjs,js,json}` |
| Org | whatever the repo config `extends` (a path or a package) |
| Repo | `mop.config.{mjs,js,json}` at the repo root |

```js title="mop.config.mjs"
export default {
  extends: ["@acme/mop-config"],
  comments: { allow: ["eslint", "@ts-", "ponytail:"] },
  limits: { params: 3, functionLines: 80, fileLines: 300 },
  tests: { moduleMocks: 2, allowMocks: ["^@acme/payments-sdk$"] },
  tailwind: { entryPoint: "src/app.css" },
  playwright: { dir: "e2e" },
  env: false,
  rules: { "unicorn/no-null": "off" },
  mop: {
    leave: { "unicorn/filename-case": "Next.js route files", "unicorn/no-null": null },
  },
};
```

The [mop.config reference](docs/reference/config.md) lists every key, its default and the merge rules.

Use the harness in your own `eslint.config.mjs` too (`pnpm add -D slopmop`):

```js
import { harness, loadConfig } from "slopmop";
export default harness(await loadConfig());
```

## Develop

```bash
pnpm install
pnpm typecheck
pnpm test
```

A change that should ship needs a changeset: run `pnpm changeset`, pick the bump, and commit the file it writes. On `main`, the release workflow opens a version PR that bumps `package.json` and the plugin manifests and writes `CHANGELOG.md`. Merging that PR publishes to npm through trusted publishing.

## Next steps

- [How mop works](docs/how-mop-works.md): the model behind the mops and the harness.
- [mop.config reference](docs/reference/config.md): every key and default.
- [Troubleshooting](docs/troubleshooting.md): errors and their fixes.
- [Contribute to mop](docs/contributing.md): change the harness or a mop.
