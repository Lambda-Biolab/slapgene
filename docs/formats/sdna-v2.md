# `.sdna` project container v2

This document describes the SlapGene native project container used by the
current Formats codec. The normative implementation is
`packages/formats/src/project.ts`; the repository and recovery contracts are in
`packages/formats/src/repository.ts` and `packages/formats/src/recovery.ts`. The
round-trip and malformed-input contracts are tested in
`packages/formats/test/project.property.test.ts`, `project.test.ts`,
`repository.test.ts`, `recovery.test.ts` and `history-lifecycle.test.ts`.

## Identity and compatibility

- The file extension is `.sdna`.
- The binary container is a ZIP archive containing UTF-8 JSON entries.
- The serialized format ID remains `opengene-project` for compatibility. This
  wire ID is not a product label and is not the file extension.
- `schemaVersion` is `1`; `formatVersion` is `2`. Readers reject unsupported
  versions rather than guessing or rewriting them.
- `.opengene` names are not accepted as SlapGene project files. Renaming an old
  file does not convert it. Keep original legacy projects with their original
  application.
- Edit markers are canonical document fields inside the document entry, not a
  parallel file.

## Container entries

| Path | Meaning |
|---|---|
| `manifest.json` | Strict, versioned project manifest and document index. |
| `documents/<encoded-id>.json` | One canonical molecule document. |
| `gels/<encoded-id>.json` | One canonical gel document; no History, save point or legacy entry. |
| `history/<encoded-id>.json` | History v2 graph for a molecule document. |
| `savepoints/<encoded-id>.json` | Save-point state for a molecule document. |
| `legacy/<encoded-id>.json` | Optional preserved legacy fields without a canonical model location. |
| Other entries | Opaque data preserved byte-for-byte when read and written again. |

`<encoded-id>` is `encodeURIComponent(documentId)`. Gel records use the `gels/`
namespace so a reader can distinguish the kind before parsing the entry;
molecule documents use `documents/`. Entry paths are validated for exact
expected paths, relative form, uniqueness and bounded length. Absolute paths,
traversal paths, duplicate entries and conflicting canonical entries are
refused. The manifest is strict: unknown fields in a known schema are not
silently accepted. Unknown ZIP entries are different: the codec preserves them
unchanged so an older writer does not silently erase data it does not
understand.

## Manifest

The JSON manifest has this shape (IDs, names and timestamps below are examples):

```json
{
  "schemaVersion": 1,
  "formatVersion": 2,
  "projectId": "project_example",
  "createdAt": "2026-12-30T00:00:00.000Z",
  "updatedAt": "2026-12-30T00:00:00.000Z",
  "documents": [
    {
      "documentId": "document_example",
      "kind": "molecule",
      "name": "Example",
      "revision": 0,
      "documentPath": "documents/document_example.json",
      "historyPath": "history/document_example.json",
      "savePointPath": "savepoints/document_example.json",
      "legacyPath": null
    }
  ]
}
```

`kind` defaults to `molecule` when absent in older v2 manifests. A gel uses
`kind: "gel"`, its document path under `gels/`, and null `historyPath`,
`savePointPath` and `legacyPath`; it cannot contain the per-document
hybridization override. The optional override is analysis input, not a document
revision or History event.

Document IDs and the project ID use the core stable-ID contract. Revisions are
non-negative safe integers. Names and paths have explicit length bounds.

## Integrity and persistence

The codec validates the manifest, every declared document, each History graph,
save points and any active native-preservation context before returning project
records. It does not trust file extensions to select a codec or infer a format
from container content. Save operations preserve project identity and unknown
entries, maintain document revisions, and use the existing guarded atomic-write
and recovery-journal contracts. Cancellation, refusal, stale revisions,
collision, inaccessible paths and damaged containers must not silently alter
the source or target.

History v2 is stored with molecule records and remains the project History
authority. Experimental native `.dna` History writing is not part of this
container and remains disabled where it cannot preserve data safely.

Autosave and recovery use a separate `<target>.sdna-journal` file with a
target-binding record; it is never the saved project itself. The desktop main
process owns file access and the durable replacement order.

## Safety limits

These are finite untrusted-input protection budgets, not intended product-size
limits:

| Limit | Value |
|---|---:|
| Container bytes | 256 MiB |
| ZIP entries | 10,000 |
| Documents | 1,000 |
| One entry | 64 MiB |
| Total uncompressed content | 512 MiB |
| Manifest bytes | 4 MiB |
| Entry path length | 1,024 characters |
| Compression ratio above the 1 MiB floor | 1,000:1 |

Oversized, malformed or unsupported containers are refused before a project is
registered. A refusal must not fall back to another codec or perform a
destructive conversion.

## Safe examples

The manifest skeleton above is a positive schema example only. It is not a
complete project without matching canonical document and save-point entries.
For a negative example, changing `formatVersion` to `3`, changing an entry path
to `../outside.json`, or repeating an entry path is an invalid container. A
reader must refuse it and leave the input bytes unchanged.
