from __future__ import annotations

import json
from typing import Any


def loads_list(value: Any) -> list:
    if isinstance(value, list):
        return value
    if not value:
        return []
    try:
        parsed = json.loads(value)
    except (TypeError, ValueError):
        return []
    return parsed if isinstance(parsed, list) else []


def dumps_list(value: list | None) -> str:
    return json.dumps(value or [], ensure_ascii=False)


def book_out(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def chapter_out(row: dict[str, Any], include_content: bool = True) -> dict[str, Any]:
    data = {
        "id": row["id"],
        "book_id": row["book_id"],
        "title": row["title"],
        "sort_order": row["sort_order"],
        "word_count": row["word_count"] or 0,
        "updated_at": row["updated_at"],
    }
    if include_content:
        data["content"] = row["content"] or ""
    return data


def character_out(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "book_id": row["book_id"],
        "name": row["name"],
        "aliases": loads_list(row["aliases"]),
        "description": row["description"] or "",
        "updated_at": row["updated_at"],
    }


def fact_out(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "subject_type": row["subject_type"],
        "subject_id": row["subject_id"],
        "attribute": row["attribute"],
        "value": row["value"],
        "valid_from_chapter": row["valid_from_chapter"],
        "valid_to_chapter": row["valid_to_chapter"],
        "source_chapter_id": row["source_chapter_id"],
        "source_excerpt": row["source_excerpt"] or "",
        "created_at": row["created_at"],
    }


def relation_out(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "book_id": row["book_id"],
        "from_character_id": row["from_character_id"],
        "to_character_id": row["to_character_id"],
        "from_name": row["from_name"],
        "to_name": row["to_name"],
        "label": row["label"],
        "description": row["description"] or "",
        "valid_from_chapter": row["valid_from_chapter"],
        "source_chapter_id": row["source_chapter_id"],
        "source_excerpt": row["source_excerpt"] or "",
    }


def setting_out(row: dict[str, Any]) -> dict[str, Any]:    return {
        "id": row["id"],
        "book_id": row["book_id"],
        "name": row["name"],
        "type": row["type"],
        "keys": loads_list(row["keys"]),
        "content": row["content"] or "",
        "updated_at": row["updated_at"],
    }


def foreshadow_out(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "book_id": row["book_id"],
        "title": row["title"],
        "description": row["description"] or "",
        "planted_chapter_id": row["planted_chapter_id"],
        "planted_excerpt": row["planted_excerpt"] or "",
        "expected_payoff": row["expected_payoff"] or "",
        "progress_notes": row["progress_notes"] or "",
        "status": row["status"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def timeline_event_out(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "chapter_id": row["chapter_id"],
        "story_time_label": row["story_time_label"] or "",
        "description": row["description"] or "",
        "evidence_quote": row["evidence_quote"] or "",
        "sort_key": row["sort_key"],
        "issue_id": None,
    }


def issue_out(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "chapter_id": row["chapter_id"],
        "type": row["type"],
        "severity": row["severity"],
        "start_offset": row["start_offset"],
        "end_offset": row["end_offset"],
        "excerpt": row["excerpt"] or "",
        "message": row["message"] or "",
        "evidence": loads_list(row["evidence"]),
        "status": row["status"],
        "created_at": row["created_at"],
    }


def _parse_json(value: Any) -> Any:
    if not value:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return None


def _job_progress(row: dict[str, Any], result: Any, status: str, chapter_title: Any) -> dict:
    """批量任务读取持久化进度快照；单章任务按 0/1 合成同结构对象。"""
    snapshot = _parse_json(row.get("progress_json"))
    if isinstance(snapshot, dict):
        return {
            "total": int(snapshot.get("total") or 0),
            "completed": int(snapshot.get("completed") or 0),
            "failed": int(snapshot.get("failed") or 0),
            "current_chapter_id": snapshot.get("current_chapter_id"),
            "current_chapter_title": snapshot.get("current_chapter_title"),
            "issues_found": int(snapshot.get("issues_found") or 0),
        }
    if row.get("type") == "analyze":
        chapter_id = row.get("target_id")
        running = status in ("pending", "running")
        issues_found = 0
        if isinstance(result, dict):
            try:
                issues_found = int(result.get("issues_created") or 0)
            except (TypeError, ValueError):
                issues_found = 0
        return {
            "total": 1,
            "completed": 1 if status == "done" else 0,
            "failed": 1 if status == "error" else 0,
            "current_chapter_id": chapter_id if running else None,
            "current_chapter_title": chapter_title if running else None,
            "issues_found": issues_found,
        }
    return {
        "total": 0,
        "completed": 0,
        "failed": 0,
        "current_chapter_id": None,
        "current_chapter_title": None,
        "issues_found": 0,
    }


def job_out(row: dict[str, Any], *, chapter_title: str | None = None) -> dict[str, Any]:
    result = _parse_json(row["result"])
    # 契约对外状态为 pending|running|done|error|canceled，内部排队态 queued 映射为 pending
    status = "pending" if row["status"] == "queued" else row["status"]
    return {
        "id": row["id"],
        "type": row["type"],
        "target_id": row["target_id"],
        "status": status,
        "progress": _job_progress(row, result, status, chapter_title),
        "message": row["message"] or "",
        "result": result,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
