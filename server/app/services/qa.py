from __future__ import annotations

import asyncio
import re
from typing import Any

from .. import db, llm
from ..prompts import QA_SYSTEM
from ..serializers import loads_list
from ..text import map_chunk_offsets
from . import memory, retrieval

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
    latest = db.query_one(
        "SELECT COALESCE(MAX(sort_order), 0) AS latest FROM chapters WHERE book_id = ?",
        (book_id,),
    )["latest"]
    built = memory.build_layers(
        book_id=book_id,
        chapter_no=int(latest or 0),
        mode="qa",
        query=question,
        focus_text="\n".join(str(hit.get("text") or "") for hit in hits),
        include_working=False,
        include_retrieval=False,
    )
    layer_text = {
        layer["id"]: layer["text"] for layer in built["layers"] if layer["text"]
    }
    memory_block = "\n\n".join(
        layer_text[layer_id]
        for layer_id in ("facts", "settings", "foreshadows", "resources")
        if layer_id in layer_text
    )
    memory_block = f"{memory_block}\n\n" if memory_block else ""
    summary_hint = layer_text.get("summaries", "")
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
