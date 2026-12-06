from __future__ import annotations

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from ..services import importer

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
