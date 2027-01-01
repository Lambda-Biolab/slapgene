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
