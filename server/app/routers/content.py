from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from .. import db
from ..plugins.registry import CONTENT_SAVED, plugin_registry
from ..plugins.types import ContentSavedEvent
from ..schemas import BookCreate, ChapterContentUpdate, ChapterCreate
from ..serializers import book_out, chapter_out
from ..services import vectors
from ..services.indexer import reindex_chapter
from ..text import count_words
from ..utils import now_iso, now_iso_after

router = APIRouter(tags=["content"])
logger = logging.getLogger("mojian.content")


def get_book_or_404(book_id: int) -> dict:
    book = db.query_one("SELECT * FROM books WHERE id = ?", (book_id,))
    if not book:
        raise HTTPException(status_code=404, detail="书籍不存在")
    return book


def get_chapter_or_404(chapter_id: int) -> dict:
    chapter = db.query_one("SELECT * FROM chapters WHERE id = ?", (chapter_id,))
    if not chapter:
        raise HTTPException(status_code=404, detail="章节不存在")
    return chapter


@router.get("/books")
def list_books() -> list[dict]:
    rows = db.query_all("SELECT * FROM books ORDER BY id DESC")
    return [book_out(row) for row in rows]


@router.post("/books")
def create_book(payload: BookCreate) -> dict:
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="书名不能为空")
    timestamp = now_iso()
    book_id = db.execute(
        "INSERT INTO books(title, created_at, updated_at) VALUES(?,?,?)",
        (title, timestamp, timestamp),
    )
    return book_out(db.query_one("SELECT * FROM books WHERE id = ?", (book_id,)))


@router.get("/books/{book_id}/chapters")
def list_chapters(book_id: int) -> list[dict]:
    get_book_or_404(book_id)
    rows = db.query_all(
        "SELECT * FROM chapters WHERE book_id = ? ORDER BY sort_order, id", (book_id,)
    )
    return [chapter_out(row, include_content=False) for row in rows]


@router.post("/books/{book_id}/chapters")
def create_chapter(book_id: int, payload: ChapterCreate) -> dict:
    get_book_or_404(book_id)
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=400, detail="章节标题不能为空")
    sort_order = payload.sort_order
    if sort_order is None:
        row = db.query_one(
            "SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM chapters WHERE book_id = ?",
            (book_id,),
        )
        sort_order = int(row["max_order"]) + 1
    timestamp = now_iso()
    chapter_id = db.execute(
        """INSERT INTO chapters(book_id, title, sort_order, content, word_count, created_at, updated_at)
           VALUES(?,?,?,'',0,?,?)""",
        (book_id, title, sort_order, timestamp, timestamp),
    )
    db.execute("UPDATE books SET updated_at = ? WHERE id = ?", (timestamp, book_id))
    return chapter_out(db.query_one("SELECT * FROM chapters WHERE id = ?", (chapter_id,)))


@router.get("/chapters/{chapter_id}")
def get_chapter(chapter_id: int) -> dict:
    return chapter_out(get_chapter_or_404(chapter_id))


@router.put("/chapters/{chapter_id}/content")
async def save_chapter_content(chapter_id: int, payload: ChapterContentUpdate):
    chapter = get_chapter_or_404(chapter_id)
    content = payload.content or ""
    current_version = chapter["updated_at"]
    if payload.base_updated_at is not None and payload.base_updated_at != current_version:
        return _version_conflict(chapter_id, current_version)
    timestamp = now_iso_after(current_version)
    word_count = count_words(content)
    if payload.base_updated_at is None:
        updated = db.execute_rowcount(
            "UPDATE chapters SET content = ?, word_count = ?, updated_at = ? WHERE id = ?",
            (content, word_count, timestamp, chapter_id),
        )
    else:
        # 条件更新保证“检查版本 + 写入”原子完成，避免并发请求同时通过校验。
        updated = db.execute_rowcount(
            """UPDATE chapters SET content = ?, word_count = ?, updated_at = ?
               WHERE id = ? AND updated_at = ?""",
            (content, word_count, timestamp, chapter_id, payload.base_updated_at),
        )
    if updated == 0:
        return _version_conflict(chapter_id, current_version)
    db.execute("UPDATE books SET updated_at = ? WHERE id = ?", (timestamp, chapter["book_id"]))
    event = ContentSavedEvent(
        chapter_id=chapter_id,
        book_id=int(chapter["book_id"]),
        content=content,
        word_count=word_count,
    )
    reindex_status = "ok"
    try:
        await plugin_registry.invoke(CONTENT_SAVED, event)
    except Exception as exc:
        # 正文已落库，索引失败不再让保存失败；后续分析/再次保存会重建索引。
        reindex_status = "failed"
        logger.warning(
            "章节索引重建失败 chapter_id=%s: %s", chapter_id, exc, exc_info=True
        )
    if reindex_status == "ok" and not vectors.is_enabled():
        reindex_status = "skipped"
    return {
        "word_count": word_count,
        "saved_at": timestamp,
        "updated_at": timestamp,
        "reindex_status": reindex_status,
    }


def _version_conflict(chapter_id: int, fallback: str | None) -> JSONResponse:
    latest = db.query_one("SELECT updated_at FROM chapters WHERE id = ?", (chapter_id,))
    if latest is None:
        raise HTTPException(status_code=404, detail="章节不存在")
    return JSONResponse(
        status_code=409,
        content={
            "detail": "章节内容已被其他保存更新，请刷新后重试",
            "current_updated_at": latest["updated_at"] or fallback,
        },
    )


async def _core_content_saved(event: ContentSavedEvent) -> None:
    reindex_chapter(event.chapter_id, event.content)
    vectors.index_chapter(event.chapter_id)


plugin_registry.add_hook(
    CONTENT_SAVED, _core_content_saved, plugin_id="core", hook_id="reindex", priority=10
)
