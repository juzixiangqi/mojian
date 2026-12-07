from __future__ import annotations

import json

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from .. import db
from ..jobs import job_queue
from ..services import batch, import_jobs, importer
from ..utils import now_iso

router = APIRouter(tags=["import"])

_MAX_READ = importer.MAX_FILE_BYTES + 1


async def _read_upload(file: UploadFile) -> bytes:
    data = await file.read(_MAX_READ)
    if len(data) > importer.MAX_FILE_BYTES:
        raise HTTPException(status_code=400, detail="文件超过 10MB 限制")
    return data


@router.post("/import/preview")
async def preview_import(
    file: UploadFile = File(...),
    encoding: str | None = Form(default=None),
) -> dict:
    data = await _read_upload(file)
    try:
        return importer.preview_txt(data, file.filename or "", encoding)
    except importer.ImportError400 as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@router.post("/import")
async def import_book(
    file: UploadFile = File(...),
    title: str | None = Form(default=None),
    split: str = Form(default="auto"),
    encoding: str | None = Form(default=None),
) -> dict:
    data = await _read_upload(file)
    try:
        return importer.import_txt(
            data,
            file.filename or "",
            title=title,
            split=split,
            encoding=encoding,
        )
    except importer.ImportError400 as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@router.post("/import/jobs", status_code=202)
async def start_import_job(
    file: UploadFile = File(...),
    title: str | None = Form(default=None),
    split: str = Form(default="auto"),
    encoding: str | None = Form(default=None),
) -> dict:
    """长篇小说走分批导入任务：立即返回 job_id，前端轮询进度，可取消/续跑。"""
    data = await _read_upload(file)
    filename = file.filename or ""
    try:
        chapters, _total_chars, used_encoding, warnings, payload = (
            import_jobs.prepare_import(
                data,
                filename,
                title=title,
                split=split,
                encoding=encoding,
            )
        )
    except importer.ImportError400 as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None

    path = import_jobs.save_upload(data)
    payload["upload_path"] = str(path)
    timestamp = now_iso()
    try:
        job_id = db.execute(
            """INSERT INTO jobs(type, target_id, status, progress, message, payload,
                                progress_json, created_at, updated_at)
               VALUES(?, NULL, 'queued', 0, '排队中', ?, ?, ?, ?)""",
            (
                import_jobs.IMPORT_JOB_TYPE,
                json.dumps(payload, ensure_ascii=False),
                json.dumps(
                    batch.progress_payload(len(chapters)), ensure_ascii=False
                ),
                timestamp,
                timestamp,
            ),
        )
    except Exception:
        path.unlink(missing_ok=True)
        raise
    await job_queue.enqueue(job_id)
    return {
        "job_id": job_id,
        "total": len(chapters),
        "encoding": used_encoding,
        "suggested_title": payload["title"],
        "warnings": warnings,
    }
