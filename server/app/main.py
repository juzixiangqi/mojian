from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from . import db
from .jobs import job_queue
from .plugins.manager import plugin_manager
from .routers import analysis, content, importer, knowledge, memory, plugins, resources, snapshots
from .services import import_jobs
from .services.batch import BATCH_JOB_TYPE
from .utils import now_iso


def _resumable_jobs() -> list[dict]:
    """服务重启前未完成、且可以安全续跑的任务。"""
    rows = db.query_all(
        "SELECT * FROM jobs WHERE status IN ('queued', 'running') ORDER BY id"
    )
    result = []
    for row in rows:
        if row.get("cancel_requested"):
            continue
        if row["type"] == BATCH_JOB_TYPE:
            result.append(row)
        elif row["type"] == import_jobs.IMPORT_JOB_TYPE and import_jobs.upload_available(row):
            result.append(row)
    return result


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    resumable = _resumable_jobs()
    db.execute(
        """UPDATE jobs SET status = 'error', message = '服务重启，任务中断', updated_at = ?
           WHERE status IN ('queued', 'running')""",
        (now_iso(),),
    )
    plugin_manager.load_all()
    for plugin_id, plugin_router in plugin_manager.routers():
        app.include_router(plugin_router, prefix=f"/api/plugins/{plugin_id}")
    await job_queue.start()
    for job in resumable:
        db.execute(
            "UPDATE jobs SET status = 'queued', message = ?, updated_at = ? WHERE id = ?",
            ("服务重启后继续", now_iso(), job["id"]),
        )
        await job_queue.enqueue(int(job["id"]))
    try:
        yield
    finally:
        await job_queue.stop()


app = FastAPI(title="墨鉴 · 小说分析后端", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
    details = []
    for error in exc.errors():
        location = ".".join(str(part) for part in error.get("loc", ()) if part != "body")
        details.append(f"{location}: {error.get('msg')}" if location else str(error.get("msg")))
    return JSONResponse(status_code=422, content={"detail": "请求参数不合法: " + "; ".join(details)})


@app.exception_handler(Exception)
async def unhandled_exception_handler(_: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(status_code=500, content={"detail": f"服务器内部错误: {exc}"})


app.include_router(content.router, prefix="/api")
app.include_router(importer.router, prefix="/api")
app.include_router(knowledge.router, prefix="/api")
app.include_router(analysis.router, prefix="/api")
app.include_router(memory.router, prefix="/api")
app.include_router(resources.router, prefix="/api")
app.include_router(snapshots.router, prefix="/api")
app.include_router(plugins.router, prefix="/api")
