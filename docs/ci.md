# Branches and continuous integration

Keep one working branch per feature or fix. Commit and push checkpoints
there. Open **one PR per deliverable** against `main`. Keep related tests,
documentation and review corrections on that branch.

## Choose when to run the full suite

| State                       | What runs                                                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Working branch without a PR | Local checks only.                                                                                                                      |
| Draft PR                    | Change-based checks, including focused smoke tests where relevant.                                                                      |
| Ready code PR               | Full Electron tests, audits, workspace checks and four platform matrix entries: Linux x64 and arm64, Windows x64 and macOS ARM64.       |
| Packaging input change      | Adds the macOS x64 platform entry to a ready code PR, for five entries in total.                                                        |
| Ordinary Markdown only      | Whitespace and link checks, including when ready. Security policy, packaging and other sensitive paths can require broader checks.      |
| Merge queue group           | Full comprehensive gate and all five platform entries on the combined merge group; reports `validate` on the temporary merge group ref. |
| Merge to main (not queued)  | No automatic second run.                                                                                                                |
| Manual CI dispatch          | Full suite and all five platform matrix entries, including macOS x64.                                                                   |
| Weekly maintenance          | Dependency audit, adapter tests, performance, mutation and platform checks.                                                             |

Opening a non-draft PR signals that the change is ready. For several rounds
of edits, convert it to a draft first. Each push to a ready PR tests a new
candidate. Superseded runs are canceled. A draft has no passing `validate`
gate of its own. **Ready for review** runs validation even without a new
commit. No label is required. The comprehensive gate also runs the workspace
coverage suites and enforces their configured line and branch floors.

The merge queue validates the combined merge group once. CI runs for
`merge_group` with the default `checks_requested` activity, classifies the group
against `github.event.merge_group.base_sha`, always runs the comprehensive gate
and all five platform entries, and reports `validate` on the temporary merge
group ref. Strict up-to-date stays enabled: a pull request must still be
current with `main` before it is queued. Draft checks, docs-only steps and
manual dispatch are unchanged. Once required checks pass, add a ready pull
request to the queue with `gh pr merge <number>` (no merge strategy is needed
when a queue is required) or the GitHub UI. Auto-merge is disabled in this
repository, so enqueue only after required checks pass. The queue merges the
pull request onto the current base itself. Using `--admin` to bypass a queue is
forbidden by policy.

Ready code PRs always validate Linux x64 and arm64, Windows x64 and macOS
ARM64. The macOS x64 entry is included only when changed paths are packaging
inputs: desktop packaging scripts and resources, dependency manifests,
lockfiles or build configuration, shipped assets or licence, notice and SBOM
inventory, or the CI workflow and classifier. Ordinary source and test changes
do not trigger macOS x64. Merge queue groups and manual dispatch always run all
five entries; uncertain classification also defaults to all five. The workflow
owns the fixed platform target list and the classifier only selects the
four-entry baseline or five-entry matrix for pull requests, so unselected
entries create no jobs and repository changes cannot choose runner labels.

Resolve review threads, update the branch against current `main` and wait
for the latest `validate` check. Never merge a superseded candidate.
A successful build alone does not establish native installer behavior.

## Protect main

A repository administrator must enable enforcement in GitHub. After the new
workflow has passed on a ready PR, use that PR number in both commands.
Review the preview before applying. Use a trusted checkout of the reviewed
script and an authenticated GitHub CLI with repository administration access.

```sh
bash scripts/ci/protect-main.sh PR_NUMBER --preview
bash scripts/ci/protect-main.sh PR_NUMBER --apply
```

This adds a ruleset for `main` requiring PRs, resolved conversations, an
up-to-date branch and the GitHub Actions `validate` check. It prohibits
deletion and force pushes, without requiring a second human approver.
It does not replace existing rules. Confirm the active rules in **Settings →
Rules → Rulesets**. If the repository plan lacks private rulesets, follow the
same review policy manually until enforcement is available.

## Release evidence

Start **Release** on `main`. The workflow checks the merged PR's final tip
and compares the tested merge tree to the exact release tree. A squash
commit can have a new ID while keeping the tested files identical. It also
accepts a successful `merge_group` CI run for the exact commit on `main`,
which is the normal evidence when the merge queue landed the group with a
merge commit; the temporary `gh-readonly-queue/main/...` branch name is not
restricted to `main` for that check.

The gate requires a successful validation, comprehensive Linux steps and
all five platform jobs (Linux x64 and arm64, Windows x64, macOS x64 and arm64)
from one completed attempt. It never downloads executable PR artifacts. Release
packages are built again from the selected commit. The Linux arm64 matrix entry
uses the standard public `ubuntu-24.04-arm` runner. Require its packaged smoke
to pass before claiming native ARM64 qualification.

If no accepted evidence covers the commit (for example the PR ran only
documentation checks or only the four baseline platform entries with no
matching merge queue run, the tree differs, the synthetic merge commit expired
or a partial retry lacks evidence), run **CI → Run workflow** on `main`. The
manual run includes all five platform entries. Wait for the full run to succeed
and retry **Release** on the same commit. If the branch advanced, recheck the
new commit. Draft creation still requires the matching tag and release
environment approval.
