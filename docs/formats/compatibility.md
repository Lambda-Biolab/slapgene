# File format compatibility

SlapGene uses `.sdna` for native projects. The other formats below are for
interchange and have different preservation limits. Use `.sdna` when the full
document model and History v2 must remain intact.

| Format                         | Open                  | Export       | Important limits                                                                                                                                                                                                                                                                                       |
| ------------------------------ | --------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.sdna`                        | Yes                   | Yes          | Native project container. Preserves the SlapGene document model, History v2 and project metadata. Legacy `.opengene` files are refused.                                                                                                                                                                |
| SnapGene `.dna`                | Yes                   | Yes, limited | Preserves supported sequence, feature, primer and unknown metadata. Primer preparation metadata, translation IDs, provenance and edit markers are not represented. Existing SnapGene History is read-only; writes that change or discard it are refused. Native `.dna` History writing is not enabled. |
| GenBank                        | Yes                   | Yes          | Features and qualifiers are supported. SlapGene primer records, History, methylation, provenance and edit markers are not fully represented.                                                                                                                                                           |
| FASTA                          | Yes                   | Yes          | Sequence records are supported. Features, primer records, History and other annotation categories are omitted on export.                                                                                                                                                                               |
| FASTQ                          | Yes                   | Yes          | Sequence records and quality text are supported. Features, primer records, History and other annotation categories are omitted on export.                                                                                                                                                              |
| EMBL                           | Yes                   | Yes          | Features and qualifiers are supported. SlapGene primer records, History, methylation, provenance and edit markers are not fully represented.                                                                                                                                                           |
| Plain sequence `.txt` / `.seq` | Yes                   | No           | Import only. Save As to a supported molecule format to write a file.                                                                                                                                                                                                                                   |
| AB1 / SCF traces               | View supported traces | No           | Trace viewing is available through the application; these are not native project containers.                                                                                                                                                                                                           |

Multi-record GenBank, FASTA and EMBL inputs use the record chooser. The
application reports format limitations when saving or exporting; it does not
silently treat an interchange file as a lossless native project. The desktop
format catalogue and codec capability declarations are the implementation
sources of truth, covered by tests in `apps/desktop` and `packages/formats`.

For the native container schema and History v2 contract, see the
[`.sdna` v2 specification](sdna-v2.md). Platform association and packaging
qualification notes are in [`DEVELOPMENT.md`](../../DEVELOPMENT.md).
