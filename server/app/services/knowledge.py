from __future__ import annotations

import json
from typing import Any

from .. import db
from ..serializers import loads_list
from ..utils import now_iso


def find_character(book_id: int, name: str) -> dict[str, Any] | None:
    target = (name or "").strip()
    if not target:
        return None
    for row in db.query_all("SELECT * FROM characters WHERE book_id = ? ORDER BY id", (book_id,)):
        names = [row["name"]] + [str(a) for a in loads_list(row["aliases"])]
        if target in names:
            return row
    return None


def ensure_character(
    book_id: int, name: str, aliases: list[str] | None = None
) -> tuple[dict[str, Any] | None, bool]:
    """按名称/别名找人物卡；不存在则新建。返回 (人物行, 是否新建)。"""
    name = (name or "").strip()
    aliases = [a.strip() for a in (aliases or []) if isinstance(a, str) and a.strip()]
    if not name:
        return None, False
    existing = find_character(book_id, name)
    if existing:
        current = [str(a) for a in loads_list(existing["aliases"])]
        merged = list(current)
        for alias in aliases:
            if alias != existing["name"] and alias != name and alias not in merged:
                merged.append(alias)
        if merged != current:
            db.execute(
                "UPDATE characters SET aliases = ?, updated_at = ? WHERE id = ?",
                (json.dumps(merged, ensure_ascii=False), now_iso(), existing["id"]),
            )
            existing = db.query_one("SELECT * FROM characters WHERE id = ?", (existing["id"],))
        return existing, False
    character_id = db.execute(
        "INSERT INTO characters(book_id, name, aliases, description, updated_at) VALUES(?,?,?,?,?)",
        (book_id, name, json.dumps(aliases, ensure_ascii=False), "", now_iso()),
    )
    return db.query_one("SELECT * FROM characters WHERE id = ?", (character_id,)), True


def find_setting(book_id: int, subject: str) -> dict[str, Any] | None:
    target = (subject or "").strip()
    if not target:
        return None
    for row in db.query_all("SELECT * FROM settings WHERE book_id = ? ORDER BY id", (book_id,)):
        keys = [str(k) for k in loads_list(row["keys"])]
        if target == (row["name"] or "") or target in keys:
            return row
    return None


def write_fact(
    *,
    subject_type: str,
    subject_id: int,
    attribute: str,
    value: str,
    chapter_no: int,
    source_chapter_id: int | None,
    source_excerpt: str,
) -> tuple[dict[str, Any] | None, bool]:
    """Progressions 式写入：闭合旧事实，绝不覆盖历史。返回 (事实行, 是否新建)。

    valid_to_chapter 为“最后一个仍然有效的章节”（含），由新事实的章节号 - 1 得到；
    快照查询（as_of_chapter）按同一语义使用包含边界。
    """
    attribute = (attribute or "").strip()
    value = (value or "").strip()
    if not attribute or not value:
        return None, False
    excerpt = (source_excerpt or "").strip()[:500]
    with db.transaction() as conn:
        current = conn.execute(
            """SELECT * FROM facts
               WHERE subject_type = ? AND subject_id = ? AND attribute = ?
                 AND valid_from_chapter <= ?
                 AND (valid_to_chapter IS NULL OR valid_to_chapter >= ?)
               ORDER BY valid_from_chapter DESC, id DESC""",
            (subject_type, subject_id, attribute, chapter_no, chapter_no),
        ).fetchall()
        for row in current:
            if (row["value"] or "").strip() == value:
                return dict(row), False
        for row in current:
            if row["valid_from_chapter"] == chapter_no and row["source_chapter_id"] == source_chapter_id:
                # 同一章的重复分析：替换本次分析产生的事实
                conn.execute("DELETE FROM facts WHERE id = ?", (row["id"],))
                continue
            close_to = max(chapter_no - 1, int(row["valid_from_chapter"]))
            if row["valid_to_chapter"] is None or row["valid_to_chapter"] > close_to:
                conn.execute(
                    "UPDATE facts SET valid_to_chapter = ? WHERE id = ?", (close_to, row["id"])
                )
        cursor = conn.execute(
            """INSERT INTO facts(subject_type, subject_id, attribute, value,
                                  valid_from_chapter, valid_to_chapter,
                                  source_chapter_id, source_excerpt, created_at)
               VALUES(?,?,?,?,?,NULL,?,?,?)""",
            (subject_type, subject_id, attribute, value, chapter_no, source_chapter_id, excerpt, now_iso()),
        )
        new_row = conn.execute("SELECT * FROM facts WHERE id = ?", (cursor.lastrowid,)).fetchone()
        return dict(new_row), True


def fact_context(book_id: int, chapter_no: int, exclude_chapter_id: int | None) -> list[dict[str, Any]]:
    """取一致性检查所需的事实：当前章有效 + 上一章仍有效（即将被本章更新）的事实。

    后者必须在场，否则“第3章死亡、第5章复活”这类冲突在写完本章事实后就查不到了。
    """
    previous = chapter_no - 1 if chapter_no > 0 else chapter_no
    return db.query_all(
        """SELECT f.*,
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
             AND (f.source_chapter_id IS NULL OR f.source_chapter_id != ?)
             AND (ca.book_id = ? OR se.book_id = ?)
           ORDER BY f.valid_from_chapter DESC, f.id DESC""",
        (chapter_no, previous, exclude_chapter_id or -1, book_id, book_id),
    )
