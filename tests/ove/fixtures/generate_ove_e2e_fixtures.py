#!/usr/bin/env python3
"""Generate the authored 240 bp OVE fixtures from public constants.

Run from the repository root:

    python3 tests/ove/fixtures/generate_ove_e2e_fixtures.py

Outputs (committed):

* ``tests/ove/fixtures/annotated_linear.gb`` - linear GenBank with three
  features (forward CDS, reverse promoter, forward misc marker).
* ``tests/ove/fixtures/annotated_circular.dna`` - circular SnapGene ``.dna``
  with the same bases and features, written as minimal TLV packet blocks.
* ``tests/ove/fixtures/annotated_primers.sdna`` - circular native SQLite project
  store with the same bases/features plus two primers.

The script uses only the Python standard library. The SQLite page layout of
``annotated_primers.sdna`` is not byte-stable across SQLite/library versions;
tests assert decoded content while the committed copy pins the fixture bytes.
"""

from __future__ import annotations

import json
import sqlite3
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
FIXTURE_DIR = ROOT / "tests" / "ove" / "fixtures"

# 240 bp. The first codon is ATG and the last is TAA so ORF/translation checks
# have a real start/stop pair; the rest is a fixed pseudo-random sequence
# (seed 20261111) so primer binding sites are unique.
RESIDUES = (
    "ATGCTTATACACAGGAAACGCTTCGCTCGCAGAACCTTGGTACCTCACGATGGCCCGCAT"
    "AGTAAATAGGGAGCCAAGTTATGCTTTACAGGACTGCATTGTTCCTGGACTCATATGTGG"
    "AGCTGCCCATTGAAGCCGTGCCCGCTGCACGTTAGAACGGTACATAGAATTAGCAATACT"
    "AATTTTCGCTGTCTCCGGAGTAAGACGCAACCTTTCTGGGGGCGGGGACCGCGGACGTAA"
)

# (name, start, end, type, strand) - 0-based half-open.
FEATURES = (
    ("test CDS", 0, 90, "CDS", 1),
    ("rev promoter", 120, 180, "promoter", -1),
    ("misc marker", 200, 240, "misc_feature", 1),
)

PRIMERS = (
    ("Fwd primer", RESIDUES[10:30], "forward test primer"),
    ("Rev primer", "CCCAGAAAGGTTGCGTCTTA", "reverse test primer"),
)


def _tlv(tag: int, payload: bytes) -> bytes:
    return struct.pack(">BI", tag, len(payload)) + payload


def _features_xml() -> bytes:
    parts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Features nextValidID="4" xmlns="http://www.snapgene.com/snapgene_data">',
    ]
    for index, (name, start, end, type_, strand) in enumerate(FEATURES, start=1):
        directionality = 1 if strand == 1 else 2
        parts.append(
            f'<Feature recentID="{index}" name="{name}" type="{type_}" '
            f'directionality="{directionality}">'
            f'<Segment range="{start + 1}-{end}" color="#ff0000" type="standard"/>'
            f"</Feature>"
        )
    parts.append("</Features>")
    return "".join(parts).encode("utf-8")


def _genbank(linear: bool) -> str:
    topology = "linear" if linear else "circular"
    name = "annotated_linear" if linear else "annotated_circular"
    feature_lines = [
        f"FEATURES             Location/Qualifiers",
    ]
    for feature_name, start, end, type_, strand in FEATURES:
        location = f"{start + 1}..{end}" if strand == 1 else f"complement({start + 1}..{end})"
        feature_lines.append(f"     {type_:<16}{location}")
        feature_lines.append(f'                     /label="{feature_name}"')
    origin_lines = []
    for offset in range(0, len(RESIDUES), 60):
        chunk = RESIDUES[offset : offset + 60].lower()
        groups = " ".join(chunk[index : index + 10] for index in range(0, len(chunk), 10))
        origin_lines.append(f"{offset + 1:>9} {groups}")
    return "\n".join(
        [
            f"LOCUS       {name:<25}{len(RESIDUES)} bp    DNA     {topology}   UNK 01-JAN-1980",
            f"DEFINITION  {name}.",
            f"ACCESSION   {name}",
            f"VERSION     {name}",
            "KEYWORDS    .",
            "SOURCE      .",
            "  ORGANISM  .",
            "            .",
            *feature_lines,
            "ORIGIN",
            *origin_lines,
            "//",
            "",
        ]
    )


def _circular_dna() -> bytes:
    cookie = _tlv(0x09, b"SnapGene" + struct.pack(">HHH", 1, 15, 19))
    dna = _tlv(0x00, bytes([0x03]) + RESIDUES.encode("ascii"))
    features = _tlv(0x0A, _features_xml())
    return cookie + dna + features


def _sdna_document() -> dict[str, object]:
    return {
        "name": "annotated_circular",
        "residues": RESIDUES,
        "molecule": "DNA",
        "topology": "circular",
        "strandedness": "double-stranded",
        "features": [
            {
                "type": type_,
                "name": name,
                "start": start,
                "end": end,
                "strand": strand,
                "color": None,
                "qualifiers": [],
                "segments": None,
                "origin_node_id": None,
            }
            for name, start, end, type_, strand in FEATURES
        ],
        "primers": [
            {
                "name": name,
                "sequence": sequence,
                "notes": notes,
                "color": None,
                "phosphorylated_5p": False,
                "date_added": None,
            }
            for name, sequence, notes in PRIMERS
        ],
        "edit_markers": [],
        "methylation_flags": {"dam": False, "dcm": False, "ecoki": False},
        "elabftw_experiment_id": None,
        "annotations": {},
    }


def _write_sdna(path: Path) -> None:
    path.unlink(missing_ok=True)
    connection = sqlite3.connect(str(path))
    try:
        connection.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
        connection.execute(
            "CREATE TABLE IF NOT EXISTS documents (name TEXT PRIMARY KEY, data TEXT NOT NULL)"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS blobs (name TEXT, key TEXT, data BLOB, PRIMARY KEY (name, key))"
        )
        connection.execute("INSERT OR REPLACE INTO meta VALUES ('version', ?)", ("1",))
        connection.execute(
            "INSERT OR REPLACE INTO documents VALUES (?, ?)",
            ("annotated_circular", json.dumps(_sdna_document())),
        )
        connection.commit()
    finally:
        connection.close()


def main() -> None:
    FIXTURE_DIR.mkdir(parents=True, exist_ok=True)
    (FIXTURE_DIR / "annotated_linear.gb").write_text(_genbank(True), encoding="utf-8")
    (FIXTURE_DIR / "annotated_circular.dna").write_bytes(_circular_dna())
    _write_sdna(FIXTURE_DIR / "annotated_primers.sdna")
    for name in (
        "annotated_linear.gb",
        "annotated_circular.dna",
        "annotated_primers.sdna",
    ):
        path = FIXTURE_DIR / name
        print(f"{path.relative_to(ROOT)} ({path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
