from __future__ import annotations

import json
from typing import Any

from .. import db
from ..serializers import loads_list
from ..utils import now_iso
from . import resources, summaries


def _facts_for(character_id: int, chapter_no: int) -> list[dict[str, Any]]:
    rows = db.query_all(
        """SELECT * FROM facts
           WHERE subject_type = 'character' AND subject_id = ?
             AND valid_from_chapter <= ?
             AND (valid_to_chapter IS NULL OR valid_to_chapter >= ?)
           ORDER BY valid_from_chapter DESC, id DESC""",
        (character_id, chapter_no, chapter_no),
    )
    return [
        {
            "id": int(row["id"]),
            "attribute": row["attribute"],
            "value": row["value"],
            "valid_from_chapter": row["valid_from_chapter"],
            "valid_to_chapter": row["valid_to_chapter"],
            "source_chapter_id": row["source_chapter_id"],
            "source_excerpt": row["source_excerpt"] or "",
        }
        for row in rows
    ]


def _relations(book_id: int, chapter_no: int) -> list[dict[str, Any]]:
    rows = db.query_all(
        """SELECT r.*, cf.name AS from_name, ct.name AS to_name
           FROM relations r
           LEFT JOIN characters cf ON cf.id = r.from_character_id
           LEFT JOIN characters ct ON ct.id = r.to_character_id
           WHERE r.book_id = ? AND r.valid_from_chapter <= ?
           ORDER BY r.valid_from_chapter, r.id""",
        (book_id, chapter_no),
    )
    latest: dict[tuple[int, int, str], dict[str, Any]] = {}
    for row in rows:
        latest[(int(row["from_character_id"]), int(row["to_character_id"]), row["label"])] = row
    return [
        {
            "id": int(row["id"]),
            "book_id": int(row["book_id"]),
            "from_character_id": int(row["from_character_id"]),
            "to_character_id": int(row["to_character_id"]),
            "from_name": row["from_name"] or "",
            "to_name": row["to_name"] or "",
            "label": row["label"],
            "description": row["description"] or "",
            "valid_from_chapter": row["valid_from_chapter"],
            "source_chapter_id": row["source_chapter_id"],
            "source_excerpt": row["source_excerpt"] or "",
        }
        for row in latest.values()
    ]


def build_snapshot(book_id: int, chapter_id: int, chapter_no: int) -> dict[str, Any]:
    characters = []
    for row in db.query_all(
        "SELECT * FROM characters WHERE book_id = ? ORDER BY id", (book_id,)
    ):
        characters.append(
            {
                "id": int(row["id"]),
                "name": row["name"],
                "aliases": [str(alias) for alias in loads_list(row["aliases"])],
                "description": row["description"] or "",
                "facts": _facts_for(int(row["id"]), chapter_no),
            }
        )

    foreshadows = [
        {
            "id": int(row["id"]),
            "title": row["title"],
            "description": row["description"] or "",
            "status": row["status"],
            "expected_payoff": row["expected_payoff"] or "",
            "planted_chapter_id": row["planted_chapter_id"],
        }
        for row in db.query_all(
            """SELECT * FROM foreshadowings
               WHERE book_id = ? AND status IN ('planted', 'advancing') ORDER BY id""",
            (book_id,),
        )
    ]

    issue_rows = db.query_all(
        "SELECT type, severity, status FROM issues WHERE chapter_id = ?", (chapter_id,)
    )
    by_type: dict[str, int] = {}
    by_severity: dict[str, int] = {}
    for row in issue_rows:
        by_type[row["type"]] = by_type.get(row["type"], 0) + 1
        by_severity[row["severity"]] = by_severity.get(row["severity"], 0) + 1

    return {
        "book_id": book_id,
        "chapter_id": chapter_id,
        "chapter_sort_order": chapter_no,
        "generated_at": now_iso(),
        "characters": characters,
        "relations": _relations(book_id, chapter_no),
        "resources": resources.aggregate_resources(book_id, chapter_no),
        "foreshadowings": foreshadows,
        "summary": summaries.get(chapter_id),
        "issues": {
            "total": len(issue_rows),
            "by_type": by_type,
            "by_severity": by_severity,
        },
    }


def generate_and_save(book_id: int, chapter_id: int, chapter_no: int) -> dict[str, Any]:
    snapshot = build_snapshot(book_id, chapter_id, chapter_no)
    with db.transaction() as conn:
        conn.execute(
            """INSERT INTO chapter_snapshots(book_id, chapter_id, snapshot_json, created_at)
               VALUES(?,?,?,?)
               ON CONFLICT(book_id, chapter_id)
               DO UPDATE SET snapshot_json = excluded.snapshot_json,
                             created_at = excluded.created_at""",
            (
                book_id,
                chapter_id,
                json.dumps(snapshot, ensure_ascii=False),
                snapshot["generated_at"],
            ),
        )
    return snapshot


def get_snapshot(chapter_id: int) -> dict[str, Any] | None:
    row = db.query_one(
        "SELECT snapshot_json FROM chapter_snapshots WHERE chapter_id = ?", (chapter_id,)
    )
    if not row:
        return None
    try:
        data = json.loads(row["snapshot_json"])
    except (TypeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def state_at(book_id: int, at_chapter: int) -> dict[str, Any]:
    chapter = db.query_one(
        "SELECT id, sort_order FROM chapters WHERE book_id = ? AND sort_order = ?",
        (book_id, at_chapter),
    )
    if not chapter:
        raise LookupError("该章节不存在")
    snapshot = get_snapshot(int(chapter["id"]))
    if snapshot is not None:
        return {**snapshot, "source": "snapshot"}
    computed = build_snapshot(book_id, int(chapter["id"]), at_chapter)
    return {**computed, "source": "computed"}
