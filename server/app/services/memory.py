"""分层记忆：把写作时可用的记忆按预算组装成模型上下文。

四层对应长篇小说写作的实际需要：
- working：当前章工作记忆（正文尾部），只在“继续写这一章”时注入；
- facts/settings/foreshadows/resources：作者确认的长期设定与伏笔，优先于模型推断；
- summaries：已分析章节的跨章摘要，正文改动后按 content_hash 标记为可能过期；
- retrieval：FTS + 向量召回的历史原文片段，只在前几层之后用剩余预算填充。

记忆本身仍然存放在既有表中（facts / settings / foreshadowings / chapter_summaries /
chunks），这里不新增副本，避免出现“两套记忆谁为准”的问题。写入时机沿用现有链路：
保存正文时重建检索索引；分析完成时写入事实、伏笔候选、摘要与快照；作者修正事实 /
设定 / 伏笔时立即生效。失效规则在读取时计算：事实按 valid_to_chapter 失效，伏笔按
status 排除已回收/已放弃，摘要与来源事实按章节内容指纹标记过期。
"""

from __future__ import annotations

import math
from typing import Any, Iterable

from .. import db
from ..config import MemorySettings, get_settings
from ..serializers import loads_list
from ..text import content_hash
from ..utils import now_iso
from . import knowledge, resources, retrieval, summaries

PRIORITY = {
    "working": 10,
    "facts": 20,
    "settings": 30,
    "foreshadows": 40,
    "resources": 50,
    "summaries": 60,
    "retrieval": 70,
}

LAYER_LABELS = {
    "working": "当前章工作记忆",
    "facts": "长期事实",
    "settings": "设定库",
    "foreshadows": "进行中的伏笔",
    "resources": "资源账本",
    "summaries": "跨章摘要",
    "retrieval": "检索召回",
}

_SENTENCE_ENDS = set("。！？!?；;\n")


def _matches(focus: str, *values: Any) -> bool:
    if not focus:
        return False
    return any(str(value or "").strip() and str(value) in focus for value in values)


def _clip(text: str, cap: int) -> tuple[str, bool]:
    """按字符预算裁剪，尽量在句末截断。"""
    if cap <= 0:
        return "", True
    if len(text) <= cap:
        return text, False
    cut = max(1, cap - 1)
    floor = max(0, cut - 120)
    for index in range(cut, floor, -1):
        if text[index - 1] in _SENTENCE_ENDS:
            cut = index
            break
    return text[:cut].rstrip() + "…", True


def _layer(
    layer_id: str,
    header: str,
    lines: Iterable[str],
    cap: int,
) -> dict[str, Any]:
    return {
        "id": layer_id,
        "label": LAYER_LABELS[layer_id],
        "priority": PRIORITY[layer_id],
        "header": header,
        "lines": [line for line in lines if line],
        "cap": cap,
        "text": "",
        "chars": 0,
        "truncated": False,
        "skipped": False,
    }


def _tail(text: str, cap: int) -> tuple[str, bool]:
    if len(text) <= cap:
        return text, False
    tail = text[-cap:]
    for index, char in enumerate(tail[:120]):
        if char in _SENTENCE_ENDS:
            return tail[index + 1 :].lstrip(), True
    return tail, True


def _working_layer(chapter: dict[str, Any], content: str, cap: int) -> dict[str, Any]:
    repeat = int(chapter.get("sort_order") or 0)
    header = f"【当前章工作记忆】第{repeat}章《{chapter.get('title') or ''}》"
    body = (content or "").strip()
    if not body:
        return _layer("working", header, ["（本章尚无正文。）"], cap)
    tail, truncated = _tail(body, max(200, cap - len(header) - 8))
    prefix = "（更早内容已略）" if truncated else ""
    return _layer("working", header, [prefix, tail], cap)


def _source_staleness(rows: list[dict[str, Any]]) -> dict[int, bool]:
    ids = sorted(
        {
            int(row["source_chapter_id"])
            for row in rows
            if row.get("source_chapter_id") is not None
        }
    )
    if not ids:
        return {}
    placeholders = ",".join("?" for _ in ids)
    chapters = db.query_all(
        f"SELECT id, content, analyzed_content_hash FROM chapters WHERE id IN ({placeholders})",
        tuple(ids),
    )
    stale: dict[int, bool] = {}
    for chapter in chapters:
        fingerprint = chapter.get("analyzed_content_hash")
        if fingerprint and fingerprint != content_hash(chapter.get("content") or ""):
            stale[int(chapter["id"])] = True
    return stale


def _fact_rows(
    book_id: int, chapter_no: int, chapter_id: int | None, mode: str
) -> list[dict[str, Any]]:
    if mode == "analysis":
        # 一致性检查必须同时看到“当前章有效 + 上一章仍有效”的事实，
        # 否则本章刚写入新事实后，旧事实引发的冲突就查不到了。
        return knowledge.fact_context(book_id, chapter_no, chapter_id)

    params: list[Any] = [chapter_no, chapter_no, book_id, book_id]
    exclude_sql = ""
    if mode == "writing" and chapter_id is not None:
        exclude_sql = " AND (f.source_chapter_id IS NULL OR f.source_chapter_id != ?)"
        params.append(chapter_id)
    return db.query_all(
        f"""SELECT f.*,
                   ca.name AS character_name,
                   se.name AS setting_name,
                   ch.title AS source_title,
                   ch.sort_order AS source_order
            FROM facts f
            LEFT JOIN characters ca ON f.subject_type = 'character' AND ca.id = f.subject_id
            LEFT JOIN settings se ON f.subject_type = 'setting' AND se.id = f.subject_id
            LEFT JOIN chapters ch ON ch.id = f.source_chapter_id
            WHERE f.valid_from_chapter <= ?
              AND (f.valid_to_chapter IS NULL OR f.valid_to_chapter >= ?)
              AND (ca.book_id = ? OR se.book_id = ?){exclude_sql}
            ORDER BY f.valid_from_chapter DESC, f.id DESC""",
        tuple(params),
    )


def _fact_lines(
    rows: list[dict[str, Any]], focus: str, mode: str
) -> list[str]:
    stale_sources = _source_staleness(rows)

    def name_of(row: dict[str, Any]) -> str:
        return str(
            row.get("character_name")
            or row.get("setting_name")
            or "未知"
        )

    def sort_key(row: dict[str, Any]) -> tuple:
        relevant = 0 if _matches(focus, name_of(row)) else 1
        author = 0 if row.get("source_chapter_id") is None else 1
        # analysis 模式把“上一章仍有效”的旧事实排在前面，便于模型发现变化。
        if mode == "analysis":
            author = 0
        return (relevant, author, -int(row.get("valid_from_chapter") or 0), -int(row.get("id") or 0))

    lines: list[str] = []
    for row in sorted(rows, key=sort_key):
        subject = name_of(row)
        source = ""
        source_id = row.get("source_chapter_id")
        if source_id is None:
            source = "作者维护"
        else:
            order = row.get("source_order")
            title = row.get("source_title") or ""
            source = f"第{order}章《{title}》" if order is not None else "既有章节"
            if mode == "analysis":
                source += f"，chapter_id={int(source_id)}"
            if stale_sources.get(int(source_id)):
                source = f"{source}，来源章节已修改，待重新分析"
        excerpt = str(row.get("source_excerpt") or "").strip()
        suffix = f"（来源：{source}"
        if excerpt:
            suffix += f"，原文摘录：{excerpt[:80]}"
        suffix += "）"
        subject_type = "人物" if row.get("subject_type") == "character" else "设定"
        lines.append(
            f"- [{subject_type}：{subject}] {row.get('attribute')} = {row.get('value')}{suffix}"
        )
    return lines


def _settings_rows(book_id: int) -> list[dict[str, Any]]:
    return db.query_all(
        "SELECT * FROM settings WHERE book_id = ? ORDER BY id", (book_id,)
    )


def _setting_lines(rows: list[dict[str, Any]], focus: str) -> list[str]:
    def keys_of(row: dict[str, Any]) -> list[str]:
        return [str(key) for key in loads_list(row.get("keys"))]

    rows = sorted(rows, key=lambda row: str(row.get("updated_at") or ""), reverse=True)
    rows = sorted(
        rows,
        key=lambda row: 0
        if _matches(focus, row.get("name"), *keys_of(row))
        else 1,
    )
    lines: list[str] = []
    for row in rows:
        keys = keys_of(row)
        key_text = f"（触发词：{'、'.join(keys)}）" if keys else ""
        content = str(row.get("content") or "").strip()[:300]
        lines.append(f"- {row.get('name')}（{row.get('type')}）{key_text}：{content}")
    return lines


def _foreshadow_rows(book_id: int) -> list[dict[str, Any]]:
    return db.query_all(
        """SELECT * FROM foreshadowings
           WHERE book_id = ? AND status IN ('planted', 'advancing')
           ORDER BY updated_at DESC, id DESC""",
        (book_id,),
    )


def _foreshadow_lines(rows: list[dict[str, Any]], focus: str) -> list[str]:
    rows = sorted(rows, key=lambda row: str(row.get("updated_at") or ""), reverse=True)
    rows = sorted(
        rows,
        key=lambda row: (
            0
            if _matches(focus, row.get("title"), row.get("description"), row.get("planted_excerpt"))
            else 1,
            0 if row.get("status") == "advancing" else 1,
        ),
    )
    lines: list[str] = []
    for row in rows:
        note = str(row.get("progress_notes") or "").strip()
        note_text = f"；进展：{note[:100]}" if note else ""
        lines.append(
            f"- {row.get('title')}：{(row.get('description') or '').strip()}"
            f"（状态：{row.get('status')}；预期回收：{(row.get('expected_payoff') or '').strip()}{note_text}）"
        )
    return lines


def _resource_lines(book_id: int, chapter_no: int, focus: str) -> list[str]:
    items = resources.aggregate_resources(book_id, chapter_no)
    items = sorted(items, key=lambda item: 0 if _matches(focus, item.get("holder_name")) else 1)
    lines: list[str] = []
    for item in items:
        lines.append(
            f"- {item['holder_name']}·{item['item']}：余额 {item['balance']:g}{item['unit']}"
            f"（最近变动：第{item['latest_chapter_sort_order']}章）"
        )
    return lines


def _summary_rows(book_id: int, chapter_no: int, limit: int) -> list[dict[str, Any]]:
    return db.query_all(
        """SELECT s.*, c.title AS chapter_title, c.sort_order AS chapter_order,
                  c.content AS chapter_content
           FROM chapter_summaries s
           JOIN chapters c ON c.id = s.chapter_id
           WHERE s.book_id = ? AND c.sort_order < ?
           ORDER BY c.sort_order DESC LIMIT ?""",
        (book_id, chapter_no, limit),
    )


def _summary_lines(rows: list[dict[str, Any]], per_chars: int) -> list[str]:
    lines: list[str] = []
    for row in reversed(rows):
        text = " ".join(str(row.get("summary") or "").split())
        if len(text) > per_chars:
            text = text[:per_chars] + "…"
        fingerprint = row.get("content_hash")
        stale = bool(fingerprint) and fingerprint != content_hash(
            row.get("chapter_content") or ""
        )
        marker = "（摘要已过期，以原文为准）" if stale else ""
        lines.append(
            f"- 第{row.get('chapter_order')}章《{row.get('chapter_title') or ''}》{marker}：{text}"
        )
    return lines


def _retrieval_layer(
    book_id: int,
    chapter_id: int | None,
    query: str,
    cap: int,
    hits: list[dict[str, Any]] | None,
    max_hits: int,
) -> dict[str, Any]:
    header = "【检索召回（原文片段，按需使用）】"
    if not query.strip():
        return _layer("retrieval", header, [], cap)
    if hits is None:
        hits = retrieval.hybrid_search(book_id, query, final_k=max_hits)
    filtered: list[dict[str, Any]] = []
    seen: set[str] = set()
    for hit in hits or []:
        if chapter_id is not None and int(hit.get("chapter_id") or 0) == chapter_id:
            # 当前章已经在 working 层，避免同一段原文重复占用预算。
            continue
        key = "".join(str(hit.get("text") or "").split())[:120]
        if key and key in seen:
            continue
        if key:
            seen.add(key)
        filtered.append(hit)
        if len(filtered) >= max_hits:
            break
    if not filtered:
        return _layer("retrieval", header, [], cap)

    chapter_ids = sorted({int(hit["chapter_id"]) for hit in filtered})
    placeholders = ",".join("?" for _ in chapter_ids)
    chapter_rows = db.query_all(
        f"SELECT id, title, sort_order FROM chapters WHERE id IN ({placeholders})",
        tuple(chapter_ids),
    )
    chapters = {int(row["id"]): row for row in chapter_rows}
    lines: list[str] = []
    for index, hit in enumerate(filtered, start=1):
        info = chapters.get(int(hit["chapter_id"]), {})
        lines.append(
            f"[回忆{index}] 第{info.get('sort_order')}章《{info.get('title') or ''}》："
            f"{(hit.get('text') or '').strip()}"
        )
    return _layer("retrieval", header, lines, cap)


def _assemble(layers: list[dict[str, Any]], config: MemorySettings) -> dict[str, Any]:
    ordered = sorted(layers, key=lambda layer: layer["priority"])
    used = 0
    included = 0
    for layer in ordered:
        if not layer["lines"]:
            layer["text"] = ""
            layer["chars"] = 0
            layer["truncated"] = False
            layer["skipped"] = True
            continue
        separator = 1 if included else 0
        remaining = config.total_chars - used - separator
        cap = min(int(layer["cap"]), remaining)
        raw = layer["header"] + "\n" + "\n".join(layer["lines"])
        text, truncated = _clip(raw, cap)
        layer["text"] = text
        layer["chars"] = len(text)
        layer["truncated"] = truncated
        layer["skipped"] = not text
        if text:
            used += len(text) + separator
            included += 1
    prompt = "\n\n".join(layer["text"] for layer in ordered if layer["text"])
    budget = {
        "total_chars": config.total_chars,
        "used_chars": used,
        "remaining_chars": max(0, config.total_chars - used),
        "approx_tokens": math.ceil(used / config.chars_per_token) if used else 0,
        "chars_per_token": config.chars_per_token,
    }
    return {"layers": ordered, "budget": budget, "prompt": prompt}


def build_layers(
    *,
    book_id: int,
    chapter_id: int | None = None,
    chapter_no: int | None = None,
    mode: str = "writing",
    query: str = "",
    focus_text: str = "",
    working_text: str | None = None,
    include_working: bool = False,
    include_retrieval: bool = False,
    retrieval_hits: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """组装分层记忆。mode 决定长期事实的读取口径：

    - writing：当前章有效事实，排除本章自己产生的事实；
    - analysis：当前章 + 上一章仍有效的事实（发现“刚改掉就冲突”的问题）；
    - qa：截至最新章有效的事实，不排除任何章节。
    """
    config = get_settings().memory
    chapter = None
    if chapter_id is not None:
        chapter = db.query_one("SELECT * FROM chapters WHERE id = ?", (chapter_id,))
    if chapter is None and chapter_no is not None:
        chapter = db.query_one(
            "SELECT * FROM chapters WHERE book_id = ? AND sort_order = ?",
            (book_id, chapter_no),
        )
    if chapter_no is None and chapter is not None:
        chapter_no = int(chapter["sort_order"] or 0)
    chapter_no = int(chapter_no or 0)

    content = working_text
    if content is None and chapter is not None:
        content = str(chapter.get("content") or "")
    content = content or ""

    focus = "\n".join(
        part
        for part in (
            query,
            str(chapter.get("title") or "") if chapter else "",
            content[-1600:] if content else "",
            focus_text,
        )
        if part
    )

    layers: list[dict[str, Any]] = []
    if include_working and chapter is not None:
        layers.append(_working_layer(chapter, content, config.working_chars))

    fact_rows = _fact_rows(book_id, chapter_no, chapter_id, mode)
    layers.append(
        _layer(
            "facts",
            "【作者确认的记忆】" if mode == "qa" else "【当前有效的长期事实】"
            if mode == "writing"
            else "【当前有效事实（来自既有章节）】",
            _fact_lines(fact_rows, focus, mode),
            config.facts_chars,
        )
    )

    setting_rows = _settings_rows(book_id)
    layers.append(
        _layer(
            "settings",
            "【设定】",
            _setting_lines(setting_rows, focus),
            config.settings_chars,
        )
    )

    foreshadow_rows = _foreshadow_rows(book_id)
    layers.append(
        _layer(
            "foreshadows",
            "【进行中的伏笔】",
            _foreshadow_lines(foreshadow_rows, focus),
            config.foreshadow_chars,
        )
    )

    layers.append(
        _layer(
            "resources",
            "【资源账本（截至本章）】",
            _resource_lines(book_id, chapter_no, focus),
            config.resources_chars,
        )
    )

    summary_rows = _summary_rows(book_id, chapter_no, config.recent_summaries)
    layers.append(
        _layer(
            "summaries",
            "【前文摘要（AI 生成，非原文）】",
            _summary_lines(summary_rows, config.summary_chars),
            config.summaries_chars,
        )
    )

    if include_retrieval:
        retrieval_query = query.strip()
        if not retrieval_query:
            retrieval_query = f"{chapter.get('title') if chapter else ''} {content[-360:]}".strip()
        layers.append(
            _retrieval_layer(
                book_id,
                chapter_id,
                retrieval_query,
                config.retrieval_chars,
                retrieval_hits,
                config.max_retrieval,
            )
        )

    return _assemble(layers, config)


def context_response(book_id: int, chapter: dict[str, Any], query: str = "") -> dict[str, Any]:
    """供前端“记忆”面板查看的写作上下文。"""
    built = build_layers(
        book_id=book_id,
        chapter_id=int(chapter["id"]),
        chapter_no=int(chapter["sort_order"] or 0),
        mode="writing",
        query=query,
        working_text=str(chapter.get("content") or ""),
        include_working=True,
        include_retrieval=True,
    )
    return {
        "book_id": book_id,
        "chapter_id": int(chapter["id"]),
        "chapter_sort_order": int(chapter["sort_order"] or 0),
        "generated_at": now_iso(),
        **built,
    }
