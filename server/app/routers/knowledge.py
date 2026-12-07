from __future__ import annotations

import json
from difflib import SequenceMatcher
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Response

from .. import db, llm
from ..schemas import (
    CharacterPatch,
    FactCreate,
    FactPatch,
    ForeshadowCreate,
    ForeshadowPatch,
    SettingCreate,
    SettingOrganizeRequest,
    SettingPatch,
)
from ..serializers import (
    character_out,
    dumps_list,
    fact_out,
    foreshadow_out,
    loads_list,
    relation_out,
    setting_out,
    timeline_event_out,
)
from ..services.settings import organize_settings
from ..utils import now_iso

router = APIRouter(tags=["knowledge"])

LLM_NOT_CONFIGURED_MESSAGE = (
    "尚未配置模型服务，请在 server/config.yaml 填写 base_url / api_key / model"
)

FORESHADOW_STATUSES = {"planted", "advancing", "paid_off", "abandoned"}


def _get_book(book_id: int) -> dict:
    book = db.query_one("SELECT * FROM books WHERE id = ?", (book_id,))
    if not book:
        raise HTTPException(status_code=404, detail="书籍不存在")
    return book


def _get_character(character_id: int) -> dict:
    row = db.query_one("SELECT * FROM characters WHERE id = ?", (character_id,))
    if not row:
        raise HTTPException(status_code=404, detail="人物不存在")
    return row


def _get_foreshadow(foreshadow_id: int) -> dict:
    row = db.query_one("SELECT * FROM foreshadowings WHERE id = ?", (foreshadow_id,))
    if not row:
        raise HTTPException(status_code=404, detail="伏笔不存在")
    return row


def _get_fact(fact_id: int) -> dict:
    row = db.query_one("SELECT * FROM facts WHERE id = ?", (fact_id,))
    if not row:
        raise HTTPException(status_code=404, detail="事实不存在")
    return row


def _get_setting(setting_id: int) -> dict:
    row = db.query_one("SELECT * FROM settings WHERE id = ?", (setting_id,))
    if not row:
        raise HTTPException(status_code=404, detail="设定不存在")
    return row


def _fact_book_id(fact: dict) -> int:
    if fact["subject_type"] == "character":
        row = db.query_one(
            "SELECT book_id FROM characters WHERE id = ?", (fact["subject_id"],)
        )
    else:
        row = db.query_one(
            "SELECT book_id FROM settings WHERE id = ?", (fact["subject_id"],)
        )
    if not row:
        raise HTTPException(status_code=404, detail="事实关联的主体不存在")
    return int(row["book_id"])


def _validate_fact_range(book_id: int, from_chapter: int, to_chapter: int | None) -> None:
    if to_chapter is not None and to_chapter < from_chapter:
        raise HTTPException(status_code=400, detail="valid_to_chapter 不能小于 valid_from_chapter")
    for value in (from_chapter, to_chapter):
        if value is None:
            continue
        exists = db.query_one(
            "SELECT id FROM chapters WHERE book_id = ? AND sort_order = ?",
            (book_id, value),
        )
        if not exists:
            raise HTTPException(
                status_code=400, detail=f"章节序号 {value} 不属于本书"
            )


def _ensure_fact_no_overlap(
    fact: dict, from_chapter: int, to_chapter: int | None
) -> None:
    rows = db.query_all(
        """SELECT id, attribute, value, valid_from_chapter, valid_to_chapter
           FROM facts
           WHERE subject_type = ? AND subject_id = ? AND attribute = ? AND id <> ?
           ORDER BY valid_from_chapter, id""",
        (fact["subject_type"], fact["subject_id"], fact["attribute"], fact["id"]),
    )
    conflicts = [
        row
        for row in rows
        if (to_chapter is None or int(row["valid_from_chapter"]) <= to_chapter)
        and (row["valid_to_chapter"] is None or from_chapter <= int(row["valid_to_chapter"]))
    ]
    if conflicts:
        parts = []
        for row in conflicts:
            end = row["valid_to_chapter"]
            span = (
                f"第{row['valid_from_chapter']}章至今"
                if end is None
                else f"第{row['valid_from_chapter']}-{end}章"
            )
            parts.append(
                f"id={row['id']}（{row['attribute']}={row['value']}，{span}）"
            )
        raise HTTPException(
            status_code=409, detail="事实时间区间重叠：" + "；".join(parts)
        )


@router.get("/books/{book_id}/characters")
def list_characters(book_id: int) -> list[dict]:
    _get_book(book_id)
    rows = db.query_all("SELECT * FROM characters WHERE book_id = ? ORDER BY id", (book_id,))
    return [character_out(row) for row in rows]


@router.get("/books/{book_id}/relations")
def list_relations(book_id: int) -> list[dict]:
    _get_book(book_id)
    return _latest_relations(book_id)


def _latest_relations(book_id: int) -> list[dict]:
    """同一 (from,to,label) 只返回最新一条，历史行仍保留在库中。"""
    rows = db.query_all(
        """SELECT r.*, cf.name AS from_name, ct.name AS to_name
           FROM relations r
           JOIN characters cf ON cf.id = r.from_character_id
           JOIN characters ct ON ct.id = r.to_character_id
           WHERE r.book_id = ?
           ORDER BY r.valid_from_chapter DESC, r.id DESC""",
        (book_id,),
    )
    latest: dict[tuple[int, int, str], dict] = {}
    for row in rows:
        key = (int(row["from_character_id"]), int(row["to_character_id"]), row["label"])
        if key not in latest:
            latest[key] = relation_out(row)
    return list(latest.values())


@router.get("/characters/{character_id}")
def get_character(character_id: int) -> dict:
    character = _get_character(character_id)
    facts = db.query_all(
        """SELECT * FROM facts WHERE subject_type = 'character' AND subject_id = ?
           ORDER BY valid_from_chapter DESC, id DESC""",
        (character_id,),
    )
    data = character_out(character)
    data["facts"] = [fact_out(row) for row in facts]
    data["appearances"] = _character_appearances(character)
    data["relations"] = [
        item
        for item in _latest_relations(character["book_id"])
        if item["from_character_id"] == character_id or item["to_character_id"] == character_id
    ]
    return data


def _character_appearances(character: dict) -> list[dict]:
    names = [character["name"]] + [str(a) for a in loads_list(character["aliases"])]
    names = [name for name in names if name]
    fact_chapter_ids = {
        int(row["source_chapter_id"])
        for row in db.query_all(
            """SELECT DISTINCT source_chapter_id FROM facts
               WHERE subject_type = 'character' AND subject_id = ?
                 AND source_chapter_id IS NOT NULL""",
            (character["id"],),
        )
    }
    chapters = db.query_all(
        "SELECT id, title, sort_order, content FROM chapters WHERE book_id = ? ORDER BY sort_order, id",
        (character["book_id"],),
    )
    appearances: list[dict] = []
    for chapter in chapters:
        content = chapter["content"] or ""
        mentioned = any(name in content for name in names)
        if mentioned or int(chapter["id"]) in fact_chapter_ids:
            appearances.append(
                {
                    "chapter_id": chapter["id"],
                    "title": chapter["title"],
                    "sort_order": chapter["sort_order"],
                }
            )
    return appearances


@router.get("/characters/{character_id}/facts")
def list_character_facts(
    character_id: int,
    as_of_chapter: int | None = Query(default=None, ge=0),
) -> list[dict]:
    _get_character(character_id)
    if as_of_chapter is None:
        rows = db.query_all(
            """SELECT * FROM facts WHERE subject_type = 'character' AND subject_id = ?
               ORDER BY valid_from_chapter DESC, id DESC""",
            (character_id,),
        )
    else:
        rows = db.query_all(
            """SELECT * FROM facts
               WHERE subject_type = 'character' AND subject_id = ?
                 AND valid_from_chapter <= ?
                 AND (valid_to_chapter IS NULL OR valid_to_chapter >= ?)
               ORDER BY valid_from_chapter DESC, id DESC""",
            (character_id, as_of_chapter, as_of_chapter),
        )
    return [fact_out(row) for row in rows]


@router.patch("/characters/{character_id}")
def patch_character(character_id: int, payload: CharacterPatch) -> dict:
    _get_character(character_id)
    updates: dict[str, Any] = {}
    if payload.name is not None:
        name = payload.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="人物名称不能为空")
        updates["name"] = name
    if payload.aliases is not None:
        aliases = [alias.strip() for alias in payload.aliases if alias.strip()]
        updates["aliases"] = dumps_list(aliases)
    if payload.description is not None:
        updates["description"] = payload.description
    if updates:
        updates["updated_at"] = now_iso()
        assignments = ", ".join(f"{key} = ?" for key in updates)
        db.execute(
            f"UPDATE characters SET {assignments} WHERE id = ?",
            tuple(updates.values()) + (character_id,),
        )
    return character_out(_get_character(character_id))


@router.post("/characters/{character_id}/facts")
def create_character_fact(character_id: int, payload: FactCreate) -> dict:
    character = _get_character(character_id)
    attribute = payload.attribute.strip()
    value = payload.value.strip()
    if not attribute or not value:
        raise HTTPException(status_code=400, detail="事实的 attribute/value 不能为空")
    if payload.valid_to_chapter is not None and payload.valid_to_chapter < payload.valid_from_chapter:
        raise HTTPException(status_code=400, detail="valid_to_chapter 不能小于 valid_from_chapter")
    fact_id = db.execute(
        """INSERT INTO facts(subject_type, subject_id, attribute, value,
                              valid_from_chapter, valid_to_chapter,
                              source_chapter_id, source_excerpt, created_at)
           VALUES('character', ?, ?, ?, ?, ?, NULL, '', ?)""",
        (
            character["id"],
            attribute,
            value,
            payload.valid_from_chapter,
            payload.valid_to_chapter,
            now_iso(),
        ),
    )
    return fact_out(db.query_one("SELECT * FROM facts WHERE id = ?", (fact_id,)))


@router.patch("/facts/{fact_id}")
def patch_fact(fact_id: int, payload: FactPatch) -> dict:
    fact = _get_fact(fact_id)
    data = payload.model_dump(exclude_unset=True)
    if "value" in data:
        value = (data["value"] or "").strip()
        if not value:
            raise HTTPException(status_code=400, detail="事实的 value 不能为空")
        data["value"] = value

    from_chapter = data.get("valid_from_chapter", fact["valid_from_chapter"])
    if from_chapter is None:
        raise HTTPException(status_code=400, detail="valid_from_chapter 不能为空")
    to_chapter = (
        data["valid_to_chapter"]
        if "valid_to_chapter" in data
        else fact["valid_to_chapter"]
    )
    book_id = _fact_book_id(fact)
    _validate_fact_range(book_id, int(from_chapter), to_chapter)
    range_changed = (
        "valid_from_chapter" in data or "valid_to_chapter" in data
    )
    if range_changed:
        _ensure_fact_no_overlap(fact, int(from_chapter), to_chapter)

    if data:
        assignments = ", ".join(f"{key} = ?" for key in data)
        db.execute(
            f"UPDATE facts SET {assignments} WHERE id = ?",
            tuple(data.values()) + (fact_id,),
        )
    return fact_out(_get_fact(fact_id))


@router.delete("/facts/{fact_id}", status_code=204)
def delete_fact(fact_id: int) -> Response:
    _get_fact(fact_id)
    db.execute("DELETE FROM facts WHERE id = ?", (fact_id,))
    return Response(status_code=204)


@router.get("/books/{book_id}/settings")
def list_settings(book_id: int) -> list[dict]:
    _get_book(book_id)
    rows = db.query_all("SELECT * FROM settings WHERE book_id = ? ORDER BY id", (book_id,))
    return [setting_out(row) for row in rows]


@router.post("/books/{book_id}/settings")
def create_setting(book_id: int, payload: SettingCreate) -> dict:
    _get_book(book_id)
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="设定名称不能为空")
    keys = [key.strip() for key in payload.keys if key.strip()]
    setting_id = db.execute(
        "INSERT INTO settings(book_id, name, type, keys, content, updated_at) VALUES(?,?,?,?,?,?)",
        (
            book_id,
            name,
            payload.type,
            json.dumps(keys, ensure_ascii=False),
            payload.content,
            now_iso(),
        ),
    )
    return setting_out(db.query_one("SELECT * FROM settings WHERE id = ?", (setting_id,)))


@router.post("/books/{book_id}/settings/organize")
async def organize_book_settings(book_id: int, payload: SettingOrganizeRequest) -> dict:
    """把自由书写的设定草稿整理成分类条目；只返回候选，不直接落库。"""
    _get_book(book_id)
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="设定草稿不能为空")
    if not llm.is_configured():
        raise HTTPException(status_code=400, detail=LLM_NOT_CONFIGURED_MESSAGE)
    try:
        items = await organize_settings(text)
    except llm.LLMError as exc:
        raise HTTPException(status_code=502, detail=f"整理设定失败：{exc}") from exc
    return {"items": items}


@router.patch("/settings/{setting_id}")
def patch_setting(setting_id: int, payload: SettingPatch) -> dict:
    _get_setting(setting_id)
    data = payload.model_dump(exclude_unset=True)
    if "name" in data:
        name = (data["name"] or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="设定名称不能为空")
        data["name"] = name
    if "keys" in data:
        keys = [key.strip() for key in (data["keys"] or []) if key.strip()]
        data["keys"] = json.dumps(keys, ensure_ascii=False)
    if data:
        data["updated_at"] = now_iso()
        assignments = ", ".join(f"{key} = ?" for key in data)
        db.execute(
            f"UPDATE settings SET {assignments} WHERE id = ?",
            tuple(data.values()) + (setting_id,),
        )
    return setting_out(_get_setting(setting_id))


@router.delete("/settings/{setting_id}", status_code=204)
def delete_setting(setting_id: int) -> Response:
    _get_setting(setting_id)
    db.execute("DELETE FROM settings WHERE id = ?", (setting_id,))
    return Response(status_code=204)


@router.get("/books/{book_id}/foreshadowings")
def list_foreshadowings(
    book_id: int,
    status_filter: str | None = Query(default=None, alias="status"),
) -> list[dict]:
    _get_book(book_id)
    params: list[Any] = [book_id]
    sql = "SELECT * FROM foreshadowings WHERE book_id = ?"
    if status_filter is not None:
        if status_filter not in FORESHADOW_STATUSES:
            raise HTTPException(status_code=400, detail="status 不合法")
        sql += " AND status = ?"
        params.append(status_filter)
    sql += " ORDER BY id DESC"
    return [foreshadow_out(row) for row in db.query_all(sql, tuple(params))]


@router.post("/books/{book_id}/foreshadowings")
def create_foreshadowing(book_id: int, payload: ForeshadowCreate) -> dict:
    _get_book(book_id)
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="伏笔标题不能为空")
    timestamp = now_iso()
    foreshadow_id = db.execute(
        """INSERT INTO foreshadowings(book_id, title, description, planted_chapter_id,
                                      planted_excerpt, expected_payoff, progress_notes,
                                      status, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?)""",
        (
            book_id,
            title,
            payload.description,
            payload.planted_chapter_id,
            payload.planted_excerpt,
            payload.expected_payoff,
            payload.progress_notes,
            payload.status,
            timestamp,
            timestamp,
        ),
    )
    return foreshadow_out(
        db.query_one("SELECT * FROM foreshadowings WHERE id = ?", (foreshadow_id,))
    )


@router.patch("/foreshadowings/{foreshadow_id}")
def patch_foreshadowing(foreshadow_id: int, payload: ForeshadowPatch) -> dict:
    _get_foreshadow(foreshadow_id)
    updates: dict[str, Any] = {}
    for field in (
        "title",
        "description",
        "planted_chapter_id",
        "planted_excerpt",
        "expected_payoff",
        "progress_notes",
        "status",
    ):
        value = getattr(payload, field)
        if value is not None:
            updates[field] = value
    if "title" in updates and not str(updates["title"]).strip():
        raise HTTPException(status_code=400, detail="伏笔标题不能为空")
    if updates:
        updates["updated_at"] = now_iso()
        assignments = ", ".join(f"{key} = ?" for key in updates)
        db.execute(
            f"UPDATE foreshadowings SET {assignments} WHERE id = ?",
            tuple(updates.values()) + (foreshadow_id,),
        )
    return foreshadow_out(_get_foreshadow(foreshadow_id))


@router.get("/books/{book_id}/timeline")
def get_timeline(book_id: int) -> list[dict]:
    _get_book(book_id)
    rows = db.query_all(
        """SELECT e.*, ch.title AS chapter_title, ch.sort_order AS chapter_order
           FROM timeline_events e
           LEFT JOIN chapters ch ON ch.id = e.chapter_id
           WHERE e.book_id = ?
           ORDER BY COALESCE(ch.sort_order, 0), e.chapter_id, e.sort_key, e.id""",
        (book_id,),
    )
    groups: dict[int, dict] = {}
    order: list[int] = []
    for row in rows:
        chapter_id = int(row["chapter_id"])
        if chapter_id not in groups:
            groups[chapter_id] = {
                "chapter_id": chapter_id,
                "chapter_title": row["chapter_title"] or "",
                "sort_order": row["chapter_order"] or 0,
                "events": [],
            }
            order.append(chapter_id)
        groups[chapter_id]["events"].append(timeline_event_out(row))

    issues_by_chapter = _open_timeline_issues(order)
    for chapter_id in order:
        _link_issues_to_events(groups[chapter_id]["events"], issues_by_chapter.get(chapter_id, []))
    return [groups[chapter_id] for chapter_id in order]


def _normalize_text(value: Any) -> str:
    return "".join(str(value or "").split())


ISSUE_EVENT_SIMILARITY_THRESHOLD = 0.6
EVIDENCE_CONTAINMENT_SCORE = 0.95


def _similarity(left: str, right: str) -> float:
    return SequenceMatcher(None, left, right).ratio()


def _event_score(quote: str, event: dict) -> float:
    """优先用事件自带的原文 evidence_quote 与 issue 摘录比对，description 作兜底。"""
    evidence = _normalize_text(event.get("evidence_quote"))
    if evidence:
        if evidence == quote:
            return 1.0
        if len(evidence) >= 4 and (evidence in quote or quote in evidence):
            return EVIDENCE_CONTAINMENT_SCORE
        evidence_score = _similarity(evidence, quote)
        if evidence_score >= ISSUE_EVENT_SIMILARITY_THRESHOLD:
            return evidence_score
    description = _normalize_text(event.get("description"))
    return _similarity(description, quote) if description else 0.0


def _open_timeline_issues(chapter_ids: list[int]) -> dict[int, list[dict]]:
    if not chapter_ids:
        return {}
    placeholders = ",".join("?" for _ in chapter_ids)
    rows = db.query_all(
        f"""SELECT id, chapter_id, excerpt FROM issues
            WHERE status = 'open' AND type = 'timeline'
              AND chapter_id IN ({placeholders})""",
        tuple(chapter_ids),
    )
    grouped: dict[int, list[dict]] = {}
    for row in rows:
        grouped.setdefault(int(row["chapter_id"]), []).append(row)
    return grouped


def _link_issues_to_events(events: list[dict], issues: list[dict]) -> None:
    """用 difflib 相似度找唯一最佳事件；低于阈值或存在并列最佳时留空，避免硬关联。"""
    candidates: list[tuple[int, float, int]] = []
    for issue in issues:
        quote = _normalize_text(issue.get("excerpt"))
        if not quote:
            continue
        scored = [
            (_event_score(quote, event), index)
            for index, event in enumerate(events)
            if _normalize_text(event.get("description")) or _normalize_text(event.get("evidence_quote"))
        ]
        if not scored:
            continue
        best_score, best_index = max(scored, key=lambda item: item[0])
        if best_score < ISSUE_EVENT_SIMILARITY_THRESHOLD:
            continue
        if sum(1 for score, _ in scored if score == best_score) != 1:
            continue
        candidates.append((best_index, best_score, int(issue["id"])))

    scores_by_event: dict[int, list[float]] = {}
    for event_index, score, _ in candidates:
        scores_by_event.setdefault(event_index, []).append(score)
    for event_index, score, issue_id in candidates:
        if len(scores_by_event.get(event_index, [])) == 1:
            events[event_index]["issue_id"] = issue_id
