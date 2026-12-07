from __future__ import annotations

import asyncio
import json
import time
from typing import Any, Callable

from .. import db, llm
from ..utils import now_iso
from .analysis import content_hash, run_analysis

BATCH_JOB_TYPE = "analyze_batch"

ProgressFn = Callable[[int, str], None]


class JobCanceled(Exception):
    """批量任务在章节之间收到取消请求；result 为已完成部分的汇总。"""

    def __init__(self, result: dict[str, Any]):
        super().__init__("任务已取消")
        self.result = result


class InvalidChapterIds(ValueError):
    """显式传入的章节 id 不属于目标书籍。"""


def needs_analysis(chapter: dict[str, Any]) -> bool:
    """从未分析，或当前正文与最近一次分析时的指纹不一致。"""
    fingerprint = chapter.get("analyzed_content_hash")
    if not fingerprint:
        return True
    return fingerprint != content_hash(chapter.get("content") or "")


def book_chapters(book_id: int) -> list[dict[str, Any]]:
    return db.query_all(
        """SELECT id, title, sort_order, word_count, content,
                  analyzed_content_hash, analyzed_at
           FROM chapters WHERE book_id = ? ORDER BY sort_order, id""",
        (book_id,),
    )


def select_chapters(
    book_id: int,
    chapter_ids: list[int] | None,
    include_analyzed: bool,
) -> tuple[list[dict[str, Any]], int]:
    """按参数选出本次要分析的章节；返回 (章节行列表, 跳过数)。"""
    rows = book_chapters(book_id)
    by_id = {int(row["id"]): row for row in rows}
    if chapter_ids is None:
        selected = rows if include_analyzed else [row for row in rows if needs_analysis(row)]
        return selected, 0

    ordered: list[int] = []
    seen: set[int] = set()
    for chapter_id in chapter_ids:
        if chapter_id in seen:
            continue
        seen.add(chapter_id)
        ordered.append(chapter_id)
    missing = [chapter_id for chapter_id in ordered if chapter_id not in by_id]
    if missing:
        listed = "、".join(str(chapter_id) for chapter_id in missing)
        raise InvalidChapterIds(f"以下章节不属于该书：{listed}")

    candidates = [
        by_id[chapter_id]
        for chapter_id in ordered
        if include_analyzed or needs_analysis(by_id[chapter_id])
    ]
    return candidates, len(ordered) - len(candidates)


def progress_payload(
    total: int,
    *,
    completed: int = 0,
    failed: int = 0,
    current_chapter_id: int | None = None,
    current_chapter_title: str | None = None,
    issues_found: int = 0,
) -> dict[str, Any]:
    return {
        "total": total,
        "completed": completed,
        "failed": failed,
        "current_chapter_id": current_chapter_id,
        "current_chapter_title": current_chapter_title,
        "issues_found": issues_found,
    }


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def _load_payload(job: dict[str, Any] | None) -> dict[str, Any]:
    raw = (job or {}).get("payload")
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _cancel_requested(job_id: int) -> bool:
    row = db.query_one("SELECT cancel_requested FROM jobs WHERE id = ?", (job_id,))
    return bool(row and row["cancel_requested"])


def _write_progress(
    job_id: int,
    total: int,
    completed: int,
    failed: int,
    current_chapter_id: int | None,
    current_chapter_title: str | None,
    issues_found: int,
) -> None:
    if current_chapter_title:
        message = f"正在分析《{current_chapter_title}》（{completed + failed + 1}/{total}）"
    else:
        message = f"批量分析 {completed + failed}/{total}（失败 {failed}）"
    db.execute(
        "UPDATE jobs SET progress_json = ?, message = ?, updated_at = ? WHERE id = ?",
        (
            _json(
                progress_payload(
                    total,
                    completed=completed,
                    failed=failed,
                    current_chapter_id=current_chapter_id,
                    current_chapter_title=current_chapter_title,
                    issues_found=issues_found,
                )
            ),
            message,
            now_iso(),
            job_id,
        ),
    )


def _summary(
    total: int,
    completed: int,
    failed: int,
    issues_found: int,
    failures: list[dict[str, Any]],
    started: float,
    summaries_written: int,
) -> dict[str, Any]:
    return {
        "total": total,
        "completed": completed,
        "failed": failed,
        "issues_found": issues_found,
        "summaries_written": summaries_written,
        "failures": failures,
        "elapsed_seconds": round(time.monotonic() - started, 1),
    }


def _error_text(exc: Exception) -> str:
    if isinstance(exc, llm.LLMError):
        return f"模型服务调用失败：{str(exc).strip()[:300]}"
    return f"{type(exc).__name__}: {str(exc)[:300]}"


async def run_book_batch(
    book_id: int, job_id: int, progress: ProgressFn
) -> dict[str, Any]:
    """逐章执行现有单章分析；单章失败只记入 failures，不中断整个任务。

    进度游标与计数写入 job.payload：取消或服务重启后从下一章继续，
    已完成的章节不会重复分析。
    """
    job = db.query_one("SELECT payload FROM jobs WHERE id = ?", (job_id,))
    payload = _load_payload(job)
    chapter_ids = [int(chapter_id) for chapter_id in payload.get("chapter_ids") or []]
    total = len(chapter_ids)
    cursor = max(0, min(total, int(payload.get("cursor") or 0)))
    stats = payload.get("stats")
    if not isinstance(stats, dict):
        stats = {}
    completed = max(0, int(stats.get("completed") or 0))
    failed = max(0, int(stats.get("failed") or 0))
    issues_found = max(0, int(stats.get("issues_found") or 0))
    summaries_written = max(0, int(stats.get("summaries_written") or 0))
    stored_failures = payload.get("failures")
    failures: list[dict[str, Any]] = (
        [item for item in stored_failures if isinstance(item, dict)]
        if isinstance(stored_failures, list)
        else []
    )
    started = time.monotonic()

    def save_cursor(next_cursor: int) -> None:
        payload["cursor"] = next_cursor
        payload["stats"] = {
            "completed": completed,
            "failed": failed,
            "issues_found": issues_found,
            "summaries_written": summaries_written,
        }
        payload["failures"] = failures
        db.execute(
            "UPDATE jobs SET payload = ?, updated_at = ? WHERE id = ?",
            (_json(payload), now_iso(), job_id),
        )

    _write_progress(job_id, total, completed, failed, None, None, issues_found)

    for index in range(cursor, total):
        chapter_id = chapter_ids[index]
        # 取消只在章节之间生效：当前章会跑完，已完成章节的结果保留。
        if _cancel_requested(job_id):
            raise JobCanceled(
                _summary(
                    total, completed, failed, issues_found, failures, started,
                    summaries_written,
                )
            )
        chapter = db.query_one(
            "SELECT id, title FROM chapters WHERE id = ?", (chapter_id,)
        )
        if chapter is None:
            failed += 1
            failures.append(
                {"chapter_id": chapter_id, "title": "", "error": "章节不存在或已删除"}
            )
            save_cursor(index + 1)
            _write_progress(job_id, total, completed, failed, None, None, issues_found)
            continue
        title = str(chapter["title"] or "")
        _write_progress(job_id, total, completed, failed, chapter_id, title, issues_found)
        try:
            result = await run_analysis(chapter_id, progress)
            completed += 1
            issues_found += int(result.get("issues_created") or 0)
            if result.get("summary_written"):
                summaries_written += 1
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # 单章失败继续下一章
            failed += 1
            failures.append(
                {"chapter_id": chapter_id, "title": title, "error": _error_text(exc)}
            )
        save_cursor(index + 1)
        _write_progress(job_id, total, completed, failed, None, None, issues_found)

    return _summary(
        total, completed, failed, issues_found, failures, started, summaries_written
    )
