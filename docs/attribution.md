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

## Documentation trace sample

[`docs/media/3730.ab1`](media/3730.ab1) is a real ABI/ABIF Sanger trace copied
unmodified from
[Biopython `Tests/Abi/3730.ab1`](https://github.com/biopython/biopython/blob/71bf1fe54ebf86d2d3f283e706024f1c09d6c558/Tests/Abi/3730.ab1)
(SHA-256 `e4663e4db40232576ccdda5b878dddb01ef80a3d1b032941ba053146ce53f77b`).
It is used to capture the trace figure with recorded peaks rather than the
synthetic channel fixture.

Biopython License Agreement:

> Permission to use, copy, modify, and distribute this software and its
> documentation with or without modifications and for any purpose and
> without fee is hereby granted, provided that any copyright notices
> appear in all copies and that both those copyright notices and this
> permission notice appear in supporting documentation, and that the
> names of the contributors or copyright holders not be used in
> advertising or publicity pertaining to distribution of the software
> without specific prior permission.
>
> THE CONTRIBUTORS AND COPYRIGHT HOLDERS OF THIS SOFTWARE DISCLAIM ALL
> WARRANTIES WITH REGARD TO THIS SOFTWARE, INCLUDING ALL IMPLIED
> WARRANTIES OF MERCHANTABILITY AND FITNESS, IN NO EVENT SHALL THE
> CONTRIBUTORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY SPECIAL, INDIRECT
> OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
> OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE
> OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE
> OR PERFORMANCE OF THIS SOFTWARE.
