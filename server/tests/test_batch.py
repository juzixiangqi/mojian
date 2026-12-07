from __future__ import annotations

import asyncio
import json
import time

from app import db
from app.services import batch
from app.services.analysis import content_hash
from app.utils import now_iso


def _set_analyzed(chapter_id: int, content: str, analyzed_at: str = "2026-01-01T00:00:00+00:00") -> None:
    db.execute(
        "UPDATE chapters SET analyzed_content_hash = ?, analyzed_at = ? WHERE id = ?",
        (content_hash(content), analyzed_at, chapter_id),
    )


def _insert_batch_job(book_id: int, chapter_ids: list[int], status: str = "queued") -> int:
    timestamp = now_iso()
    return db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, payload,
                            progress_json, created_at, updated_at)
           VALUES('analyze_batch', ?, ?, 0, '排队中', ?, ?, ?, ?)""",
        (
            book_id,
            status,
            json.dumps({"chapter_ids": chapter_ids}, ensure_ascii=False),
            json.dumps(batch.progress_payload(len(chapter_ids)), ensure_ascii=False),
            timestamp,
            timestamp,
        ),
    )


def _empty_llm_handler(system: str, user: str) -> dict:
    if "一致性校对" in system:
        return {"issues": []}
    return {
        "characters": [],
        "facts": [],
        "timeline": [],
        "foreshadow_candidates": [],
        "relations": [],
        "resources": [],
    }


def _wait_status(client, job_id: int, statuses: set[str], timeout: float = 20.0) -> dict:
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = client.get(f"/api/jobs/{job_id}").json()
        if last["status"] in statuses:
            return last
        time.sleep(0.05)
    raise AssertionError(f"任务状态超时: {last}")


def test_candidates_report_never_changed_and_unchanged(client, create_book, create_chapter):
    book = create_book("候选计算")
    fresh = create_chapter(book["id"], "第一章", 1, "灯塔在雾里亮起。")
    changed = create_chapter(book["id"], "第二章", 2, "旧文本。")
    stable = create_chapter(book["id"], "第三章", 3, "潮水声很轻。")
    _set_analyzed(changed["id"], "旧文本。")
    saved = client.put(
        f"/api/chapters/{changed['id']}/content", json={"content": "改写后的文本。"}
    )
    assert saved.status_code == 200
    _set_analyzed(stable["id"], "潮水声很轻。")

    body = client.get(f"/api/books/{book['id']}/analysis-candidates").json()
    assert body["total"] == 3
    assert body["candidates"] == 2
    flags = {chapter["id"]: chapter["content_changed"] for chapter in body["chapters"]}
    assert flags == {fresh["id"]: True, changed["id"]: True, stable["id"]: False}
    analyzed_at = {chapter["id"]: chapter["analyzed_at"] for chapter in body["chapters"]}
    assert analyzed_at[fresh["id"]] is None
    assert analyzed_at[stable["id"]] is not None
    assert body["chapters"][0]["word_count"] > 0


def test_explicit_ids_must_belong_to_book(client, create_book, create_chapter):
    book = create_book("非法章节")
    other = create_book("别的书")
    chapter = create_chapter(book["id"], "第一章", 1, "风起。")
    foreign = create_chapter(other["id"], "外书章节", 1, "雨落。")

    response = client.post(
        f"/api/books/{book['id']}/analyze-batch",
        json={"chapter_ids": [chapter["id"], foreign["id"]]},
    )
    assert response.status_code == 400
    assert "不属于该书" in response.json()["detail"]
    assert db.query_all("SELECT id FROM jobs") == []


def test_empty_chapter_ids_returns_400(client, create_book, create_chapter):
    book = create_book("空选择")
    create_chapter(book["id"], "第一章", 1, "风起。")
    response = client.post(
        f"/api/books/{book['id']}/analyze-batch", json={"chapter_ids": []}
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "没有需要分析的章节"


def test_no_candidates_returns_400(client, create_book, create_chapter):
    book = create_book("全部已分析")
    chapter = create_chapter(book["id"], "第一章", 1, "风起。")
    _set_analyzed(chapter["id"], "风起。")

    response = client.post(f"/api/books/{book['id']}/analyze-batch", json={})
    assert response.status_code == 400
    assert response.json()["detail"] == "没有需要分析的章节"

    explicit = client.post(
        f"/api/books/{book['id']}/analyze-batch",
        json={"chapter_ids": [chapter["id"]]},
    )
    assert explicit.status_code == 400


def test_batch_success_updates_hashes_progress_and_result(
    client, create_book, create_chapter, mock_llm, wait_job
):
    book = create_book("批量成功")
    first = create_chapter(book["id"], "第一章", 1, "沈砚拔剑。")
    second = create_chapter(book["id"], "第二章", 2, "夜雨叩门。")
    mock_llm(_empty_llm_handler)

    response = client.post(f"/api/books/{book['id']}/analyze-batch", json={})
    assert response.status_code == 202, response.text
    body = response.json()
    assert set(body) == {"job_id", "total", "skipped"}
    assert body["total"] == 2
    assert body["skipped"] == 0

    job = wait_job(body["job_id"])
    assert job["status"] == "done"
    assert set(job["progress"]) == {
        "total",
        "completed",
        "failed",
        "current_chapter_id",
        "current_chapter_title",
        "issues_found",
    }
    assert job["progress"]["total"] == 2
    assert job["progress"]["completed"] == 2
    assert job["progress"]["failed"] == 0
    assert job["progress"]["current_chapter_id"] is None
    assert job["result"]["completed"] == 2
    assert job["result"]["failed"] == 0
    assert job["result"]["failures"] == []
    assert isinstance(job["result"]["elapsed_seconds"], float)

    for chapter, content in ((first, "沈砚拔剑。"), (second, "夜雨叩门。")):
        row = db.query_one(
            "SELECT analyzed_content_hash, analyzed_at FROM chapters WHERE id = ?",
            (chapter["id"],),
        )
        assert row["analyzed_content_hash"] == content_hash(content)
        assert row["analyzed_at"]

    candidates = client.get(f"/api/books/{book['id']}/analysis-candidates").json()
    assert candidates["candidates"] == 0


def test_batch_skips_unchanged_chapters(
    client, create_book, create_chapter, mock_llm, wait_job
):
    book = create_book("跳过未变")
    done = create_chapter(book["id"], "第一章", 1, "旧章已分析。")
    _set_analyzed(done["id"], "旧章已分析。")
    create_chapter(book["id"], "第二章", 2, "新章待分析。")
    mock_llm(_empty_llm_handler)

    explicit = client.post(
        f"/api/books/{book['id']}/analyze-batch",
        json={"chapter_ids": [done["id"]]},
    )
    assert explicit.status_code == 400

    response = client.post(f"/api/books/{book['id']}/analyze-batch", json={})
    assert response.status_code == 202
    assert response.json()["total"] == 1
    assert response.json()["skipped"] == 0
    job = wait_job(response.json()["job_id"])
    assert job["result"]["completed"] == 1

    mixed = client.post(
        f"/api/books/{book['id']}/analyze-batch",
        json={"chapter_ids": [done["id"]], "include_analyzed": True},
    )
    assert mixed.status_code == 202
    assert mixed.json()["total"] == 1
    wait_job(mixed.json()["job_id"])


def test_include_analyzed_reruns_everything(
    client, create_book, create_chapter, mock_llm, wait_job
):
    book = create_book("强制重跑")
    chapter = create_chapter(book["id"], "第一章", 1, "风起。")
    _set_analyzed(chapter["id"], "风起。")
    mock_llm(_empty_llm_handler)

    response = client.post(
        f"/api/books/{book['id']}/analyze-batch",
        json={"chapter_ids": [chapter["id"]], "include_analyzed": True},
    )
    assert response.status_code == 202
    body = response.json()
    assert body["total"] == 1
    assert body["skipped"] == 0
    job = wait_job(body["job_id"])
    assert job["result"]["completed"] == 1


def test_single_chapter_failure_does_not_fail_job(
    client, create_book, create_chapter, monkeypatch
):
    from app import jobs

    book = create_book("失败继续")
    first = create_chapter(book["id"], "第一章", 1, "风起。")
    second = create_chapter(book["id"], "第二章", 2, "雨落。")
    third = create_chapter(book["id"], "第三章", 3, "云散。")
    job_id = _insert_batch_job(book["id"], [first["id"], second["id"], third["id"]])
    calls: list[int] = []

    async def fake_run_analysis(target_id: int, progress):
        calls.append(target_id)
        if target_id == second["id"]:
            raise RuntimeError("模型超时")
        return {"issues_created": 2}

    monkeypatch.setattr(batch, "run_analysis", fake_run_analysis)
    asyncio.run(jobs.job_queue._run_job(job_id))

    row = db.query_one("SELECT status, result, progress_json FROM jobs WHERE id = ?", (job_id,))
    assert row["status"] == "done"
    result = json.loads(row["result"])
    assert calls == [first["id"], second["id"], third["id"]]
    assert result["total"] == 3
    assert result["completed"] == 2
    assert result["failed"] == 1
    assert result["issues_found"] == 4
    assert result["failures"][0]["chapter_id"] == second["id"]
    assert "模型超时" in result["failures"][0]["error"]
    snapshot = json.loads(row["progress_json"])
    assert snapshot["completed"] == 2
    assert snapshot["failed"] == 1


def test_resume_continues_from_cursor(
    client, create_book, create_chapter, monkeypatch
):
    """中断的任务从 payload.cursor 继续，已完成章节不重复分析。"""
    from app import jobs

    book = create_book("续跑批量")
    chapters = [
        create_chapter(book["id"], f"第{index}章", index, f"正文{index}。")
        for index in range(1, 4)
    ]
    timestamp = now_iso()
    payload = {
        "chapter_ids": [chapter["id"] for chapter in chapters],
        "cursor": 1,
        "stats": {
            "completed": 1,
            "failed": 0,
            "issues_found": 0,
            "summaries_written": 0,
        },
        "failures": [],
    }
    job_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, payload,
                            progress_json, created_at, updated_at)
           VALUES('analyze_batch', ?, 'queued', 33, '排队中', ?, ?, ?, ?)""",
        (
            book["id"],
            json.dumps(payload, ensure_ascii=False),
            json.dumps(
                batch.progress_payload(3, completed=1), ensure_ascii=False
            ),
            timestamp,
            timestamp,
        ),
    )
    calls: list[int] = []

    async def fake_run_analysis(target_id: int, progress):
        calls.append(target_id)
        return {"issues_created": 1}

    monkeypatch.setattr(batch, "run_analysis", fake_run_analysis)
    asyncio.run(jobs.job_queue._run_job(job_id))

    row = db.query_one("SELECT status, result FROM jobs WHERE id = ?", (job_id,))
    assert row["status"] == "done"
    result = json.loads(row["result"])
    assert calls == [chapters[1]["id"], chapters[2]["id"]]
    assert result["total"] == 3
    assert result["completed"] == 3


def test_cancel_takes_effect_between_chapters(
    client, create_book, create_chapter, monkeypatch
):
    from app import jobs

    book = create_book("取消批量")
    chapters = [
        create_chapter(book["id"], f"第{index}章", index, f"正文{index}。")
        for index in range(1, 4)
    ]
    job_id = _insert_batch_job(book["id"], [chapter["id"] for chapter in chapters])
    calls: list[int] = []

    async def fake_run_analysis(target_id: int, progress):
        calls.append(target_id)
        db.execute("UPDATE jobs SET cancel_requested = 1 WHERE id = ?", (job_id,))
        return {"issues_created": 1}

    monkeypatch.setattr(batch, "run_analysis", fake_run_analysis)
    asyncio.run(jobs.job_queue._run_job(job_id))

    row = db.query_one("SELECT status, result, progress_json FROM jobs WHERE id = ?", (job_id,))
    assert row["status"] == "canceled"
    assert calls == [chapters[0]["id"]]
    result = json.loads(row["result"])
    assert result["total"] == 3
    assert result["completed"] == 1
    assert result["issues_found"] == 1
    snapshot = json.loads(row["progress_json"])
    assert snapshot["completed"] == 1
    assert snapshot["total"] == 3


def test_cancel_endpoint(client, create_book, create_chapter):
    book = create_book("取消接口")
    chapter = create_chapter(book["id"], "第一章", 1, "风起。")
    job_id = _insert_batch_job(book["id"], [chapter["id"]])

    response = client.post(f"/api/jobs/{job_id}/cancel")
    assert response.status_code == 200
    assert response.json() == {"status": "canceling"}
    assert db.query_one("SELECT cancel_requested FROM jobs WHERE id = ?", (job_id,))[
        "cancel_requested"
    ] == 1

    done_id = _insert_batch_job(book["id"], [chapter["id"]], status="done")
    finished = client.post(f"/api/jobs/{done_id}/cancel")
    assert finished.status_code == 409
    assert "已结束" in finished.json()["detail"]

    timestamp = now_iso()
    single_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, created_at, updated_at)
           VALUES('analyze', ?, 'running', 10, '分析中', ?, ?)""",
        (chapter["id"], timestamp, timestamp),
    )
    single = client.post(f"/api/jobs/{single_id}/cancel")
    assert single.status_code == 409
    assert "不支持取消" in single.json()["detail"]

    assert client.post("/api/jobs/999999/cancel").status_code == 404


def test_duplicate_batch_returns_409(client, create_book, create_chapter):
    book = create_book("重复批量")
    chapter = create_chapter(book["id"], "第一章", 1, "风起。")
    existing_id = _insert_batch_job(book["id"], [chapter["id"]])

    response = client.post(f"/api/books/{book['id']}/analyze-batch", json={})
    assert response.status_code == 409
    assert str(existing_id) in response.json()["detail"]
    rows = db.query_all(
        "SELECT id FROM jobs WHERE type = 'analyze_batch' AND target_id = ?", (book["id"],)
    )
    assert len(rows) == 1


def test_batch_requires_llm_config(client, create_book, create_chapter, monkeypatch):
    from app import llm

    book = create_book("未配置批量")
    create_chapter(book["id"], "第一章", 1, "风起。")
    monkeypatch.setattr(llm, "is_configured", lambda: False)

    response = client.post(f"/api/books/{book['id']}/analyze-batch", json={})
    assert response.status_code == 400
    assert "config.yaml" in response.json()["detail"]
    assert db.query_all("SELECT id FROM jobs") == []


def test_single_analyze_writes_hash_and_job_progress(
    client, create_book, create_chapter, analyze_chapter, mock_llm
):
    book = create_book("单章指纹")
    chapter = create_chapter(book["id"], "第一章", 1, "沈砚拔剑。")
    mock_llm(_empty_llm_handler)

    job = analyze_chapter(chapter["id"])
    assert job["status"] == "done"
    assert job["progress"]["total"] == 1
    assert job["progress"]["completed"] == 1
    assert job["progress"]["failed"] == 0
    assert job["progress"]["current_chapter_id"] is None

    row = db.query_one(
        "SELECT analyzed_content_hash, analyzed_at FROM chapters WHERE id = ?",
        (chapter["id"],),
    )
    assert row["analyzed_content_hash"] == content_hash("沈砚拔剑。")
    assert row["analyzed_at"]

    candidates = client.get(f"/api/books/{book['id']}/analysis-candidates").json()
    assert candidates["candidates"] == 0
