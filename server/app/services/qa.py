from __future__ import annotations

import asyncio
import re
from typing import Any

from .. import db, llm
from ..prompts import QA_SYSTEM
from ..serializers import loads_list
from ..text import map_chunk_offsets
from . import retrieval, summaries

_FRAGMENT_RE = re.compile(r"\[?片段\s*(\d+)\]?")


async def answer_question(book_id: int, question: str) -> dict[str, Any]:
    """基于 FTS5 + 向量混合检索的问答：只引用原文片段，无法回答时明确说明。"""
    hits = await asyncio.to_thread(retrieval.hybrid_search, book_id, question)
    if not hits:
        return {"answer": "原文中未找到相关内容。", "citations": []}

    by_chunk_id = {int(hit["chunk_id"]): hit for hit in hits}
    chapter_ids = sorted({int(hit["chapter_id"]) for hit in hits})
    placeholders = ",".join("?" for _ in chapter_ids)
    chapter_rows = db.query_all(
        f"SELECT id, title, sort_order FROM chapters WHERE id IN ({placeholders})",
        tuple(chapter_ids),
    )
    chapters = {int(row["id"]): row for row in chapter_rows}

    lines: list[str] = []
    for index, hit in enumerate(hits, start=1):
        info = chapters.get(int(hit["chapter_id"]), {})
        lines.append(
            f"[片段{index}] chunk_id={hit['chunk_id']}"
            f"｜第{info.get('sort_order')}章《{info.get('title')}》\n{hit['text']}"
        )
    alias_hint = _character_alias_hint(book_id, hits)
    alias_block = f"【人物别名】\n{alias_hint}\n\n" if alias_hint else ""
    memory_hint = _memory_hint(book_id, question, hits)
    memory_block = f"【作者确认的记忆】\n{memory_hint}\n\n" if memory_hint else ""
    current_order = max(
        (int(info.get("sort_order") or 0) for info in chapters.values()), default=0
    )
    summary_hint = (
        summaries.prior_block(book_id, current_order) if current_order else ""
    )
    summary_block = f"{summary_hint}\n\n" if summary_hint else ""
    user = (
        f"【问题】\n{question}\n\n{summary_block}{memory_block}{alias_block}【原文片段】\n"
        + "\n\n".join(lines)
    )

    data = await llm.complete_json(QA_SYSTEM, user)
    answer = str(data.get("answer") or "").strip() or "原文中未找到相关内容。"

    used_ids = collect_cited_chunk_ids(answer, hits, data.get("citations"))

    offset_cache: dict[int, dict[int, tuple[int, int]]] = {}
    citations: list[dict[str, Any]] = []
    for chunk_id in used_ids:
        hit = by_chunk_id[chunk_id]
        chapter_id = int(hit["chapter_id"])
        if chapter_id not in offset_cache:
            offset_cache[chapter_id] = _chapter_chunk_offsets(chapter_id)
        start, end = offset_cache[chapter_id].get(chunk_id, (0, 0))
        citations.append(
            {
                "chapter_id": chapter_id,
                "start_offset": start,
                "end_offset": end,
                "excerpt": hit["text"],
            }
        )
    return {"answer": answer, "citations": citations}


def collect_cited_chunk_ids(    answer: str, hits: list[dict[str, Any]], raw_citations: Any
) -> list[int]:
    """合并模型返回的 citations 与答案中的 [片段N] 引用，按命中顺序输出。

    模型有时只回传部分 citations，但答案正文引用了多个片段；以正文引用为准补齐，
    保证前端拿到的 citations 能覆盖答案里的每个标注。
    """
    cited: set[int] = set()
    if isinstance(raw_citations, list):
        for item in raw_citations:
            raw_id = item.get("chunk_id") if isinstance(item, dict) else item
            try:
                cited.add(int(raw_id))
            except (TypeError, ValueError):
                continue
    for match in _FRAGMENT_RE.finditer(answer or ""):
        index = int(match.group(1))
        if 1 <= index <= len(hits):
            cited.add(int(hits[index - 1]["chunk_id"]))
    valid = {int(hit["chunk_id"]) for hit in hits}
    cited &= valid
    return [int(hit["chunk_id"]) for hit in hits if int(hit["chunk_id"]) in cited]


def _memory_hint(book_id: int, question: str, hits: list[dict[str, Any]]) -> str:
    """识别问题/片段涉及的人物与设定，取当前有效事实作为作者确认的记忆。"""
    text = question + "\n" + "\n".join(str(hit.get("text") or "") for hit in hits)

    characters = []
    for row in db.query_all(
        "SELECT id, name, aliases FROM characters WHERE book_id = ? ORDER BY id",
        (book_id,),
    ):
        aliases = [str(alias) for alias in loads_list(row["aliases"])]
        if row["name"] in text or any(alias and alias in text for alias in aliases):
            characters.append(row)

    settings = []
    for row in db.query_all(
        "SELECT * FROM settings WHERE book_id = ? ORDER BY id", (book_id,)
    ):
        keys = [str(key) for key in loads_list(row["keys"])]
        if row["name"] in text or any(key and key in text for key in keys):
            settings.append(row)

    if not characters and not settings:
        return ""

    latest = db.query_one(
        "SELECT COALESCE(MAX(sort_order), 0) AS latest FROM chapters WHERE book_id = ?",
        (book_id,),
    )["latest"]
    facts: list[dict[str, Any]] = []
    if characters:
        placeholders = ",".join("?" for _ in characters)
        facts.extend(
            db.query_all(
                f"""SELECT * FROM facts
                    WHERE subject_type = 'character'
                      AND subject_id IN ({placeholders})
                      AND valid_from_chapter <= ?
                      AND (valid_to_chapter IS NULL OR valid_to_chapter >= ?)
                    ORDER BY valid_from_chapter, id""",
                tuple(int(row["id"]) for row in characters) + (latest, latest),
            )
        )
    if settings:
        placeholders = ",".join("?" for _ in settings)
        facts.extend(
            db.query_all(
                f"""SELECT * FROM facts
                    WHERE subject_type = 'setting'
                      AND subject_id IN ({placeholders})
                      AND valid_from_chapter <= ?
                      AND (valid_to_chapter IS NULL OR valid_to_chapter >= ?)
                    ORDER BY valid_from_chapter, id""",
                tuple(int(row["id"]) for row in settings) + (latest, latest),
            )
        )

    chapter_map = _source_chapters(facts)
    names = {("character", int(row["id"])): row["name"] for row in characters}
    names.update({("setting", int(row["id"])): row["name"] for row in settings})

    lines: list[str] = []
    for fact in facts[:40]:
        subject = names.get((fact["subject_type"], int(fact["subject_id"])), "未知主体")
        chapter = chapter_map.get(fact["source_chapter_id"])
        source = (
            f"第{chapter['sort_order']}章《{chapter['title']}》"
            if chapter
            else "作者维护"
        )
        excerpt = str(fact["source_excerpt"] or "").strip()
        suffix = f"，原文摘录：{excerpt[:80]}" if excerpt else ""
        lines.append(
            f"- {subject}·{fact['attribute']}：{fact['value']}（来源：{source}{suffix}）"
        )
    for setting in settings[:10]:
        keys = "、".join(str(key) for key in loads_list(setting["keys"])) or "无"
        content = str(setting["content"] or "").strip()[:300]
        lines.append(
            f"- 设定·{setting['name']}（{setting['type']}，触发词：{keys}）：{content}"
        )
    return "\n".join(lines)


def _source_chapters(facts: list[dict[str, Any]]) -> dict[int, dict[str, Any]]:
    ids = sorted({int(fact["source_chapter_id"]) for fact in facts if fact["source_chapter_id"]})
    if not ids:
        return {}
    placeholders = ",".join("?" for _ in ids)
    rows = db.query_all(
        f"SELECT id, title, sort_order FROM chapters WHERE id IN ({placeholders})",
        tuple(ids),
    )
    return {int(row["id"]): row for row in rows}


def _character_alias_hint(book_id: int, hits: list[dict[str, Any]]) -> str:
    """把命中片段里出现的人物别名映射给模型，避免错字/别名导致人物分裂。"""
    text = "\n".join(str(hit.get("text") or "") for hit in hits)
    rows = db.query_all(
        "SELECT name, aliases FROM characters WHERE book_id = ? ORDER BY id", (book_id,)
    )
    lines: list[str] = []
    for row in rows:
        aliases = [str(alias) for alias in loads_list(row["aliases"])]
        if not aliases:
            continue
        if row["name"] not in text and not any(alias in text for alias in aliases):
            continue
        lines.append(f"{row['name']}（别名：{'、'.join(aliases)}）")
    return "\n".join(lines)


def _chapter_chunk_offsets(chapter_id: int) -> dict[int, tuple[int, int]]:
    chapter = db.query_one("SELECT content FROM chapters WHERE id = ?", (chapter_id,))
    if not chapter:
        return {}
    chunks = db.query_all(
        "SELECT id, text FROM chunks WHERE chapter_id = ? ORDER BY seq", (chapter_id,)
    )
    offsets = map_chunk_offsets(chapter["content"] or "", [chunk["text"] or "" for chunk in chunks])
    return {int(chunk["id"]): offset for chunk, offset in zip(chunks, offsets)}
