from __future__ import annotations

import asyncio
import inspect
import json
import logging

from . import db, llm
from .plugins.registry import plugin_registry
from .services.analysis import run_analysis
from .services.batch import BATCH_JOB_TYPE, JobCanceled, run_book_batch
from .services.embeddings import EmbeddingError
from .services.import_jobs import IMPORT_JOB_TYPE, run_import_job
from .services.importer import ImportError400
from .services.vectors import VectorError
from .utils import now_iso

logger = logging.getLogger("mojian.jobs")


class JobQueue:
    """asyncio 队列 + jobs 表：单 worker 串行执行，避免本地 LLM 被并发打爆。"""

    def __init__(self) -> None:
        self._queue: asyncio.Queue[int] | None = None
        self._worker: asyncio.Task | None = None

    async def start(self) -> None:
        if self._queue is None:
            self._queue = asyncio.Queue()
        if self._worker is None or self._worker.done():
            self._worker = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._worker is not None:
            self._worker.cancel()
            try:
                await self._worker
            except asyncio.CancelledError:
                pass
            self._worker = None

    async def enqueue(self, job_id: int) -> None:
        await self.start()
        assert self._queue is not None
        await self._queue.put(job_id)

    async def _loop(self) -> None:
        assert self._queue is not None
        while True:
            job_id = await self._queue.get()
            try:
                await self._run_job(job_id)
            except asyncio.CancelledError:
                raise
            except Exception:  # 兜底，避免 worker 被单次异常带崩
                logger.exception("job %s crashed", job_id)
            finally:
                self._queue.task_done()

    async def _run_job(self, job_id: int) -> None:
        job = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
        if not job:
            return
        is_batch = str(job["type"]) == BATCH_JOB_TYPE
        is_import = str(job["type"]) == IMPORT_JOB_TYPE
        start_message = (
            "开始批量分析" if is_batch else "开始导入" if is_import else "开始分析"
        )
        db.execute(
            "UPDATE jobs SET status = 'running', progress = ?, message = ?, updated_at = ? WHERE id = ?",
            (int(job["progress"] or 0), start_message, now_iso(), job_id),
        )

        def progress(percent: int, message: str) -> None:
            db.execute(
                "UPDATE jobs SET progress = ?, message = ?, updated_at = ? WHERE id = ?",
                (max(0, min(100, int(percent))), (message or "")[:200], now_iso(), job_id),
            )

        try:
            if is_batch:
                result = await run_book_batch(int(job["target_id"]), job_id, progress)
                _finish_batch_job(job_id, result, status="done", message="批量分析完成")
            elif is_import:
                # 分批写库是同步 SQLite 操作，放线程里避免阻塞事件循环。
                result = await asyncio.to_thread(run_import_job, job_id, progress)
                db.execute(
                    "UPDATE jobs SET status = 'done', progress = 100, message = ?, result = ?, updated_at = ? WHERE id = ?",
                    ("导入完成", json.dumps(result, ensure_ascii=False), now_iso(), job_id),
                )
            else:
                handler = plugin_registry.resolve_job_type(str(job["type"]))
                if handler is None:
                    raise ValueError(f"未知任务类型: {job['type']}")
                result = handler(int(job["target_id"]), progress)
                if inspect.isawaitable(result):
                    result = await result
                db.execute(
                    "UPDATE jobs SET status = 'done', progress = 100, message = ?, result = ?, updated_at = ? WHERE id = ?",
                    ("分析完成", json.dumps(result, ensure_ascii=False), now_iso(), job_id),
                )
        except JobCanceled as exc:
            _finish_batch_job(
                job_id,
                exc.result,
                status="canceled",
                message=f"任务已取消（已完成 {int(exc.result.get('completed') or 0)} 章）",
            )
        except asyncio.CancelledError:
            db.execute(
                "UPDATE jobs SET status = 'error', message = ?, updated_at = ? WHERE id = ?",
                ("任务被取消", now_iso(), job_id),
            )
            raise
        except Exception as exc:
            db.execute(
                "UPDATE jobs SET status = 'error', message = ?, updated_at = ? WHERE id = ?",
                (_friendly_error(exc), now_iso(), job_id),
            )


def _finish_batch_job(
    job_id: int, result: dict, *, status: str, message: str
) -> None:
    """把批量汇总同时写入 result 与进度快照，取消时已完成章节的结果也在。"""
    snapshot = {
        "total": int(result.get("total") or 0),
        "completed": int(result.get("completed") or 0),
        "failed": int(result.get("failed") or 0),
        "current_chapter_id": None,
        "current_chapter_title": None,
        "issues_found": int(result.get("issues_found") or 0),
    }
    total = max(1, snapshot["total"])
    percent = (
        100
        if status == "done"
        else int(100 * (snapshot["completed"] + snapshot["failed"]) / total)
    )
    db.execute(
        """UPDATE jobs SET status = ?, progress = ?, message = ?, result = ?,
                          progress_json = ?, updated_at = ?
           WHERE id = ?""",
        (
            status,
            percent,
            message,
            json.dumps(result, ensure_ascii=False),
            json.dumps(snapshot, ensure_ascii=False),
            now_iso(),
            job_id,
        ),
    )


def _friendly_error(exc: Exception) -> str:
    if isinstance(exc, ImportError400):
        return str(exc)[:500]
    if isinstance(exc, llm.LLMError):
        detail = str(exc).strip()[:300]
        return (
            f"模型服务调用失败：{detail}。"
            "请检查 server/config.yaml 中的 base_url / api_key / model 配置。"
        )[:500]
    if isinstance(exc, (EmbeddingError, VectorError)):
        return f"向量索引失败：{str(exc).strip()[:300]}"[:500]
    return f"{type(exc).__name__}: {exc}"[:500]


job_queue = JobQueue()


async def _core_analyze_job(target_id: int, progress) -> dict:
    return await run_analysis(target_id, progress)


plugin_registry.add_job_type("analyze", _core_analyze_job, plugin_id="core")
