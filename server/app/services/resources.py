from __future__ import annotations

from typing import Any

from .. import db
from ..serializers import loads_list
from ..text import find_quote
from ..utils import now_iso


def _holder_matches(book_id: int, holder: str) -> list[tuple[str, int]]:
    target = (holder or "").strip()
    if not target:
        return []
    matches: list[tuple[str, int]] = []
    for row in db.query_all(
        "SELECT id, name, aliases FROM characters WHERE book_id = ? ORDER BY id",
        (book_id,),
    ):
        names = [str(row["name"])] + [str(alias) for alias in loads_list(row["aliases"])]
        if target in names:
            matches.append(("character", int(row["id"])))
    for row in db.query_all(
        "SELECT id, name FROM settings WHERE book_id = ? ORDER BY id", (book_id,)
    ):
        if target == str(row["name"] or ""):
            matches.append(("setting", int(row["id"])))
    return matches


def resolve_resources(
    book_id: int,
    content: str,
    raw_resources: list[dict[str, Any]],
    *,
    chapter_no: int,
    chapter_id: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """校验并规范化资源流水：持有者必须唯一匹配、引文必须落地。"""
    resolved: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    seen: set[tuple] = set()
    for raw in raw_resources:
        holder = str(raw.get("holder") or "").strip()
        item = str(raw.get("item") or "").strip()
        if not holder or not item:
            warnings.append({"holder": holder, "item": item, "reason": "持有者或物品为空"})
            continue
        matches = _holder_matches(book_id, holder)
        if len(matches) != 1:
            warnings.append(
                {
                    "holder": holder,
                    "item": item,
                    "reason": "持有者无法唯一匹配已有人物/设定",
                }
            )
            continue
        holder_type, holder_id = matches[0]
        located = find_quote(content, str(raw.get("evidence_quote") or ""))
        if not located:
            warnings.append(
                {"holder": holder, "item": item, "reason": "evidence_quote 无法在原文落地"}
            )
            continue
        start, end = located
        evidence = content[start:end][:300]
        try:
            delta = float(raw.get("delta"))
        except (TypeError, ValueError):
            warnings.append({"holder": holder, "item": item, "reason": "delta 不是数字"})
            continue
        if delta != delta or delta in (float("inf"), float("-inf")) or delta == 0:
            warnings.append({"holder": holder, "item": item, "reason": "delta 必须为非零有限数值"})
            continue
        unit = str(raw.get("unit") or "").strip()[:20]
        reason = str(raw.get("reason") or "").strip()[:200]
        key = (holder_type, holder_id, item, delta, unit, reason, evidence)
        if key in seen:
            continue
        seen.add(key)
        resolved.append(
            {
                "book_id": book_id,
                "chapter_id": chapter_id,
                "chapter_no": chapter_no,
                "holder_type": holder_type,
                "holder_id": holder_id,
                "holder_name": holder,
                "item": item[:100],
                "delta": delta,
                "unit": unit,
                "reason": reason,
                "evidence_quote": evidence,
            }
        )
    return resolved, warnings


def replace_chapter_resources(chapter_id: int, entries: list[dict[str, Any]]) -> int:
    """重跑本章时只替换本章产出的流水，其他章节不动。"""
    with db.transaction() as conn:
        conn.execute("DELETE FROM resource_entries WHERE chapter_id = ?", (chapter_id,))
        created_at = now_iso()
        for entry in entries:
            conn.execute(
                """INSERT INTO resource_entries(book_id, chapter_id, holder_type, holder_id,
                                                item, delta, unit, reason, evidence_quote, created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (
                    entry["book_id"],
                    entry["chapter_id"],
                    entry["holder_type"],
                    entry["holder_id"],
                    entry["item"],
                    entry["delta"],
                    entry["unit"],
                    entry["reason"],
                    entry["evidence_quote"],
                    created_at,
                ),
            )
    return len(entries)


def _as_of(book_id: int, as_of_chapter: int | None) -> int:
    if as_of_chapter is not None:
        return as_of_chapter
    row = db.query_one(
        "SELECT COALESCE(MAX(sort_order), 0) AS latest FROM chapters WHERE book_id = ?",
        (book_id,),
    )
    return int(row["latest"])


def aggregate_resources(
    book_id: int,
    as_of_chapter: int | None = None,
    *,
    holder_type: str | None = None,
    holder_id: int | None = None,
) -> list[dict[str, Any]]:
    """按持有者+物品聚合余额与流水（默认截至当前最新章）。"""
    limit = _as_of(book_id, as_of_chapter)
    clauses = ["e.book_id = ?", "ch.sort_order <= ?"]
    params: list[Any] = [book_id, limit]
    if holder_type is not None and holder_id is not None:
        clauses.append("e.holder_type = ? AND e.holder_id = ?")
        params.extend([holder_type, holder_id])
    rows = db.query_all(
        f"""SELECT e.*, ch.sort_order AS chapter_order, ch.title AS chapter_title,
                   ca.name AS character_name, se.name AS setting_name
            FROM resource_entries e
            JOIN chapters ch ON ch.id = e.chapter_id
            LEFT JOIN characters ca ON e.holder_type = 'character' AND ca.id = e.holder_id
            LEFT JOIN settings se ON e.holder_type = 'setting' AND se.id = e.holder_id
            WHERE {' AND '.join(clauses)}
            ORDER BY ch.sort_order, e.id""",
        tuple(params),
    )
    groups: dict[tuple, dict[str, Any]] = {}
    for row in rows:
        key = (row["holder_type"], int(row["holder_id"]), row["item"])
        group = groups.get(key)
        if group is None:
            name = (
                row["character_name"] if row["holder_type"] == "character" else row["setting_name"]
            ) or "未知"
            group = {
                "holder_type": row["holder_type"],
                "holder_id": int(row["holder_id"]),
                "holder_name": name,
                "item": row["item"],
                "unit": "",
                "balance": 0.0,
                "latest_chapter_id": None,
                "latest_chapter_title": "",
                "latest_chapter_sort_order": None,
                "latest_evidence": "",
                "flows": [],
            }
            groups[key] = group
        group["balance"] = round(float(group["balance"]) + float(row["delta"]), 6)
        if row["unit"]:
            group["unit"] = row["unit"]
        group["latest_chapter_id"] = int(row["chapter_id"])
        group["latest_chapter_title"] = row["chapter_title"] or ""
        group["latest_chapter_sort_order"] = int(row["chapter_order"] or 0)
        group["latest_evidence"] = row["evidence_quote"] or ""
        group["flows"].append(
            {
                "id": int(row["id"]),
                "chapter_id": int(row["chapter_id"]),
                "chapter_title": row["chapter_title"] or "",
                "chapter_sort_order": int(row["chapter_order"] or 0),
                "delta": float(row["delta"]),
                "unit": row["unit"] or "",
                "reason": row["reason"] or "",
                "evidence_quote": row["evidence_quote"] or "",
                "created_at": row["created_at"],
            }
        )
    return sorted(groups.values(), key=lambda item: (item["holder_name"], item["item"]))


def ledger_lines(book_id: int, chapter_no: int) -> list[str]:
    lines: list[str] = []
    for item in aggregate_resources(book_id, chapter_no):
        lines.append(
            f"- {item['holder_name']}·{item['item']}：余额 {item['balance']:g}{item['unit']}"
            f"（最近变动：第{item['latest_chapter_sort_order']}章，"
            f"原文：『{item['latest_evidence'][:80]}』）"
        )
    return lines


def chapter_resource_issues(
    book_id: int, chapter_id: int, chapter_no: int, content: str
) -> list[dict[str, Any]]:
    """确定性资源检查：余额为负、物品凭空出现即有消耗。"""
    current = aggregate_resources(book_id, chapter_no)
    previous = {
        (item["holder_type"], item["holder_id"], item["item"]): item
        for item in aggregate_resources(book_id, max(chapter_no - 1, 0))
    }
    current_entries = db.query_all(
        """SELECT * FROM resource_entries WHERE chapter_id = ? ORDER BY id""",
        (chapter_id,),
    )
    evidence_by_group: dict[tuple, str] = {}
    for row in current_entries:
        key = (row["holder_type"], int(row["holder_id"]), row["item"])
        if row["evidence_quote"] and row["delta"] < 0 and key not in evidence_by_group:
            evidence_by_group[key] = row["evidence_quote"]

    issues: list[dict[str, Any]] = []
    seen: set[tuple] = set()
    for item in current:
        key = (item["holder_type"], item["holder_id"], item["item"])
        current_delta = sum(
            flow["delta"]
            for flow in item["flows"]
            if flow["chapter_sort_order"] == chapter_no
        )
        if current_delta == 0:
            continue
        quote = evidence_by_group.get(key, "")
        if not quote:
            located = find_quote(content, item["holder_name"]) or find_quote(content, item["item"])
            if not located:
                continue
            quote = content[located[0] : located[1]]
        prior = previous.get(key)
        prior_balance = float(prior["balance"]) if prior else 0.0
        balance = prior_balance + current_delta
        if prior is None and current_delta < 0 and key not in seen:
            seen.add(key)
            issues.append(
                {
                    "type": "resource",
                    "severity": "warning",
                    "quote": quote,
                    "message": (
                        f"“{item['item']}”在本书中首次出现即被消耗 {abs(current_delta):g}{item['unit']}，"
                        "未交代来源。"
                    ),
                }
            )
        elif balance < 0 and key not in seen:
            seen.add(key)
            issues.append(
                {
                    "type": "resource",
                    "severity": "error",
                    "quote": quote,
                    "message": (
                        f"{item['holder_name']}的“{item['item']}”余额为负："
                        f"此前 {prior_balance:g}{item['unit']}，本章变动 {current_delta:+g}{item['unit']}，"
                        f"结果 {balance:g}{item['unit']}。"
                    ),
                }
            )
    return issues
