---
name: handoff
description: End-of-session handoff. Updates docs/PROGRESS.md and commits.
disable-model-invocation: true
---

## Current state
!`git status --short`
!`git log --oneline -10`

Update docs/PROGRESS.md (rewrite it, keep it under 60 lines) with:
1. **Done this session**: what shipped, with commit hashes
2. **In progress**: exact state of unfinished work, file paths
3. **Next steps**: ordered, concrete, each startable by a fresh session
4. **Gotchas learned**: anything that cost time to discover
5. **Open questions**: decisions waiting on me

If a gotcha is a permanent rule, propose a one-line addition to CLAUDE.md
instead of keeping it here. If an architectural decision was made, write a
short ADR in docs/decisions/. Tick finished items in docs/ROADMAP.md.
Then run the tests, and if they pass, commit with message "chore: session handoff".