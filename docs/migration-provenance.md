# Source and format provenance

## Editor source

SlapGene vendors the TeselaGen Open Vector Editor (OVE) from the public
[`TeselaGen/tg-oss`](https://github.com/TeselaGen/tg-oss) repository at revision
`a72264c8e681c3aa91050abbeafc635c429cbbae`. The source is tracked directly at
[`web/ove/`](../web/ove/), with its upstream revision, patch inventory and
per-file SHA-256 values recorded in
[`VENDORED-SOURCE.json`](../web/ove/VENDORED-SOURCE.json). The vendored tree is
licensed under the MIT terms in [`web/ove/LICENSE`](../web/ove/LICENSE).

The public maintenance process and update checks are documented in
[`CONTRIBUTING.md`](../CONTRIBUTING.md). Generated dependency records are
available in [`docs/sbom-npm.cdx.json`](sbom-npm.cdx.json) and
[`docs/sbom-ove.cdx.json`](sbom-ove.cdx.json); the corresponding notices and
license texts are maintained at the repository root.

## Native project format

The native project extension is `.sdna`. Its container and History v2 behavior
are specified in [`formats/sdna-v2.md`](formats/sdna-v2.md). The serialized
project format identifier `opengene-project` is retained for compatibility; it
does not enable `.opengene` files or associations. SlapGene rejects that legacy
extension rather than silently treating it as a supported format.

## Licensing

First-party source is licensed under Apache-2.0. OVE and other third-party
components retain their own licenses and attribution. Consult
[`LICENSE`](../LICENSE), [`NOTICE`](../NOTICE),
[`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md), and
[`THIRD-PARTY-LICENSE-TEXTS.txt`](../THIRD-PARTY-LICENSE-TEXTS.txt) together.
The generated SBOMs describe the dependency inventories used for those records.
