from __future__ import annotations

import pytest

from app import db
from app.services import snapshots


def _extraction(**overrides) -> dict:
    payload = {
        "characters": [{"name": "沈砚", "aliases": []}],
        "facts": [],
        "timeline": [],
        "relations": [],
        "foreshadow_candidates": [],
        "resources": [],
    }
    payload.update(overrides)
    return payload


def _handler(payload: dict):
    def handle(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        return payload

    return handle


def test_resource_extraction_validation_and_rerun_scope(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("资源校验")
    client.post(
        f"/api/books/{book['id']}/settings",
        json={"name": "雾港", "type": "location", "keys": ["港口"], "content": "雾港"},
    )
    content = "沈砚摸出三枚铜钱，交给船夫。沈砚又取出五两银子。"
    chapter = create_chapter(book["id"], "第一章", 1, content)

    valid = {
        "holder": "沈砚",
        "item": "铜钱",
        "delta": -3,
        "unit": "枚",
        "reason": "付船钱",
        "evidence_quote": "沈砚摸出三枚铜钱",
    }
    setting_entry = {
        "holder": "雾港",
        "item": "银两",
        "delta": 5,
        "unit": "两",
        "reason": "港口入账",
        "evidence_quote": "沈砚又取出五两银子",
    }
    mock_llm(
        _handler(
            _extraction(
                resources=[
                    valid,
                    valid,
                    setting_entry,
                    {
                        "holder": "王五",
                        "item": "刀",
                        "delta": -1,
                        "unit": "把",
                        "reason": "不明",
                        "evidence_quote": "沈砚摸出三枚铜钱",
                    },
                    {
                        "holder": "沈砚",
                        "item": "铜钱",
                        "delta": -1,
                        "unit": "枚",
                        "reason": "无效引文",
                        "evidence_quote": "这段原文不存在",
                    },
                ]
            )
        )
    )
    job = analyze_chapter(chapter["id"])
    assert job["status"] == "done"
    result = job["result"]
    assert result["resources_written"] == 2
    reasons = [warning["reason"] for warning in result["resource_warnings"]]
    assert any("唯一匹配" in reason for reason in reasons)
    assert any("落地" in reason for reason in reasons)
    assert len(reasons) == 2

    rows = db.query_all(
        "SELECT * FROM resource_entries WHERE chapter_id = ? ORDER BY id", (chapter["id"],)
    )
    assert len(rows) == 2
    assert {row["item"] for row in rows} == {"铜钱", "银两"}

    second = create_chapter(book["id"], "第二章", 2, "沈砚拾到一两银子。")
    character_id = int(rows[0]["holder_id"])
    db.execute(
        """INSERT INTO resource_entries(book_id, chapter_id, holder_type, holder_id,
                                        item, delta, unit, reason, evidence_quote, created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?)""",
        (book["id"], second["id"], "character", character_id, "银两", 1, "两", "拾得", "拾到一两银子", "x"),
    )
    # 重跑本章只替换本章条目
    assert analyze_chapter(chapter["id"])["status"] == "done"
    chapter_one_rows = db.query_all(
        "SELECT id FROM resource_entries WHERE chapter_id = ?", (chapter["id"],)
    )
    assert len(chapter_one_rows) == 2
    assert db.query_one(
        "SELECT COUNT(*) AS n FROM resource_entries WHERE chapter_id = ?", (second["id"],)
    )["n"] == 1


def test_resource_aggregation_and_as_of(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("资源聚合")
    content = "沈砚摸出三枚铜钱。沈砚又得到五两银子。"
    chapter = create_chapter(book["id"], "第一章", 1, content)
    mock_llm(
        _handler(
            _extraction(
                resources=[
                    {
                        "holder": "沈砚",
                        "item": "铜钱",
                        "delta": -3,
                        "unit": "枚",
                        "reason": "买酒",
                        "evidence_quote": "沈砚摸出三枚铜钱",
                    },
                    {
                        "holder": "沈砚",
                        "item": "银两",
                        "delta": 5,
                        "unit": "两",
                        "reason": "赏银",
                        "evidence_quote": "沈砚又得到五两银子",
                    },
                ]
            )
        )
    )
    assert analyze_chapter(chapter["id"])["status"] == "done"

    resources = client.get(f"/api/books/{book['id']}/resources").json()
    assert isinstance(resources, list)
    by_item = {entry["item"]: entry for entry in resources}
    assert set(by_item) == {"铜钱", "银两"}
    assert by_item["铜钱"]["balance"] == -3
    assert by_item["铜钱"]["holder_name"] == "沈砚"
    assert by_item["铜钱"]["unit"] == "枚"
    assert by_item["铜钱"]["latest_chapter_id"] == chapter["id"]
    assert by_item["铜钱"]["latest_chapter_sort_order"] == 1
    assert by_item["银两"]["balance"] == 5
    assert by_item["铜钱"]["flows"][0]["delta"] == -3
    assert set(by_item["铜钱"]) == {
        "holder_type",
        "holder_id",
        "holder_name",
        "item",
        "unit",
        "balance",
        "latest_chapter_id",
        "latest_chapter_title",
        "latest_chapter_sort_order",
        "latest_evidence",
        "flows",
    }
    assert set(by_item["铜钱"]["flows"][0]) == {
        "id",
        "chapter_id",
        "chapter_title",
        "chapter_sort_order",
        "delta",
        "unit",
        "reason",
        "evidence_quote",
        "created_at",
    }

    assert client.get(
        f"/api/books/{book['id']}/resources", params={"as_of_chapter": 0}
    ).json() == []
    character_id = by_item["铜钱"]["holder_id"]
    personal = client.get(f"/api/characters/{character_id}/resources").json()
    assert {entry["item"] for entry in personal} == {"铜钱", "银两"}


def test_resource_issues_for_first_consumption_and_negative_balance(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("资源问题")
    first = create_chapter(book["id"], "第一章", 1, "沈砚得到五两银子。")
    mock_llm(
        _handler(
            _extraction(
                resources=[
                    {
                        "holder": "沈砚",
                        "item": "银两",
                        "delta": 5,
                        "unit": "两",
                        "reason": "赏银",
                        "evidence_quote": "沈砚得到五两银子",
                    }
                ]
            )
        )
    )
    assert analyze_chapter(first["id"])["status"] == "done"

    second = create_chapter(book["id"], "第二章", 2, "沈砚把十两银子交给掌柜。")
    mock_llm(
        _handler(
            _extraction(
                resources=[
                    {
                        "holder": "沈砚",
                        "item": "银两",
                        "delta": -10,
                        "unit": "两",
                        "reason": "还债",
                        "evidence_quote": "沈砚把十两银子交给掌柜",
                    }
                ]
            )
        )
    )
    assert analyze_chapter(second["id"])["status"] == "done"
    issues = client.get(f"/api/chapters/{second['id']}/issues").json()
    resource_issues = [issue for issue in issues if issue["type"] == "resource"]
    assert resource_issues
    assert any(issue["severity"] == "error" and "余额为负" in issue["message"] for issue in resource_issues)
    chapter = client.get(f"/api/chapters/{second['id']}").json()
    for issue in resource_issues:
        assert chapter["content"][issue["start_offset"] : issue["end_offset"]] == issue["excerpt"]


def test_first_consumption_without_source_is_warning(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("凭空消耗")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚把十两银子交给掌柜。")
    mock_llm(
        _handler(
            _extraction(
                resources=[
                    {
                        "holder": "沈砚",
                        "item": "银两",
                        "delta": -10,
                        "unit": "两",
                        "reason": "还债",
                        "evidence_quote": "沈砚把十两银子交给掌柜",
                    }
                ]
            )
        )
    )
    assert analyze_chapter(chapter["id"])["status"] == "done"
    issues = client.get(f"/api/chapters/{chapter['id']}/issues").json()
    resource_issues = [issue for issue in issues if issue["type"] == "resource"]
    assert len(resource_issues) == 1
    assert resource_issues[0]["severity"] == "warning"
    assert "未交代来源" in resource_issues[0]["message"]


def test_snapshot_generation_and_state_endpoints(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("快照")
    content = "沈砚得到五两银子。"
    chapter = create_chapter(book["id"], "第一章", 1, content)
    mock_llm(
        _handler(
            _extraction(
                facts=[
                    {
                        "subject": "沈砚",
                        "attribute": "身份",
                        "value": "捕快",
                        "evidence_quote": "沈砚得到五两银子",
                    }
                ],
                resources=[
                    {
                        "holder": "沈砚",
                        "item": "银两",
                        "delta": 5,
                        "unit": "两",
                        "reason": "赏银",
                        "evidence_quote": "沈砚得到五两银子",
                    }
                ],
            )
        )
    )
    assert analyze_chapter(chapter["id"])["status"] == "done"

    snapshot = client.get(f"/api/chapters/{chapter['id']}/snapshot").json()
    assert snapshot["source"] == "snapshot"
    assert snapshot["chapter_id"] == chapter["id"]
    assert snapshot["chapter_sort_order"] == 1
    assert set(snapshot) >= {
        "book_id",
        "chapter_id",
        "chapter_sort_order",
        "generated_at",
        "characters",
        "relations",
        "resources",
        "foreshadowings",
        "issues",
        "source",
    }
    assert snapshot["characters"][0]["name"] == "沈砚"
    assert snapshot["characters"][0]["facts"][0]["value"] == "捕快"
    assert snapshot["resources"][0]["balance"] == 5
    assert set(snapshot["issues"]) == {"total", "by_type", "by_severity"}
    assert isinstance(snapshot["issues"]["by_severity"], dict)

    db.execute("UPDATE chapter_snapshots SET snapshot_json = snapshot_json")
    count = db.query_one(
        "SELECT COUNT(*) AS n FROM chapter_snapshots WHERE chapter_id = ?", (chapter["id"],)
    )["n"]
    assert count == 1

    # 重跑后仍然是同一行快照（幂等 upsert）
    assert analyze_chapter(chapter["id"])["status"] == "done"
    assert db.query_one(
        "SELECT COUNT(*) AS n FROM chapter_snapshots WHERE chapter_id = ?", (chapter["id"],)
    )["n"] == 1

    state = client.get(
        f"/api/books/{book['id']}/state", params={"at_chapter": 1}
    ).json()
    assert state["source"] == "snapshot"
    assert state["chapter_id"] == chapter["id"]

    second = create_chapter(book["id"], "第二章", 2, "沈砚在雨里走着。")
    computed = client.get(
        f"/api/books/{book['id']}/state", params={"at_chapter": 2}
    ).json()
    assert computed["source"] == "computed"
    assert computed["chapter_id"] == second["id"]
    assert client.get(f"/api/chapters/{second['id']}/snapshot").status_code == 404


def test_snapshot_failure_does_not_fail_analysis(
    client, create_book, create_chapter, analyze_chapter, mock_llm, monkeypatch
):
    book = create_book("快照失败")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚走进雨里。")
    mock_llm(_handler(_extraction()))

    def boom(*args, **kwargs):
        raise RuntimeError("snapshot down")

    monkeypatch.setattr(snapshots, "generate_and_save", boom)
    job = analyze_chapter(chapter["id"])
    assert job["status"] == "done"
    assert job["result"]["snapshot_status"] == "failed"
    assert "快照生成失败" in job["result"]["snapshot_warning"]
    assert client.get(f"/api/chapters/{chapter['id']}/snapshot").status_code == 404
