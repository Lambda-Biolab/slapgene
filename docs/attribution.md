# Third-party attribution

SlapGene's first-party source is licensed under Apache-2.0. Third-party source,
packages and assets remain under their own license terms. See the [copyright notice](../NOTICE). The repository-root
[`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md) is the maintained notice
index, and [`THIRD-PARTY-LICENSE-TEXTS.txt`](../THIRD-PARTY-LICENSE-TEXTS.txt)
contains collected license texts. The CycloneDX inventories are
[`docs/sbom-npm.cdx.json`](sbom-npm.cdx.json) and
[`docs/sbom-ove.cdx.json`](sbom-ove.cdx.json).

## TeselaGen Open Vector Editor

SlapGene vendors the public
[TeselaGen Open Vector Editor](https://github.com/TeselaGen/tg-oss) source at
revision `a72264c8e681c3aa91050abbeafc635c429cbbae`. Its source and MIT license
are tracked under `web/ove/` ([MIT license](../web/ove/LICENSE)). The exact upstream revision,
application patch inventory and per-file hashes are recorded in
[`web/ove/VENDORED-SOURCE.json`](../web/ove/VENDORED-SOURCE.json). The pinned
source test checks that inventory and the vendored bytes.

Verify editor updates with `make vendor-check`. For the contribution policy, see
[`CONTRIBUTING.md`](../CONTRIBUTING.md). Do not replace the generated notices,
SBOMs or license-text inventory by hand; run their repository scripts and check
the generated outputs before proposing a change.
