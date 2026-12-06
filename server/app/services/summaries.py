from __future__ import annotations

import json
from typing import Any

from .. import db, llm
from ..prompts import SUMMARY_SYSTEM
from ..serializers import loads_list
from ..text import content_hash
from ..utils import now_iso

PRIOR_CHAPTER_LIMIT = 5
PRIOR_SUMMARY_CHARS = 300


class SummaryError(RuntimeError):
    """摘要生成结果不可用（如摘要为空）。"""


def _text(value: Any, limit: int = 2000) -> str:
    return str(value).strip()[:limit] if value is not None else ""


def _string_list(value: Any, max_items: int = 20, item_limit: int = 200) -> list[str]:
    if not isinstance(value, list):
        return []
    result: list[str] = []
    for item in value:
        if isinstance(item, str):
            text = item.strip()[:item_limit]
        elif isinstance(item, (int, float)):
            text = str(item)[:item_limit]
        else:
            continue
        if text and text not in result:
            result.append(text)
        if len(result) >= max_items:
            break
    return result


def _characters(value: Any, max_items: int = 20) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []
    result: list[dict[str, str]] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        name = _text(item.get("name"), 50)
        change = _text(item.get("change"), 300)
        if not name:
            continue
        result.append({"name": name, "change": change})
        if len(result) >= max_items:
            break
    return result


def normalize(data: Any) -> dict[str, Any]:
    """把模型输出收敛成固定形状；摘要为空直接视为失败。"""
    if not isinstance(data, dict):
        data = {}
    summary = _text(data.get("summary"), 1000)
    if not summary:
        raise SummaryError("摘要内容为空")
    return {
        "summary": summary,
        "key_events": _string_list(data.get("key_events")),
        "characters": _characters(data.get("characters")),
        "open_threads": _string_list(data.get("open_threads")),
    }


async def generate(chapter: dict[str, Any]) -> dict[str, Any]:
    content = str(chapter.get("content") or "")
    if not content.strip():
        raise SummaryError("章节内容为空")
    prompt = (
        f"【章节】第{chapter.get('sort_order')}章《{chapter.get('title')}》\n"
        f"【章节全文】\n{content[:12000]}"
    )
    data = await llm.complete_json(SUMMARY_SYSTEM, prompt)
    return normalize(data)


def save(
    chapter_id: int, book_id: int, content: str, data: dict[str, Any]
) -> None:
    with db.transaction() as conn:
        conn.execute(
            """INSERT INTO chapter_summaries(chapter_id, book_id, summary, key_events,
                                             characters, open_threads, content_hash, generated_at)
               VALUES(?,?,?,?,?,?,?,?)
               ON CONFLICT(chapter_id) DO UPDATE SET
                 book_id = excluded.book_id,
                 summary = excluded.summary,
                 key_events = excluded.key_events,
                 characters = excluded.characters,
                 open_threads = excluded.open_threads,
                 content_hash = excluded.content_hash,
                 generated_at = excluded.generated_at""",
            (
                chapter_id,
                book_id,
                data["summary"],
                json.dumps(data["key_events"], ensure_ascii=False),
                json.dumps(data["characters"], ensure_ascii=False),
                json.dumps(data["open_threads"], ensure_ascii=False),
                content_hash(content),
                now_iso(),
            ),
        )


def _row_out(row: dict[str, Any], stale: bool) -> dict[str, Any]:
    return {
        "chapter_id": int(row["chapter_id"]),
        "book_id": int(row["book_id"]),
        "summary": row["summary"] or "",
        "key_events": loads_list(row["key_events"]),
        "characters": loads_list(row["characters"]),
        "open_threads": loads_list(row["open_threads"]),
        "generated_at": row["generated_at"],
        "stale": stale,
    }


def get(chapter_id: int) -> dict[str, Any] | None:
    row = db.query_one(
        "SELECT * FROM chapter_summaries WHERE chapter_id = ?", (chapter_id,)
    )
    if row is None:
        return None
    chapter = db.query_one(
        "SELECT content FROM chapters WHERE id = ?", (chapter_id,)
    )
    current = content_hash((chapter or {}).get("content") or "")
    stale = bool(row["content_hash"]) and row["content_hash"] != current
    return _row_out(row, stale)


def book_map(book_id: int) -> dict[int, dict[str, Any]]:
    rows = db.query_all(
        "SELECT chapter_id, summary, content_hash FROM chapter_summaries WHERE book_id = ?",
        (book_id,),
    )
    return {int(row["chapter_id"]): row for row in rows}


def prior_block(
    book_id: int,
    before_sort_order: int,
    *,
    limit: int = PRIOR_CHAPTER_LIMIT,
    per_chars: int = PRIOR_SUMMARY_CHARS,
) -> str:
    """取当前章之前最多 5 章的 AI 摘要，按章节顺序拼成提示词片段。"""
    rows = db.query_all(
        """SELECT s.summary, c.title, c.sort_order
           FROM chapter_summaries s
           JOIN chapters c ON c.id = s.chapter_id
           WHERE s.book_id = ? AND c.sort_order < ?
           ORDER BY c.sort_order DESC LIMIT ?""",
        (book_id, before_sort_order, limit),
    )
    if not rows:
        return ""
    lines = ["【前文摘要（AI 生成，非原文）】"]
    for row in reversed(rows):
        text = " ".join(str(row["summary"] or "").split())
        if len(text) > per_chars:
            text = text[:per_chars] + "…"
        lines.append(f"- 第{row['sort_order']}章《{row['title']}》：{text}")
    return "\n".join(lines)
