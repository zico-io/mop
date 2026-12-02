---
"slopmop": patch
"slopmop-eve": patch
---

`/mop:tests` and `/mop:break` subagents run only their own test files and no longer typecheck, so the parent runs the one typecheck in Verify. In a monorepo, every mop typechecks only the packages that hold changed files.
