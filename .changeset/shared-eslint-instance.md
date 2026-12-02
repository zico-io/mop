---
"slopmop": patch
---

`slopmop lint` creates one ESLint instance per run instead of one per changed file, so a large branch lints about twice as fast and uses about a third less memory.
