"""Generate the history-bearing `.dna` fixture from authored constants.

Run from the repository root:

    python3 packages/formats/test/fixtures/generate-history-fixture.py

The fixture is an authored legacy single-packet `0x0B` XZ/XML specimen. It is
not native SnapGene History and must never be treated as an example for
enabling `.dna` History writing. Every packet, node XML document and compressed
sub-record is produced here from public constants using the Python standard
library only; no private engine, extension module or network access is needed.
"""

from __future__ import annotations

import hashlib
import json
import lzma
import struct
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
TARGET = HERE / "history_annotated.dna"
PROVENANCE = HERE / "history_annotated.provenance.json"

RESIDUES = "ATGCGTACGTTAGC"

NODES = (
    {
        "label": "Initial construct",
        "nodeId": 0,
        "uuid": "history-node-1",
        "author": "Ada Lovelace",
        "parentId": None,
        "timestamp": "2026-01-02T03:04:05.123Z",
        "residues": "ATGCGT",
        "metadata": {"created": "2026-01-02T03:04:05.123Z"},
        "cloningParams": None,
    },
    {
        "label": "Insert AC",
        "nodeId": 1,
        "uuid": "history-node-2",
        "author": "Ada Lovelace",
        "parentId": 0,
        "timestamp": "2026-01-02T03:05:06.250Z",
        "residues": "ATGCGTAC",
        "metadata": {},
        "cloningParams": None,
    },
    {
        "label": "Add adapters",
        "nodeId": 2,
        "uuid": "history-node-3",
        "author": "Grace Hopper",
        "parentId": 1,
        "timestamp": "2026-01-02T03:06:07.375Z",
        "residues": RESIDUES,
        "metadata": {},
        "cloningParams": [
            ("strategy", "gibson"),
            ("label", "Gibson Assembly"),
            ("fragment_names", '["backbone", "insert"]'),
            ("overlap", "20"),
            ("enzyme", ""),
            ("product_topology", "linear"),
        ],
    },
    {
        "label": "Alternative branch",
        "nodeId": 3,
        "uuid": "history-node-4",
        "author": "Ada Lovelace",
        "parentId": 1,
        "timestamp": "2026-01-02T03:07:08.500Z",
        "residues": "ATGCGTGG",
        "metadata": {},
        "cloningParams": None,
    },
)


def _node_xml(node: dict[str, object]) -> str:
    element = ET.Element("Node")
    element.set("label", str(node["label"]))
    element.set("nodeId", str(node["nodeId"]))
    element.set("uuid", str(node["uuid"]))
    element.set("author", str(node["author"]))
    parent_id = node["parentId"]
    if parent_id is not None:
        element.set("parentId", str(parent_id))
    element.set("timestamp", str(node["timestamp"]))

    metadata = node["metadata"]
    assert isinstance(metadata, dict)
    meta = ET.SubElement(element, "Metadata")
    for key, value in metadata.items():
        if key == "timestamp":
            continue
        item = ET.SubElement(meta, "Item")
        item.set("key", str(key))
        item.text = str(value)

    residues = ET.SubElement(element, "residues")
    residues.text = str(node["residues"])

    cloning = node["cloningParams"]
    if isinstance(cloning, list):
        params = ET.SubElement(element, "CloningParams")
        for key, value in cloning:
            param = ET.SubElement(params, "Param")
            param.set("key", key)
            param.text = value

    return ET.tostring(element, encoding="unicode")


def _tlv_subrecord(tag: int, data: bytes) -> bytes:
    return struct.pack(">BI", tag, len(data)) + data


def _history_packet() -> bytes:
    blocks = bytearray()
    for node in NODES:
        manipulation = (
            f'<Manipulation><Action type="{node["label"]}"/>'
            f'<Timestamp>{node["timestamp"]}</Timestamp></Manipulation>'
        )
        manipulation_xz = lzma.compress(manipulation.encode("utf-8"), preset=6)
        snapshot_xz = lzma.compress(_node_xml(node).encode("utf-8"), preset=6)
        blocks += struct.pack(">I", node["nodeId"])
        blocks += _tlv_subrecord(0x1D, manipulation_xz)
        blocks += _tlv_subrecord(0x1E, snapshot_xz)
    return bytes(blocks)


def _tlv(tag: int, payload: bytes) -> bytes:
    return struct.pack(">BI", tag, len(payload)) + payload


def _dna_bytes() -> bytes:
    cookie = b"SnapGene" + struct.pack(">HHH", 1, 15, 19)
    dna = bytes([0x02]) + RESIDUES.encode("ascii")
    return _tlv(0x09, cookie) + _tlv(0x00, dna) + _tlv(0x0B, _history_packet())


def main() -> None:
    data = _dna_bytes()
    TARGET.write_bytes(data)
    provenance = {
        "fixture": TARGET.name,
        "sha256": hashlib.sha256(data).hexdigest(),
        "byteLength": len(data),
        "authored": True,
        "generator": "packages/formats/test/fixtures/generate-history-fixture.py",
        "encoding": "stdlib lzma preset 6 + xml.etree.ElementTree + struct",
        "dialect": "legacy single-packet 0x0B XZ/XML; not native SnapGene History",
        "sequence": {"name": "HistoryFixture", "residues": RESIDUES, "topology": "linear"},
        "nodes": [
            {
                "uuid": node["uuid"],
                "label": node["label"],
                "residues": node["residues"],
                "author": node["author"],
                "parent": None
                if node["parentId"] is None
                else NODES[node["parentId"]]["uuid"],
                "timestamp": node["timestamp"],
                "cloningParams": None
                if node["cloningParams"] is None
                else {
                    "strategy": "gibson",
                    "label": "Gibson Assembly",
                    "fragment_names": ["backbone", "insert"],
                    "overlap": 20,
                    "enzyme": None,
                    "product_topology": "linear",
                },
            }
            for node in NODES
        ],
    }
    PROVENANCE.write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"sha256": provenance["sha256"], "bytes": len(data)}, indent=2))


if __name__ == "__main__":
    main()
