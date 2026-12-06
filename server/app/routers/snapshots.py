from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from .. import db
from ..services import snapshots

router = APIRouter(tags=["snapshots"])


@router.get("/chapters/{chapter_id}/snapshot")
def chapter_snapshot(chapter_id: int) -> dict:
    chapter = db.query_one("SELECT id FROM chapters WHERE id = ?", (chapter_id,))
    if not chapter:
        raise HTTPException(status_code=404, detail="章节不存在")
    snapshot = snapshots.get_snapshot(chapter_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="该章尚无快照，请先完成分析")
    return {**snapshot, "source": "snapshot"}


@router.get("/books/{book_id}/state")
def book_state(book_id: int, at_chapter: int = Query(ge=0)) -> dict:
    if not db.query_one("SELECT id FROM books WHERE id = ?", (book_id,)):
        raise HTTPException(status_code=404, detail="书籍不存在")
    try:
        return snapshots.state_at(book_id, at_chapter)
    except LookupError:
        raise HTTPException(status_code=404, detail="该章节不存在") from None
