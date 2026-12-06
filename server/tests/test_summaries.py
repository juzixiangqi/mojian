from __future__ import annotations

import re

from app import db
from app.services import summaries as summaries_service
from app.services.analysis import content_hash
from app.utils import now_iso

SUMMARY_PAYLOAD = {
    "summary": "沈砚带着旧剑来到雾港，雾很重。",
    "key_events": ["沈砚抵达雾港"],
    "characters": [{"name": "沈砚", "change": "抵达雾港"}],
    "open_threads": ["旧剑的来历"],
}


def _handler_factory(summary_payload: dict | None = None, captured: dict | None = None):
    payload = summary_payload if summary_payload is not None else SUMMARY_PAYLOAD

    def handler(system: str, user: str) -> dict:
        if "章节摘要" in system:
            return payload
        if "一致性校对" in system:
            return {"issues": []}
        if "【原文片段】" in user:
            if captured is not None:
                captured["user"] = user
                match = re.search(r"\[片段1\][^\n]*?第(\d+)章", user)
                captured["first_order"] = int(match.group(1)) if match else None
            return {"answer": "沈砚在灯塔下发现了一封信 [片段1]。", "citations": []}
        return {
            "characters": [],
            "facts": [],
            "timeline": [],
            "foreshadow_candidates": [],
            "relations": [],
            "resources": [],
        }

    return handler


def _insert_summary(chapter_id: int, book_id: int, summary: str, stored_hash: str | None) -> None:
    db.execute(
        """INSERT INTO chapter_summaries(chapter_id, book_id, summary, key_events,
                                         characters, open_threads, content_hash, generated_at)
           VALUES(?,?,?,'[]','[]','[]',?,?)""",
        (chapter_id, book_id, summary, stored_hash, now_iso()),
    )


def test_analysis_generates_summary_and_endpoint(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("摘要生成")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港。")
    mock_llm(_handler_factory())

    job = analyze_chapter(chapter["id"])
    assert job["status"] == "done"
    assert job["result"]["summary_written"] is True
    assert job["result"]["summary_warning"] is None

    response = client.get(f"/api/chapters/{chapter['id']}/summary")
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {
        "chapter_id",
        "book_id",
        "summary",
        "key_events",
        "characters",
        "open_threads",
        "generated_at",
        "stale",
    }
    assert body["chapter_id"] == chapter["id"]
    assert body["book_id"] == book["id"]
    assert body["summary"] == SUMMARY_PAYLOAD["summary"]
    assert body["key_events"] == SUMMARY_PAYLOAD["key_events"]
    assert body["characters"] == SUMMARY_PAYLOAD["characters"]
    assert body["open_threads"] == SUMMARY_PAYLOAD["open_threads"]
    assert body["stale"] is False
    row = db.query_one(
        "SELECT content_hash FROM chapter_summaries WHERE chapter_id = ?", (chapter["id"],)
    )
    assert row["content_hash"] == content_hash("沈砚背着旧剑走进雾港。")


def test_summary_failure_keeps_old_and_warns(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("摘要失败")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港。")
    _insert_summary(chapter["id"], book["id"], "旧摘要仍在。", "stale-hash")
    mock_llm(_handler_factory({"summary": "", "key_events": ["不应保存"]}))

    job = analyze_chapter(chapter["id"])
    assert job["status"] == "done"
    assert job["result"]["summary_written"] is False
    assert "摘要" in job["result"]["summary_warning"]

    body = client.get(f"/api/chapters/{chapter['id']}/summary").json()
    assert body["summary"] == "旧摘要仍在。"
    assert body["stale"] is True
    assert body["key_events"] == []


def test_malformed_summary_fields_fall_back(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("摘要兜底")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港。")
    mock_llm(
        _handler_factory(
            {
                "summary": "有效摘要。",
                "key_events": "不是数组",
                "characters": "也不是数组",
                "open_threads": {"bad": True},
            }
        )
    )
    analyze_chapter(chapter["id"])

    body = client.get(f"/api/chapters/{chapter['id']}/summary").json()
    assert body["summary"] == "有效摘要。"
    assert body["key_events"] == []
    assert body["characters"] == []
    assert body["open_threads"] == []


def test_summary_stale_after_content_change(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("摘要过期")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港。")
    mock_llm(_handler_factory())
    analyze_chapter(chapter["id"])

    saved = client.put(
        f"/api/chapters/{chapter['id']}/content",
        json={"content": "沈砚把旧剑留在了雾港。"},
    )
    assert saved.status_code == 200
    body = client.get(f"/api/chapters/{chapter['id']}/summary").json()
    assert body["stale"] is True

    report = client.get(f"/api/books/{book['id']}/checkup-report").json()
    chapter_item = report["chapters"][0]
    assert chapter_item["summary"] == SUMMARY_PAYLOAD["summary"]
    assert chapter_item["summary_stale"] is True


def test_summary_404_when_never_analyzed(client, create_book, create_chapter):
    book = create_book("无摘要")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港。")
    response = client.get(f"/api/chapters/{chapter['id']}/summary")
    assert response.status_code == 404
    assert "摘要" in response.json()["detail"]
    assert client.get("/api/chapters/999999/summary").status_code == 404


def test_checkup_report_summary_fields(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("报告摘要")
    analyzed = create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港。")
    create_chapter(book["id"], "第二章", 2, "尚未分析。")
    mock_llm(_handler_factory())
    analyze_chapter(analyzed["id"])

    report = client.get(f"/api/books/{book['id']}/checkup-report").json()
    first, second = report["chapters"]
    assert first["summary"] == SUMMARY_PAYLOAD["summary"]
    assert first["summary_stale"] is False
    assert second["summary"] is None
    assert second["summary_stale"] is False
    # 既有字段保持不变
    assert {"chapter_id", "title", "sort_order", "word_count", "analysis_status",
            "analyzed_at", "open_issues", "by_severity", "by_type", "top_issues"} <= set(first)


def test_snapshot_contains_summary(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("快照摘要")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港。")
    mock_llm(_handler_factory())
    analyze_chapter(chapter["id"])

    snapshot = client.get(f"/api/chapters/{chapter['id']}/snapshot").json()
    assert snapshot["source"] == "snapshot"
    assert snapshot["summary"]["summary"] == SUMMARY_PAYLOAD["summary"]
    assert snapshot["summary"]["stale"] is False
    assert snapshot["chapter_id"] == chapter["id"]


def test_qa_prompt_includes_prior_summary_and_citations_stay_on_text(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("摘要问答")
    first = create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港，雾很重。")
    second = create_chapter(book["id"], "第二章", 2, "沈砚在旧灯塔下发现一封信。")
    captured: dict = {}
    handler = _handler_factory(captured=captured)
    mock_llm(handler)
    analyze_chapter(first["id"])

    answer = client.post(
        f"/api/books/{book['id']}/query", json={"question": "旧灯塔下发现了什么？"}
    )
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert body["answer"]

    prompt = captured["user"]
    assert "【前文摘要（AI 生成，非原文）】" in prompt
    assert "第1章" in prompt
    assert SUMMARY_PAYLOAD["summary"] in prompt

    assert captured["first_order"] is not None
    assert body["citations"]
    assert body["citations"][0]["chapter_id"] in {first["id"], second["id"]}
    order = {
        first["id"]: 1,
        second["id"]: 2,
    }[body["citations"][0]["chapter_id"]]
    assert order == captured["first_order"]
    assert body["citations"][0]["excerpt"]


def test_prior_block_limits_and_truncates(client, create_book, create_chapter):
    book = create_book("前文摘要截断")
    chapters = [
        create_chapter(book["id"], f"第{index}章", index, f"正文{index}。")
        for index in range(1, 8)
    ]
    for chapter in chapters[:-1]:
        _insert_summary(chapter["id"], book["id"], f"摘要{chapter['sort_order']}", None)
    long_summary = "长" * 500
    _insert_summary(chapters[-1]["id"], book["id"], long_summary, None)

    block = summaries_service.prior_block(book["id"], 8)
    lines = block.splitlines()
    assert lines[0] == "【前文摘要（AI 生成，非原文）】"
    assert len(lines) == 6  # 标题 + 最近 5 章
    assert "第3章" in lines[1]
    assert "第2章" not in block
    assert lines[-1].endswith("…")
    assert len(lines[-1].split("：", 1)[1]) <= 301


def test_batch_result_reports_summaries_written(
    client, create_book, create_chapter, mock_llm, wait_job
):
    book = create_book("批量摘要")
    create_chapter(book["id"], "第一章", 1, "沈砚背着旧剑走进雾港。")
    create_chapter(book["id"], "第二章", 2, "夜雨中有人叩门。")
    mock_llm(_handler_factory())

    response = client.post(f"/api/books/{book['id']}/analyze-batch", json={})
    assert response.status_code == 202, response.text
    job = wait_job(response.json()["job_id"])
    assert job["status"] == "done"
    assert job["result"]["summaries_written"] == 2
    rows = db.query_all(
        "SELECT chapter_id FROM chapter_summaries s JOIN chapters c ON c.id = s.chapter_id "
        "WHERE c.book_id = ?",
        (book["id"],),
    )
    assert len(rows) == 2
