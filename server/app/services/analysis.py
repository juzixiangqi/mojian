from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Callable

from .. import db, llm
from ..config import get_settings
from ..plugins.registry import ANALYSIS_CHECK, plugin_registry
from ..plugins.types import AnalysisContext, IssueDraft, IssueTypeSpec
from ..prompts import CHECK_SYSTEM, EXTRACT_SYSTEM
from ..serializers import loads_list
from ..text import chunk_ranges, content_hash, detect_repetitions, find_quote
from ..utils import now_iso
from . import knowledge, names, resources, snapshots, summaries, vectors
from .indexer import reindex_chapter

ISSUE_TYPES = {"fact_conflict", "logic", "timeline", "repetition", "pov", "foreshadow_suggestion", "resource"}
SEVERITIES = {"error", "warning", "info"}

ProgressFn = Callable[[int, str], None]
logger = logging.getLogger("mojian.analysis")


async def run_analysis(chapter_id: int, progress: ProgressFn) -> dict[str, Any]:
    """单章增量分析：分块 → 实体抽取 → 写人物/事实/时间线 → 一致性检查 → 写 issues。"""
    settings = get_settings()
    chapter = db.query_one("SELECT * FROM chapters WHERE id = ?", (chapter_id,))
    if not chapter:
        raise ValueError("章节不存在")
    content = chapter["content"] or ""
    if not content.strip():
        raise ValueError("章节内容为空")
    book_id = int(chapter["book_id"])
    chapter_no = int(chapter["sort_order"] or 0)

    progress(5, "重建章节索引")
    reindex_chapter(chapter_id, content)
    await asyncio.to_thread(vectors.index_chapter, chapter_id)

    ranges = chunk_ranges(content, settings.max_chunk_chars, settings.chunk_overlap)
    chunk_texts = [content[start:end] for start, end in ranges]
    if not chunk_texts:
        raise ValueError("章节内容为空")

    characters = db.query_all("SELECT * FROM characters WHERE book_id = ? ORDER BY id", (book_id,))
    known_characters: list[str] = []
    for row in characters:
        aliases = [str(alias) for alias in loads_list(row["aliases"])]
        if aliases:
            known_characters.append(f"{row['name']}（别名：{'、'.join(aliases)}）")
        else:
            known_characters.append(str(row["name"]))
    setting_rows = db.query_all("SELECT * FROM settings WHERE book_id = ? ORDER BY id", (book_id,))
    known_settings = [row["name"] for row in setting_rows]

    progress(10, f"开始实体抽取（共 {len(chunk_texts)} 个片段）")
    extracted = await _extract_all(
        chunk_texts,
        known_characters,
        known_settings,
        settings.llm.max_concurrency,
        progress,
    )
    merged = _merge_extractions(extracted)

    progress(68, "写入人物与事实")
    characters_created = 0
    characters_merged: list[dict[str, str]] = []
    suspect_duplicates: list[dict[str, Any]] = []
    for item in merged["characters"]:
        existing = knowledge.find_character(book_id, item["name"])
        if existing:
            knowledge.ensure_character(book_id, item["name"], item["aliases"])
            continue
        candidates = names.find_variant_candidates(book_id, item["name"])
        if len(candidates) == 1 and not names.has_counter_evidence(
            content, candidates[0]["name"], item["name"]
        ):
            target = candidates[0]
            knowledge.ensure_character(
                book_id, target["name"], [item["name"], *item["aliases"]]
            )
            characters_merged.append({"name": item["name"], "into": target["name"]})
            continue
        if candidates:
            suspect_duplicates.append(
                {
                    "name": item["name"],
                    "candidates": [candidate["name"] for candidate in candidates],
                    "reason": (
                        "同章同时出现，疑似两人"
                        if len(candidates) == 1
                        else "存在多个同音近名候选"
                    ),
                }
            )
        knowledge.ensure_character(book_id, item["name"], item["aliases"])
        characters_created += 1

    facts_written = 0
    facts_skipped = 0
    for fact in merged["facts"]:
        character = knowledge.find_character(book_id, fact["subject"])
        if character:
            subject_type, subject_id = "character", int(character["id"])
        else:
            setting = knowledge.find_setting(book_id, fact["subject"])
            if not setting:
                facts_skipped += 1
                continue
            subject_type, subject_id = "setting", int(setting["id"])
        _, created = knowledge.write_fact(
            subject_type=subject_type,
            subject_id=subject_id,
            attribute=fact["attribute"],
            value=fact["value"],
            chapter_no=chapter_no,
            source_chapter_id=chapter_id,
            source_excerpt=fact["evidence_quote"],
        )
        facts_written += 1 if created else 0

    progress(72, "写入人物关系")
    relations_written = _write_relations(
        book_id, chapter_id, chapter_no, content, merged["relations"]
    )

    progress(73, "写入资源账本")
    resolved_resources, resource_warnings = resources.resolve_resources(
        book_id,
        content,
        merged["resources"],
        chapter_no=chapter_no,
        chapter_id=chapter_id,
    )
    resources_written = resources.replace_chapter_resources(chapter_id, resolved_resources)

    progress(74, "写入时间线")
    with db.transaction() as conn:
        conn.execute("DELETE FROM timeline_events WHERE chapter_id = ?", (chapter_id,))
        for index, event in enumerate(merged["timeline"]):
            evidence = ""
            if event.get("evidence_quote"):
                located = find_quote(content, event["evidence_quote"])
                if located:
                    start, end = located
                    evidence = content[start:end][:300]
            conn.execute(
                """INSERT INTO timeline_events(book_id, chapter_id, story_time_label,
                                               description, evidence_quote, sort_key)
                   VALUES(?,?,?,?,?,?)""",
                (
                    book_id,
                    chapter_id,
                    event["story_time_label"],
                    event["description"],
                    evidence,
                    float(index),
                ),
            )

    progress(80, "一致性检查")
    context = AnalysisContext(
        book_id=book_id,
        chapter=chapter,
        content=content,
        chapter_no=chapter_no,
        extraction=merged,
        progress=progress,
    )
    issue_groups = await plugin_registry.invoke(ANALYSIS_CHECK, context)
    plugin_failures = plugin_registry.pop_failures()
    issue_items: list[dict[str, Any]] = []
    for group in issue_groups:
        for item in group:
            if isinstance(item, IssueDraft):
                draft = _issue_from_draft(item, content)
                if draft is not None:
                    issue_items.append(draft)
            elif isinstance(item, dict):
                issue_items.append(item)

    progress(94, "写入检查结果")
    issues_created = _save_issues(chapter_id, issue_items)

    progress(95, "生成章节摘要")
    summary_written = False
    summary_warning = None
    try:
        summary_data = await summaries.generate(chapter)
        summaries.save(chapter_id, book_id, content, summary_data)
        summary_written = True
    except Exception as exc:  # 摘要失败不影响分析结果，也不删旧摘要
        summary_warning = f"章节摘要生成失败：{type(exc).__name__}: {str(exc)[:200]}"
        logger.warning("章节摘要生成失败 chapter_id=%s: %s", chapter_id, exc)

    progress(97, "生成章节快照")
    snapshot_status = "ok"
    snapshot_warning = None
    try:
        snapshots.generate_and_save(book_id, chapter_id, chapter_no)
    except Exception as exc:  # 快照失败不影响分析结果
        snapshot_status = "failed"
        snapshot_warning = f"章节快照生成失败：{type(exc).__name__}: {exc}"
        logger.warning(
            "章节快照生成失败 chapter_id=%s: %s", chapter_id, exc
        )

    progress(98, "记录分析指纹")
    db.execute(
        "UPDATE chapters SET analyzed_content_hash = ?, analyzed_at = ? WHERE id = ?",
        (content_hash(content), now_iso(), chapter_id),
    )

    progress(100, "分析完成")
    return {
        "chapter_id": chapter_id,
        "chunks": len(chunk_texts),
        "characters_created": characters_created,
        "characters_merged": characters_merged,
        "suspect_duplicates": suspect_duplicates,
        "facts_written": facts_written,
        "facts_skipped": facts_skipped,
        "issues_created": issues_created,
        "timeline_events": len(merged["timeline"]),
        "relations_written": relations_written,
        "resources_written": resources_written,
        "resource_warnings": resource_warnings,
        "snapshot_status": snapshot_status,
        "snapshot_warning": snapshot_warning,
        "summary_written": summary_written,
        "summary_warning": summary_warning,
        "plugin_failures": plugin_failures,
    }


def _extract_prompt(
    index: int,
    total: int,
    text: str,
    known_characters: list[str],
    known_settings: list[str],
) -> str:
    chars = "、".join(list(dict.fromkeys(known_characters))[:200]) or "（暂无）"
    settings = "、".join(list(dict.fromkeys(known_settings))[:200]) or "（暂无）"
    return (
        f"【本书已有人物】{chars}\n"
        f"【已知设定】{settings}\n"
        f"【当前章节片段 {index + 1}/{total}】\n{text}\n\n"
        "请严格按约定 JSON 结构输出本片段的抽取结果；指代已有人物时使用其规范名。"
    )


async def _extract_all(
    texts: list[str],
    known_characters: list[str],
    known_settings: list[str],
    concurrency: int,
    progress: ProgressFn,
) -> list[dict[str, Any]]:
    semaphore = asyncio.Semaphore(max(1, concurrency))
    total = len(texts)
    done = 0
    lock = asyncio.Lock()

    async def extract_one(index: int, text: str) -> dict[str, Any]:
        nonlocal done
        async with semaphore:
            data = await llm.complete_json(
                EXTRACT_SYSTEM,
                _extract_prompt(index, total, text, known_characters, known_settings),
            )
            normalized = _normalize_extraction(data)
        async with lock:
            done += 1
            progress(10 + int(55 * done / max(1, total)), f"实体抽取 {done}/{total}")
        return normalized

    return list(await asyncio.gather(*(extract_one(i, text) for i, text in enumerate(texts))))


def _text(raw: Any, limit: int = 500) -> str:
    if raw is None:
        return ""
    return str(raw).strip()[:limit]


def _normalize_extraction(data: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    result: dict[str, list[dict[str, Any]]] = {
        "characters": [],
        "facts": [],
        "timeline": [],
        "relations": [],
        "foreshadow_candidates": [],
        "resources": [],
    }
    characters = data.get("characters")
    if isinstance(characters, list):
        for raw in characters:
            if not isinstance(raw, dict):
                continue
            name = _text(raw.get("name"), 50)
            if not name:
                continue
            aliases = []
            raw_aliases = raw.get("aliases")
            if isinstance(raw_aliases, list):
                for alias in raw_aliases:
                    alias_text = _text(alias, 50)
                    if alias_text and alias_text != name and alias_text not in aliases:
                        aliases.append(alias_text)
            result["characters"].append({"name": name, "aliases": aliases[:10]})

    facts = data.get("facts")
    if isinstance(facts, list):
        for raw in facts:
            if not isinstance(raw, dict):
                continue
            subject = _text(raw.get("subject"), 50)
            attribute = _text(raw.get("attribute"), 50)
            value = _text(raw.get("value"), 200)
            if not subject or not attribute or not value:
                continue
            result["facts"].append(
                {
                    "subject": subject,
                    "attribute": attribute,
                    "value": value,
                    "evidence_quote": _text(raw.get("evidence_quote"), 500),
                }
            )

    timeline = data.get("timeline")
    if isinstance(timeline, list):
        for raw in timeline:
            if not isinstance(raw, dict):
                continue
            label = _text(raw.get("story_time_label"), 100)
            description = _text(raw.get("description"), 300)
            if not description:
                continue
            result["timeline"].append(
                {
                    "story_time_label": label,
                    "description": description,
                    "evidence_quote": _text(raw.get("evidence_quote"), 500),
                }
            )

    candidates = data.get("foreshadow_candidates")
    if isinstance(candidates, list):
        for raw in candidates:
            if not isinstance(raw, dict):
                continue
            quote = _text(raw.get("quote"), 300)
            if not quote:
                continue
            result["foreshadow_candidates"].append(
                {"quote": quote, "reason": _text(raw.get("reason"), 300)}
            )

    relations = data.get("relations")
    if isinstance(relations, list):
        for raw in relations:
            if not isinstance(raw, dict):
                continue
            from_name = _text(raw.get("from"), 50)
            to_name = _text(raw.get("to"), 50)
            label = _text(raw.get("label"), 30)
            evidence_quote = _text(raw.get("evidence_quote"), 300)
            if not from_name or not to_name or not label:
                continue
            result["relations"].append(
                {
                    "from": from_name,
                    "to": to_name,
                    "label": label,
                    "evidence_quote": evidence_quote,
                }
            )

    resources = data.get("resources")
    if isinstance(resources, list):
        for raw in resources:
            if not isinstance(raw, dict):
                continue
            holder = _text(raw.get("holder"), 50)
            item = _text(raw.get("item"), 100)
            if not holder or not item:
                continue
            try:
                delta = float(raw.get("delta"))
            except (TypeError, ValueError):
                continue
            if delta != delta or delta in (float("inf"), float("-inf")) or delta == 0:
                continue
            result["resources"].append(
                {
                    "holder": holder,
                    "item": item,
                    "delta": delta,
                    "unit": _text(raw.get("unit"), 20),
                    "reason": _text(raw.get("reason"), 200),
                    "evidence_quote": _text(raw.get("evidence_quote"), 500),
                }
            )
    return result


def _merge_extractions(
    results: list[dict[str, list[dict[str, Any]]]]
) -> dict[str, list[dict[str, Any]]]:
    merged: dict[str, list[dict[str, Any]]] = {
        "characters": [],
        "facts": [],
        "timeline": [],
        "relations": [],
        "foreshadow_candidates": [],
        "resources": [],
    }
    seen: dict[str, set] = {
        "characters": set(),
        "facts": set(),
        "timeline": set(),
        "relations": set(),
        "foreshadow_candidates": set(),
        "resources": set(),
    }
    for result in results:
        for item in result["characters"]:
            if item["name"] in seen["characters"]:
                continue
            seen["characters"].add(item["name"])
            merged["characters"].append(item)
        for item in result["facts"]:
            key = (item["subject"], item["attribute"], item["value"])
            if key in seen["facts"]:
                continue
            seen["facts"].add(key)
            merged["facts"].append(item)
        for item in result["timeline"]:
            key = (item["story_time_label"], item["description"])
            if key in seen["timeline"]:
                continue
            seen["timeline"].add(key)
            merged["timeline"].append(item)
        for item in result["relations"]:
            key = (item["from"], item["to"], item["label"])
            if key in seen["relations"]:
                continue
            seen["relations"].add(key)
            merged["relations"].append(item)
        for item in result["foreshadow_candidates"]:
            if item["quote"] in seen["foreshadow_candidates"]:
                continue
            seen["foreshadow_candidates"].add(item["quote"])
            merged["foreshadow_candidates"].append(item)
        for item in result["resources"]:
            key = (
                item["holder"],
                item["item"],
                item["delta"],
                item["unit"],
                item["reason"],
                item["evidence_quote"],
            )
            if key in seen["resources"]:
                continue
            seen["resources"].add(key)
            merged["resources"].append(item)
    return merged


def _write_relations(
    book_id: int,
    chapter_id: int,
    chapter_no: int,
    content: str,
    relations: list[dict[str, Any]],
) -> int:
    """只接受已有人物（名/别名）且引文能在本章落地的关系，不新造人物。"""
    resolved: list[tuple[int, int, str, str]] = []
    seen: set[tuple[int, int, str]] = set()
    for item in relations:
        from_character = knowledge.find_character(book_id, item["from"])
        to_character = knowledge.find_character(book_id, item["to"])
        if not from_character or not to_character:
            continue
        from_id = int(from_character["id"])
        to_id = int(to_character["id"])
        if from_id == to_id:
            continue
        key = (from_id, to_id, item["label"])
        if key in seen:
            continue
        located = find_quote(content, item["evidence_quote"])
        if not located:
            continue
        start, end = located
        seen.add(key)
        resolved.append((from_id, to_id, item["label"], content[start:end][:300]))

    with db.transaction() as conn:
        # 重跑本章分析时只替换本章产出的关系，其他章节的历史保留
        conn.execute("DELETE FROM relations WHERE source_chapter_id = ?", (chapter_id,))
        created_at = now_iso()
        for from_id, to_id, label, excerpt in resolved:
            conn.execute(
                """INSERT INTO relations(book_id, from_character_id, to_character_id, label,
                                         description, valid_from_chapter, source_chapter_id,
                                         source_excerpt, created_at)
                   VALUES(?,?,?,?,?,?,?,?,?)""",
                (
                    book_id,
                    from_id,
                    to_id,
                    label,
                    "",
                    chapter_no,
                    chapter_id,
                    excerpt,
                    created_at,
                ),
            )
    return len(resolved)


async def _check_consistency(
    chapter: dict[str, Any], content: str, chapter_no: int
) -> list[dict[str, Any]]:
    book_id = int(chapter["book_id"])
    facts = knowledge.fact_context(book_id, chapter_no, int(chapter["id"]))
    settings_rows = db.query_all("SELECT * FROM settings WHERE book_id = ? ORDER BY id", (book_id,))
    foreshadows = db.query_all(
        "SELECT * FROM foreshadowings WHERE book_id = ? AND status IN ('planted','advancing') ORDER BY id",
        (book_id,),
    )
    chapters = db.query_all(
        "SELECT id, title, sort_order FROM chapters WHERE book_id = ? ORDER BY sort_order, id",
        (book_id,),
    )
    characters = db.query_all("SELECT * FROM characters WHERE book_id = ? ORDER BY id", (book_id,))

    lines: list[str] = [
        f"【当前章节】第{chapter_no}章《{chapter['title']}》 chapter_id={chapter['id']}",
        "【章节全文】",
    ]
    limit = 12000
    lines.append(content[:limit] + ("\n（章节过长，其余内容已省略）" if len(content) > limit else ""))

    lines.append("【已知人物】")
    if characters:
        for row in characters:
            aliases = [str(a) for a in loads_list(row["aliases"])]
            desc = (row["description"] or "").strip()
            suffix = f"（别名：{'、'.join(aliases)}）" if aliases else ""
            suffix += f"：{desc}" if desc else ""
            lines.append(f"- {row['name']}{suffix}")
    else:
        lines.append("- （无）")

    lines.append("【当前有效事实（来自既有章节）】")
    if facts:
        for fact in facts:
            subject_name = (
                fact["character_name"]
                if fact["subject_type"] == "character"
                else fact["setting_name"]
            ) or "未知"
            source = ""
            if fact["source_chapter_id"]:
                source = (
                    f"（源自第{fact['source_order']}章《{fact['source_title']}》，"
                    f"chapter_id={fact['source_chapter_id']}，"
                    f"原文：『{(fact['source_excerpt'] or '').strip()[:120]}』）"
                )
            lines.append(
                f"- [{fact['subject_type']}：{subject_name}] {fact['attribute']} = {fact['value']}{source}"
            )
    else:
        lines.append("- （无）")

    lines.append("【设定】")
    if settings_rows:
        for row in settings_rows:
            keys = [str(k) for k in loads_list(row["keys"])]
            key_text = f"（触发词：{'、'.join(keys)}）" if keys else ""
            lines.append(f"- {row['name']}（{row['type']}）{key_text}：{(row['content'] or '').strip()}")
    else:
        lines.append("- （无）")

    lines.append("【进行中的伏笔】")
    if foreshadows:
        for row in foreshadows:
            lines.append(
                f"- {row['title']}：{(row['description'] or '').strip()}"
                f"（状态：{row['status']}；预期回收：{(row['expected_payoff'] or '').strip()}）"
            )
    else:
        lines.append("- （无）")

    lines.append("【资源账本（本章分析后余额）】")
    ledger = resources.ledger_lines(book_id, chapter_no)
    lines.extend(ledger or ["- （无）"])

    lines.append("【章节列表（evidence.chapter_id 只能引用以下值）】")
    for row in chapters:
        lines.append(f"- chapter_id={row['id']} 第{row['sort_order']}章《{row['title']}》")

    lines.append("请输出 JSON 校对结果。")
    data = await llm.complete_json(CHECK_SYSTEM, "\n".join(lines))
    valid_chapter_ids = {int(row["id"]) for row in chapters}
    return _normalize_issues(data, content, valid_chapter_ids)


def _normalize_issues(
    data: dict[str, Any], content: str, valid_chapter_ids: set[int]
) -> list[dict[str, Any]]:
    raw_issues = data.get("issues")
    if not isinstance(raw_issues, list):
        return []
    issues: list[dict[str, Any]] = []
    for raw in raw_issues:
        if not isinstance(raw, dict):
            continue
        issue_type = _text(raw.get("type"), 40)
        if issue_type not in plugin_registry.issue_types():
            continue
        severity = _text(raw.get("severity"), 20)
        if severity not in SEVERITIES:
            severity = "warning"
        message = _text(raw.get("message"), 500)
        if not message:
            continue
        quote = _text(raw.get("quote"), 500)
        located = find_quote(content, quote)
        if not located:
            # 引文无法在原文落地：视为不可验证/疑似编造，直接丢弃
            continue
        start, end = located
        evidence: list[dict[str, Any]] = []
        raw_evidence = raw.get("evidence")
        if isinstance(raw_evidence, list):
            for item in raw_evidence:
                if not isinstance(item, dict):
                    continue
                try:
                    chapter_id = int(item.get("chapter_id"))
                except (TypeError, ValueError):
                    continue
                if chapter_id not in valid_chapter_ids:
                    continue
                quote_text = _text(item.get("quote"), 300)
                if not quote_text:
                    continue
                evidence.append(
                    {
                        "chapter_id": chapter_id,
                        "quote": quote_text,
                        "note": _text(item.get("note"), 200),
                    }
                )
        issues.append(
            {
                "type": issue_type,
                "severity": severity,
                "start_offset": start,
                "end_offset": end,
                "excerpt": content[start:end][:300],
                "message": message,
                "evidence": evidence,
            }
        )
    return issues


def _foreshadow_issues(content: str, candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    for candidate in candidates:
        located = find_quote(content, candidate["quote"])
        if not located:
            continue
        start, end = located
        reason = candidate["reason"] or "建议作者确认"
        issues.append(
            {
                "type": "foreshadow_suggestion",
                "severity": "info",
                "start_offset": start,
                "end_offset": end,
                "excerpt": content[start:end][:300],
                "message": f"疑似伏笔：{reason}"[:500],
                "evidence": [],
            }
        )
    return issues


def _repetition_issues(content: str) -> list[dict[str, Any]]:
    return [
        {
            "type": "repetition",
            "severity": "info",
            "start_offset": item["start"],
            "end_offset": item["end"],
            "excerpt": item["excerpt"],
            "message": item["message"],
            "evidence": [],
        }
        for item in detect_repetitions(content)
    ]


def _save_issues(chapter_id: int, issues: list[dict[str, Any]]) -> int:
    """先删该章旧的 open 条目（作者已处理的不动），再写入新结果。"""
    created_at = now_iso()
    saved = 0
    seen: set[tuple] = set()
    with db.transaction() as conn:
        conn.execute("DELETE FROM issues WHERE chapter_id = ? AND status = 'open'", (chapter_id,))
        for issue in issues:
            key = (issue["type"], issue["message"], issue["start_offset"])
            if key in seen:
                continue
            seen.add(key)
            conn.execute(
                """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                                      excerpt, message, evidence, status, created_at)
                   VALUES(?,?,?,?,?,?,?,?, 'open', ?)""",
                (
                    chapter_id,
                    issue["type"],
                    issue["severity"],
                    issue["start_offset"],
                    issue["end_offset"],
                    issue["excerpt"],
                    issue["message"],
                    json.dumps(issue["evidence"], ensure_ascii=False),
                    created_at,
                ),
            )
            saved += 1
    return saved


def _issue_from_draft(draft: IssueDraft, content: str) -> dict[str, Any] | None:
    """核心统一校验：类型已注册、偏移裁剪、空摘录丢弃。"""
    issue_type = str(draft.type or "").strip()
    if issue_type not in plugin_registry.issue_types():
        return None
    length = len(content)
    start = max(0, min(int(draft.start_offset), length))
    end = max(start, min(int(draft.end_offset), length))
    excerpt = str(draft.excerpt or content[start:end]).strip()
    if not excerpt:
        return None
    severity = str(draft.severity or "info")
    if severity not in SEVERITIES:
        severity = "info"
    return {
        "type": issue_type,
        "severity": severity,
        "start_offset": start,
        "end_offset": end,
        "excerpt": excerpt,
        "message": str(draft.message or ""),
        "evidence": list(draft.evidence or []),
    }


async def _consistency_hook(context: AnalysisContext) -> list[dict[str, Any]]:
    return await _check_consistency(context.chapter, context.content, context.chapter_no)


def _foreshadow_hook(context: AnalysisContext) -> list[dict[str, Any]]:
    return _foreshadow_issues(context.content, context.extraction["foreshadow_candidates"])


def _repetition_hook(context: AnalysisContext) -> list[dict[str, Any]]:
    return _repetition_issues(context.content)


def _resource_hook(context: AnalysisContext) -> list[dict[str, Any]]:
    drafts: list[dict[str, Any]] = []
    for item in resources.chapter_resource_issues(
        context.book_id,
        int(context.chapter["id"]),
        context.chapter_no,
        context.content,
    ):
        located = find_quote(context.content, item["quote"])
        if not located:
            continue
        start, end = located
        drafts.append(
            {
                "type": "resource",
                "severity": item["severity"],
                "start_offset": start,
                "end_offset": end,
                "excerpt": context.content[start:end][:300],
                "message": item["message"],
                "evidence": [],
            }
        )
    return drafts


for _issue_type in sorted(ISSUE_TYPES):
    plugin_registry.add_issue_type(IssueTypeSpec(id=_issue_type), plugin_id="core")

plugin_registry.add_hook(
    ANALYSIS_CHECK,
    _consistency_hook,
    plugin_id="core",
    hook_id="consistency",
    priority=10,
)
plugin_registry.add_hook(
    ANALYSIS_CHECK,
    _resource_hook,
    plugin_id="core",
    hook_id="resources",
    priority=15,
)
plugin_registry.add_hook(
    ANALYSIS_CHECK,
    _foreshadow_hook,
    plugin_id="core",
    hook_id="foreshadow",
    priority=20,
)
plugin_registry.add_hook(
    ANALYSIS_CHECK,
    _repetition_hook,
    plugin_id="core",
    hook_id="repetition",
    priority=30,
)
