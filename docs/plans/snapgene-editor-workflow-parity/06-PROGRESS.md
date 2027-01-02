# Execution ledger

**Phase** ready for implementation. **Next** T00. The plan is complete. No application code, baseline test runs or implementation checkpoints are claimed.

| Field | Value |
| --- | --- |
| Source reviewed | `a04ff698a957212d0a68297bb929bd66d0e4d3f5` |
| Original plan branch | `docs/snapgene-editor-workflow-parity` |
| Plan commit | Resolve branch tip on first checkout and record here on the implementation branch |
| Execution branch and PR | Pending |
| Last verified implementation SHA | None |
| Local checkout, OS and tools | Pending T00 |
| Current owner and reserved paths | None |
| Next action | Follow [start procedure](00-START-HERE.md), then [T00](04-IMPLEMENTATION-PLAN.md) |

## Queue

| ID | State | Dependencies | Cases | Code SHA and evidence |
| --- | --- | --- | --- | --- |
| T00 | READY | None | V00 | — |
| T10 | WAITING | T00 | V01 | — |
| T20 | WAITING | T10 | V02, V03 focus | — |
| T21 | WAITING | T20 | V03 full | — |
| T30 | WAITING | T00 | V04 | — |
| T40 | WAITING | T10, T20, T30 | V05 routing | — |
| T41 | WAITING | T40, T21 | V05 full | — |
| T50 | WAITING | T00 | V06 | — |
| T51 | WAITING | T50 | V07 | — |
| T60 | WAITING | T00 | V08 entry, V10 | — |
| T61 | WAITING | T60 | V08 full, V09 | — |
| T90 | WAITING | T10, T20, T21, T30, T40, T41, T50, T51, T60, T61 | V11 | — |

## State transitions

1. Move WAITING to READY only when every dependency is VERIFIED. Claim READY as ACTIVE before edits, recording the owner, branch, base and exclusive paths. A single integrator updates this file.
2. ACTIVE becomes VERIFIED only after the task's assigned scope passes, including its negative cases. Record the code commit first, then reference that immutable SHA in the ledger commit. Partial cases such as V03 focus cannot substitute for V03 full. T90 reruns integration checks.
3. Use HOLD for a reproducible blocker, missing contract or unavailable mandatory environment. Record the precise failed assertion, last good state, attempt, evidence, owner and smallest next action. Other independent tasks may continue. No manual override of an approval or acceptance condition.
4. On interruption leave ACTIVE with an exact resume instruction. On resume read `git status`, compare recorded SHAs with `git log` and inspect unfinished diffs before retrying. If a change landed without its ledger entry, verify that commit and repair the record first. If another change invalidated a case, return it to READY and mark dependent work for recheck.
5. Update the header's next action, outstanding risk and newly ready tasks at every checkpoint. Keep previous entries in the log. Close only after T90 and a final traceability review.

## Append one record per checkpoint

```text
Date and owner
Task ID, state and covered requirement IDs
Branch, base SHA, code SHA and changed paths
Reproduction and observed baseline
Commands, pass/fail counts and environment
Manual checks, fixture IDs and evidence location
Skipped or failed cases and exact blocker
Decisions or deviations with approval reference
Next task and first concrete action
```

Keep private paths, personal data, secrets, sequences and screenshots out of this log. Use repository fixture names and sanitized evidence references.
