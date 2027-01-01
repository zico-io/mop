---
"slopmop": minor
"slopmop-eve": patch
---

Rust gets stricter checks in `slopmop lint`. `rustfmt/format` reports blocks `cargo fmt` would rewrite. Clippy now also flags panicking shortcuts, leftover `dbg!`, unexplained `allow` attributes and `unsafe` without a safety argument. Tune or turn off rustfmt with `linters.rustfmt`. `mop/no-comments` keeps `// SAFETY:` comments and `# Safety` doc sections. Clippy now covers every workspace member. A linter that fails without a finding is listed under `skipped` instead of passing as clean.

`slopmop lint` also runs the proofs a repo already has: Kani harnesses in Rust, and fast-check properties in JS and TS through Vitest or Jest. Each failure is reported as `proof/kani` or `proof/fast-check`, wherever it lives. Tune or turn off a prover with the new `proofs` key. Test files get two new checks: an `fc.assert()` nobody awaits, and an `fc.property()` that never runs. `fc.assert` now counts as an assertion.
