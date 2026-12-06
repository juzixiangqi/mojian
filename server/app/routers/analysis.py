from __future__ import annotations

from fastapi import APIRouter, HTTPException

from .. import db, llm
from ..jobs import job_queue
from ..routers.content import get_book_or_404, get_chapter_or_404
from ..schemas import IssuePatch, QueryRequest
from ..serializers import issue_out, job_out
from ..services import qa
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


@router.get("/jobs/{job_id}")
def get_job(job_id: int) -> dict:
    job = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    if not job:
        raise HTTPException(status_code=404, detail="任务不存在")
    return job_out(job)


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
