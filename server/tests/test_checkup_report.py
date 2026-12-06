from __future__ import annotations

from app import db
from app.services.analysis import content_hash
from app.utils import now_iso


def _set_analyzed(chapter_id: int, analyzed_text: str, analyzed_at: str = "2026-01-01T00:00:00+00:00") -> None:
    db.execute(
        "UPDATE chapters SET analyzed_content_hash = ?, analyzed_at = ? WHERE id = ?",
        (content_hash(analyzed_text), analyzed_at, chapter_id),
    )


def _add_issue(
    chapter_id: int,
    *,
    issue_type: str = "logic",
    severity: str = "warning",
    start: int = 0,
    message: str = "问题",
    excerpt: str = "片段",
    status: str = "open",
) -> int:
    return db.execute(
        """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                              excerpt, message, evidence, status, created_at)
           VALUES(?,?,?,?,?,?,?,'[]',?,?)""",
        (chapter_id, issue_type, severity, start, start + 5, excerpt, message, status, now_iso()),
    )


def test_report_summary_statuses_and_open_only(client, create_book, create_chapter):
    book = create_book("体检汇总")
    unanalyzed = create_chapter(book["id"], "第一章", 1, "从未分析的正文。")
    analyzed = create_chapter(book["id"], "第二章", 2, "已分析正文。")
    stale = create_chapter(book["id"], "第三章", 3, "正文已改。")
    clean = create_chapter(book["id"], "第四章", 4, "无问题的正文。")
    _set_analyzed(analyzed["id"], "已分析正文。")
    _set_analyzed(stale["id"], "分析时的旧正文。")
    _set_analyzed(clean["id"], "无问题的正文。")

    error_late = _add_issue(
        unanalyzed["id"], issue_type="logic", severity="error", start=10, message="后出现的错误"
    )
    warning_early = _add_issue(
        unanalyzed["id"],
        issue_type="fact_conflict",
        severity="warning",
        start=5,
        message="先出现的警告",
    )
    _add_issue(unanalyzed["id"], severity="error", status="ignored")
    _add_issue(unanalyzed["id"], severity="warning", status="resolved")
    info = _add_issue(
        analyzed["id"], issue_type="timeline", severity="info", start=1, message="时间提示"
    )
    _add_issue(analyzed["id"], severity="error", status="dismissed_false_positive")

    report = client.get(f"/api/books/{book['id']}/checkup-report")
    assert report.status_code == 200, report.text
    body = report.json()

    assert body["book_id"] == book["id"]
    assert body["generated_at"]
    summary = body["summary"]
    assert summary["total_chapters"] == 4
    assert summary["analyzed"] == 2
    assert summary["stale"] == 1
    assert summary["unanalyzed"] == 1
    assert summary["open_issues"] == 3
    assert summary["by_severity"] == {"error": 1, "warning": 1, "info": 1}
    assert summary["by_type"] == {"logic": 1, "fact_conflict": 1, "timeline": 1}

    assert [chapter["chapter_id"] for chapter in body["chapters"]] == [
        unanalyzed["id"],
        analyzed["id"],
        stale["id"],
        clean["id"],
    ]
    by_id = {chapter["chapter_id"]: chapter for chapter in body["chapters"]}

    first = by_id[unanalyzed["id"]]
    assert first["analysis_status"] == "unanalyzed"
    assert first["analyzed_at"] is None
    assert first["open_issues"] == 2
    assert first["by_severity"] == {"error": 1, "warning": 1, "info": 0}
    assert first["by_type"] == {"logic": 1, "fact_conflict": 1}
    assert [issue["id"] for issue in first["top_issues"]] == [error_late, warning_early]
    assert first["word_count"] > 0

    assert by_id[analyzed["id"]]["analysis_status"] == "analyzed"
    assert by_id[analyzed["id"]]["analyzed_at"] is not None
    assert by_id[analyzed["id"]]["open_issues"] == 1
    assert by_id[analyzed["id"]]["top_issues"][0]["id"] == info

    assert by_id[stale["id"]]["analysis_status"] == "stale"
    assert by_id[stale["id"]]["open_issues"] == 0
    assert by_id[stale["id"]]["top_issues"] == []
    assert by_id[stale["id"]]["by_severity"] == {"error": 0, "warning": 0, "info": 0}
    assert by_id[stale["id"]]["by_type"] == {}

    assert by_id[clean["id"]]["analysis_status"] == "analyzed"
    assert by_id[clean["id"]]["open_issues"] == 0


def test_top_issues_limits_and_ordering(client, create_book, create_chapter):
    book = create_book("体检排序")
    first = create_chapter(book["id"], "第一章", 1, "第一章正文。")
    second = create_chapter(book["id"], "第二章", 2, "第二章正文。")

    e10 = _add_issue(first["id"], severity="error", start=10)
    e50 = _add_issue(first["id"], severity="error", start=50)
    w1 = _add_issue(first["id"], severity="warning", start=1)
    w30 = _add_issue(first["id"], severity="warning", start=30)
    i5 = _add_issue(first["id"], severity="info", start=5)

    e0 = _add_issue(second["id"], severity="error", start=0)
    e20 = _add_issue(second["id"], severity="error", start=20)
    w2 = _add_issue(second["id"], severity="warning", start=2)
    w40 = _add_issue(second["id"], severity="warning", start=40)
    w60 = _add_issue(second["id"], severity="warning", start=60)
    i3 = _add_issue(second["id"], severity="info", start=3)
    i7 = _add_issue(second["id"], severity="info", start=7)
    i9 = _add_issue(second["id"], severity="info", start=9)

    body = client.get(f"/api/books/{book['id']}/checkup-report").json()
    assert body["summary"]["open_issues"] == 13
    assert body["summary"]["by_severity"] == {"error": 4, "warning": 5, "info": 4}

    by_id = {chapter["chapter_id"]: chapter for chapter in body["chapters"]}
    assert [issue["id"] for issue in by_id[first["id"]]["top_issues"]] == [e10, e50, w1]
    assert len(by_id[first["id"]]["top_issues"]) == 3
    assert [issue["id"] for issue in by_id[second["id"]]["top_issues"]] == [
        e0,
        e20,
        w2,
    ]

    expected = [e0, e10, e20, e50, w1, w2, w30, w40, w60, i3]
    assert len(body["top_issues"]) == 10
    assert [issue["id"] for issue in body["top_issues"]] == expected
    for excluded in (i5, i7, i9):
        assert excluded not in expected

    ranks = [
        {"error": 0, "warning": 1, "info": 2}[issue["severity"]]
        for issue in body["top_issues"]
    ]
    assert ranks == sorted(ranks)
    for issue in body["top_issues"]:
        assert issue["chapter_id"] in {first["id"], second["id"]}
        assert issue["chapter_title"] in {"第一章", "第二章"}


def test_empty_book_returns_zeros(client, create_book):
    book = create_book("空体检")
    body = client.get(f"/api/books/{book['id']}/checkup-report").json()
    assert body["summary"] == {
        "total_chapters": 0,
        "analyzed": 0,
        "stale": 0,
        "unanalyzed": 0,
        "open_issues": 0,
        "by_severity": {"error": 0, "warning": 0, "info": 0},
        "by_type": {},
    }
    assert body["chapters"] == []
    assert body["top_issues"] == []


def test_unknown_book_returns_404(client):
    assert client.get("/api/books/999999/checkup-report").status_code == 404


def test_missing_issue_fields_fall_back_to_defaults(client, create_book, create_chapter):
    book = create_book("字段缺失")
    chapter = create_chapter(book["id"], "第一章", 1, "正文。")
    db.execute(
        """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                              excerpt, message, evidence, status, created_at)
           VALUES(?, NULL, NULL, NULL, NULL, NULL, NULL, '[]', 'open', ?)""",
        (chapter["id"], now_iso()),
    )

    response = client.get(f"/api/books/{book['id']}/checkup-report")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["summary"]["open_issues"] == 1
    assert body["summary"]["by_severity"] == {"error": 0, "warning": 0, "info": 0}
    assert body["summary"]["by_type"] == {}

    item = body["chapters"][0]["top_issues"][0]
    assert item["type"] == ""
    assert item["severity"] == "info"
    assert item["message"] == ""
    assert item["excerpt"] == ""
    assert item["start_offset"] == 0
    assert item["end_offset"] == 0
    assert item["status"] == "open"
