---
"slopmop": minor
"slopmop-eve": patch
---

Rust gets stricter checks in `slopmop lint`. `rustfmt/format` reports blocks `cargo fmt` would rewrite. Clippy now also flags panicking shortcuts, leftover `dbg!`, unexplained `allow` attributes and `unsafe` without a safety argument. Workspaces with Kani harnesses get a proof run, and each failed proof is reported as `kani/proof`. Tune or turn off the new linters with `linters.rustfmt` and `linters.kani`. `mop/no-comments` keeps `// SAFETY:` comments and `# Safety` doc sections. Clippy now covers every workspace member. A linter that fails without a finding is listed under `skipped` instead of passing as clean.
