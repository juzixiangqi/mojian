from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from .. import db
from ..services import memory

router = APIRouter(tags=["memory"])


@router.get("/books/{book_id}/chapters/{chapter_id}/memory-context")
def chapter_memory_context(
    book_id: int,
    chapter_id: int,
    query: str = Query(default="", max_length=2000),
) -> dict:
    """返回当前章的写作记忆上下文（分层 + 预算），不影响正文。"""
    if not db.query_one("SELECT id FROM books WHERE id = ?", (book_id,)):
        raise HTTPException(status_code=404, detail="书籍不存在")
    chapter = db.query_one(
        "SELECT * FROM chapters WHERE id = ? AND book_id = ?", (chapter_id, book_id)
    )
    if chapter is None:
        raise HTTPException(status_code=404, detail="章节不存在")
    return memory.context_response(book_id, chapter, query.strip())
