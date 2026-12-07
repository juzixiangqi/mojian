from __future__ import annotations

import json
import logging
import time
import uuid
from pathlib import Path
from typing import Any, Callable

from .. import db
from ..config import get_settings
from ..utils import now_iso
from . import importer
from .batch import JobCanceled, progress_payload

logger = logging.getLogger("mojian.import_jobs")

IMPORT_JOB_TYPE = "import_txt"
INDEX_SKIPPED_WARNING = (
    "向量索引已跳过（index_status=fts_only），将在首次保存正文或重新分析时补齐"
)

ProgressFn = Callable[[int, str], None]


def upload_dir() -> Path:
    """上传文件暂存目录：放在数据库同级的 imports/ 下，完成后删除。"""
    path = Path(get_settings().db_path).parent / "imports"
    path.mkdir(parents=True, exist_ok=True)
    return path


def save_upload(data: bytes) -> Path:
    target = upload_dir() / f"{uuid.uuid4().hex}.txt"
    target.write_bytes(data)
    return target


def _load_payload(job: dict[str, Any] | None) -> dict[str, Any]:
    raw = (job or {}).get("payload")
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _save_payload(job_id: int, payload: dict[str, Any]) -> None:
    db.execute(
        "UPDATE jobs SET payload = ?, updated_at = ? WHERE id = ?",
        (json.dumps(payload, ensure_ascii=False), now_iso(), job_id),
    )


def _cancel_requested(job_id: int) -> bool:
    row = db.query_one("SELECT cancel_requested FROM jobs WHERE id = ?", (job_id,))
    return bool(row and row["cancel_requested"])


def upload_available(job: dict[str, Any]) -> bool:
    payload = _load_payload(job)
    raw_path = str(payload.get("upload_path") or "")
    return bool(raw_path) and Path(raw_path).exists()


def _write_progress(
    job_id: int, total: int, completed: int, current_title: str | None
) -> None:
    total = max(1, total)
    percent = 100 if completed >= total else int(100 * completed / total)
    message = f"正在导入 {completed}/{total} 章"
    if current_title:
        message += f"（{current_title}）"
    db.execute(
        "UPDATE jobs SET progress = ?, progress_json = ?, message = ?, updated_at = ? WHERE id = ?",
        (
            max(0, min(100, percent)),
            json.dumps(
                progress_payload(
                    total,
                    completed=completed,
                    current_chapter_title=current_title,
                ),
                ensure_ascii=False,
            ),
            message[:200],
            now_iso(),
            job_id,
        ),
    )


def _summary(
    *,
    book_id: int,
    total: int,
    completed: int,
    total_chars: int,
    warnings: list[str],
    elapsed: float,
) -> dict[str, Any]:
    return {
        "book_id": int(book_id),
        "chapters_created": total,
        "total_chars": total_chars,
        "index_status": "fts_only",
        "warnings": warnings,
        "total": total,
        "completed": completed,
        "failed": 0,
        "issues_found": 0,
        "failures": [],
        "elapsed_seconds": round(elapsed, 1),
    }


def prepare_import(
    data: bytes,
    filename: str,
    *,
    title: str | None,
    split: str,
    encoding: str | None,
) -> tuple[list[dict[str, Any]], int, str, list[str], dict[str, Any]]:
    """同步校验并拆章，返回章节、总字数、实际编码、警告与任务载荷。

    校验放在请求内完成，坏文件仍然立即返回 400；真正写库交给后台任务分批执行。
    """
    text, used_encoding, fallback, warnings = importer.decode_text(data, encoding)
    book_title = (title or "").strip() or importer.suggested_title(filename)
    book_title = book_title[:100]
    chapters, split_warnings = importer.split_chapters(
        text, fallback_title=book_title, mode=split
    )
    warnings.extend(split_warnings)
    warnings.append(INDEX_SKIPPED_WARNING)
    payload = {
        "upload_path": "",
        "filename": filename,
        "title": book_title,
        "split": split,
        "encoding": used_encoding,
        "encoding_fallback": bool(fallback),
        "total_chapters": len(chapters),
    }
    return chapters, len(text), used_encoding, warnings, payload


def run_import_job(job_id: int, _progress: ProgressFn) -> dict[str, Any]:
    """分批写入已拆好的章节；按已写入章节数跳过，支持取消与中断后续跑。"""
    started = time.monotonic()
    job = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    payload = _load_payload(job)
    raw_path = str(payload.get("upload_path") or "")
    if not raw_path:
        raise importer.ImportError400("导入任务缺少上传文件，请重新导入")
    path = Path(raw_path)
    if not path.exists():
        raise importer.ImportError400("上传文件已失效，请重新导入")

    data = path.read_bytes()
    try:
        text, _used_encoding, fallback, warnings = importer.decode_text(
            data, str(payload.get("encoding") or "") or None
        )
    except importer.ImportError400:
        raise
    filename = str(payload.get("filename") or "")
    book_title = (str(payload.get("title") or "")).strip() or importer.suggested_title(
        filename
    )
    chapters, split_warnings = importer.split_chapters(
        text,
        fallback_title=book_title[:100],
        mode=str(payload.get("split") or "auto"),
    )
    warnings.extend(split_warnings)
    warnings.append(INDEX_SKIPPED_WARNING)
    if fallback:
        # 显式传入上次识别出的编码时不会再触发回退警告，这里补回来。
        warnings.insert(0, "编码识别置信度低，已按 GB18030 回退")
    total = len(chapters)

    book_id = payload.get("book_id")
    if not book_id:
        timestamp = now_iso()
        with db.transaction() as conn:
            final_title = importer._unique_title(conn, book_title[:100])
            book_id = conn.execute(
                "INSERT INTO books(title, created_at, updated_at) VALUES(?,?,?)",
                (final_title, timestamp, timestamp),
            ).lastrowid
        payload["book_id"] = int(book_id)
        _save_payload(job_id, payload)

    book_id = int(book_id)
    existing_row = db.query_one(
        "SELECT COUNT(*) AS total FROM chapters WHERE book_id = ?", (book_id,)
    )
    existing = int(existing_row["total"] if existing_row else 0)
    if existing > total:
        raise importer.ImportError400("已导入章节数超过文件章节数，文件可能已被替换")

    _write_progress(
        job_id,
        total,
        existing,
        chapters[existing]["title"] if existing < total else None,
    )

    batch_size = max(1, importer.IMPORT_BATCH_SIZE)
    for start in range(existing, total, batch_size):
        if _cancel_requested(job_id):
            raise JobCanceled(
                _summary(
                    book_id=book_id,
                    total=total,
                    completed=start,
                    total_chars=len(text),
                    warnings=warnings,
                    elapsed=time.monotonic() - started,
                )
            )
        end = min(start + batch_size, total)
        with db.transaction() as conn:
            importer.insert_chapter_range(
                conn, book_id, chapters, start, end, now_iso()
            )
        _write_progress(job_id, total, end, chapters[end - 1]["title"])

    db.execute("UPDATE books SET updated_at = ? WHERE id = ?", (now_iso(), book_id))
    try:
        path.unlink()
    except FileNotFoundError:
        pass
    except OSError as exc:
        logger.warning("清理导入暂存文件失败 %s: %s", path, exc)

    return _summary(
        book_id=book_id,
        total=total,
        completed=total,
        total_chars=len(text),
        warnings=warnings,
        elapsed=time.monotonic() - started,
    )
