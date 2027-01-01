# Working on SlapGene

Read [CONTRIBUTING.md](CONTRIBUTING.md) and follow the same rules as human
contributors. See [docs/development/setup.md](docs/development/setup.md) for commands.

- Check the current branch, working tree and open PRs before making changes.
  Preserve other people's edits and keep private files out of Git.
- Use one `feature/`, `fix/` or `docs/` branch per deliverable. Commit coherent
  checkpoints and push them to that branch when authorized. Never develop
  directly on `main`. Reuse the branch and PR for fixes and review feedback.
- Run focused tests while working. Open one PR when the change is complete
  and reviewable. Use a draft only when early feedback is needed.
- Before merging to `main`, follow the [merge checklist](CONTRIBUTING.md#before-merge).
  A passing scoped check alone does not qualify a feature for merge.
- Report what ran, what was skipped and what still needs verification. Never
  disable checks, lower thresholds or discard unrelated changes to get green CI.
- Merge, tag, publish or change repository visibility only with explicit
  authorization. Keep releases separate from routine development.

## Agent operating rules

- SlapGene's main job is reliable local DNA and RNA editing, maps, history and
  cloning. If a change risks making that workflow slower, less reliable or more
  confusing, stop and flag it, even when the change was requested.
- Before non-trivial edits, explain the goal and planned approach in plain
  language and list the files you expect to change. If the task is broad,
  ambiguous, security-sensitive or irreversible, propose a split or wait for a
  go-ahead before editing.
- Treat file count as a scope signal, not a hard limit. Changes that cross
  formats, IPC, packaging or documentation may touch several files; explain why
  the broader change is needed instead of expanding silently.
- Use the existing stack and workspace boundaries. Do not add libraries,
  frameworks or services without an explicit reason, license review and
  lockfile, notice or SBOM updates where required.
- After a change, report the automated checks that ran and add short manual
  verification steps when UI behavior changed. Never claim a check ran when it
  did not.
- If a fix approach fails repeatedly, or the same failure repeats with unchanged
  inputs, stop. Report what is known, what remains unknown and options including
  reverting instead of retrying blindly.
- Fix root causes. Do not implement workarounds or band-aid solutions; diagnose
  the underlying failure and fix it at the right boundary. If a proper fix is
  outside the current scope, stop and report it instead of shipping a workaround.
- Update the affected documentation and `CHANGELOG.md` for user-visible changes.
  Keep the work inside the stated deliverable and do not let edits silently
  expand beyond it.
