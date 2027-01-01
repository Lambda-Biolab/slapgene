## Summary

<!-- What does this PR change and why? Link an issue or status record when relevant. -->

Keep related commits on one branch and one PR. Use a draft while iterating.
Mark it ready for the [final validation](https://github.com/Lambda-Biolab/slapgene/blob/main/docs/ci.md)
before merging.

## Scope

<!-- One branch, one focused change. List the included work and anything explicitly left out. -->

## Verification

<!-- Commands run and results, plus any platform or environment gaps. -->

- [ ] Relevant unit and integration tests pass
- [ ] Desktop changes exercised through the Electron UI/e2e or a targeted Playwright spec
- [ ] `make check` run for broad or shared changes, or the affected workspace checks listed above
- [ ] `make vendor-check` and `make assets-check` pass when vendored source or brand assets change
- [ ] Documentation and `CHANGELOG.md` updated for user-visible or contributor-facing changes
- [ ] No secrets, private research data, proprietary code or proprietary assets included
- [ ] Clean-room and provenance boundaries respected (`CONTRIBUTING.md`)
- [ ] Release, application-code or packaging changes do not imply native platform qualification

## Tests and evidence

<!-- Fixtures, screenshots, logs or status records. State explicitly what was not tested. -->

## Follow-up

<!-- Known limitations, deferred work or owner decisions needed. -->
