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
from .utils import now_iso


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    db.execute(
        """UPDATE jobs SET status = 'error', message = '服务重启，任务中断，请重新分析', updated_at = ?
           WHERE status IN ('queued', 'running')""",
        (now_iso(),),
    )
    plugin_manager.load_all()
    for plugin_id, plugin_router in plugin_manager.routers():
        app.include_router(plugin_router, prefix=f"/api/plugins/{plugin_id}")
    await job_queue.start()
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
