---
"slopmop": minor
"slopmop-eve": patch
---

The fast-check prover now runs in packages that use `node --test`, with the loader flags from the package's own test script. A property test file with no tests is listed under `skipped`. A config key named `__proto__` is now merged like any other key instead of hiding its settings from `--print-config`.
