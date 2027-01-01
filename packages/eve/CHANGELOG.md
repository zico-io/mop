# slopmop-eve

## 0.2.3

### Patch Changes

- [#38](https://github.com/zico-io/mop/pull/38) [`6212d2e`](https://github.com/zico-io/mop/commit/6212d2ea47483285c3345894ff9ea61004c4e0fa) Thanks [@zico-io](https://github.com/zico-io)! - The fast-check prover now runs in packages that use `node --test`, with the loader flags from the package's own test script. A property test file with no tests is listed under `skipped`. A config key named `__proto__` is now merged like any other key instead of hiding its settings from `--print-config`.

- [#37](https://github.com/zico-io/mop/pull/37) [`6d619ce`](https://github.com/zico-io/mop/commit/6d619ceb007aa61e4586ab6c08f46032bc2e4787) Thanks [@zico-io](https://github.com/zico-io)! - Rust gets stricter checks in `slopmop lint`. `rustfmt/format` reports blocks `cargo fmt` would rewrite. Clippy now also flags panicking shortcuts, leftover `dbg!`, unexplained `allow` attributes and `unsafe` without a safety argument. Tune or turn off rustfmt with `linters.rustfmt`. `mop/no-comments` keeps `// SAFETY:` comments and `# Safety` doc sections. Clippy now covers every workspace member. A linter that fails without a finding is listed under `skipped` instead of passing as clean.
  
  `slopmop lint` also runs the proofs a repo already has: Kani harnesses in Rust, and fast-check properties in JS and TS through Vitest or Jest. Each failure is reported as `proof/kani` or `proof/fast-check`, wherever it lives. Tune or turn off a prover with the new `proofs` key. Test files get two new checks: an `fc.assert()` nobody awaits, and an `fc.property()` that never runs. `fc.assert` now counts as an assertion.

## 0.2.2

### Patch Changes

- [#35](https://github.com/zico-io/mop/pull/35) [`ca84ad3`](https://github.com/zico-io/mop/commit/ca84ad31d4586bc43edae402b3e5c54187dd10b0) Thanks [@zico-io](https://github.com/zico-io)! - Mop can now verify small JavaScript and TypeScript fixes locally before asking the judge. Branch reviews list existing service mocks separately and group duplicate mock reports. Teams can compare thresholds against their recorded decisions offline. Ordinary lint stays read-only and the live judge still requires 90% confidence. ([#35](https://github.com/zico-io/mop/issues/35))

## 0.2.1

### Patch Changes

- [#31](https://github.com/zico-io/mop/pull/31) [`2f7c052`](https://github.com/zico-io/mop/commit/2f7c052dccc7795697860df515833bfbe5993c9d) Thanks [@zico-io](https://github.com/zico-io)! - `/mop:tests` and `/mop:break` subagents run only their own test files and no longer typecheck, so the parent runs the one typecheck in Verify. In a monorepo, every mop typechecks only the packages that hold changed files.

## 0.2.0

### Minor Changes

- [#22](https://github.com/zico-io/mop/pull/22) [`8b90493`](https://github.com/zico-io/mop/commit/8b904935ce1eb061e53760e49a2d9224ec8015c1) Thanks [@zico-io](https://github.com/zico-io)! - Build the eve extension with eve 1.0 (`1.0.0-rc.6`). Agents need eve 1.0.0-rc.6 or later to load this release, because eve checks the version that built an extension.

- [#20](https://github.com/zico-io/mop/pull/20) [`a8203c7`](https://github.com/zico-io/mop/commit/a8203c7b2f66b59b3c30d53a085ddc7a79182794) Thanks [@zico-io](https://github.com/zico-io)! - Record mop runs locally so they can be analyzed and tuned. `slopmop lint`, `judge` and the new `record` command append rule ids, paths, counts, verdicts and timings to `~/.local/state/mop/runs.jsonl`, never file contents, and nothing is sent anywhere. `slopmop stats` summarizes the file per rule: findings, config action, Jev verdicts, how many the mops cleared, and which rules to move into `mop.fix` or `mop.leave`. `lint` and `judge` take `--run <id>` to group a run's events, every mop now passes one and ends with `slopmop record`, and `MOP_TELEMETRY=0` turns recording off.

- [#21](https://github.com/zico-io/mop/pull/21) [`e568599`](https://github.com/zico-io/mop/commit/e568599289c511d61f4dbee41520f42bd6f0b8e6) Thanks [@zico-io](https://github.com/zico-io)! - Rename the `/mop:mop` command to `/mop:slop`. The eve skill is now `slopmop__slop`.

### Patch Changes

- [#23](https://github.com/zico-io/mop/pull/23) [`d32d4d6`](https://github.com/zico-io/mop/commit/d32d4d6c9778719478adf8b9682ef170ce8f1ffe) Thanks [@zico-io](https://github.com/zico-io)! - Mount the eve extension as `agent/extensions/mop.ts`, so the skills are named `mop__slop`, `mop__code` and so on, matching `/mop:<name>`.

- [#21](https://github.com/zico-io/mop/pull/21) [`e568599`](https://github.com/zico-io/mop/commit/e568599289c511d61f4dbee41520f42bd6f0b8e6) Thanks [@zico-io](https://github.com/zico-io)! - `/mop:tests` subagents make their edits themselves instead of handing them to another agent such as `codex exec`. Nested agents took 45 seconds to 10 minutes per test file.

## 0.1.0

### Minor Changes

- [#12](https://github.com/zico-io/mop/pull/12) [`f939f2c`](https://github.com/zico-io/mop/commit/f939f2c26eba36bfb162760955399d313740ae6a) Thanks [@zico-io](https://github.com/zico-io)! - Ship the mop skills as an eve extension, `slopmop-eve`. Mount it in an eve agent with `export { default } from "slopmop-eve"`.
