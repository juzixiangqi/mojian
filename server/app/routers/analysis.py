from __future__ import annotations

import json

from fastapi import APIRouter, HTTPException

from .. import db, llm
from ..jobs import job_queue
from ..routers.content import get_book_or_404, get_chapter_or_404
from ..schemas import BatchAnalyzeRequest, IssuePatch, QueryRequest
from ..serializers import issue_out, job_out
from ..services import batch, qa
from ..services.embeddings import EmbeddingError
from ..services.vectors import VectorError
from ..utils import now_iso

router = APIRouter(tags=["analysis"])

ISSUE_STATUSES = ("open", "ignored", "dismissed_false_positive", "resolved")

LLM_NOT_CONFIGURED_MESSAGE = (
    "尚未配置模型服务，请在 server/config.yaml 填写 base_url / api_key / model"
)


@router.post("/chapters/{chapter_id}/analyze", status_code=202)
async def analyze_chapter(chapter_id: int) -> dict:
    chapter = get_chapter_or_404(chapter_id)
    if not (chapter["content"] or "").strip():
        raise HTTPException(status_code=400, detail="章节内容为空，无法分析")
    if not llm.is_configured():
        raise HTTPException(status_code=400, detail=LLM_NOT_CONFIGURED_MESSAGE)

    existing = db.query_one(
        """SELECT * FROM jobs
           WHERE type = 'analyze' AND target_id = ? AND status IN ('queued', 'running')
           ORDER BY id DESC LIMIT 1""",
        (chapter_id,),
    )
    if existing:
        return {"job_id": existing["id"]}

    timestamp = now_iso()
    job_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, created_at, updated_at)
           VALUES('analyze', ?, 'queued', 0, '排队中', ?, ?)""",
        (chapter_id, timestamp, timestamp),
    )
    await job_queue.enqueue(job_id)
    return {"job_id": job_id}


@router.get("/books/{book_id}/analysis-candidates")
def analysis_candidates(book_id: int) -> dict:
    get_book_or_404(book_id)
    rows = batch.book_chapters(book_id)
    chapters = [
        {
            "id": int(row["id"]),
            "title": row["title"] or "",
            "sort_order": int(row["sort_order"] or 0),
            "word_count": int(row["word_count"] or 0),
            "analyzed_at": row["analyzed_at"],
            "content_changed": batch.needs_analysis(row),
        }
        for row in rows
    ]
    candidates = sum(1 for chapter in chapters if chapter["content_changed"])
    return {"total": len(chapters), "candidates": candidates, "chapters": chapters}


@router.post("/books/{book_id}/analyze-batch", status_code=202)
async def analyze_book_batch(book_id: int, payload: BatchAnalyzeRequest) -> dict:
    get_book_or_404(book_id)
    if not llm.is_configured():
        raise HTTPException(status_code=400, detail=LLM_NOT_CONFIGURED_MESSAGE)
    try:
        selected, skipped = batch.select_chapters(
            book_id, payload.chapter_ids, payload.include_analyzed
        )
    except batch.InvalidChapterIds as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not selected:
        raise HTTPException(status_code=400, detail="没有需要分析的章节")

    existing = db.query_one(
        """SELECT id FROM jobs
           WHERE type = ? AND target_id = ? AND status IN ('queued', 'running')
           ORDER BY id DESC LIMIT 1""",
        (batch.BATCH_JOB_TYPE, book_id),
    )
    if existing:
        raise HTTPException(
            status_code=409,
            detail=(
                f"该书已有进行中的批量分析任务（job_id={existing['id']}），"
                "请等待完成或先取消"
            ),
        )

    selected_ids = [int(row["id"]) for row in selected]
    timestamp = now_iso()
    job_id = db.execute(
        """INSERT INTO jobs(type, target_id, status, progress, message, payload,
                            progress_json, created_at, updated_at)
           VALUES(?, ?, 'queued', 0, '排队中', ?, ?, ?, ?)""",
        (
            batch.BATCH_JOB_TYPE,
            book_id,
            json.dumps({"chapter_ids": selected_ids}, ensure_ascii=False),
            json.dumps(batch.progress_payload(len(selected_ids)), ensure_ascii=False),
            timestamp,
            timestamp,
        ),
    )
    await job_queue.enqueue(job_id)
    return {"job_id": job_id, "total": len(selected_ids), "skipped": skipped}


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: int) -> dict:
    job = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    if not job:
        raise HTTPException(status_code=404, detail="任务不存在")
    if job["status"] in ("done", "error", "canceled"):
        raise HTTPException(
            status_code=409, detail=f"任务已结束（状态：{job['status']}），无法取消"
        )
    if job["type"] != batch.BATCH_JOB_TYPE:
        raise HTTPException(status_code=409, detail="该任务不支持取消")
    db.execute(
        "UPDATE jobs SET cancel_requested = 1, message = ?, updated_at = ? WHERE id = ?",
        ("已请求取消，将在当前章节结束后停止", now_iso(), job_id),
    )
    return {"status": "canceling"}


@router.get("/jobs/{job_id}")
def get_job(job_id: int) -> dict:
    job = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    if not job:
        raise HTTPException(status_code=404, detail="任务不存在")
    chapter_title = None
    if job["type"] == "analyze" and job["target_id"] is not None:
        chapter = db.query_one(
            "SELECT title FROM chapters WHERE id = ?", (job["target_id"],)
        )
        chapter_title = chapter["title"] if chapter else None
    return job_out(job, chapter_title=chapter_title)


@router.get("/chapters/{chapter_id}/issues")
def list_issues(chapter_id: int) -> list[dict]:
    get_chapter_or_404(chapter_id)
    rows = db.query_all(
        """SELECT * FROM issues WHERE chapter_id = ?
           ORDER BY CASE severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
                    start_offset, id""",
        (chapter_id,),
    )
    return [issue_out(row) for row in rows]


@router.patch("/issues/{issue_id}")
def patch_issue(issue_id: int, payload: IssuePatch) -> dict:
    issue = db.query_one("SELECT * FROM issues WHERE id = ?", (issue_id,))
    if not issue:
        raise HTTPException(status_code=404, detail="问题不存在")
    status = payload.status.strip()
    if status not in ISSUE_STATUSES:
        allowed = "、".join(ISSUE_STATUSES)
        raise HTTPException(status_code=400, detail=f"status 不合法，可选值：{allowed}")
    db.execute("UPDATE issues SET status = ? WHERE id = ?", (status, issue_id))
    return issue_out(db.query_one("SELECT * FROM issues WHERE id = ?", (issue_id,)))


@router.post("/books/{book_id}/query")
async def query_book(book_id: int, payload: QueryRequest) -> dict:
    get_book_or_404(book_id)
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="问题不能为空")
    try:
        return await qa.answer_question(book_id, question)
    except (llm.LLMError, EmbeddingError, VectorError) as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
