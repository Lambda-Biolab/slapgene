# SlapGene editor and workflow parity

**Start here.** This is an implementation handoff. No application changes are included in this branch. The first runnable task is **T00** until the [ledger](06-PROGRESS.md) records a checkpoint.

| Reference | Value |
| --- | --- |
| Repository | Lambda-Biolab/slapgene |
| Plan branch | `docs/snapgene-editor-workflow-parity` |
| Inspected main | [a04ff698](https://github.com/Lambda-Biolab/slapgene/commit/a04ff698a957212d0a68297bb929bd66d0e4d3f5) |
| Approved scope | Seven findings from *Things to fix*, pages 1–10. Decisions A–H are recorded [here](07-DECISIONS.md). |
| Target | Electron desktop. Preserve native project compatibility, local operation, keyboard use, split panes and SlapGene themes. |

## Resume in a fresh checkout

1. Read [AGENTS.md](../../../AGENTS.md), [CONTRIBUTING.md](../../../CONTRIBUTING.md) and [architecture](../../architecture.md). Run `git status --short --branch`, `git log -1 --oneline`, `git remote -v`, `git fetch origin` and `gh pr list --state open` or their GitHub equivalents. Keep unrelated edits intact. Never reset a working tree or develop directly on main.
2. Read [progress](06-PROGRESS.md) and [decisions](07-DECISIONS.md). For a fresh execution, start `feature/editor-workflow-parity` at the verified plan branch tip, carrying these files along. If implementation already exists, resume its branch and PR. Check for remote work before creating anything. Record branch, plan SHA and actual base in the ledger. Keep all execution updates on the implementation branch. The docs branch is the original handoff.
3. Compare the inspected SHA to the implementation base for the paths in [tasks](04-IMPLEMENTATION-PLAN.md). On drift, check current symbols and contracts. Record equivalent renames. Preserve integrated changes, including shortcuts. If behavior conflicts with an approved invariant, block only the affected task with evidence. Never assume an open PR has merged.
4. Read [requirements](01-REQUIREMENTS.md), [architecture decisions](02-ARCHITECTURE.md) and [UI specification](03-UI-SPECIFICATION.md) before editing. These documents contain the interaction and visual references in words. The private PDF and prior conversation are unnecessary. Keep screenshots, downloaded reference assets and private documents out of Git.
5. Reconcile the ledger with commits and tests. Pick the first unfinished, unblocked task with all dependencies verified. Use its file list and [verification cases](05-VERIFICATION.md). Follow the task's own checkpoints even if multiple tasks are completed in one session.
6. Before each change state the goal, affected paths and acceptance cases. Preserve existing behavior outside scope. After testing, commit a coherent change and record its SHA, check outcomes, remaining work and next step in a follow-up ledger commit. Push only as authorized. Leave a resumable checkpoint whenever interrupted.

## Finish line

Deliver one integrated, reviewable feature branch. T90 requires all in-scope cases verified or a clearly reported hold. Attach reproducible evidence to the review using the project's conventions. Never mark a partial result complete, infer runtime success from source inspection, merge, tag or publish a release on the strength of this handoff.

The approved boundary covers application behavior, captured results and data integrity. It excludes new biological design methods, automatic primer generation, sequence redesign and experimental protocols. See [scope decisions](07-DECISIONS.md) for how to represent capabilities that are unavailable.
