from __future__ import annotations


def _death_and_revival_books(create_book, create_chapter):
    book = create_book("生死簿")
    ch3 = create_chapter(book["id"], "第三章", 3, "沈知白被一剑穿心，当场气绝身亡。")
    ch5 = create_chapter(book["id"], "第五章", 5, "人群散开，沈知白竟然还活着，缓步走了出来。")
    return book, ch3, ch5


def test_fact_conflict_issue_with_evidence(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book, ch3, ch5 = _death_and_revival_books(create_book, create_chapter)
    conflict_quote = "沈知白竟然还活着"

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            if conflict_quote in user:
                content = "人群散开，沈知白竟然还活着，缓步走了出来。"
                start = content.index(conflict_quote)
                return {
                    "issues": [
                        {
                            "type": "fact_conflict",
                            "severity": "error",
                            "quote": conflict_quote,
                            "start_offset": start,
                            "end_offset": start + len(conflict_quote),
                            "message": "第3章明确写沈知白当场死亡，本章却再次出场，生死事实矛盾。",
                            "evidence": [
                                {
                                    "chapter_id": ch3["id"],
                                    "quote": "沈知白被一剑穿心，当场气绝身亡。",
                                    "note": "第3章死亡描写",
                                }
                            ],
                        }
                    ]
                }
            return {"issues": []}
        if "穿心" in user:
            return {
                "characters": [{"name": "沈知白", "aliases": []}],
                "facts": [
                    {
                        "subject": "沈知白",
                        "attribute": "生死",
                        "value": "死亡",
                        "evidence_quote": "沈知白被一剑穿心，当场气绝身亡。",
                    }
                ],
                "timeline": [],
                "foreshadow_candidates": [],
            }
        if conflict_quote in user:
            return {
                "characters": [],
                "facts": [],
                "timeline": [],
                "foreshadow_candidates": [
                    {"quote": conflict_quote, "reason": "已死亡角色再次出现，建议确认是否为伏笔"}
                ],
            }
        return {"characters": [], "facts": [], "timeline": [], "foreshadow_candidates": []}

    mock_llm(handler)
    assert analyze_chapter(ch3["id"])["status"] == "done"
    assert analyze_chapter(ch5["id"])["status"] == "done"

    issues = client.get(f"/api/chapters/{ch5['id']}/issues").json()
    conflicts = [item for item in issues if item["type"] == "fact_conflict"]
    assert len(conflicts) == 1
    conflict = conflicts[0]
    assert conflict["severity"] == "error"
    assert conflict["excerpt"] == conflict_quote
    assert conflict["evidence"][0]["chapter_id"] == ch3["id"]
    assert "气绝身亡" in conflict["evidence"][0]["quote"]
    assert conflict["status"] == "open"
    assert conflict["start_offset"] == 5

    suggestions = [item for item in issues if item["type"] == "foreshadow_suggestion"]
    assert len(suggestions) == 1
    assert suggestions[0]["excerpt"] == conflict_quote
    assert suggestions[0]["severity"] == "info"


def test_reanalysis_keeps_handled_issues(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book, _, ch5 = _death_and_revival_books(create_book, create_chapter)
    conflict_quote = "沈知白竟然还活着"

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            if conflict_quote in user:
                return {
                    "issues": [
                        {
                            "type": "logic",
                            "severity": "warning",
                            "quote": conflict_quote,
                            "message": "人物再次出现，需要与前文核对。",
                            "evidence": [],
                        }
                    ]
                }
            return {"issues": []}
        return {"characters": [], "facts": [], "timeline": [], "foreshadow_candidates": []}

    mock_llm(handler)
    assert analyze_chapter(ch5["id"])["status"] == "done"

    issues = client.get(f"/api/chapters/{ch5['id']}/issues").json()
    logic_issues = [item for item in issues if item["type"] == "logic"]
    assert len(logic_issues) == 1
    issue_id = logic_issues[0]["id"]

    response = client.patch(f"/api/issues/{issue_id}", json={"status": "resolved"})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "resolved"

    assert analyze_chapter(ch5["id"])["status"] == "done"
    issues_after = client.get(f"/api/chapters/{ch5['id']}/issues").json()
    resolved = [item for item in issues_after if item["status"] == "resolved"]
    reopened = [item for item in issues_after if item["status"] == "open" and item["type"] == "logic"]
    assert len(resolved) == 1
    assert resolved[0]["id"] == issue_id
    assert len(reopened) == 1
    assert reopened[0]["id"] != issue_id


def test_repetition_detected_locally(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("重复检测")
    sentence = "他抬起头看向远方，心中一片茫然。"
    chapter = create_chapter(book["id"], "第一章", 1, sentence * 4)

    def handler(system: str, user: str) -> dict:
        if "一致性校对" in system:
            return {"issues": []}
        return {"characters": [], "facts": [], "timeline": [], "foreshadow_candidates": []}

    mock_llm(handler)
    assert analyze_chapter(chapter["id"])["status"] == "done"

    issues = client.get(f"/api/chapters/{chapter['id']}/issues").json()
    repetitions = [item for item in issues if item["type"] == "repetition"]
    assert repetitions
    assert repetitions[0]["severity"] == "info"
    assert "重复" in repetitions[0]["message"]


def test_job_queued_exposed_as_pending(client):
    from app import db
    from app.utils import now_iso

    timestamp = now_iso()
    job_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, created_at, updated_at)
           VALUES('analyze', 1, 'queued', 0, '排队中', ?, ?)""",
        (timestamp, timestamp),
    )
    data = client.get(f"/api/jobs/{job_id}").json()
    assert data["status"] == "pending"


def test_analyze_reuses_active_job(client, create_book, create_chapter):
    from app import db
    from app.utils import now_iso

    book = create_book("任务去重")
    chapter = create_chapter(book["id"], "第一章", 1, "顾长风走入雨中。")
    timestamp = now_iso()
    job_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, created_at, updated_at)
           VALUES('analyze', ?, 'queued', 0, '排队中', ?, ?)""",
        (chapter["id"], timestamp, timestamp),
    )

    response = client.post(f"/api/chapters/{chapter['id']}/analyze")
    assert response.status_code == 202, response.text
    assert response.json()["job_id"] == job_id

    rows = db.query_all(
        "SELECT * FROM jobs WHERE type = 'analyze' AND target_id = ?", (chapter["id"],)
    )
    assert len(rows) == 1


def test_analyze_requires_llm_config(client, create_book, create_chapter, monkeypatch):
    from app import llm

    monkeypatch.setattr(llm, "is_configured", lambda: False)
    book = create_book("未配置模型")
    chapter = create_chapter(book["id"], "第一章", 1, "顾长风走入雨中。")

    response = client.post(f"/api/chapters/{chapter['id']}/analyze")
    assert response.status_code == 400
    assert "config.yaml" in response.json()["detail"]


def test_patch_issue_rejects_unknown_status(client, create_book, create_chapter):
    from app import db
    from app.utils import now_iso

    book = create_book("问题状态")
    chapter = create_chapter(book["id"], "第一章", 1, "顾长风走入雨中。")
    issue_id = db.execute(
        """INSERT INTO issues(chapter_id, type, severity, start_offset, end_offset,
                              excerpt, message, evidence, status, created_at)
           VALUES(?, 'logic', 'warning', 0, 2, '原文', '测试问题', '[]', 'open', ?)""",
        (chapter["id"], now_iso()),
    )

    response = client.patch(f"/api/issues/{issue_id}", json={"status": "whatever"})
    assert response.status_code == 400
    assert "status" in response.json()["detail"]

    for status in ("ignored", "dismissed_false_positive", "resolved", "open"):
        response = client.patch(f"/api/issues/{issue_id}", json={"status": status})
        assert response.status_code == 200, response.text
        assert response.json()["status"] == status


def test_job_marks_error_when_llm_fails(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("失败任务")
    chapter = create_chapter(book["id"], "第一章", 1, "顾长风走入雨中。")

    def handler(system: str, user: str) -> dict:
        raise RuntimeError("模拟模型服务不可用")

    mock_llm(handler)
    job = analyze_chapter(chapter["id"])
    assert job["status"] == "error"
    assert "模拟模型服务不可用" in job["message"]
