---
title: mop.config
description: Every mop.config key, its type and strict default, and how the layers merge.
type: reference
updated: 2027-01-01
owner: zico-io
---

`mop.config` sets the harness rules and how the mops sort findings, per repo, per org and per person.

```js title="mop.config.mjs"
import { defineConfig } from "slopmop";

export default defineConfig({
  extends: ["@acme/mop-config"],
  comments: { allow: ["eslint", "@ts-", "ponytail:"] },
  limits: { params: 3 },
  tests: { allowMocks: ["^@acme/payments-sdk$"] },
  mop: { leave: { "unicorn/no-null": null } },
});
```

Run `npx -y slopmop init` to write a starting `mop.config.json` from what the repo uses.

## Files and layers

`loadConfig()` merges four layers onto each other. The last layer wins.

| Order | Layer | File |
| --- | --- | --- |
| 1 | Preset | `strict`, always the base (`src/presets/strict.ts`) |
| 2 | Taste | `mop.config.mjs`, `.js` or `.json` in `$XDG_CONFIG_HOME/mop`, else `~/.config/mop` |
| 3 | Org | Each entry in the `extends` array of the taste or repo file |
| 4 | Repo | `mop.config.mjs`, `.js` or `.json` at the git root |

In each directory, the first file found in the order `.mjs`, `.js`, `.json` is used. A `.mjs` or `.js` file default-exports the config.

### Merge rules

| Value | Merge |
| --- | --- |
| Object | Key by key, recursively |
| Array | The later layer replaces the whole array |
| `undefined` | Ignored, so the earlier value stays |
| `extends` | Never merged into the result |

### `extends`

An `extends` entry is one of:

| Entry | Resolves to |
| --- | --- |
| `"strict"` | The built-in preset |
| Starts with `.` or is absolute | A file, relative to the config that names it |
| Any other string | A package, resolved from the config's directory with Node's `require.resolve` |
| An object | An inline config, which can have its own `extends` |

Entries merge in array order, then the file that names them merges on top.

## Keys

All keys are optional. Defaults are the `strict` values.

### `ignores`

`string[]`. Globs that are never linted. Default: `**/node_modules/**`, `**/dist/**`, `**/build/**`, `**/coverage/**`, `eslint.config.mjs`.

### `inlineConfig`

`boolean`. When `false`, ESLint ignores `eslint-disable` and other inline config comments, and reports each one. Default: `false`.

### `comments.allow`

`string[]`. Regular expression fragments. A comment survives `no-comments/disallowComments` when its text, after at most one space, starts with a match. The same list drives `mop/no-comments` in Python, Go, Rust, Terraform and YAML. Default: `eslint`, `global`, `@ts-`, `@vitest-environment`, `prettier-ignore`, plus the shebang and directives of the other languages (`noqa`, `type: ignore`, `pyright:`, `go:`, `nolint`, `tflint-ignore`, `yamllint`). An empty array allows no comment.

### `env`

`false | { message: string }`. Bans `process.env` reads and `env` imports from `process` and `node:process`, with `message` as the error. `false` turns the ban off. Default: on, with a message that tells you to read config through an environment module.

### `limits`

| Key | Rule | Default |
| --- | --- | --- |
| `params` | `better-max-params/better-max-params` (functions) | `2` |
| `constructorParams` | `better-max-params/better-max-params` (constructors) | `10` |
| `functionLines` | `max-lines-per-function`, blank lines skipped | `50` |
| `fileLines` | `max-lines`, blank lines skipped | `250` |
| `componentLines` | `max-lines` for `.tsx` files | `600` |
| `complexity` | `complexity` | `10` |
| `depth` | `max-depth` | `4` |
| `statements` | `max-statements` | `20` |
| `classesPerFile` | `max-classes-per-file` | `1` |
| `idLength` | `id-length` minimum | `2` |
| `magicNumbers` | `no-magic-numbers` ignore list | `[0, 1, -1, 2]` |

### `tests`

Applies to `*.test.*`, `*.spec.*` and `__tests__/**` files.

| Key | Rule | Default |
| --- | --- | --- |
| `moduleMocks` | `test-guardrails/max-mocks-per-file`, `vi.mock` and `vi.doMock` calls | `3` |
| `spies` | `test-guardrails/max-mocks-per-file`, `vi.spyOn` calls | `5` |
| `globals` | `test-guardrails/max-mocks-per-file`, `vi.stubGlobal` calls | `2` |
| `nestedDescribe` | `vitest/max-nested-describe` | `2` |
| `snapshotLines` | `vitest/no-large-snapshots` | `50` |
| `inlineSnapshotLines` | `vitest/no-large-snapshots`, inline | `20` |
| `allowMocks` | Regular expressions for first-party modules that you can mock | `[]` |
| `internal` | Regular expressions that mark a module path as first-party | Relative paths, `@/`, `~/`, `#/`, `src/`, and workspace package names |

### `tailwind`

`false | { entryPoint?: string; files?: string[] }`. Turns on the Tailwind recommended rules. `entryPoint` is the CSS file the plugin reads, and `files` defaults to `**/*.{jsx,tsx}`. The lint skips the Tailwind rules with a warning when `entryPoint` is missing or `tailwindcss` does not resolve from it. Default: `false`.

### `playwright`

`false | { dir: string }`. Turns on the Playwright recommended rules for `<dir>/**/*.spec.ts`, and turns off the vitest rules for those files. Default: `false`.

### `rules`

`Linter.RulesRecord`. Raw ESLint rule settings, applied last to every source file. Use it to turn a rule off or change its options. Default: `{}`.

### `linters`

`Record<"python" | "go" | "rust" | "rustfmt" | "terraform" | "yaml", false | string[]>`. Extra arguments for each linter. `false` turns the linter off. `rust: false` turns off both Rust linters. Arrays replace, so copy a default before you add to it.

| Key | Linter | Default |
| --- | --- | --- |
| `python` | `ruff check --isolated` | `--select F,E,W,B,C4,C90,SIM,RET,PIE,ERA,UP,PL,RUF,ARG,T20 --ignore E501` |
| `go` | `staticcheck` | `-checks all` |
| `rust` | `cargo clippy --workspace --`, after the `--` | `-W clippy::pedantic`, plus the lints below |
| `rustfmt` | `cargo fmt --all --check --`, after the `--` | `--config use_field_init_shorthand=true,use_try_shorthand=true` |
| `terraform` | `tflint` | none |
| `yaml` | `yamllint` | `-d "{extends: default, rules: {line-length: disable, document-start: disable}}"` |

ruff runs with `--isolated`, so it ignores `pyproject.toml`, the same way `lint` ignores `eslint.config.mjs`. The other linters still read their own config files. So `rustfmt.toml` applies, and the two `rustfmt` defaults win over it. Plain `cargo fmt` does not undo them.

On top of `clippy::pedantic`, `rust` turns on:

- **No panicking shortcuts**: `unwrap_used`, `expect_used`, `get_unwrap`, `panic`, `todo`, `unimplemented`.
- **No leftovers**: `dbg_macro`.
- **Explained exceptions**: `allow_attributes` (use `#[expect]`), `allow_attributes_without_reason`.
- **Argued `unsafe`**: `undocumented_unsafe_blocks`, `multiple_unsafe_ops_per_block`, `unnecessary_safety_comment`, and rustc's `unsafe_op_in_unsafe_fn`.

### `proofs`

`Record<"kani" | "fast-check", false | string[]>`. Extra arguments for each [prover](lint.md#proofs). `false` turns the prover off. Provers do not depend on `linters`, so `linters.rust: false` leaves `kani` on.

| Key | Prover | Default |
| --- | --- | --- |
| `kani` | `cargo kani --workspace` | `--harness-timeout 60s` |
| `fast-check` | `vitest run`, `jest` or `node --test`, on the property test files | none |

Set fast-check options such as `numRuns` with `fc.configureGlobal()` in a test setup file. The runner has no flag for them.

### `mop.fix`

`string[]`. Rule ids that `lint` tags `fix` and `--fix` autofixes. A pattern is an exact rule id, or `plugin/*` for every rule of a plugin. Default: 36 rules, including `no-comments/disallowComments`, `mop/no-comments`, `unicorn/no-nested-ternary`, `@typescript-eslint/no-non-null-assertion`, `ruff/F401` and `clippy/needless_return`. See `src/presets/strict.ts`.

### `mop.leave`

`Record<string, string | null>`. Rule patterns that `lint` tags `leave`, each mapped to the reason. A `null` or empty reason drops the entry. `leave` wins over `fix`. Default: 21 entries, including `unicorn/filename-case`, `unicorn/no-null`, the size rules of every language and `yamllint/truthy`.

A rule in neither list is tagged `review`.

### `judge`

`{ provider: "typesafe" | "openrouter" | "vercel" | "cloudflare" | "custom"; endpoint?: string; model?: string; apiKeyVariable?: string }`. The decisions provider and model that `slopmop judge` asks. Default: `{ provider: "typesafe" }`, which asks TypeSafe's Jev. To ask Cloudflare's Clef instead, set `{ provider: "cloudflare", model: "clef" }`.

| Key | Description |
| --- | --- |
| `provider` | Which API to call. Each has a default endpoint, model and API key variable; see [`slopmop judge`](judge.md#environment). |
| `endpoint` | Request URL. Required for `custom`, with `model`. For `cloudflare`, defaults to the Workers AI URL built from `CLOUDFLARE_ACCOUNT_ID` and `model`. |
| `model` | Model id sent with each request. |
| `apiKeyVariable` | Name of the environment variable that holds the API key. The key itself never goes in `mop.config`. |

`judge` merges key by key like any object, so a repo that changes `provider` keeps an `endpoint` set by an earlier layer. Set `endpoint` again when you switch providers.

## Don't

- Don't set `mop.fix`, `comments.allow` or `ignores` to add one item. Arrays replace, so your list drops every default. Copy the defaults from `slopmop lint --print-config` and add to them.
- Don't write `.` or `(` in `comments.allow` without a backslash. The entries are regular expressions.
- Don't put rules in your repo's `eslint.config.mjs` and expect `lint` to apply them. `lint` reads only `mop.config`.

## Next steps

- **Print the merged config**: `slopmop lint --print-config` shows the result and its `sources`. [Learn more](lint.md)
- **Use the config in ESLint**: `loadConfig()` and `harness()`. [Learn more](harness.md)
- **Why a rule fired**: common config mistakes. [Learn more](../troubleshooting.md)
- **The model**: how config, lint and judge fit. [Learn more](../how-mop-works.md)
